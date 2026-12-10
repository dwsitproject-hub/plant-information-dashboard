/**
 * Dependency-free half of the workbook reader. The spreadsheet library is passed in, so the Backend (its
 * own copy of xlsx) and the PC folder task (the Frontend's copy) read workbooks the same way without
 * either needing the other's node_modules.
 */
import crypto from 'node:crypto'

export const MAX_WORKBOOK_BYTES = 60 * 1024 * 1024

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** An .xlsx is a zip file: it starts with "PK". Refuse anything else before handing it to the parser. */
export function looksLikeXlsx(buffer) {
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
}

/**
 * @param {object} XLSX the SheetJS module
 * @param {Buffer} buffer
 * @param {string[]} sheetNames sheets to read. A missing one is returned as null.
 * @returns {{ sheets: Record<string, Array<Array<any>>|null>, available: string[] }}
 */
export function sheetRowsFrom(XLSX, buffer, sheetNames) {
  if (!looksLikeXlsx(buffer)) {
    const error = new Error('The file is not an .xlsx workbook')
    error.code = 'not_xlsx'
    throw error
  }
  // Only the sheets asked for are parsed: the site workbooks carry 11,000-row pivot sheets we never need.
  // Cached values only (formulas are not evaluated); numbers and dates stay raw.
  const workbook = XLSX.read(buffer, { type: 'buffer', sheets: sheetNames, cellDates: false, cellFormula: false, cellStyles: false })
  const sheets = {}
  for (const name of sheetNames) {
    const sheet = workbook.Sheets[name]
    if (!sheet || !sheet['!ref']) {
      sheets[name] = null
      continue
    }
    sheets[name] = rowsOfSheet(XLSX, sheet)
  }
  return { sheets, available: workbook.SheetNames }
}

/** One parsed sheet as rows. sheet_to_json starts at the first used cell, so pad: row 1 is rows[0], column A is row[0]. */
export function rowsOfSheet(XLSX, sheet) {
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const body = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true })
  const rows = Array.from({ length: range.s.r }, () => [])
  for (const row of body) rows.push(range.s.c > 0 ? [...Array(range.s.c).fill(null), ...row] : row)
  return rows
}

/**
 * A workbook with one sheet per day: read the first rows of every sheet, keep the sheets `pick(name, headRows)`
 * accepts, and parse only those in full. A 7 MB workbook with 150 day sheets stays cheap this way.
 * @returns {{ sheets: Array<{ name: string, rows: Array<Array<any>> }>, available: string[] }} in workbook order
 */
export function daySheetRowsFrom(XLSX, buffer, pick, headRows = 8) {
  if (!looksLikeXlsx(buffer)) {
    const error = new Error('The file is not an .xlsx workbook')
    error.code = 'not_xlsx'
    throw error
  }
  const options = { type: 'buffer', cellDates: false, cellFormula: false, cellStyles: false }
  const head = XLSX.read(buffer, { ...options, sheetRows: headRows })
  const names = head.SheetNames.filter((name) => {
    const sheet = head.Sheets[name]
    return sheet && sheet['!ref'] && pick(name, rowsOfSheet(XLSX, sheet))
  })
  if (!names.length) return { sheets: [], available: head.SheetNames }
  const full = XLSX.read(buffer, { ...options, sheets: names })
  const sheets = names.filter((n) => full.Sheets[n]?.['!ref']).map((name) => ({ name, rows: rowsOfSheet(XLSX, full.Sheets[name]) }))
  return { sheets, available: head.SheetNames }
}

/** The sheets a profile needs, in one list. */
export function sheetsFor(profile) {
  if (profile.layout === 'daySheets') return []
  return [profile.sheet, ...(profile.crossCheck?.enabled ? [profile.crossCheck.sheet] : [])]
}
