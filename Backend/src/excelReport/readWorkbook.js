/**
 * Read named sheets of an .xlsx file into row arrays for parse.js, with the Backend's copy of xlsx.
 * The reading itself is in sheetRows.js, which the PC folder task also uses.
 */
import fs from 'node:fs'
import XLSX from 'xlsx'
import { daySheetRowsFrom, MAX_WORKBOOK_BYTES, sheetRowsFrom } from './sheetRows.js'

export { looksLikeXlsx, MAX_WORKBOOK_BYTES, sha256, sheetsFor } from './sheetRows.js'

export function readFileBuffer(filePath) {
  const stat = fs.statSync(filePath)
  if (stat.size > MAX_WORKBOOK_BYTES) throw new Error(`The file is ${stat.size} bytes, over the ${MAX_WORKBOOK_BYTES} byte limit`)
  return fs.readFileSync(filePath)
}

export function readSheets(buffer, sheetNames) {
  return sheetRowsFrom(XLSX, buffer, sheetNames)
}

export function readDaySheets(buffer, pick) {
  return daySheetRowsFrom(XLSX, buffer, pick)
}
