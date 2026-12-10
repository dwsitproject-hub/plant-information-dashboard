/**
 * Lab results as the tank screens read them. A certificate stores each test under a canonical code such
 * as lab.color_r. The screens look values up by the short upper-case code below, which is also what the
 * quality variance table uses, so a colour reading only shows up when the two agree.
 */
export const LAB_LABEL = {
  'lab.ffa': ['FFA', 'FFA', '%'],
  'lab.moisture': ['MI', 'M&I', '%'],
  // Moisture and impurities as one figure, reported by bulking sites that read a workbook.
  // The screens' M&I column reads the code MI, so this shows there. A site reports one or the other.
  'lab.mi': ['MI', 'M&I', '%'],
  'lab.color_r': ['COLOR_R', 'R', ''],
  'lab.color_y': ['COLOR_Y', 'Y', ''],
  'lab.iv': ['IV', 'IV', ''],
  'lab.pv': ['PV', 'PV', ''],
  'lab.dobi': ['DOBI', 'DOBI', ''],
  'lab.totox': ['TOTOX', 'Totox', ''],
  'lab.anv': ['ANV', 'AnV', ''],
  'lab.smp': ['SMP', 'Slip MP', '°C'],
  'lab.cloud_point': ['CP', 'Cloud pt', '°C'],
  'lab.carotene': ['CAROTENE', 'β-Carotene', 'ppm'],
  'lab.phosphorus': ['P', 'P', 'ppm'],
}

const num = (value) => {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** The numeric tests of one certificate, as { code, label, value, unit }. Tests we do not show are left out. */
export function labParameters(tests) {
  return (tests ?? []).flatMap((test) => {
    const label = LAB_LABEL[test.canonical_code]
    const value = num(test.numeric_value)
    if (!label || value == null) return []
    return [{ code: label[0], label: label[1], value, unit: label[2] }]
  })
}

// Every test a site reports with separate top and bottom samples (the Tanjung Pura STR), in the order a
// card lists them: [code without the .top/.bottom suffix, label, unit, digits].
const SAMPLE_TESTS = [
  ['lab.ffa', 'FFA', '%', 3],
  ['lab.lc', 'LC', '', 1],
  ['lab.dobi', 'DOBI', '', 2],
  ['lab.iv', 'IV', '', 2],
  ['lab.mi', 'M&I', '%', 3],
  ['lab.impurities', 'Impurities', '%', 3],
  ['lab.mi_30cm', 'M&I 30 cm', '%', 3],
  ['lab.moisture_30cm', 'M 30 cm', '%', 3],
  ['lab.moisture_top', 'M top', '%', 3],
  ['lab.moisture_mid', 'M mid', '%', 3],
  ['lab.moisture_bottom', 'M bottom', '%', 3],
  ['lab.moisture_oven', 'M oven', '%', 3],
  ['lab.mi_oven', 'M&I oven', '%', 3],
  ['lab.cp', 'CP', '', 2],
  ['lab.mc', 'MC', '%', 3],
  ['lab.av', 'AV', '', 2],
  ['lab.mg_tg', 'MG/TG', '', 2],
  ['lab.tc', 'TC', '', 2],
  ['lab.glycerin', 'Glycerin', '%', 2],
]

/**
 * All the tests of one certificate with their top and bottom samples, as
 * { code, label, unit, digits, top, bottom, value, text }. Only for certificates that carry top/bottom
 * samples (a site that reads a workbook with them); otherwise null and the cards keep their usual strip.
 * A test with just one reading has it in `value`; colour-like text stays in `text`.
 */
export function labSamples(tests) {
  const list = tests ?? []
  if (!list.some((t) => /\.(top|bottom)$/.test(t.canonical_code ?? ''))) return null
  const found = new Map()
  for (const t of list) {
    const m = /^(.*?)(?:\.(top|bottom))?$/.exec(t.canonical_code ?? '')
    const entry = found.get(m[1]) ?? { top: null, bottom: null, value: null, text: null }
    const v = num(t.numeric_value)
    if (m[2] === 'top') entry.top = v
    else if (m[2] === 'bottom') entry.bottom = v
    else if (v != null) entry.value = v
    else if (t.text_value) entry.text = String(t.text_value)
    found.set(m[1], entry)
  }
  const out = []
  for (const [code, label, unit, digits] of SAMPLE_TESTS) {
    const e = found.get(code)
    if (!e) continue
    const split = e.top != null || e.bottom != null
    if (!split && e.value == null && !e.text) continue
    out.push({ code, label, unit, digits, top: e.top, bottom: e.bottom, value: split ? null : e.value, text: e.text })
  }
  return out
}
