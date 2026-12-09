import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPayload, globToRegExp, mappingFingerprint, pickWorkbook, validatePayload } from './folder.js'
import { validateProfile } from './profile.js'

const NOW = Date.parse('2026-12-09T10:00:00Z')
const minutesAgo = (m) => NOW - m * 60_000
const file = (name, ageMin, size = 1000) => ({ name, mtimeMs: minutesAgo(ageMin), size })
const pick = (entries, extra = {}) => pickWorkbook(entries, { filePattern: 'Laporan Harian SIP*.xlsx', nowMs: NOW, ...extra })

test('a pattern matches the whole name, case-insensitively, with * and ?', () => {
  assert.equal(globToRegExp('Laporan Harian SIP*.xlsx').test('laporan harian sip QQ LKS - PALEMBANG 2025 Terbaru.xlsx'), true)
  assert.equal(globToRegExp('Laporan Harian SIP*.xlsx').test('Copy of Laporan Harian SIP.xlsx'), false)
  assert.equal(globToRegExp('a?.xlsx').test('ab.xlsx'), true)
  assert.equal(globToRegExp('a.b*.xlsx').test('aXb1.xlsx'), false, 'a dot in the pattern is a dot')
})

test('the newest matching workbook is chosen, and lock files and other files are ignored', () => {
  const out = pick([
    file('Laporan Harian SIP A.xlsx', 600),
    file('Laporan Harian SIP B.xlsx', 60),
    file('~$Laporan Harian SIP C.xlsx', 1),
    file('Something else.xlsx', 5),
    file('notes.txt', 5),
  ])
  assert.equal(out.chosen.name, 'Laporan Harian SIP B.xlsx')
  assert.equal(out.candidates, 2)
  assert.deepEqual(out.ignored, ['Something else.xlsx'])
})

test('a workbook that is open in Excel waits, and an older copy is never used instead', () => {
  const out = pick([file('Laporan Harian SIP B.xlsx', 60), file('Laporan Harian SIP A.xlsx', 600), file('~$Laporan Harian SIP B.xlsx', 30)])
  assert.equal(out.chosen, null)
  assert.match(out.reason, /open in Excel/)
  // older Office names the lock with the first two characters replaced
  const old = pick([file('Laporan Harian SIP B.xlsx', 60), file('~$poran Harian SIP B.xlsx', 30)])
  assert.equal(old.chosen, null)
})

test('a lock file left behind for a long time is stale and does not block', () => {
  const out = pick([file('Laporan Harian SIP B.xlsx', 60 * 30), file('~$Laporan Harian SIP B.xlsx', 60 * 20)])
  assert.equal(out.chosen?.name, 'Laporan Harian SIP B.xlsx')
})

test('a workbook saved a minute ago waits; one saved long ago is taken', () => {
  const fresh = pick([file('Laporan Harian SIP B.xlsx', 1)])
  assert.equal(fresh.chosen, null)
  assert.match(fresh.reason, /less than 5 minutes/)
  assert.equal(pick([file('Laporan Harian SIP B.xlsx', 1)], { settleMinutes: 0 }).chosen?.name, 'Laporan Harian SIP B.xlsx')
  assert.equal(pick([file('Laporan Harian SIP B.xlsx', 6)]).chosen?.name, 'Laporan Harian SIP B.xlsx')
})

test('an empty folder says so', () => {
  assert.equal(pick([]).chosen, null)
  assert.match(pick([file('x.txt', 100)]).reason, /no workbook/)
})

const raw = (extra = {}) => ({
  siteId: 'palembang', plantId: 'bulking-lks', commodityId: 'cpo', sheet: 'Stok per PT', dateColumn: 'B', firstDataRow: 13,
  headerRows: { tankName: 11, metric: 12 },
  blocks: [{ startColumn: 'LU', sourceLabel: 'STORAGE TANK 1', tankCode: 'T1', metrics: { stock: 'STOCK', ffa: 'FFA', moistureImpurities: 'M&I' } }],
  ...extra,
})

test('the mapping fingerprint follows the mapping, not the name, plant or file pattern', () => {
  const base = mappingFingerprint(raw())
  assert.equal(base, mappingFingerprint(raw({ name: 'Another name', plantId: 'other-plant', filePattern: 'x*.xlsx' })))
  assert.notEqual(base, mappingFingerprint(raw({ dateColumn: 'C' })))
  assert.notEqual(base, mappingFingerprint(raw({ rules: { loadFrom: '2026-11-01' } })))
  assert.notEqual(base, mappingFingerprint(raw({ unit: 'ton' })))
  // a profile read back from storage (already normalised) gives the same fingerprint
  assert.equal(base, mappingFingerprint(validateProfile(raw())))
})

const parsed = () => ({
  days: [{ recordedOn: '2026-12-07', row: 744, tanks: [{ tankCode: 'T1', commodityId: 'cpo', stockKg: 1554268, ffa: 3.87, moistureImpurities: 0.29 }] }],
  firstReportedOn: '2026-12-07', lastReportedOn: '2026-12-07', stats: {}, tanks: [], warnings: [{ kind: 'x', message: 'm' }],
})
const payload = () => buildPayload({ profile: validateProfile(raw()), parsed: parsed(), daily: null, crossCheckRows: [], file: { name: 'a.xlsx', sha256: 'abc' }, createdAt: '2026-12-09T10:00:00Z' })

test('a payload survives JSON and validates', () => {
  const back = JSON.parse(JSON.stringify(payload()))
  const checked = validatePayload(back)
  assert.equal(checked.profile.siteId, 'palembang')
  assert.equal(checked.parsed.days.length, 1)
  assert.equal(back.parsed.warningCount, 1)
})

test('a damaged payload is refused with the reason', () => {
  const bad = (change) => {
    const p = JSON.parse(JSON.stringify(payload()))
    change(p)
    return () => validatePayload(p)
  }
  assert.throws(bad((p) => { p.kind = 'other' }), /kind/)
  assert.throws(bad((p) => { p.version = 99 }), /version/)
  assert.throws(bad((p) => { p.profile.dateColumn = 'C' }), /mappingFingerprint/)
  assert.throws(bad((p) => { p.parsed.days[0].recordedOn = 'yesterday' }), /not a date/)
  assert.throws(bad((p) => { p.parsed.days[0].tanks[0].tankCode = 'T9' }), /not in the profile/)
  assert.throws(bad((p) => { p.parsed.days[0].tanks[0].stockKg = '1554268' }), /not a number/)
  assert.throws(bad((p) => { p.parsed.days[0].tanks[0].stockKg = -5 }), /not a number/)
  assert.throws(bad((p) => { p.parsed.days = 'x' }), /parsed.days/)
  assert.throws(bad((p) => { p.profile.plantId = null; p.mappingFingerprint = mappingFingerprint({ ...p.profile, plantId: 'x' }) }), /plantId/)
})
