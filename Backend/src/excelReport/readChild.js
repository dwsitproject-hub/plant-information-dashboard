/**
 * Child process that reads and parses one uploaded workbook. Started only by isolated.js.
 *
 * stdin:  one JSON object { file, profile, today }  (the workbook itself is a temp file at `file`)
 * stdout: one JSON object { ok: true, parsed, daily, check } or { ok: false, code, message, problems? }
 *
 * It runs with an empty environment (no database URL, no JWT secret) and a capped heap, so a workbook that
 * trips a parser bug can neither read the API's secrets nor take the API down with it.
 */
import fs from 'node:fs'
import { crossCheck, parseDailyReport, parseStockSheet, SheetMismatchError } from './parse.js'
import { validateProfile } from './profile.js'
import { readDaySheets, readSheets, sheetsFor } from './readWorkbook.js'
import { dateCellOf, hasFormCode, parseStrWorkbook } from './strParse.js'

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)

function reply(object) {
  process.stdout.write(JSON.stringify(object))
}

try {
  const { file, profile: rawProfile, today } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const profile = validateProfile(rawProfile)
  const buffer = fs.readFileSync(file)
  if (profile.layout === 'daySheets') {
    let picked
    try {
      // Only day sheets from the load-from date on are read in full.
      picked = readDaySheets(buffer, (name, head) => {
        if (!hasFormCode(head, profile)) return false
        const date = dateCellOf(head, profile)
        return Boolean(date) && (!profile.rules.loadFrom || date >= profile.rules.loadFrom) && date <= today
      })
    } catch (error) {
      reply({ ok: false, code: error.code === 'not_xlsx' ? 'not_xlsx' : 'unreadable', message: error.code === 'not_xlsx' ? 'The file is not an .xlsx workbook.' : `The workbook could not be read: ${error.message}` })
      process.exit(0)
    }
    if (!picked.sheets.length) {
      const from = profile.rules.loadFrom ? ` from ${profile.rules.loadFrom}` : ''
      reply({ ok: false, code: 'sheet_mismatch', message: `The workbook has no day sheet${from} (${profile.formCode ?? 'form'} with a date in ${profile.dateCell}).`, problems: [`${picked.available.length} sheet(s) in the file, none is a day sheet${from}`] })
      process.exit(0)
    }
    const parsed = parseStrWorkbook(picked.sheets, profile, { today })
    reply({ ok: true, parsed, daily: null, check: [] })
    process.exit(0)
  }
  let sheets
  try {
    ;({ sheets } = readSheets(buffer, sheetsFor(profile)))
  } catch (error) {
    reply({ ok: false, code: error.code === 'not_xlsx' ? 'not_xlsx' : 'unreadable', message: error.code === 'not_xlsx' ? 'The file is not an .xlsx workbook.' : `The workbook could not be read: ${error.message}` })
    process.exit(0)
  }
  const rows = sheets[profile.sheet]
  if (!rows) {
    reply({ ok: false, code: 'sheet_missing', message: `The workbook has no sheet named "${profile.sheet}".` })
    process.exit(0)
  }
  let parsed
  try {
    parsed = parseStockSheet(rows, profile, { today })
  } catch (error) {
    if (error instanceof SheetMismatchError) {
      reply({ ok: false, code: 'sheet_mismatch', message: error.message, problems: error.problems })
      process.exit(0)
    }
    throw error
  }
  const daily = profile.crossCheck.enabled ? parseDailyReport(sheets[profile.crossCheck.sheet] ?? []) : null
  const check = crossCheck(parsed, daily, profile)
  parsed.warnings.push(...check.warnings)
  reply({ ok: true, parsed, daily, check: check.checked })
} catch (error) {
  reply({ ok: false, code: 'parse_error', message: `The workbook could not be parsed: ${error?.message ?? String(error)}` })
}
