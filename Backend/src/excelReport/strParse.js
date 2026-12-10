/**
 * Read the day sheets of the Tanjung Pura STR (form F/PPC-004) into days of tank readings.
 *
 * Pure, like parse.js: it takes the sheets as row arrays and returns plain data. The workbook has one sheet per
 * day, the date in a fixed cell (D5), and tanks as rows in sections. Each section has its own header rows, so the
 * columns are found from the headers as the rows are read, not from fixed letters. Tanks are matched to the
 * plant's tanks later, by code, so this module does not know the plant.
 * See Docs/Plan/STR-Tanjungpura-Ingest.md.
 */
import { cellToIsoDate, SheetMismatchError } from './parse.js'
import { columnIndex, normalizeLabel } from './profile.js'
import { parseQualityCell } from './strQuality.js'

/**
 * Header text of a quality column (normalised) to the parameter it holds.
 * headline: also write the plain code (bottom, else top) so screens that read one value per test keep working.
 * max: a percentage cannot be above 100.
 */
export const DEFAULT_QUALITY_LABELS = {
  FFA: { code: 'lab.ffa', headline: true, max: 100 },
  LC: { code: 'lab.lc' },
  IMPURITIES: { code: 'lab.impurities', max: 100 },
  IMP: { code: 'lab.impurities', max: 100 },
  'M & I': { code: 'lab.mi', headline: true, max: 100 },
  'M&I % 30 CM': { code: 'lab.mi_30cm', max: 100 },
  'M% 30 CM': { code: 'lab.moisture_30cm', max: 100 },
  'M% BOTTOM': { code: 'lab.moisture_bottom', max: 100 },
  'M% MIDLE': { code: 'lab.moisture_mid', max: 100 },
  'M% TOP': { code: 'lab.moisture_top', max: 100 },
  'MOIST BY OVEN': { code: 'lab.moisture_oven', max: 100 },
  'M&I BY OVEN': { code: 'lab.mi_oven', max: 100 },
  DOBI: { code: 'lab.dobi', headline: true },
  IV: { code: 'lab.iv', headline: true },
  CP: { code: 'lab.cp' },
  MC: { code: 'lab.mc' },
  AV: { code: 'lab.av' },
  'MG/TG': { code: 'lab.mg_tg' },
  TC: { code: 'lab.tc' },
  'FREE GLY/TOTAL GLY': { code: 'lab.glycerin' },
}

const LABEL_LIMIT_COLUMN = 21 // quality labels sit left of column V (the "STR / Flowmeter" side notes)
const HEAD_ROWS = 8

const cellText = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim())
const numeric = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const round3 = (n) => Math.round(n * 1000) / 1000

export function dateCellOf(rows, profile) {
  const m = /^([A-Z]+)(\d+)$/.exec(profile.dateCell)
  return cellToIsoDate(rows[Number(m[2]) - 1]?.[columnIndex(m[1]) - 1], profile.minDate)
}

/** True when the first rows carry the form code. Without a formCode in the profile every sheet passes. */
export function hasFormCode(rows, profile) {
  if (!profile.formCode) return true
  const want = normalizeLabel(profile.formCode)
  return rows.slice(0, HEAD_ROWS).some((row) => (row ?? []).some((v) => typeof v === 'string' && normalizeLabel(v).includes(want)))
}

function labelTable(profile) {
  const table = new Map()
  for (const [label, spec] of Object.entries({ ...DEFAULT_QUALITY_LABELS, ...profile.labels })) table.set(normalizeLabel(label), spec)
  return table
}

/** A section's title row: "Cargo" in the cargo column, with Capacity / Level / Temp / Quantity beside it. */
function readTitle(row, firstCol) {
  const layout = { capacity: null, level: null, temperature: null, quantity: null, progress: null }
  row.forEach((v, i) => {
    if (i + 1 < firstCol || typeof v !== 'string') return
    const key = normalizeLabel(v)
    if (key.startsWith('CAPACITY') && layout.capacity == null) layout.capacity = i + 1
    else if (key === 'LEVEL' && layout.level == null) layout.level = i + 1
    else if (key === 'TEMP' && layout.temperature == null) layout.temperature = i + 1
    else if (key.startsWith('QUANTITY') && layout.quantity == null) layout.quantity = i + 1
    // "Quantity On Progress (Pipe Line)": oil in the tank that is not ready to use yet (receiving, in the pipe line).
    else if (key.startsWith('QUANTITY') && layout.progress == null) layout.progress = i + 1
  })
  return layout
}

function qualityColumns(row, labels) {
  const found = []
  row.forEach((v, i) => {
    if (i + 1 > LABEL_LIMIT_COLUMN || typeof v !== 'string') return
    const spec = labels.get(normalizeLabel(v))
    if (spec) found.push([i + 1, { ...spec, label: v.trim() }])
  })
  return found
}

/**
 * One day sheet to its tank rows.
 * @returns {{ tanks: Array, warnings: Array, duplicateCodes: Set<string> }}
 */
export function parseDaySheet(rows, profile, labels = labelTable(profile)) {
  const codeCol = columnIndex(profile.columns.tankCode)
  const cargoCol = columnIndex(profile.columns.cargo)
  const factor = profile.unit === 'ton' ? 1000 : 1
  const warnings = []
  const duplicateCodes = new Set()
  const candidates = []

  let section = ''
  let layout = null
  let columns = new Map()

  for (let r = 1; r <= rows.length; r += 1) {
    const row = rows[r - 1] ?? []
    const code = cellText(row[codeCol - 1])
    const cargo = cellText(row[cargoCol - 1])

    if (code && !cargo) {
      const key = normalizeLabel(code)
      const title = profile.sections.find((s) => key.startsWith(s))
      if (title) {
        section = title
        continue
      }
    }
    if (normalizeLabel(cargo) === 'CARGO') {
      layout = readTitle(row, codeCol + 1)
      columns = new Map(qualityColumns(row, labels)) // a title row can carry the quality labels itself
      continue
    }
    const found = qualityColumns(row, labels)
    if (found.length >= 2) {
      columns = new Map(found)
      continue
    }

    if (!layout || layout.quantity == null || !code || !cargo) continue
    if (/^TOTAL/i.test(code)) continue
    const ready = numeric(row[layout.quantity - 1])
    const progress = layout.progress != null ? numeric(row[layout.progress - 1]) : null
    if (ready == null && progress == null) continue
    // What the tank holds is the ready quantity plus what is still on progress.
    const quantity = (ready ?? 0) + (progress ?? 0)
    if (quantity < 0) continue

    const tankCode = normalizeLabel(code)

    const quality = []
    if (!(profile.rules.qualityOnlyWithStock && quantity === 0)) {
      for (const [col, spec] of columns) {
        const cell = parseQualityCell(row[col - 1])
        if (cell.kind === 'none') continue
        const at = `row ${r}`
        if (cell.kind === 'bad') {
          warnings.push({ kind: 'bad_cell', message: `${spec.label} of ${code} (${at}) is "${cell.raw}". Skipped.` })
          continue
        }
        const numbers = cell.kind === 'single' ? [cell.value] : cell.kind === 'sample' ? [cell.top, cell.bottom].filter((n) => n != null) : []
        if (spec.max != null && numbers.some((n) => n < 0 || n > spec.max)) {
          warnings.push({ kind: 'quality_out_of_range', message: `${spec.label} of ${code} (${at}) is ${cell.raw ?? cell.value}, outside 0 to ${spec.max}. Skipped.` })
          continue
        }
        quality.push({ code: spec.code, label: spec.label, headline: Boolean(spec.headline), ...cell })
      }
    }
    candidates.push({
      tankCode,
      sourceCode: code,
      cargo,
      section,
      row: r,
      quantityKg: round3(quantity * factor),
      onProgressKg: progress ? round3(progress * factor) : null,
      capacityKg: layout.capacity != null && numeric(row[layout.capacity - 1]) > 0 ? round3(numeric(row[layout.capacity - 1]) * factor) : null,
      level: layout.level != null ? numeric(row[layout.level - 1]) : null,
      temperatureC: layout.temperature != null ? numeric(row[layout.temperature - 1]) : null,
      quality,
    })
  }

  // The same code can be on two rows (5701 is a FAME tank and a methanol tank; 1201 is a sodium tank and an empty
  // glycerin line). A row with a capacity is a real tank, so it wins over one without. Two real tanks: the first one
  // is used and the code is reported.
  const byCode = new Map()
  for (const tank of candidates) {
    const list = byCode.get(tank.tankCode) ?? []
    list.push(tank)
    byCode.set(tank.tankCode, list)
  }
  const tanks = []
  for (const list of byCode.values()) {
    const real = list.filter((t) => t.capacityKg != null)
    if (real.length > 1) duplicateCodes.add(list[0].tankCode)
    tanks.push(real[0] ?? list[0])
  }
  tanks.sort((a, b) => a.row - b.row)
  return { tanks, warnings, duplicateCodes }
}

/**
 * The tests of one reading as rows for certificate_parameters (and for the diff): code to { n, t }.
 * A top and bottom pair writes code.top and code.bottom, plus the plain code for the tests the other screens read.
 */
export function flattenReading(tank) {
  const out = new Map()
  out.set('stock_kg', { n: tank.quantityKg, t: null })
  for (const q of tank.quality) {
    if (q.kind === 'single') out.set(q.code, { n: q.value, t: null })
    else if (q.kind === 'text') out.set(q.code, { n: null, t: q.raw })
    else if (q.kind === 'sample') {
      if (q.top != null) out.set(`${q.code}.top`, { n: q.top, t: null })
      if (q.bottom != null) out.set(`${q.code}.bottom`, { n: q.bottom, t: null })
      if (q.headline) out.set(q.code, { n: q.bottom ?? q.top, t: null })
    }
  }
  return out
}

/**
 * @param {Array<{ name: string, rows: Array<Array<any>> }>} sheets day sheets in workbook order
 * @param {object} profile validated daySheets profile
 * @param {{ today: string }} options
 */
export function parseStrWorkbook(sheets, profile, { today }) {
  const labels = labelTable(profile)
  const warnings = []
  const stats = { sheets: sheets.length, notDaySheet: 0, droppedBeforeLoadFrom: 0, droppedAfterToday: 0, duplicateDates: 0, badCells: 0 }
  const byDate = new Map()

  for (const { name, rows } of sheets) {
    if (!hasFormCode(rows, profile)) {
      stats.notDaySheet += 1
      continue
    }
    const date = dateCellOf(rows, profile)
    if (!date) {
      stats.notDaySheet += 1
      warnings.push({ kind: 'no_date', message: `Sheet "${name.trim()}" has no date in ${profile.dateCell}. Skipped.` })
      continue
    }
    if (profile.rules.loadFrom && date < profile.rules.loadFrom) {
      stats.droppedBeforeLoadFrom += 1
      continue
    }
    if (date > today) {
      stats.droppedAfterToday += 1
      continue
    }
    const parsed = parseDaySheet(rows, profile, labels)
    if (byDate.has(date)) {
      stats.duplicateDates += 1
      warnings.push({ kind: 'duplicate_date', message: `${date} is on two sheets ("${byDate.get(date).sheet.trim()}" and "${name.trim()}"). The later sheet is used.` })
    }
    byDate.set(date, { recordedOn: date, sheet: name.trim(), tanks: parsed.tanks, duplicateCodes: parsed.duplicateCodes, warnings: parsed.warnings })
  }

  const days = [...byDate.values()].sort((a, b) => (a.recordedOn < b.recordedOn ? -1 : 1))
  const duplicates = new Map()
  for (const day of days) {
    for (const w of day.warnings) {
      stats.badCells += 1
      warnings.push({ ...w, message: `${day.recordedOn}: ${w.message}` })
    }
    for (const code of day.duplicateCodes) duplicates.set(code, (duplicates.get(code) ?? 0) + 1)
  }
  for (const [code, count] of duplicates) {
    warnings.push({ kind: 'duplicate_code', message: `Tank code ${code} is in two sections of the sheet (${count} day${count === 1 ? '' : 's'}). The first one is used.` })
  }

  // Gaps in the dates are reported, not filled.
  for (let i = 1; i < days.length; i += 1) {
    const gap = Math.round((Date.parse(`${days[i].recordedOn}T00:00:00Z`) - Date.parse(`${days[i - 1].recordedOn}T00:00:00Z`)) / 86400000)
    if (gap > 1) warnings.push({ kind: 'date_gap', message: `No sheet between ${days[i - 1].recordedOn} and ${days[i].recordedOn} (${gap - 1} day${gap === 2 ? '' : 's'}).` })
  }

  const clean = days.map(({ recordedOn, sheet, tanks }) => ({ recordedOn, sheet, tanks }))
  if (!clean.length && stats.sheets > 0 && stats.notDaySheet === stats.sheets) {
    throw new SheetMismatchError([`No sheet looks like ${profile.formCode ?? 'a day sheet'} with a date in ${profile.dateCell}`])
  }
  return {
    layout: 'daySheets',
    days: clean,
    firstReportedOn: clean.length ? clean[0].recordedOn : null,
    lastReportedOn: clean.length ? clean[clean.length - 1].recordedOn : null,
    warnings,
    stats,
  }
}
