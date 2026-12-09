/**
 * Read one workbook sheet into days of tank readings, using a validated profile.
 *
 * Pure: it takes the sheet as an array of rows (row 1 is rows[0], column A is row[0]) and returns plain
 * data. No file, no database, no clock (the caller passes today). That keeps it testable and the same
 * for an upload and for a watched folder.
 *
 * The sheet is addressed by column letters, so before reading any day it checks that the header cells
 * still say what the profile expects. A shifted sheet is rejected whole instead of loading wrong numbers.
 */
import { columnIndex, columnLetters, normalizeLabel } from './profile.js'

export class SheetMismatchError extends Error {
  constructor(problems) {
    super(`The sheet does not match the profile: ${problems.join('; ')}`)
    this.code = 'sheet_mismatch'
    this.problems = problems
  }
}

const pad = (n) => String(n).padStart(2, '0')

/** An Excel serial number (days since 1899-12-30, as stored in the file) as yyyy-mm-dd. */
export function serialToIso(serial) {
  const ms = Math.round((Math.floor(serial) - 25569) * 86400000)
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

/**
 * A date cell as yyyy-mm-dd, or null when the cell is not a date.
 * Accepts a serial number, a Date, or a yyyy-mm-dd / dd/mm/yyyy text. Text such as "adjusment bulan
 * Januari" is not a date.
 */
export function cellToIsoDate(value, minDate = '2000-01-01') {
  let iso = null
  if (typeof value === 'number' && Number.isFinite(value) && value > 36526 && value < 80000) {
    iso = serialToIso(value)
  } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // A Date from a reader is local midnight: use local parts, not UTC, so the day does not slip.
    iso = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
  } else if (typeof value === 'string') {
    const s = value.trim()
    let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s)
    if (m) iso = `${m[1]}-${m[2]}-${m[3]}`
    else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) iso = `${m[3]}-${pad(m[2])}-${pad(m[1])}`
  }
  if (!iso || iso < minDate) return null
  const check = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso ? null : iso
}

const ERROR_TEXT = /^#(REF|DIV\/0|VALUE|N\/A|NAME|NUM|NULL)[!?]?$/i

/** A numeric cell. Returns { value } or { value: null, blank: true } or { value: null, bad: text }. */
function numberCell(raw) {
  if (raw == null || raw === '') return { value: null, blank: true }
  if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw } : { value: null, bad: String(raw) }
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (s === '' || s === '-') return { value: null, blank: true }
    if (ERROR_TEXT.test(s)) return { value: null, bad: s }
    const n = Number(s.replace(/,/g, ''))
    return Number.isFinite(n) ? { value: n } : { value: null, bad: s }
  }
  return { value: null, bad: String(raw) }
}

function cell(rows, row1, col1) {
  const r = rows[row1 - 1]
  return r ? r[col1 - 1] : undefined
}

/** Find, inside a block, the column whose metric header reads `label`. */
function findMetricColumn(rows, profile, startCol, label) {
  const want = normalizeLabel(label)
  for (let c = startCol; c < startCol + profile.blockWidth; c += 1) {
    if (normalizeLabel(cell(rows, profile.headerRows.metric, c)) === want) return c
  }
  return null
}

/** Check the header of every block. Returns { problems, blocks } where blocks carry their resolved columns. */
export function resolveBlocks(rows, profile) {
  const problems = []
  const notes = []
  const blocks = []
  for (const block of profile.blocks) {
    const start = columnIndex(block.startColumn)
    const label = cell(rows, profile.headerRows.tankName, start)
    if (block.ignore) {
      if (/\d/.test(String(label ?? ''))) {
        notes.push(`Ignored block ${block.startColumn} now has a tank name ("${String(label).trim()}"). Add it to the profile if it is ours.`)
      }
      continue
    }
    if (normalizeLabel(label) !== normalizeLabel(block.sourceLabel)) {
      problems.push(`${block.startColumn}${profile.headerRows.tankName} reads "${String(label ?? '').trim()}", expected "${block.sourceLabel}"`)
      continue
    }
    const columns = {}
    for (const [metric, headerLabel] of Object.entries(block.metrics)) {
      const col = findMetricColumn(rows, profile, start, headerLabel)
      if (col == null) problems.push(`block ${block.startColumn} has no "${headerLabel}" header on row ${profile.headerRows.metric}`)
      else columns[metric] = col
    }
    blocks.push({ ...block, columns })
  }
  return { problems, notes, blocks }
}

/**
 * @param {Array<Array<any>>} rows sheet rows
 * @param {object} profile validated profile
 * @param {{ today: string }} options today as yyyy-mm-dd in the site's timezone
 */
export function parseStockSheet(rows, profile, { today }) {
  const { problems, notes, blocks } = resolveBlocks(rows, profile)
  if (problems.length) throw new SheetMismatchError(problems)

  const factor = profile.unit === 'ton' ? 1000 : 1
  const warnings = [...notes.map((message) => ({ kind: 'ignored_block_named', message }))]
  const dateCol = columnIndex(profile.dateColumn)
  const byDate = new Map()
  const stats = { rows: 0, textDateRows: 0, duplicateDates: 0, badCells: 0, droppedAfterCutoff: 0, droppedBeforeLoadFrom: 0 }

  for (let r = profile.firstDataRow; r <= rows.length; r += 1) {
    const raw = cell(rows, r, dateCol)
    if (raw == null || raw === '') continue
    const date = cellToIsoDate(raw, profile.minDate)
    if (!date) {
      if (typeof raw === 'string') stats.textDateRows += 1 // for example "adjusment bulan Januari 2025"
      continue
    }
    stats.rows += 1
    // Days before loadFrom are not loaded, so their cells are not checked either: no warnings about them.
    if (profile.rules.loadFrom && date < profile.rules.loadFrom) {
      stats.droppedBeforeLoadFrom += 1
      continue
    }
    const tanks = []
    for (const block of blocks) {
      const stock = numberCell(cell(rows, r, block.columns.stock))
      if (stock.bad) {
        stats.badCells += 1
        warnings.push({ kind: 'bad_cell', message: `${columnLetters(block.columns.stock)}${r} (${date}) is "${stock.bad}", not a number. Skipped.` })
        continue
      }
      if (stock.blank) continue // not reported that day
      if (stock.value < 0) {
        stats.badCells += 1
        warnings.push({ kind: 'negative_stock', message: `${columnLetters(block.columns.stock)}${r} (${date}) is negative (${stock.value}). Skipped.` })
        continue
      }
      const reading = {
        tankCode: block.tankCode,
        commodityId: block.commodityId ?? profile.commodityId,
        stockKg: round3(stock.value * factor),
        ffa: null,
        moistureImpurities: null,
      }
      for (const metric of ['ffa', 'moistureImpurities']) {
        if (!block.columns[metric]) continue
        const q = numberCell(cell(rows, r, block.columns[metric]))
        if (q.bad) {
          stats.badCells += 1
          warnings.push({ kind: 'bad_cell', message: `${columnLetters(block.columns[metric])}${r} (${date}) is "${q.bad}", not a number. Skipped.` })
        } else if (q.value != null && q.value >= 0 && q.value <= 100) {
          reading[metric] = q.value
        } else if (q.value != null) {
          warnings.push({ kind: 'quality_out_of_range', message: `${columnLetters(block.columns[metric])}${r} (${date}) is ${q.value}%, outside 0 to 100. Skipped.` })
        }
      }
      // An empty tank carries 0 in the quality cells. That is a placeholder, not a result.
      if (profile.rules.qualityOnlyWithStock && reading.stockKg === 0) {
        reading.ffa = null
        reading.moistureImpurities = null
      }
      tanks.push(reading)
    }
    if (tanks.length === 0) continue
    if (byDate.has(date)) {
      stats.duplicateDates += 1
      warnings.push({ kind: 'duplicate_date', message: `${date} appears more than once (row ${r}). The later row is used.` })
    }
    byDate.set(date, { recordedOn: date, row: r, tanks })
  }

  // The calendar runs ahead of the reports, and a formula can show 0 for a day nobody has reported.
  // So nothing after the last day with stock, and nothing after today, is a report.
  let lastWithStock = null
  for (const day of byDate.values()) {
    if (day.tanks.some((t) => t.stockKg > 0) && (!lastWithStock || day.recordedOn > lastWithStock)) lastWithStock = day.recordedOn
  }
  let cutoff = today
  if (profile.rules.stopAfterLastNonZero) cutoff = lastWithStock && lastWithStock < today ? lastWithStock : today
  if (profile.rules.stopAfterLastNonZero && !lastWithStock) cutoff = ''

  const days = []
  for (const day of [...byDate.values()].sort((a, b) => (a.recordedOn < b.recordedOn ? -1 : 1))) {
    if (!cutoff || day.recordedOn > cutoff || day.recordedOn > today) {
      stats.droppedAfterCutoff += 1
      continue
    }
    days.push(day)
  }

  return {
    days,
    lastReportedOn: days.length ? days[days.length - 1].recordedOn : null,
    firstReportedOn: days.length ? days[0].recordedOn : null,
    tanks: blocks.map((b) => ({ tankCode: b.tankCode, sourceLabel: b.sourceLabel, aliases: b.aliases })),
    warnings,
    stats,
  }
}

function round3(n) {
  return Math.round(n * 1000) / 1000
}

/**
 * The one-day summary sheet ("Report harian"): date, then a table with NO TANK, CARGO, CAPACITY, LEVEL,
 * TEMP, QUANTITY (KG), BOTTOM STOCK. Used to cross-check the stock sheet and to read tank capacity.
 * Returns null when the sheet has no such table.
 */
export function parseDailyReport(rows) {
  let header = -1
  for (let i = 0; i < rows.length; i += 1) {
    if ((rows[i] ?? []).some((v) => normalizeLabel(v) === 'NO TANK')) {
      header = i
      break
    }
  }
  if (header < 0) return null
  const cols = {}
  rows[header].forEach((v, i) => {
    const key = normalizeLabel(v)
    if (key === 'NO TANK') cols.label = i
    else if (key === 'CARGO') cols.cargo = i
    else if (key === 'CAPACITY') cols.capacity = i
    else if (key.startsWith('QUANTITY')) cols.quantity = i
    else if (key === 'BOTTOM STOCK') cols.bottom = i
  })
  const dates = []
  for (let i = 0; i < header; i += 1) {
    for (const v of rows[i] ?? []) {
      const iso = cellToIsoDate(v)
      if (iso) dates.push(iso)
    }
  }
  const tanks = []
  for (let i = header + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? []
    const label = String(row[cols.label] ?? '').trim()
    if (!label) continue
    if (/^TOTAL/i.test(label) || /^FFA/i.test(label) || /^REMARKS/i.test(label)) break
    const num = (c) => (c == null ? null : numberCell(row[c]).value)
    tanks.push({
      label,
      cargo: cols.cargo == null ? null : String(row[cols.cargo] ?? '').trim() || null,
      capacityKg: num(cols.capacity),
      quantityKg: num(cols.quantity),
      bottomStockKg: num(cols.bottom),
    })
  }
  return { dates, tanks }
}

/** Compare the daily summary with the latest parsed day. Differences are warnings, not errors. */
export function crossCheck(parsed, daily, profile) {
  const out = { checked: [], warnings: [] }
  if (!daily || !parsed.days.length) return out
  const last = parsed.days[parsed.days.length - 1]
  for (const t of daily.tanks) {
    const label = normalizeLabel(t.label)
    const block = parsed.tanks.find(
      (b) => normalizeLabel(b.tankCode) === label || b.aliases.some((a) => normalizeLabel(a) === label),
    )
    if (!block) {
      out.warnings.push({ kind: 'daily_tank_unmapped', message: `Daily report tank "${t.label}" is not in the profile (no tankCode or alias matches).` })
      continue
    }
    const reading = last.tanks.find((x) => x.tankCode === block.tankCode)
    const stock = reading?.stockKg ?? null
    // A blank on one side and 0 on the other are the same: an empty tank.
    const same = Math.abs((stock ?? 0) - (t.quantityKg ?? 0) * (profile.unit === 'ton' ? 1000 : 1)) < 1
    out.checked.push({ label: t.label, tankCode: block.tankCode, date: last.recordedOn, stockSheetKg: stock, dailyReportKg: t.quantityKg, same })
    if (!same) {
      out.warnings.push({
        kind: 'cross_check_differs',
        message: `${block.tankCode}: stock sheet ${stock ?? 'blank'} kg on ${last.recordedOn}, daily report says ${t.quantityKg ?? 'blank'} kg (dates in daily report: ${daily.dates.join(', ') || 'none'}).`,
      })
    }
  }
  return out
}
