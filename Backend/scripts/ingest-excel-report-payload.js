/**
 * Load one Excel report payload from stdin. This is the script apply-staging-inbox.sh runs for files the
 * PC folder task (Frontend/scripts/sync-excel-report.mjs) queued. The PC already parsed the workbook; this
 * validates the payload and loads it through the same code as the upload screen.
 *
 * Outcomes (one JSON line on stdout):
 *   succeeded | nothing_to_load | already_loaded   exit 0
 *   needs_review   past values older than the revision window would change. Nothing is loaded; the run is
 *                  recorded and the source shows it on the Excel report load screen, where a person
 *                  previews the same file and confirms. Exit 0, so the file is not retried forever.
 * A mapping that differs from the one stored for the site, or a bad payload, exits 1 with the reason as the
 * last line, which the inbox script reports back to the PC.
 */
import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(here, '../.env') })
dotenv.config({ path: path.resolve(here, '../../.env.dev') })

if (!process.env.DATABASE_URL) {
  const user = process.env.POSTGRES_USER
  const password = process.env.POSTGRES_PASSWORD
  const database = process.env.POSTGRES_DB || 'pid_db'
  if (user && password) {
    process.env.DATABASE_URL = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:5437/${database}`
  }
}

const { pool } = await import('../src/db.js')
const { loadPayload } = await import('../src/excelReport/payloadLoad.js')

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const raw = Buffer.concat(chunks).toString('utf8').trim()

try {
  if (!raw) throw new Error('Excel report ingest expected a JSON payload on stdin')
  const result = await loadPayload(pool, JSON.parse(raw))
  console.log(JSON.stringify(result))
} catch (error) {
  // The inbox script shows the last line of output as the reason.
  console.error(error?.message ?? String(error))
  process.exitCode = 1
} finally {
  await pool.end()
}
