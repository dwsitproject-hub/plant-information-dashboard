/**
 * One call for "here is a workbook, load it": read, parse, cross-check, load. Used by the upload route
 * and by the folder task, so both doors behave the same.
 */
import { localDate } from '../tankgauging/rounds.js'
import { ingestExcelReport } from './ingest.js'
import { crossCheck, parseDailyReport, parseStockSheet, SheetMismatchError } from './parse.js'
import { validateProfile } from './profile.js'
import { readSheets, sha256, sheetsFor } from './readWorkbook.js'

/** A source row (report_sources) as a validated profile, with the plant from the row's own column. */
export function profileOfSource(row) {
  return validateProfile({ ...row.profile, siteId: row.site_id, plantId: row.plant_id, name: row.name })
}

async function recordRejected(pool, sourceId, { fileName, hash, mode, userId, message, problems }) {
  await pool.query(
    `INSERT INTO report_ingest_runs (source_id, file_name, file_sha256, mode, status, detail, loaded_by, finished_at)
     VALUES ($1, $2, $3, $4, 'rejected', $5::jsonb, $6, NOW())`,
    [sourceId, fileName, hash, mode, JSON.stringify({ message, problems }), userId ?? null],
  )
  await pool.query('UPDATE report_sources SET last_run_at = NOW(), last_run_ok = FALSE, last_error = $2 WHERE id = $1', [sourceId, message.slice(0, 500)])
}

/**
 * @param {import('pg').Pool} pool
 * @param {object} source row of report_sources (id, site_id, plant_id, name, profile)
 * @param {Buffer} buffer the .xlsx bytes
 * @returns {Promise<object>} { status, ... } where status is one of
 *   succeeded | needs_confirmation | nothing_to_load | already_loaded | rejected
 */
export async function loadWorkbook(pool, source, buffer, options) {
  const { fileName, mode, apply = false, allowRevisions = false, force = false, userId = null, today } = options
  const profile = profileOfSource(source)
  const hash = sha256(buffer)
  const day = today ?? localDate(new Date(), profile.timezone)

  const reject = async (message, problems = []) => {
    if (apply) await recordRejected(pool, source.id, { fileName, hash, mode, userId, message, problems })
    return { status: 'rejected', message, problems, sha256: hash }
  }

  let sheets
  try {
    ;({ sheets } = readSheets(buffer, sheetsFor(profile)))
  } catch (error) {
    return reject(error.code === 'not_xlsx' ? 'The file is not an .xlsx workbook.' : `The workbook could not be read: ${error.message}`)
  }
  const rows = sheets[profile.sheet]
  if (!rows) return reject(`The workbook has no sheet named "${profile.sheet}".`)

  let parsed
  try {
    parsed = parseStockSheet(rows, profile, { today: day })
  } catch (error) {
    if (error instanceof SheetMismatchError) return reject(error.message, error.problems)
    throw error
  }
  const daily = profile.crossCheck.enabled ? parseDailyReport(sheets[profile.crossCheck.sheet] ?? []) : null
  const check = crossCheck(parsed, daily, profile)
  parsed.warnings.push(...check.warnings)

  const result = await ingestExcelReport(pool, {
    profile, parsed, daily, mode, today: day, apply, allowRevisions, force, userId,
    file: { name: fileName, sha256: hash },
  })
  return { ...result, sha256: hash, today: day, crossCheck: check.checked }
}
