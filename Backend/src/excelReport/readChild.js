/**
 * Child process that reads and parses one uploaded workbook. Started only by isolated.js.
 *

 * stdin:  one JSON object { file, profile, today, resultFile? }  (the workbook itself is a temp file at `file`)
 * result: one JSON object, written to `resultFile` (stdout when none is given) { ok: true, parsed, daily, check } or { ok: false, code, message, problems? }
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

let pending = Promise.resolve()
let resultFile = null

// The answer can be a megabyte or more. A pipe to the parent can drop the tail of a large write when the process
// exits straight after it (seen on a busy staging host as "the reader stopped, exit 0"). So the answer goes to a
// file the parent names, and only a short marker goes to stdout. Without a file (tests) it goes to stdout, flushed.
function reply(object) {
  const text = JSON.stringify(object)
  if (resultFile) {
    fs.writeFileSync(resultFile, text, { mode: 0o600 })
    pending = new Promise((resolve) => process.stdout.write('done\n', resolve))
  } else {
    pending = new Promise((resolve) => process.stdout.write(text, resolve))
  }
}

async function done() {
  await pending
  process.exit(0)
}

try {
  const { file, profile: rawProfile, today, resultFile: out } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  resultFile = out ?? null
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
      await done()
    }
    if (!picked.sheets.length) {
      const from = profile.rules.loadFrom ? ` from ${profile.rules.loadFrom}` : ''
      reply({ ok: false, code: 'sheet_mismatch', message: `The workbook has no day sheet${from} (${profile.formCode ?? 'form'} with a date in ${profile.dateCell}).`, problems: [`${picked.available.length} sheet(s) in the file, none is a day sheet${from}`] })
      await done()
    }
    const parsed = parseStrWorkbook(picked.sheets, profile, { today })
    reply({ ok: true, parsed, daily: null, check: [] })
    await done()
  }
  let sheets
  try {
    ;({ sheets } = readSheets(buffer, sheetsFor(profile)))
  } catch (error) {
    reply({ ok: false, code: error.code === 'not_xlsx' ? 'not_xlsx' : 'unreadable', message: error.code === 'not_xlsx' ? 'The file is not an .xlsx workbook.' : `The workbook could not be read: ${error.message}` })
    await done()
  }
  const rows = sheets[profile.sheet]
  if (!rows) {
    reply({ ok: false, code: 'sheet_missing', message: `The workbook has no sheet named "${profile.sheet}".` })
    await done()
  }
  let parsed
  try {
    parsed = parseStockSheet(rows, profile, { today })
  } catch (error) {
    if (error instanceof SheetMismatchError) {
      reply({ ok: false, code: 'sheet_mismatch', message: error.message, problems: error.problems })
      await done()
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
