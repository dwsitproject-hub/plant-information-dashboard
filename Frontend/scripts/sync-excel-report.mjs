// Folder door for Excel report sites (Palembang, Jambi). For each configured site: find the newest workbook
// in its folder, wait if it is open or just saved, parse it with the site's profile, and queue one payload
// for staging. The PC does not need a database. The payload is loaded by Backend/scripts/ingest-excel-report-payload.js.
//
//   node scripts/sync-excel-report.mjs [--dry-run] [--force] [--source=<siteId>]
//
//   --dry-run   read and report, queue nothing, remember nothing
//   --force     send even if this exact file was already sent
//   --source    only this site
//
// Config: Frontend/excel-report-sources.json (see excel-report-sources.example.json). Not committed: the folders are
// specific to this PC.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import XLSX from 'xlsx'
import { buildPayload, pickWorkbook } from '../../Backend/src/excelReport/folder.js'
import { crossCheck, parseDailyReport, parseStockSheet, SheetMismatchError } from '../../Backend/src/excelReport/parse.js'
import { validateProfile } from '../../Backend/src/excelReport/profile.js'
import { MAX_WORKBOOK_BYTES, sha256, sheetRowsFrom, sheetsFor } from '../../Backend/src/excelReport/sheetRows.js'
import { localDate } from '../../Backend/src/tankgauging/rounds.js'
import { queueStaging } from './staging-outbox.mjs'
import { writeSummary } from './sync-all.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
export const configFile = path.resolve(here, '../excel-report-sources.json')
export const reportDir = path.resolve(repoRoot, 'Docs/exports/excel-report-sync')
const stateFile = path.join(reportDir, 'state.json')

export const STAGING_SCRIPT = 'ingest-excel-report-payload.js'

function plantStamp(date = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type) => p.find((x) => x.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} WIB`
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function loadConfig(file = configFile) {
  if (!fs.existsSync(file)) {
    throw new Error(`No ${path.basename(file)}. Copy excel-report-sources.example.json to it and set the folders.`)
  }
  const config = readJson(file, null)
  if (!config || !Array.isArray(config.sources) || config.sources.length === 0) throw new Error(`${file} must list at least one source`)
  return config
}

/**
 * One site. Returns a job result for the report: { name, status, exitCode, durationMs, note?, error? }.
 * `deps` lets a test replace the clock, the queue and the file reads.
 */
export function processSource(source, ctx, deps = {}) {
  const started = Date.now()
  const { state, options, settleMinutes } = ctx
  const now = deps.now ?? (() => Date.now())
  const queue = deps.queue ?? queueStaging
  let name = path.basename(String(source.profile ?? 'source'), '.json')
  const done = (status, extra = {}) => ({ name: `excel-${name}`, status, exitCode: status === 'OK' ? 0 : 1, durationMs: Date.now() - started, ...extra })
  const profilePath = path.resolve(repoRoot, source.profile ?? '')
  try {
    const raw = readJson(profilePath, null)
    if (!raw) return done('FAILED', { error: `Profile file not found or not JSON: ${source.profile}` })
    if (source.plantId) raw.plantId = source.plantId
    const profile = validateProfile(raw)
    name = profile.siteId
    if (!profile.plantId) return done('FAILED', { error: 'No plantId. Set it in the profile file or in excel-report-sources.json.' })
    if (options.source && options.source !== profile.siteId) return done('OK', { note: 'skipped (not the chosen source)' })

    if (!fs.existsSync(source.folder)) return done('FAILED', { error: `Folder not reachable: ${source.folder}` })
    const entries = fs.readdirSync(source.folder, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const stat = fs.statSync(path.join(source.folder, e.name))
        return { name: e.name, mtimeMs: stat.mtimeMs, size: stat.size }
      })
    const pick = pickWorkbook(entries, { filePattern: profile.filePattern, nowMs: now(), settleMinutes })
    if (!pick.chosen) return done('OK', { note: pick.reason })
    const chosen = pick.chosen
    if (chosen.size > MAX_WORKBOOK_BYTES) return done('FAILED', { error: `"${chosen.name}" is ${chosen.size} bytes, over the ${MAX_WORKBOOK_BYTES} byte limit` })

    // Read a copy, so the PIC can reopen the workbook while this runs.
    const temp = path.join(os.tmpdir(), `pid-excel-${process.pid}-${Date.now()}.xlsx`)
    let buffer
    try {
      fs.copyFileSync(path.join(source.folder, chosen.name), temp)
      buffer = fs.readFileSync(temp)
    } finally {
      fs.rmSync(temp, { force: true })
    }
    const hash = sha256(buffer)
    const sent = state[profile.siteId]
    if (!options.force && sent?.sha256 === hash) return done('OK', { note: `"${chosen.name}" unchanged since the last send` })

    const { sheets, available } = sheetRowsFrom(XLSX, buffer, sheetsFor(profile))
    const rows = sheets[profile.sheet]
    if (!rows) return done('FAILED', { error: `"${chosen.name}" has no sheet "${profile.sheet}". Sheets: ${available.join(', ')}` })

    const today = localDate(new Date(now()), profile.timezone)
    let parsed
    try {
      parsed = parseStockSheet(rows, profile, { today })
    } catch (error) {
      if (error instanceof SheetMismatchError) return done('FAILED', { error: `"${chosen.name}" was not sent. ${error.message}` })
      throw error
    }
    const daily = profile.crossCheck.enabled ? parseDailyReport(sheets[profile.crossCheck.sheet] ?? []) : null
    const check = crossCheck(parsed, daily, profile)
    parsed.warnings.push(...check.warnings)
    const summary = `${parsed.days.length} day(s), ${parsed.firstReportedOn ?? '-'} to ${parsed.lastReportedOn ?? '-'}, ${parsed.warnings.length} warning(s)`
    const differs = check.checked.filter((c) => !c.same).length

    if (parsed.days.length === 0) return done('OK', { note: `"${chosen.name}" has no reported days in the range this source loads.` })
    if (options.dryRun) return done('OK', { note: `dry run: would send "${chosen.name}" (${summary})` })

    const payload = buildPayload({
      profile, parsed, daily, crossCheckRows: check.checked, createdAt: new Date(now()).toISOString(),
      file: { name: chosen.name, sha256: hash, size: chosen.size, modifiedAt: new Date(chosen.mtimeMs).toISOString() },
    })
    const file = queue(STAGING_SCRIPT, payload)
    state[profile.siteId] = { sha256: hash, file: chosen.name, queuedAt: new Date(now()).toISOString(), lastReportedOn: parsed.lastReportedOn }
    return done('OK', {
      note: `queued "${chosen.name}" (${summary})${differs ? `; ${differs} tank(s) differ from the daily report` : ''}`,
      queuedFile: file,
    })
  } catch (error) {
    return done('FAILED', { error: error instanceof Error ? error.message : String(error) })
  }
}

export function parseArgs(argv) {
  const options = { dryRun: false, force: false, source: null }
  for (const arg of argv.slice(2)) {
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--force') options.force = true
    else if (arg.startsWith('--source=')) options.source = arg.slice('--source='.length)
  }
  return options
}

export function runExcelSync(argv = process.argv, deps = {}) {
  const started = Date.now()
  const options = parseArgs(argv)
  const config = loadConfig(deps.configFile)
  const state = readJson(stateFile, {})
  const ctx = { state, options, settleMinutes: Number(config.settleMinutes ?? 5) }
  const jobs = config.sources.map((source) => processSource(source, ctx, deps))
  const report = {
    ranAt: plantStamp(),
    status: jobs.some((job) => job.status !== 'OK') ? 'FAILED' : 'OK',
    durationMs: Date.now() - started,
    jobs,
  }
  if (!options.dryRun) {
    fs.mkdirSync(reportDir, { recursive: true })
    // State is written only after the payloads are queued. A send that fails later stays in the outbox.
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))
    writeSummary(report, reportDir)
  }
  for (const job of jobs) console.log(`${job.name.padEnd(22)} ${job.status.padEnd(6)} ${job.error ?? job.note ?? ''}`)
  console.log(`Status: ${report.status}${options.dryRun ? ' (dry run: nothing queued)' : ''}`)
  return report
}

function isDirectRun() {
  const entry = process.argv[1]
  return Boolean(entry) && path.resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
}

if (isDirectRun()) {
  try {
    const report = runExcelSync(process.argv)
    if (report.status !== 'OK') process.exitCode = 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
