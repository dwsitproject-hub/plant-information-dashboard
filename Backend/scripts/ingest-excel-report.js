/**
 * Load a site workbook (stock per tank, per day) with a mapping profile.
 *
 *   node scripts/ingest-excel-report.js --profile=scripts/excel-profiles/palembang.json --file=<book.xlsx>
 *       Parse only. No database. Prints what would be read and any warning.
 *   ... --dry-run   Also compare with the database (new / unchanged / changed days), then roll back.
 *   ... --apply     Save. Add --allow-revisions to accept changes to days older than the revision window,
 *                   and --force to load a file that was loaded before.
 *
 * Other options: --plant-id=<id> and --from=yyyy-mm-dd (override the profile; rules.loadFrom is the earliest day loaded), --today=yyyy-mm-dd, --json (machine output),
 * --sample=<n> (days printed per tank, default 3). Reads DATABASE_URL from Backend/.env or the repo's .env.dev.
 * The profile format is described in src/excelReport/profile.js and Docs/Plan/Excel-Report-Ingest.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const here = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(here, '../.env') })
dotenv.config({ path: path.resolve(here, '../../.env.dev') })

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a)
    return m ? [m[1], m[2] ?? true] : [a, true]
  }),
)

const { validateProfile } = await import('../src/excelReport/profile.js')
const { parseStockSheet, parseDailyReport, crossCheck, SheetMismatchError } = await import('../src/excelReport/parse.js')
const { readFileBuffer, readSheets, sheetsFor, sha256 } = await import('../src/excelReport/readWorkbook.js')
const { localDate } = await import('../src/tankgauging/rounds.js')

if (!args.profile || !args.file) {
  console.error('Usage: node scripts/ingest-excel-report.js --profile=<profile.json> --file=<workbook.xlsx> [--dry-run | --apply]')
  process.exit(2)
}

const raw = JSON.parse(fs.readFileSync(args.profile, 'utf8'))
if (args['plant-id']) raw.plantId = args['plant-id']
if (args.from) raw.rules = { ...(raw.rules ?? {}), loadFrom: args.from }
const profile = validateProfile(raw)
const today = args.today || localDate(new Date(), profile.timezone)

const buffer = readFileBuffer(args.file)
const { sheets, available } = readSheets(buffer, sheetsFor(profile))
const rows = sheets[profile.sheet]
if (!rows) {
  console.error(`Sheet "${profile.sheet}" is not in the file. Sheets: ${available.join(', ')}`)
  process.exit(1)
}

let parsed
try {
  parsed = parseStockSheet(rows, profile, { today })
} catch (error) {
  if (error instanceof SheetMismatchError) {
    console.error(`REJECTED. ${error.message}`)
    process.exit(1)
  }
  throw error
}
const daily = profile.crossCheck.enabled ? parseDailyReport(sheets[profile.crossCheck.sheet] ?? []) : null
const check = crossCheck(parsed, daily, profile)
parsed.warnings.push(...check.warnings)

const mode = args.apply ? 'apply' : args['dry-run'] ? 'dry-run' : 'parse-only'
const out = {
  mode,
  file: path.basename(args.file),
  sha256: sha256(buffer),
  today,
  range: { from: parsed.firstReportedOn, to: parsed.lastReportedOn },
  days: parsed.days.length,
  stats: parsed.stats,
  crossCheck: check.checked,
  warnings: parsed.warnings.length,
}

if (mode === 'parse-only') {
  if (args.json) {
    console.log(JSON.stringify({ ...out, sample: parsed.days.slice(-Number(args.sample || 3)) }, null, 2))
  } else {
    console.log(`File ${out.file}\nToday ${today}. Read ${out.days} day(s), ${out.range.from} to ${out.range.to}.`)
    console.log('Stats', JSON.stringify(parsed.stats))
    for (const c of check.checked) console.log(`Cross-check ${c.tankCode} (${c.label}) ${c.date}: sheet ${c.stockSheetKg} kg, daily report ${c.dailyReportKg} kg ${c.same ? 'OK' : 'DIFFERS'}`)
    for (const tank of parsed.tanks) {
      const readings = parsed.days.flatMap((d) => d.tanks.filter((t) => t.tankCode === tank.tankCode))
      console.log(`Tank ${tank.tankCode}: ${readings.length} day(s) with a value, ${readings.filter((t) => t.stockKg > 0).length} with stock above 0, ${readings.filter((t) => t.ffa != null).length} with FFA`)
    }
    for (const day of parsed.days.slice(-Number(args.sample || 3))) {
      console.log(day.recordedOn, day.tanks.map((t) => `${t.tankCode}=${t.stockKg}kg ffa=${t.ffa ?? '-'} mi=${t.moistureImpurities ?? '-'}`).join(' | '))
    }
    for (const w of parsed.warnings.slice(0, 15)) console.log(`WARN ${w.kind}: ${w.message}`)
    if (parsed.warnings.length > 15) console.log(`... ${parsed.warnings.length - 15} more warnings`)
    console.log('No database used. Add --dry-run to compare with the database, --apply to save.')
  }
  process.exit(0)
}

if (!process.env.DATABASE_URL) {
  const u = process.env.POSTGRES_USER
  const p = process.env.POSTGRES_PASSWORD
  if (u && p) process.env.DATABASE_URL = `postgresql://${encodeURIComponent(u)}:${encodeURIComponent(p)}@127.0.0.1:5437/${process.env.POSTGRES_DB || 'pid_db'}`
}
const { pool } = await import('../src/db.js')
const { ingestExcelReport } = await import('../src/excelReport/ingest.js')
try {
  const result = await ingestExcelReport(pool, {
    profile,
    parsed,
    daily,
    file: { name: path.basename(args.file), sha256: out.sha256 },
    mode: 'cli',
    today,
    apply: mode === 'apply',
    allowRevisions: Boolean(args['allow-revisions']),
    force: Boolean(args.force),
  })
  console.log(JSON.stringify({ ...out, result }, null, 2))
  if (result.status === 'needs_confirmation') process.exitCode = 3
} finally {
  await pool.end()
}
