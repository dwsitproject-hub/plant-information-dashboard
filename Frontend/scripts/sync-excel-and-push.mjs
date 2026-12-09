// Scheduled entry for the Excel report folder task: read the share, queue payloads, send everything in the
// outbox to staging (and production when configured), then mail the result. Same shape as sync-and-push-bridge.mjs.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { notifyRun } from './notify-run.mjs'
import { pushStaging } from './push-staging.mjs'
import { runExcelSync } from './sync-excel-report.mjs'

function isDirectRun() {
  const entry = process.argv[1]
  return Boolean(entry) && path.resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
}

if (isDirectRun()) {
  let report
  try {
    report = runExcelSync(process.argv)
  } catch (error) {
    report = { ranAt: new Date().toISOString(), status: 'FAILED', durationMs: 0, jobs: [{ name: 'excel-config', status: 'FAILED', exitCode: 1, durationMs: 0, error: error instanceof Error ? error.message : String(error) }] }
  }
  const push = pushStaging()
  const mail = await notifyRun(report, push, { title: 'Plant Excel report sync', reports: ['Docs/exports/excel-report-sync/sync-report.txt', 'Docs/exports/staging-outbox/push-report.txt'] })
  if (report.status !== 'OK' || push.status !== 'OK' || mail.status === 'FAILED') process.exitCode = 1
}
