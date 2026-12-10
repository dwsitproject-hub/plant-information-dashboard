/**
 * One call for "here is a workbook, load it": parse (in an isolated process), cross-check, load.
 * Used by the upload route. The PC folder task parses on the PC and sends payloads instead.
 */
import { localDate } from '../tankgauging/rounds.js'
import { ingestExcelReport } from './ingest.js'
import { ingestStrReport } from './strIngest.js'
import { parseWorkbookIsolated } from './isolated.js'
import { validateProfile } from './profile.js'
import { sha256 } from './sheetRows.js'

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

  const read = await parseWorkbookIsolated({ buffer, profile, today: day }, options.isolation)
  if (!read.ok) {
    if (apply) await recordRejected(pool, source.id, { fileName, hash, mode, userId, message: read.message, problems: read.problems ?? [] })
    return { status: 'rejected', code: read.code, message: read.message, problems: read.problems ?? [], sha256: hash }
  }

  if (profile.layout === 'daySheets') {
    const quantitySource = ['atg', 'manual'].includes(options.quantitySource) ? options.quantitySource : profile.quantity.source
    const result = await ingestStrReport(pool, {
      profile, parsed: read.parsed, mode, today: day, apply, allowRevisions, force, userId, quantitySource,
      file: { name: fileName, sha256: hash },
    })
    return { ...result, sha256: hash, today: day }
  }

  const result = await ingestExcelReport(pool, {
    profile, parsed: read.parsed, daily: read.daily, mode, today: day, apply, allowRevisions, force, userId,
    file: { name: fileName, sha256: hash },
  })
  return { ...result, sha256: hash, today: day, crossCheck: read.check }
}
