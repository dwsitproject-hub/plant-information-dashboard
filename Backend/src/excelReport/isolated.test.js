import assert from 'node:assert/strict'
import test from 'node:test'
import { activeParses, parseWorkbookIsolated } from './isolated.js'
import { validateProfile } from './profile.js'

const profile = validateProfile({
  siteId: 's', plantId: 'p', commodityId: 'cpo', sheet: 'Stok', dateColumn: 'B', firstDataRow: 13,
  headerRows: { tankName: 11, metric: 12 },
  blocks: [{ startColumn: 'C', sourceLabel: 'T1', tankCode: 'T1', metrics: { stock: 'STOCK' } }],
})
const run = (buffer, options) => parseWorkbookIsolated({ buffer, profile, today: '2026-12-09' }, options)

test('a file that is not a workbook is refused in plain words, from the child process', async () => {
  const r = await run(Buffer.from('hello, I am not a workbook'))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'not_xlsx')
  assert.equal(activeParses(), 0)
})

test('a reader that runs too long is stopped', async () => {
  const r = await run(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(500, 1)]), { timeoutMs: 1 })
  assert.equal(r.ok, false)
  assert.ok(['parse_timeout', 'unreadable'].includes(r.code))
  assert.equal(activeParses(), 0)
})

test('too many workbooks at once are asked to retry', async () => {
  const junk = Buffer.from('x')
  await assert.rejects(Promise.all([run(junk, { maxParallel: 1 }), run(junk, { maxParallel: 1 })]), (e) => e.code === 'busy')
})
