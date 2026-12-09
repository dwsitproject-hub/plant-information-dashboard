/**
 * Read named sheets of an .xlsx file into row arrays for parse.js.
 *
 * Only the sheets asked for are parsed. The site workbooks carry other sheets with 11,000 rows of
 * pivot data that this feature never needs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import XLSX from 'xlsx'

export const MAX_WORKBOOK_BYTES = 60 * 1024 * 1024

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** An .xlsx is a zip file: it starts with "PK". Refuse anything else before handing it to the parser. */
export function looksLikeXlsx(buffer) {
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
}

export function readFileBuffer(filePath) {
  const stat = fs.statSync(filePath)
  if (stat.size > MAX_WORKBOOK_BYTES) throw new Error(`The file is ${stat.size} bytes, over the ${MAX_WORKBOOK_BYTES} byte limit`)
  return fs.readFileSync(filePath)
}

/**
 * @param {Buffer} buffer
 * @param {string[]} sheetNames sheets to read. A missing one is returned as null.
 * @returns {{ sheets: Record<string, Array<Array<any>>|null>, available: string[] }}
 */
export function readSheets(buffer, sheetNames) {
  if (!looksLikeXlsx(buffer)) {
    const error = new Error('The file is not an .xlsx workbook')
    error.code = 'not_xlsx'
    throw error
  }
  // cached values only (formulas are not evaluated), numbers and dates kept raw
  const workbook = XLSX.read(buffer, { type: 'buffer', sheets: sheetNames, cellDates: false, cellFormula: false, cellStyles: false })
  const available = workbook.SheetNames
  const sheets = {}
  for (const name of sheetNames) {
    const sheet = workbook.Sheets[name]
    if (!sheet || !sheet['!ref']) {
      sheets[name] = null
      continue
    }
    const range = XLSX.utils.decode_range(sheet['!ref'])
    const body = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true })
    // sheet_to_json starts at the first used cell. Pad so row 1 is rows[0] and column A is row[0].
    const rows = Array.from({ length: range.s.r }, () => [])
    for (const row of body) rows.push(range.s.c > 0 ? [...Array(range.s.c).fill(null), ...row] : row)
    sheets[name] = rows
  }
  return { sheets, available }
}

/** The sheets a profile needs, in one list. */
export function sheetsFor(profile) {
  return [profile.sheet, ...(profile.crossCheck?.enabled ? [profile.crossCheck.sheet] : [])]
}
