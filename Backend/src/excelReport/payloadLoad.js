/**
 * Load a payload queued by the PC folder task. Separate from the script so it can be tested with a pool.
 */
import { localDate } from '../tankgauging/rounds.js'
import { mappingFingerprint, validatePayload } from './folder.js'
import { ingestExcelReport } from './ingest.js'

async function recordReview(pool, sourceId, file, hash, message, detail) {
  await pool.query(
    `INSERT INTO report_ingest_runs (source_id, file_name, file_sha256, mode, status, range_from, range_to, detail, finished_at)
     VALUES ($1, $2, $3, 'folder', 'rejected', $4, $5, $6::jsonb, NOW())`,
    [sourceId, file.name ?? null, hash, detail.range?.from ?? null, detail.range?.to ?? null, JSON.stringify({ ...detail, message })],
  )
  await pool.query('UPDATE report_sources SET last_run_at = NOW(), last_run_ok = FALSE, last_error = $2 WHERE id = $1', [sourceId, message.slice(0, 500)])
}

/** @returns {Promise<object>} the ingest report, with status 'needs_review' instead of 'needs_confirmation' */
export async function loadPayload(pool, payload, { today } = {}) {
  const { profile, parsed, daily, file } = validatePayload(payload)

  // The mapping stored for the site (edited on the screen) must be the one the PC parsed with.
  const stored = await pool.query('SELECT id, profile FROM report_sources WHERE site_id = $1 AND name = $2', [profile.siteId, profile.name])
  if (stored.rows[0]) {
    const have = mappingFingerprint({ ...stored.rows[0].profile, siteId: profile.siteId, name: profile.name, plantId: profile.plantId })
    if (have !== payload.mappingFingerprint) {
      throw new Error(
        `The mapping stored for "${profile.name}" differs from the profile file on the PC. ` +
          'Make them the same (edit the profile file, or the mapping on the Excel report load screen), then run the task again.',
      )
    }
  }

  const day = today ?? localDate(new Date(), profile.timezone)
  const result = await ingestExcelReport(pool, {
    profile,
    parsed: { ...parsed, warnings: parsed.warnings ?? [] },
    daily,
    file: { name: file.name ?? null, sha256: file.sha256 ?? null },
    mode: 'folder',
    today: day,
    apply: true,
    allowRevisions: false,
    force: false,
  })

  if (result.status === 'needs_confirmation') {
    const source = await pool.query('SELECT id FROM report_sources WHERE site_id = $1 AND name = $2', [profile.siteId, profile.name])
    const n = result.plan?.outsideWindow ?? result.plan?.counts?.changed ?? 0
    const message = `Needs review: ${n} past value(s) older than ${profile.rules.revisionWindowDays} days would change. Open Excel report load, choose the same workbook, check the changes and confirm.`
    if (source.rows[0]) await recordReview(pool, source.rows[0].id, file, file.sha256 ?? null, message, { range: result.range, plan: result.plan })
    return { status: 'needs_review', message, range: result.range, changed: result.plan?.counts?.changed ?? null }
  }
  return {
    status: result.status,
    runId: result.runId ?? null,
    range: result.range ?? null,
    readings: result.readings ?? null,
    plan: result.plan?.counts ?? null,
    message: result.message ?? null,
  }
}
