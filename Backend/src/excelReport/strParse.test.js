import assert from 'node:assert/strict'
import test from 'node:test'
import { validateProfile } from './profile.js'
import { flattenReading, parseStrWorkbook } from './strParse.js'
import { parseQualityCell } from './strQuality.js'
import { planStrChanges } from './strIngest.js'

test('quality cell: top and bottom, one missing, text, plain number', () => {
  assert.deepEqual(parseQualityCell('T=5.48/B=5.21'), { kind: 'sample', top: 5.48, bottom: 5.21, raw: 'T=5.48/B=5.21' })
  assert.deepEqual(parseQualityCell('T=-/B=1.620'), { kind: 'sample', top: null, bottom: 1.62, raw: 'T=-/B=1.620' })
  assert.deepEqual(parseQualityCell('B=0.042'), { kind: 'sample', top: null, bottom: 0.042, raw: 'B=0.042' })
  assert.equal(parseQualityCell('T=0.3').top, 0.3)
  assert.deepEqual(parseQualityCell(2.01), { kind: 'single', value: 2.01 })
  assert.deepEqual(parseQualityCell('2.5'), { kind: 'single', value: 2.5 })
  // the way people really type it
  for (const [text, top, bottom] of [
    ['T=87.89/Bottom= 85.84', 87.89, 85.84], ['T=90.24/ Bottom = 89.93', 90.24, 89.93], ['T=-/Bottom=87.87', null, 87.87],
    ['T=0.071/Bottom 0.078', 0.071, 0.078], ['T= 1.063/Bottom =1.249', 1.063, 1.249], ['T=1.797 Bottom =1.764', 1.797, 1.764],
  ]) {
    const q = parseQualityCell(text)
    assert.deepEqual([q.kind, q.top, q.bottom], ['sample', top, bottom], text)
  }
  // colour and other multi-number cells, and an unlabelled pair, are kept as written
  assert.equal(parseQualityCell('T=21/70/5.0/B=Brown').kind, 'text')
  assert.equal(parseQualityCell('T=-/B=Brown').kind, 'text')
  assert.equal(parseQualityCell('0.11/0.12').kind, 'text')
  assert.equal(parseQualityCell('17.94/18.96/>1000').kind, 'text')
  for (const blank of [null, '', '-', ' ', 'T=-/B=-']) assert.equal(parseQualityCell(blank).kind, 'none')
  assert.equal(parseQualityCell('#DIV/0!').kind, 'bad')
})

// A small day sheet laid out like the real one: form code, date in D5, a title row, a header row, tank rows.
function daySheet(date, { cpoFfa = 'T=5.48/B=5.21', cpoQty = 1771.143 } = {}) {
  const rows = Array.from({ length: 40 }, () => [])
  const put = (r, c, v) => { rows[r - 1][c - 1] = v }
  put(2, 18, ' No. Form : F/PPC-004 ')
  put(5, 3, 'DATE : '); put(5, 4, date)
  put(7, 3, 'Raw Material')
  put(8, 3, 'Shore Tank (KB) '); put(8, 4, 'Cargo'); put(8, 5, 'Capacity (MT)'); put(8, 6, 'Level'); put(8, 7, 'Temp'); put(8, 8, 'Quantity (MT)')
  put(9, 10, 'FFA'); put(9, 11, 'LC'); put(9, 12, 'Impurities'); put(9, 13, 'M & I '); put(9, 14, 'M% 30 cm')
  put(11, 3, 3203); put(11, 4, 'CPO'); put(11, 5, 3000); put(11, 6, 1022.9); put(11, 7, 42); put(11, 8, cpoQty); put(11, 10, cpoFfa); put(11, 11, 'T=6.0/60/B=Brown'); put(11, 14, 'T=0.162/B=0.298')
  put(12, 3, 'TOTAL'); put(12, 5, 3000); put(12, 8, 4202)
  put(13, 3, 5203); put(13, 4, 'CPKO'); put(13, 5, 5000); put(13, 8, 0); put(13, 10, 0)
  put(14, 3, 'OIP CPO'); put(14, 4, 'CPO'); put(14, 8, 428.059)
  put(20, 3, 'Chemical')
  put(21, 3, 'Shore Tank (KB)'); put(21, 4, 'Cargo'); put(21, 5, 'Capacity (MT)'); put(21, 6, 'Level'); put(21, 7, 'Quantity (MT)')
  put(23, 3, 5701); put(23, 4, 'METHANOL'); put(23, 5, 5200); put(23, 7, 5200)
  put(24, 3, 1201); put(24, 4, 'SODIUM'); put(24, 5, 1000); put(24, 7, 900)
  put(30, 3, 'Product Biodiesel')
  put(31, 3, 'Shore Tank (KB)'); put(31, 4, 'Cargo'); put(31, 5, 'Capacity (MT)'); put(31, 8, 'Quantity (MT)')
  put(32, 10, 'MC'); put(32, 11, 'AV')
  put(33, 3, 5701); put(33, 4, 'FAME'); put(33, 5, 5500); put(33, 8, 2203.346); put(33, 10, 'T=183/B=230'); put(33, 11, '0.11/0.12')
  put(34, 3, 1201); put(34, 4, 'CRUDE GLYCERIN'); put(34, 8, 0)
  return rows
}

const profile = validateProfile({ layout: 'daySheets', siteId: 'tp', plantId: 'p', formCode: 'F/PPC-004', rules: { loadFrom: '2026-12-01' } })
const serial = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000) + 25569

test('a day sheet: quality by header, top and bottom kept, totals and empty rows handled', () => {
  const parsed = parseStrWorkbook([{ name: '8 Desember 2026', rows: daySheet(serial('2026-12-08')) }], profile, { today: '2026-12-09' })
  assert.equal(parsed.days.length, 1)
  const tanks = Object.fromEntries(parsed.days[0].tanks.map((t) => [t.tankCode, t]))
  assert.ok(!tanks.TOTAL)
  const cpo = tanks['3203']
  assert.equal(cpo.quantityKg, 1771143)
  assert.equal(cpo.capacityKg, 3000000)
  assert.equal(cpo.temperatureC, 42)
  const flat = flattenReading(cpo)
  assert.deepEqual(flat.get('lab.ffa.top'), { n: 5.48, t: null })
  assert.deepEqual(flat.get('lab.ffa.bottom'), { n: 5.21, t: null })
  assert.deepEqual(flat.get('lab.ffa'), { n: 5.21, t: null }, 'the plain code carries the bottom value for screens that read one')
  assert.equal(flat.get('lab.moisture_30cm.bottom').n, 0.298)
  assert.equal(flat.get('lab.lc').t, 'T=6.0/60/B=Brown')
  // An empty tank carries 0 quality cells that are placeholders, not results.
  assert.deepEqual(tanks['5203'].quality, [])
  // The chemical section has no quality header: no tests picked up from the section above.
  assert.deepEqual(tanks['1201'].quality, [])
})

test('the same code in two sections: the row with a capacity wins, two real tanks report the code', () => {
  const parsed = parseStrWorkbook([{ name: 'x', rows: daySheet(serial('2026-12-08')) }], profile, { today: '2026-12-09' })
  const tanks = Object.fromEntries(parsed.days[0].tanks.map((t) => [t.tankCode, t]))
  assert.equal(tanks['5701'].cargo, 'METHANOL', 'both 5701 rows have a capacity: the first in the sheet is used (in the real STR that is the FAME tank)')
  assert.equal(tanks['1201'].cargo, 'SODIUM', 'the glycerin 1201 line has no capacity and loses')
  assert.ok(parsed.warnings.some((w) => w.kind === 'duplicate_code' && w.message.includes('5701')))
  assert.ok(!parsed.warnings.some((w) => w.message.includes('1201')))
})

test('days: before loadFrom and after today are dropped, the later sheet wins a duplicate date, gaps are reported', () => {
  const sheets = [
    { name: 'old', rows: daySheet(serial('2026-11-30')) },
    { name: '2 Des', rows: daySheet(serial('2026-12-02')) },
    { name: '5 Des', rows: daySheet(serial('2026-12-05')) },
    { name: '5 Des (copy)', rows: daySheet(serial('2026-12-05'), { cpoQty: 999 }) },
    { name: 'future', rows: daySheet(serial('2026-12-20')) },
  ]
  const parsed = parseStrWorkbook(sheets, profile, { today: '2026-12-09' })
  assert.deepEqual(parsed.days.map((d) => d.recordedOn), ['2026-12-02', '2026-12-05'])
  assert.equal(parsed.days[1].sheet, '5 Des (copy)')
  assert.equal(parsed.days[1].tanks.find((t) => t.tankCode === '3203').quantityKg, 999000)
  assert.equal(parsed.stats.droppedBeforeLoadFrom, 1)
  assert.equal(parsed.stats.droppedAfterToday, 1)
  assert.ok(parsed.warnings.some((w) => w.kind === 'duplicate_date'))
  assert.ok(parsed.warnings.some((w) => w.kind === 'date_gap'))
})

test('a workbook with no sheet of the form is rejected', () => {
  const rows = [[], ['not the form']]
  assert.throws(() => parseStrWorkbook([{ name: 'Sheet1', rows }], profile, { today: '2026-12-09' }), /No sheet looks like/)
})

test('out of range percentage is skipped with a warning', () => {
  const parsed = parseStrWorkbook([{ name: 'x', rows: daySheet(serial('2026-12-08'), { cpoFfa: 'T=5/B=150' }) }], profile, { today: '2026-12-09' })
  const cpo = parsed.days[0].tanks.find((t) => t.tankCode === '3203')
  assert.ok(!cpo.quality.some((q) => q.code === 'lab.ffa'))
  assert.ok(parsed.warnings.some((w) => w.kind === 'quality_out_of_range'))
})

test('plan: new, unchanged, changed (blank never erases), outside the revision window', () => {
  const flat = (qty, ffa) => new Map([['stock_kg', { n: qty, t: null }], ...(ffa == null ? [] : [['lab.ffa.bottom', { n: ffa, t: null }]])])
  const existing = new Map([
    ['A|2026-12-08', flat(1000, 5.2)],
    ['B|2026-12-08', flat(2000, 4)],
    ['C|2026-11-01', flat(3000, 4)],
  ])
  const readings = [
    { tankCode: 'A', date: '2026-12-08', flat: flat(1000, 5.2) },
    { tankCode: 'B', date: '2026-12-08', flat: flat(2500, null) },
    { tankCode: 'C', date: '2026-11-01', flat: flat(3000, 4.5) },
    { tankCode: 'D', date: '2026-12-08', flat: flat(10, 1) },
  ]
  const plan = planStrChanges(existing, readings, { today: '2026-12-09', revisionWindowDays: 7 })
  assert.deepEqual(plan.counts, { new: 1, unchanged: 1, changed: 2 })
  assert.equal(plan.outsideWindow.length, 1)
  assert.deepEqual(plan.changes.find((c) => c.tankCode === 'B').diffs, [{ metric: 'stock_kg', from: 2000, to: 2500 }])
})

test('a tank whose oil is still "on progress" (pipe line) is read from that column, not dropped', () => {
  const rows = Array.from({ length: 12 }, () => [])
  const put = (r, c, v) => { rows[r - 1][c - 1] = v }
  put(2, 18, 'F/PPC-004'); put(5, 4, serial('2026-12-08'))
  put(8, 3, 'Shore Tank'); put(8, 4, 'Cargo'); put(8, 5, 'Capacity (MT)'); put(8, 8, 'Quantity Ready Use (MT)'); put(8, 9, 'Quantity On Progress (Pipe Line) / Lock LOCO')
  put(9, 11, 'FFA'); put(9, 12, 'LC')
  put(10, 3, 5101); put(10, 4, 'CPO'); put(10, 5, 5000); put(10, 9, 1124.579); put(10, 11, 'T=5.37/B=5.10')
  put(11, 3, 3203); put(11, 4, 'CPO'); put(11, 5, 3000); put(11, 8, 1771.143)
  const parsed = parseStrWorkbook([{ name: 'x', rows }], profile, { today: '2026-12-09' })
  const tanks = Object.fromEntries(parsed.days[0].tanks.map((t) => [t.tankCode, t]))
  assert.equal(tanks['5101'].quantityKg, 1124579)
  assert.equal(tanks['5101'].onProgressKg, 1124579)
  assert.equal(tanks['3203'].quantityKg, 1771143)
  assert.equal(tanks['3203'].onProgressKg, null)
  assert.equal(flattenReading(tanks['5101']).get('lab.ffa.bottom').n, 5.1)
})
