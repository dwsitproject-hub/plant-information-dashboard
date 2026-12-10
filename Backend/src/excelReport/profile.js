/**
 * Mapping profile for a site that reports stock in a workbook.
 *
 * A profile says which sheet to read, where the date is, and where each tank's block of columns starts.
 * It is data, so another site with the same kind of workbook needs a new profile and no new code.
 * See Docs/Plan/Excel-Report-Ingest.md.
 */

export const METRICS = ['stock', 'ffa', 'moistureImpurities']

export const DEFAULT_RULES = {
  skipTextDateRows: true,
  stopAfterLastNonZero: true,
  qualityOnlyWithStock: true,
  revisionWindowDays: 7,
  // Earliest day to load (yyyy-mm-dd). Earlier days in the workbook are read past and not loaded. Null = all.
  loadFrom: null,
}

/** Column letters to a 1-based index: A = 1, Z = 26, AA = 27, LU = 333. Null for anything else. */
export function columnIndex(letters) {
  const text = String(letters ?? '').trim().toUpperCase()
  if (!/^[A-Z]{1,3}$/.test(text)) return null
  let n = 0
  for (const ch of text) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

export function columnLetters(index) {
  let n = index
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** Upper case, one space between words, so "STORAGE TANK  8 " and "storage tank 8" compare equal. */
export function normalizeLabel(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
}

const MIN_DATE = '2000-01-01'

/**
 * Check a profile and return it with defaults filled in. Throws one Error listing every problem,
 * so a person fixing it does not need one round trip per mistake.
 */
export function validateProfile(input) {
  if (input && typeof input === 'object' && input.layout === 'daySheets') return validateDaySheetProfile(input)
  const errors = []
  const p = input && typeof input === 'object' ? input : {}
  const need = (cond, message) => {
    if (!cond) errors.push(message)
  }
  const text = (v) => (typeof v === 'string' ? v.trim() : '')

  need(text(p.siteId), 'siteId is required')
  need(text(p.sheet), 'sheet is required')
  need(columnIndex(p.dateColumn) != null, 'dateColumn must be column letters such as B')
  need(Number.isInteger(p.firstDataRow) && p.firstDataRow >= 1, 'firstDataRow must be a row number')
  const headerRows = p.headerRows ?? {}
  need(Number.isInteger(headerRows.tankName) && headerRows.tankName >= 1, 'headerRows.tankName must be a row number')
  need(Number.isInteger(headerRows.metric) && headerRows.metric >= 1, 'headerRows.metric must be a row number')
  if (Number.isInteger(headerRows.metric) && Number.isInteger(p.firstDataRow)) {
    need(headerRows.metric < p.firstDataRow && headerRows.tankName < p.firstDataRow, 'header rows must be above firstDataRow')
  }
  const unit = p.unit ?? 'kg'
  need(['kg', 'ton'].includes(unit), 'unit must be kg or ton')
  const blockWidth = p.blockWidth ?? 3
  need(Number.isInteger(blockWidth) && blockWidth >= 1 && blockWidth <= 12, 'blockWidth must be between 1 and 12')

  const blocks = Array.isArray(p.blocks) ? p.blocks : []
  need(blocks.length > 0, 'blocks must list at least one tank block')
  const seenStart = new Set()
  const seenCode = new Set()
  let usable = 0
  const normalizedBlocks = blocks.map((block, i) => {
    const where = `blocks[${i}]`
    const start = columnIndex(block?.startColumn)
    need(start != null, `${where}.startColumn must be column letters`)
    if (start != null) {
      need(!seenStart.has(start), `${where}.startColumn ${block.startColumn} is used twice`)
      seenStart.add(start)
    }
    if (block?.ignore) return { startColumn: String(block.startColumn).toUpperCase(), ignore: true }
    need(text(block?.sourceLabel), `${where}.sourceLabel is required (the tank name in the header, used to detect a shifted sheet)`)
    need(text(block?.tankCode), `${where}.tankCode is required`)
    if (text(block?.tankCode)) {
      const key = text(block.tankCode).toUpperCase()
      need(!seenCode.has(key), `${where}.tankCode ${block.tankCode} is used twice`)
      seenCode.add(key)
    }
    const metrics = { stock: 'STOCK', ...(block?.metrics ?? {}) }
    for (const key of Object.keys(metrics)) need(METRICS.includes(key), `${where}.metrics.${key} is not one of ${METRICS.join(', ')}`)
    usable += 1
    return {
      startColumn: String(block.startColumn).toUpperCase(),
      sourceLabel: text(block.sourceLabel),
      tankCode: text(block.tankCode),
      aliases: (block.aliases ?? []).map(String),
      commodityId: text(block.commodityId) || null,
      metrics,
    }
  })
  need(usable > 0, 'at least one block must not be ignored')
  // Blocks must not overlap: the next start has to be at least blockWidth columns on.
  const starts = [...seenStart].sort((a, b) => a - b)
  for (let i = 1; i < starts.length; i += 1) {
    need(starts[i] - starts[i - 1] >= blockWidth, `blocks starting at ${columnLetters(starts[i - 1])} and ${columnLetters(starts[i])} overlap (blockWidth ${blockWidth})`)
  }

  const loadFrom = p.rules?.loadFrom ?? null
  need(loadFrom == null || /^\d{4}-\d{2}-\d{2}$/.test(String(loadFrom)), 'rules.loadFrom must be a date as yyyy-mm-dd')

  const commodityId = text(p.commodityId) || null
  if (usable > 0 && !commodityId) {
    normalizedBlocks.forEach((b, i) => need(b.ignore || b.commodityId, `blocks[${i}] needs a commodityId, or set one on the profile`))
  }

  if (errors.length) {
    const error = new Error(`Invalid profile: ${errors.join('; ')}`)
    error.code = 'invalid_profile'
    error.errors = errors
    throw error
  }

  return {
    siteId: text(p.siteId),
    plantId: text(p.plantId) || null,
    name: text(p.name) || text(p.siteId),
    commodityId,
    timezone: text(p.timezone) || 'Asia/Jakarta',
    filePattern: text(p.filePattern) || null,
    sheet: text(p.sheet),
    dateColumn: String(p.dateColumn).toUpperCase(),
    firstDataRow: p.firstDataRow,
    headerRows: { tankName: headerRows.tankName, metric: headerRows.metric },
    unit,
    blockWidth,
    blocks: normalizedBlocks,
    rules: { ...DEFAULT_RULES, ...(p.rules ?? {}) },
    crossCheck: p.crossCheck?.enabled ? { enabled: true, sheet: text(p.crossCheck.sheet) || 'Report harian' } : { enabled: false },
    minDate: MIN_DATE,
  }
}

const SECTION_TITLES = ['RAW MATERIAL', 'DETAIL CPO', 'CO PRODUCT EDIBLE', 'PRODUCT EDIBLE', 'PRODUCT BIODIESEL', 'PRODUCT SOLID', 'CHEMICAL']

/**
 * A profile for a workbook with one sheet per day (the Tanjung Pura STR, form F/PPC-004). There is no block
 * of columns per tank: tanks are rows, matched to the plant's tanks by code, and the quality columns are found
 * from the header rows of each section. See Docs/Plan/STR-Tanjungpura-Ingest.md.
 */
function validateDaySheetProfile(p) {
  const errors = []
  const need = (cond, message) => {
    if (!cond) errors.push(message)
  }
  const text = (v) => (typeof v === 'string' ? v.trim() : '')
  need(text(p.siteId), 'siteId is required')
  const dateCell = text(p.dateCell) || 'D5'
  need(/^[A-Za-z]{1,3}[1-9]\d{0,3}$/.test(dateCell), 'dateCell must be a cell such as D5')
  const columns = { tankCode: 'C', cargo: 'D', capacity: 'E', ...(p.columns ?? {}) }
  for (const [key, letters] of Object.entries(columns)) need(columnIndex(letters) != null, `columns.${key} must be column letters`)
  const unit = p.unit ?? 'ton'
  need(['kg', 'ton'].includes(unit), 'unit must be kg or ton')
  const quantitySource = p.quantity?.source ?? 'atg'
  need(['atg', 'manual'].includes(quantitySource), 'quantity.source must be atg or manual')
  const loadFrom = p.rules?.loadFrom ?? null
  need(loadFrom == null || /^\d{4}-\d{2}-\d{2}$/.test(String(loadFrom)), 'rules.loadFrom must be a date as yyyy-mm-dd')
  const aliases = p.tankAliases ?? {}
  need(aliases && typeof aliases === 'object' && !Array.isArray(aliases), 'tankAliases must map a workbook code to a tank code')
  if (errors.length) {
    const error = new Error(`Invalid profile: ${errors.join('; ')}`)
    error.code = 'invalid_profile'
    error.errors = errors
    throw error
  }
  return {
    layout: 'daySheets',
    siteId: text(p.siteId),
    plantId: text(p.plantId) || null,
    name: text(p.name) || text(p.siteId),
    commodityId: null,
    timezone: text(p.timezone) || 'Asia/Jakarta',
    filePattern: text(p.filePattern) || null,
    dateCell: dateCell.toUpperCase(),
    formCode: text(p.formCode) || null,
    columns: Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, String(v).toUpperCase()])),
    unit,
    quantity: { source: quantitySource },
    sections: Array.isArray(p.sections) && p.sections.length ? p.sections.map(normalizeLabel) : SECTION_TITLES,
    labels: p.labels && typeof p.labels === 'object' ? p.labels : {},
    tankAliases: Object.fromEntries(Object.entries(aliases).map(([k, v]) => [normalizeLabel(k), String(v).trim()])),
    blocks: [],
    rules: { ...DEFAULT_RULES, qualityOnlyWithStock: true, stopAfterLastNonZero: false, ...(p.rules ?? {}) },
    crossCheck: { enabled: false },
    minDate: MIN_DATE,
  }
}
