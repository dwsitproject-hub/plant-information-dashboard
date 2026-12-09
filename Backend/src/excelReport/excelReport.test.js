import assert from 'node:assert/strict'
import test from 'node:test'
import { columnIndex, columnLetters, normalizeLabel, validateProfile } from './profile.js'
import { cellToIsoDate, crossCheck, parseDailyReport, parseStockSheet, serialToIso, SheetMismatchError } from './parse.js'
import { planChanges } from './ingest.js'

const METRICS = { stock: 'STOCK', ffa: 'FFA', moistureImpurities: 'M&I' }

function profile(extra = {}) {
  return validateProfile({
    siteId: 'palembang',
    commodityId: 'cpo',
    sheet: 'Stok per PT',
    dateColumn: 'B',
    firstDataRow: 4,
    headerRows: { tankName: 2, metric: 3 },
    blocks: [
      { startColumn: 'D', sourceLabel: 'STORAGE TANK 1', tankCode: 'T1', metrics: METRICS },
      { startColumn: 'G', sourceLabel: 'STORAGE TANK 4', tankCode: 'T4', aliases: ['T9'], metrics: METRICS },
      { startColumn: 'J', ignore: true },
    ],
    ...extra,
  })
}

// A small sheet shaped like the real ones: tank names on row 2, STOCK / FFA / M&I on row 3, data from row 4.
// Columns: A empty, B date, C empty, D-F tank 1, G-I tank 4, J-L unused block.
function sheet(dataRows, { tank1 = 'STORAGE TANK  1 ', tank4 = 'STORAGE TANK 4', unused = 'STORAGE TANK ' } = {}) {
  const head2 = [null, null, null, tank1, null, null, tank4, null, null, unused]
  const head3 = [null, null, null, 'STOCK', 'FFA', 'M&I', 'STOCK', 'FFA', 'M&I', 'STOCK', 'FFA', 'M&I']
  return [[], head2, head3, ...dataRows]
}
const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569
const row = (iso, a = [], b = []) => [null, iso == null ? null : typeof iso === 'string' && /^\d{4}-/.test(iso) ? serial(iso) : iso, null, ...a, ...Array(Math.max(0, 3 - a.length)).fill(null), ...b]

test('column letters convert both ways', () => {
  assert.equal(columnIndex('B'), 2)
  assert.equal(columnIndex('LU'), 333)
  assert.equal(columnIndex('AQS'), 1 * 676 + 17 * 26 + 19)
  assert.equal(columnLetters(columnIndex('MI')), 'MI')
  assert.equal(columnLetters(columnIndex('ARA')), 'ARA')
  assert.equal(columnIndex('1A'), null)
  assert.equal(columnIndex(''), null)
})

test('labels compare without regard to spacing and case', () => {
  assert.equal(normalizeLabel('STORAGE TANK  8 '), normalizeLabel('storage tank 8'))
})

test('Excel serial numbers and text dates become yyyy-mm-dd; text rows are not dates', () => {
  assert.equal(serialToIso(45658), '2025-01-01')
  assert.equal(cellToIsoDate(45658.0), '2025-01-01')
  assert.equal(cellToIsoDate('2025-03-07'), '2025-03-07')
  assert.equal(cellToIsoDate('07/03/2025'), '2025-03-07')
  assert.equal(cellToIsoDate('adjusment bulan Januari 2025'), null)
  assert.equal(cellToIsoDate(12), null)
  assert.equal(cellToIsoDate('2025-02-31'), null)
})

test('a profile lists every problem at once, and fills defaults', () => {
  assert.throws(() => validateProfile({}), (e) => e.code === 'invalid_profile' && e.errors.length >= 5)
  const p = profile()
  assert.equal(p.unit, 'kg')
  assert.equal(p.rules.revisionWindowDays, 7)
  assert.equal(p.blocks.length, 3)
  assert.throws(() => profile({ blocks: [{ startColumn: 'D', sourceLabel: 'X', tankCode: 'T1' }, { startColumn: 'E', sourceLabel: 'Y', tankCode: 'T2' }] }), /overlap/)
  assert.throws(() => profile({ blocks: [{ startColumn: 'D', sourceLabel: 'X', tankCode: 'T1' }, { startColumn: 'G', sourceLabel: 'Y', tankCode: 'T1' }] }), /used twice/)
  assert.throws(() => profile({ commodityId: null }), /commodityId/)
})

test('reads days, skips text rows and blank tanks, and stops after the last day with stock', () => {
  const rows = sheet([
    row('2024-12-31', [100, 4.1, 0.3]),
    row('adjusment bulan desember', [100, 4.1, 0.3]), // text in the date column
    row('2025-01-01', [200, 4.2, 0.31], [50, 5, 0.4]),
    row('2025-01-02', [0, 0, 0]), // a real empty day: stock 0 is a value, its quality is a placeholder
    row('2025-01-03', [300, 4.3, 0.32]),
    row('2025-01-04', [0, 0, 0]), // zeros after the last report: the calendar running ahead
    row('2025-01-05', [0, 0, 0]),
    row('2025-01-06'),
  ])
  const out = parseStockSheet(rows, profile(), { today: '2025-02-01' })
  assert.deepEqual(out.days.map((d) => d.recordedOn), ['2024-12-31', '2025-01-01', '2025-01-02', '2025-01-03'])
  assert.equal(out.stats.textDateRows, 1)
  assert.equal(out.stats.droppedAfterCutoff, 2)
  assert.equal(out.lastReportedOn, '2025-01-03')
  const jan1 = out.days[1].tanks
  assert.deepEqual(jan1.map((t) => [t.tankCode, t.stockKg, t.ffa, t.moistureImpurities]), [['T1', 200, 4.2, 0.31], ['T4', 50, 5, 0.4]])
  const jan2 = out.days[2].tanks[0]
  assert.equal(jan2.stockKg, 0)
  assert.equal(jan2.ffa, null, 'a 0 FFA on an empty tank is not a result')
  assert.equal(out.days[0].tanks.length, 1, 'a blank tank block is not reported')
})

test('nothing after today is read, even with stock', () => {
  const rows = sheet([row('2025-01-01', [100, 4, 0.3]), row('2025-01-02', [200, 4, 0.3]), row('2025-01-03', [300, 4, 0.3])])
  const out = parseStockSheet(rows, profile(), { today: '2025-01-02' })
  assert.equal(out.lastReportedOn, '2025-01-02')
})

test('a sheet with no stock at all reads no days', () => {
  const out = parseStockSheet(sheet([row('2025-01-01', [0, 0, 0])]), profile(), { today: '2025-02-01' })
  assert.deepEqual(out.days, [])
})

test('bad cells and out of range quality are skipped with a warning', () => {
  const rows = sheet([
    row('2025-01-01', ['#REF!', 4, 0.3]),
    row('2025-01-02', [-5, 4, 0.3]),
    row('2025-01-03', [100, 459, 0.3]),
    row('2025-01-04', ['1,250', 4, 0.3]),
  ])
  const out = parseStockSheet(rows, profile(), { today: '2025-02-01' })
  assert.deepEqual(out.days.map((d) => d.recordedOn), ['2025-01-03', '2025-01-04'])
  assert.equal(out.days[0].tanks[0].ffa, null)
  assert.equal(out.days[1].tanks[0].stockKg, 1250)
  assert.deepEqual(out.warnings.map((w) => w.kind).sort(), ['bad_cell', 'negative_stock', 'quality_out_of_range'])
})

test('a duplicate date keeps the later row and says so', () => {
  const rows = sheet([row('2025-01-01', [100, 4, 0.3]), row('2025-01-01', [150, 4, 0.3])])
  const out = parseStockSheet(rows, profile(), { today: '2025-02-01' })
  assert.equal(out.days.length, 1)
  assert.equal(out.days[0].tanks[0].stockKg, 150)
  assert.equal(out.warnings[0].kind, 'duplicate_date')
})

test('tons are read as kilograms when the profile says so', () => {
  const out = parseStockSheet(sheet([row('2025-01-01', [1.5, 4, 0.3])]), profile({ unit: 'ton' }), { today: '2025-02-01' })
  assert.equal(out.days[0].tanks[0].stockKg, 1500)
})

test('a shifted sheet is rejected whole, naming the cell', () => {
  const shifted = sheet([row('2025-01-01', [100, 4, 0.3])], { tank1: 'STORAGE TANK 2' })
  assert.throws(
    () => parseStockSheet(shifted, profile(), { today: '2025-02-01' }),
    (e) => e instanceof SheetMismatchError && /D2 reads "STORAGE TANK 2"/.test(e.message),
  )
  const noFfa = sheet([row('2025-01-01', [100, 4, 0.3])])
  noFfa[2][4] = 'LEVEL'
  assert.throws(() => parseStockSheet(noFfa, profile(), { today: '2025-02-01' }), /no "FFA" header/)
})

test('an ignored block that gains a tank name is flagged, not loaded', () => {
  const out = parseStockSheet(sheet([row('2025-01-01', [100, 4, 0.3])], { unused: 'STORAGE TANK 5' }), profile(), { today: '2025-02-01' })
  assert.equal(out.warnings[0].kind, 'ignored_block_named')
  assert.equal(out.days[0].tanks.length, 1)
})

test('the daily summary is read and cross-checked, tank aliases included', () => {
  const daily = parseDailyReport([
    ['PT X'],
    [new Date(2025, 0, 2)],
    ['NO TANK ', 'CARGO ', 'CAPACITY', 'LEVEL ', 'TEMP', 'QUANTITY (KG) ', 'BOTTOM STOCK'],
    ['T1', 'CPO', 3050000, 0, 35, 200, 82000],
    ['T9', 'CPO', 3000000, 0, 0, 999, 55000],
    ['TOTAL CPO', 6050000, 1],
  ])
  assert.equal(daily.tanks.length, 2)
  assert.deepEqual(daily.dates, ['2025-01-02'])
  assert.equal(daily.tanks[0].capacityKg, 3050000)
  const parsed = parseStockSheet(sheet([row('2025-01-02', [200, 4, 0.3], [50, 5, 0.4])]), profile(), { today: '2025-02-01' })
  const result = crossCheck(parsed, daily, profile())
  assert.equal(result.checked.find((c) => c.tankCode === 'T1').same, true)
  const t4 = result.checked.find((c) => c.tankCode === 'T4')
  assert.equal(t4.label, 'T9', 'matched through the alias')
  assert.equal(t4.same, false)
  assert.equal(result.warnings.length, 1)
  assert.equal(parseDailyReport([['nothing here']]), null)
})

test('a plan marks new, unchanged and changed values, and flags changes outside the revision window', () => {
  const days = [
    { recordedOn: '2025-01-01', tanks: [{ tankCode: 'T1', stockKg: 100, ffa: 4, moistureImpurities: 0.3 }] },
    { recordedOn: '2025-01-10', tanks: [{ tankCode: 'T1', stockKg: 200, ffa: 4.5, moistureImpurities: 0.3 }] },
    { recordedOn: '2025-01-11', tanks: [{ tankCode: 'T1', stockKg: 300, ffa: null, moistureImpurities: null }] },
    { recordedOn: '2025-01-12', tanks: [{ tankCode: 'T1', stockKg: 400, ffa: 4, moistureImpurities: 0.3 }] },
  ]
  const existing = new Map([
    ['T1|2025-01-01', { stockKg: 90, ffa: 4, moistureImpurities: 0.3 }], // 10 kg off, old
    ['T1|2025-01-10', { stockKg: 200, ffa: 4, moistureImpurities: 0.3 }], // ffa off, recent
    ['T1|2025-01-11', { stockKg: 300, ffa: 4.2, moistureImpurities: 0.3 }], // file now blank: not a revision
  ])
  const plan = planChanges(existing, days, { today: '2025-01-12', revisionWindowDays: 7 })
  assert.deepEqual(plan.counts, { new: 1, unchanged: 1, changed: 2 })
  assert.deepEqual(plan.outsideWindow.map((c) => c.recordedOn), ['2025-01-01'])
  assert.deepEqual(plan.changes[1].diffs, [{ metric: 'ffa', from: 4, to: 4.5 }])
})

test('days before loadFrom are read past but not loaded', () => {
  const rows = sheet([row('2025-01-01', [100, 4, 0.3]), row('2025-01-02', [200, 4, 0.3]), row('2025-01-03', [300, 4, 0.3])])
  const out = parseStockSheet(rows, profile({ rules: { loadFrom: '2025-01-02' } }), { today: '2025-02-01' })
  assert.deepEqual(out.days.map((d) => d.recordedOn), ['2025-01-02', '2025-01-03'])
  assert.equal(out.stats.droppedBeforeLoadFrom, 1)
  const early = parseStockSheet(sheet([row('2025-01-01', ['#REF!', 4, 0.3]), row('2025-01-02', [200, 4, 0.3])]), profile({ rules: { loadFrom: '2025-01-02' } }), { today: '2025-02-01' })
  assert.deepEqual(early.warnings, [], 'a bad cell on a day that is not loaded is not reported')
  assert.throws(() => profile({ rules: { loadFrom: 'November' } }), /loadFrom/)
})
