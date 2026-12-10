/**
 * Read one quality cell of the Tanjung Pura STR.
 *
 * The site writes top and bottom samples in one cell: "T=5.48/B=5.21". A sample can be missing
 * ("T=-/B=1.620"), only one is given ("B=0.042"), or the cell holds a plain number (DOBI 2.01).
 * Colour and similar cells carry several numbers ("T=21/70/5.0/B=Brown") and are kept as the text written.
 * A pair without T= / B= ("0.11/0.12") is not split: its order is not stated, so it is kept as text too.
 *
 * Pure. Returns { kind, ... } with kind none | single | sample | text | bad.
 */
const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/

function toNumber(part) {
  const s = String(part).trim().replace(',', '.')
  return NUMBER.test(s) ? Number(s) : null
}

const absent = (part) => part == null || part.trim() === '' || part.trim() === '-'

export function parseQualityCell(raw) {
  if (raw == null || raw === '') return { kind: 'none' }
  if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'single', value: raw } : { kind: 'bad', raw: String(raw) }
  if (typeof raw !== 'string') return { kind: 'bad', raw: String(raw) }
  const s = raw.trim()
  if (s === '' || s === '-') return { kind: 'none' }
  if (/^#(REF|DIV\/0|VALUE|N\/A|NAME|NUM|NULL)[!?]?$/i.test(s)) return { kind: 'bad', raw: s }

  // Top and bottom markers as people type them: "T=5.48/B=5.21", "T=87.89/Bottom= 85.84", "T=1.797 Bottom =1.764",
  // "T=0.071/Bottom 0.078", "B=0.042". The cell must start with a marker; anything else is a plain number or text.
  const marker = /(?:^|[\s/])(TOP|T|BOTTOM|B)(?![A-Za-z])\s*=?\s*/gi
  const hits = [...s.matchAll(marker)]
  if (!hits.length || hits[0].index !== 0 && s.slice(0, hits[0].index).trim() !== '') {
    const n = toNumber(s)
    return n == null ? { kind: 'text', raw: s } : { kind: 'single', value: n }
  }
  let top = null
  let bottom = null
  hits.forEach((hit, i) => {
    const start = hit.index + hit[0].length
    const end = i + 1 < hits.length ? hits[i + 1].index : s.length
    const part = s.slice(start, end).replace(/[\s/]+$/, '')
    if (hit[1].toUpperCase().startsWith('T')) top = part
    else bottom = part
  })

  const topNumber = absent(top) ? null : toNumber(top)
  const bottomNumber = absent(bottom) ? null : toNumber(bottom)
  // A sample that is written but is not one plain number (a colour, "6.0/60") keeps the whole cell as text.
  if ((!absent(top) && topNumber == null) || (!absent(bottom) && bottomNumber == null)) return { kind: 'text', raw: s }
  if (topNumber == null && bottomNumber == null) return { kind: 'none' }
  return { kind: 'sample', top: topNumber, bottom: bottomNumber, raw: s }
}
