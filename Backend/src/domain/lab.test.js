import test from 'node:test'
import assert from 'node:assert/strict'
import { labParameters, labSamples } from './lab.js'

test('a certificate gives colour under the codes the screens look up', () => {
  const rows = labParameters([
    { canonical_code: 'lab.ffa', numeric_value: '0.052' },
    { canonical_code: 'lab.moisture', numeric_value: 0.039 },
    { canonical_code: 'lab.color_r', numeric_value: '2.6' },
    { canonical_code: 'lab.color_y', numeric_value: 26 },
  ])
  assert.deepEqual(rows.map((row) => [row.code, row.value]), [['FFA', 0.052], ['MI', 0.039], ['COLOR_R', 2.6], ['COLOR_Y', 26]])
})

test('tests we do not show, and tests with no number, are left out', () => {
  const rows = labParameters([
    { canonical_code: 'lab.unknown_test', numeric_value: 500 },
    { canonical_code: 'lab.color_r', numeric_value: null },
    { canonical_code: 'lab.ffa', numeric_value: 4.1 },
  ])
  assert.deepEqual(rows.map((row) => row.code), ['FFA'])
  assert.deepEqual(labParameters(undefined), [])
})

test('product-specific tests come through under their short codes', () => {
  const rows = labParameters([
    { canonical_code: 'lab.carotene', numeric_value: 585 },
    { canonical_code: 'lab.cloud_point', numeric_value: '9.4' },
    { canonical_code: 'lab.smp', numeric_value: 36 },
    { canonical_code: 'lab.totox', numeric_value: 7.3 },
  ])
  assert.deepEqual(rows.map((row) => [row.code, row.value]), [['CAROTENE', 585], ['CP', 9.4], ['SMP', 36], ['TOTOX', 7.3]])
})

const t = (canonical_code, numeric_value = null, text_value = null) => ({ canonical_code, numeric_value, text_value })

test('labSamples: null for a certificate without top/bottom samples', () => {
  assert.equal(labSamples([t('lab.ffa', 4.2), t('lab.mi', 0.1)]), null)
  assert.equal(labSamples([]), null)
})

test('labSamples: top and bottom, single readings and text, in card order', () => {
  const out = labSamples([
    t('lab.dobi', 2.01),
    t('lab.ffa', 7.9), t('lab.ffa.top', 7.84), t('lab.ffa.bottom', 7.9),
    t('lab.lc', null, 'T=6.0/60/B=Brown'),
    t('lab.moisture_30cm.bottom', 0.605), t('lab.moisture_30cm.top', 0.357),
    t('lab.unknown', 1),
  ])
  assert.deepEqual(out.map((x) => x.code), ['lab.ffa', 'lab.lc', 'lab.dobi', 'lab.moisture_30cm'])
  assert.deepEqual([out[0].top, out[0].bottom, out[0].value], [7.84, 7.9, null])
  assert.equal(out[1].text, 'T=6.0/60/B=Brown')
  assert.deepEqual([out[2].value, out[2].top], [2.01, null])
  assert.deepEqual([out[3].top, out[3].bottom], [0.357, 0.605])
})

test('labSamples: a missing top keeps the bottom', () => {
  const out = labSamples([t('lab.ffa', 0.138), t('lab.ffa.bottom', 0.138)])
  assert.deepEqual([out[0].top, out[0].bottom], [null, 0.138])
})
