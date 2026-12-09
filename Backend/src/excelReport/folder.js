/**
 * Pure helpers for the folder door (Frontend/scripts/sync-excel-report.mjs on the PC that sees the share)
 * and for the staging script that loads what it sends. No file system, no database, no clock.
 */
import crypto from 'node:crypto'
import { validateProfile } from './profile.js'

export const PAYLOAD_VERSION = 1

/** "Laporan Harian BSU QQ Pelita*.xlsx" as a case-insensitive whole-name matcher. */
export function globToRegExp(pattern) {
  const escaped = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

/** Excel keeps "~$" + the file name beside an open workbook (older Office replaces the first two characters). */
export function lockNamesOf(name) {
  return [`~$${name}`.toLowerCase(), `~$${name.slice(2)}`.toLowerCase()]
}

/**
 * Choose the workbook to read from a folder listing.
 *
 * Always the newest matching file, and never an older copy as a fallback: if the newest is open or still
 * being saved the run waits, so a stale copy cannot overwrite newer numbers.
 *
 * @param {Array<{ name: string, mtimeMs: number, size: number }>} entries
 * @param {{ filePattern?: string|null, nowMs: number, settleMinutes?: number, lockStaleHours?: number }} options
 * @returns {{ chosen: object|null, reason: string|null, candidates: number, ignored: string[] }}
 */
export function pickWorkbook(entries, { filePattern = null, nowMs, settleMinutes = 5, lockStaleHours = 12 }) {
  const matcher = filePattern ? globToRegExp(filePattern) : null
  const names = new Map(entries.map((e) => [e.name.toLowerCase(), e]))
  const ignored = []
  const candidates = entries
    .filter((e) => {
      if (e.name.startsWith('~$') || e.name.startsWith('.~') || /\.(tmp|bak)$/i.test(e.name)) return false
      if (!/\.xlsx$/i.test(e.name)) return false
      if (matcher && !matcher.test(e.name)) {
        ignored.push(e.name)
        return false
      }
      return true
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : 1))
  if (!candidates.length) return { chosen: null, reason: 'no workbook matches in the folder', candidates: 0, ignored }

  const newest = candidates[0]
  const lock = lockNamesOf(newest.name).map((n) => names.get(n)).find(Boolean)
  if (lock && nowMs - lock.mtimeMs < lockStaleHours * 3600_000) {
    return { chosen: null, reason: `"${newest.name}" is open in Excel (lock file present). Will retry next run.`, candidates: candidates.length, ignored }
  }
  if (nowMs - newest.mtimeMs < settleMinutes * 60_000) {
    return { chosen: null, reason: `"${newest.name}" was saved less than ${settleMinutes} minutes ago. Will retry next run.`, candidates: candidates.length, ignored }
  }
  return { chosen: newest, reason: null, candidates: candidates.length, ignored }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/**
 * A fingerprint of what decides which cells become stock. The PC parses with its profile file and the
 * database holds the mapping the screen edits; staging refuses a payload whose fingerprint differs from
 * the stored mapping, so the two can never silently disagree. Name, plant and file pattern are not part of it.
 */
export function mappingFingerprint(profile) {
  const p = validateProfile(profile)
  const mapping = {
    sheet: p.sheet, dateColumn: p.dateColumn, firstDataRow: p.firstDataRow, headerRows: p.headerRows,
    unit: p.unit, blockWidth: p.blockWidth, commodityId: p.commodityId, blocks: p.blocks, rules: p.rules,
    crossCheck: p.crossCheck,
  }
  return crypto.createHash('sha256').update(canonical(mapping)).digest('hex').slice(0, 16)
}

export function buildPayload({ profile, parsed, daily, crossCheckRows, file, createdAt }) {
  return {
    kind: 'excel-report',
    version: PAYLOAD_VERSION,
    createdAt,
    profile,
    mappingFingerprint: mappingFingerprint(profile),
    file,
    parsed: {
      days: parsed.days,
      firstReportedOn: parsed.firstReportedOn,
      lastReportedOn: parsed.lastReportedOn,
      stats: parsed.stats,
      tanks: parsed.tanks,
      warnings: parsed.warnings.slice(0, 100),
      warningCount: parsed.warnings.length,
    },
    daily: daily ? { dates: daily.dates, tanks: daily.tanks } : null,
    crossCheck: crossCheckRows ?? [],
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}$/

/** Check a payload that arrived over the outbox. Throws one Error naming the first problem. */
export function validatePayload(payload) {
  const fail = (message) => {
    throw new Error(`Bad Excel report payload: ${message}`)
  }
  if (!payload || payload.kind !== 'excel-report') fail('kind is not excel-report')
  if (payload.version !== PAYLOAD_VERSION) fail(`version ${payload.version} is not supported (expected ${PAYLOAD_VERSION})`)
  const profile = validateProfile(payload.profile)
  if (!profile.plantId) fail('the profile has no plantId')
  if (payload.mappingFingerprint !== mappingFingerprint(profile)) fail('mappingFingerprint does not match the profile in the payload')
  const parsed = payload.parsed
  if (!parsed || !Array.isArray(parsed.days)) fail('parsed.days is missing')
  if (parsed.days.length > 5000) fail('too many days')
  const codes = new Set(profile.blocks.filter((b) => !b.ignore).map((b) => b.tankCode))
  for (const day of parsed.days) {
    if (!ISO.test(String(day.recordedOn))) fail(`day "${day.recordedOn}" is not a date`)
    if (!Array.isArray(day.tanks)) fail(`day ${day.recordedOn} has no tanks`)
    for (const t of day.tanks) {
      if (!codes.has(t.tankCode)) fail(`tank ${t.tankCode} on ${day.recordedOn} is not in the profile`)
      if (typeof t.stockKg !== 'number' || !Number.isFinite(t.stockKg) || t.stockKg < 0) fail(`stock of ${t.tankCode} on ${day.recordedOn} is not a number`)
      for (const key of ['ffa', 'moistureImpurities']) {
        if (t[key] != null && (typeof t[key] !== 'number' || !Number.isFinite(t[key]))) fail(`${key} of ${t.tankCode} on ${day.recordedOn} is not a number`)
      }
    }
  }
  if (parsed.days.length && (!ISO.test(String(parsed.firstReportedOn)) || !ISO.test(String(parsed.lastReportedOn)))) fail('range is missing')
  return { profile, parsed, daily: payload.daily ?? null, file: payload.file ?? {} }
}
