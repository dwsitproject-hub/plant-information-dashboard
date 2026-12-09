/**
 * Load parsed workbook days into the database.
 *
 * One transaction per file. Stock goes to soundings (source 'excel', mass_kg), FFA and moisture &
 * impurities to storage_certificates (source 'excel') with certificate_parameters. A past day that a later
 * file changes is compared first: a change older than the revision window needs allowRevisions, and
 * the old value is kept in report_value_history.
 *
 * apply = false does everything, returns the same report, and rolls back.
 */
import { slugify } from '../datahub/sync.js'
import { sha256 } from './readWorkbook.js'

const CHUNK = 400
const STOCK_EPSILON = 0.001
const QUALITY_EPSILON = 1e-6

export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000)
}

const sameNumber = (a, b, eps) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) <= eps)

/**
 * Pure. Compare readings from the file with what the database holds for source 'excel'.
 * @param {Map<string, {stockKg, ffa, moistureImpurities}>} existing key "TANKCODE|yyyy-mm-dd"
 * @returns {{ counts, changes, outsideWindow }}
 */
export function planChanges(existing, days, { today, revisionWindowDays }) {
  const counts = { new: 0, unchanged: 0, changed: 0 }
  const changes = []
  const outsideWindow = []
  for (const day of days) {
    for (const t of day.tanks) {
      const before = existing.get(`${t.tankCode.toUpperCase()}|${day.recordedOn}`)
      if (!before) {
        counts.new += 1
        continue
      }
      const diffs = []
      if (!sameNumber(before.stockKg, t.stockKg, STOCK_EPSILON)) diffs.push({ metric: 'stock_kg', from: before.stockKg ?? null, to: t.stockKg })
      // A quality value that the file now leaves empty is not a revision: blanks never erase a result.
      if (t.ffa != null && !sameNumber(before.ffa, t.ffa, QUALITY_EPSILON)) diffs.push({ metric: 'ffa', from: before.ffa ?? null, to: t.ffa })
      if (t.moistureImpurities != null && !sameNumber(before.moistureImpurities, t.moistureImpurities, QUALITY_EPSILON)) {
        diffs.push({ metric: 'moisture_impurities', from: before.moistureImpurities ?? null, to: t.moistureImpurities })
      }
      if (!diffs.length) {
        counts.unchanged += 1
        continue
      }
      counts.changed += 1
      const change = { tankCode: t.tankCode, recordedOn: day.recordedOn, diffs, ageDays: daysBetween(day.recordedOn, today) }
      changes.push(change)
      if (change.ageDays > revisionWindowDays) outsideWindow.push(change)
    }
  }
  return { counts, changes, outsideWindow }
}

const METRIC_HISTORY = { stock_kg: 'stock_kg', ffa: 'ffa', moisture_impurities: 'moisture_impurities' }

async function loadExisting(db, plantId, from, to) {
  const existing = new Map()
  const stock = await db.query(
    `SELECT t.code, s.recorded_on, s.mass_kg
     FROM soundings s JOIN tanks t ON t.id = s.tank_id
     WHERE s.plant_id = $1 AND s.source = 'excel' AND s.round_index = 1 AND s.recorded_on BETWEEN $2 AND $3`,
    [plantId, from, to],
  )
  for (const row of stock.rows) {
    existing.set(`${String(row.code).toUpperCase()}|${row.recorded_on}`, { stockKg: row.mass_kg == null ? null : Number(row.mass_kg), ffa: null, moistureImpurities: null })
  }
  const quality = await db.query(
    `SELECT t.code, c.snapshot_on, p.canonical_code, p.numeric_value
     FROM storage_certificates c
     JOIN tanks t ON t.id = c.tank_id
     JOIN certificate_parameters p ON p.certificate_id = c.id
     WHERE c.plant_id = $1 AND c.source = 'excel' AND c.revision = 1 AND c.snapshot_on BETWEEN $2 AND $3
       AND p.canonical_code IN ('lab.ffa', 'lab.mi')`,
    [plantId, from, to],
  )
  for (const row of quality.rows) {
    const entry = existing.get(`${String(row.code).toUpperCase()}|${row.snapshot_on}`)
    if (!entry) continue
    if (row.canonical_code === 'lab.ffa') entry.ffa = Number(row.numeric_value)
    else entry.moistureImpurities = Number(row.numeric_value)
  }
  return existing
}

async function ensureTanks(db, profile, parsed, commodities) {
  const plantId = profile.plantId
  const rows = await db.query('SELECT id, code FROM tanks WHERE plant_id = $1', [plantId])
  const byCode = new Map(rows.rows.map((r) => [String(r.code).toUpperCase(), r.id]))
  const created = []
  let order = rows.rows.length
  for (const block of profile.blocks.filter((b) => !b.ignore)) {
    const key = block.tankCode.toUpperCase()
    const commodity = commodities.get(block.commodityId ?? profile.commodityId)
    if (!byCode.has(key)) {
      order += 1
      const id = `${profile.siteId}-${slugify(block.tankCode)}`
      const inserted = await db.query(
        `INSERT INTO tanks (id, plant_id, code, name, sort_order, source)
         VALUES ($1, $2, $3, $4, $5, 'excel') ON CONFLICT (id) DO NOTHING RETURNING id`,
        [id, plantId, block.tankCode, block.sourceLabel, order],
      )
      if (!inserted.rows[0]) throw new Error(`Tank id ${id} already exists outside plant ${plantId}. Pick another tankCode or create the tank by hand.`)
      byCode.set(key, id)
      created.push(block.tankCode)
    }
    // The commodity card follows the profile, like a gauged tank follows its product. Only for tanks this feed owns.
    const group = commodity.code.toUpperCase()
    await db.query(
      `INSERT INTO stock_groups (site_id, code, name, sort_order)
       VALUES ($1, $2, $2, COALESCE((SELECT MAX(sort_order) + 1 FROM stock_groups WHERE site_id = $1), 0))
       ON CONFLICT (site_id, code) DO NOTHING`,
      [profile.siteId, group],
    )
    await db.query(
      `UPDATE tanks SET stock_group = $2 WHERE id = $1 AND source = 'excel' AND stock_group IS DISTINCT FROM $2`,
      [byCode.get(key), group],
    )
  }
  return { byCode, created }
}

function chunks(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/**
 * @param {import('pg').Pool} pool
 * @param {object} input
 * @param {object} input.profile validated profile with plantId set
 * @param {object} input.parsed result of parseStockSheet
 * @param {{ name: string, buffer?: Buffer, sha256?: string }} input.file
 * @param {'cli'|'upload'|'folder'} input.mode
 * @param {string} input.today yyyy-mm-dd in the site timezone
 * @param {boolean} [input.apply] false = report only
 * @param {boolean} [input.allowRevisions] accept changes to days older than the revision window
 * @param {boolean} [input.force] load a file whose sha256 was already loaded
 * @param {object|null} [input.daily] parseDailyReport result, used to set capacity on new tanks
 * @param {number|null} [input.userId]
 */
export async function ingestExcelReport(pool, input) {
  const { profile, parsed, mode, today } = input
  const apply = Boolean(input.apply)
  if (!profile.plantId) throw new Error('The profile has no plantId. Set it to the plant of the rented facility (Master, Plant).')
  const fileHash = input.file?.sha256 ?? (input.file?.buffer ? sha256(input.file.buffer) : null)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const plant = await client.query('SELECT id FROM plants WHERE id = $1 AND site_id = $2', [profile.plantId, profile.siteId])
    if (!plant.rows[0]) throw new Error(`Plant ${profile.plantId} is not a plant of site ${profile.siteId}`)

    const wanted = [...new Set(profile.blocks.filter((b) => !b.ignore).map((b) => b.commodityId ?? profile.commodityId))]
    const found = await client.query('SELECT id, code, name FROM commodities WHERE id = ANY($1::text[])', [wanted])
    const commodities = new Map(found.rows.map((r) => [r.id, r]))
    const missing = wanted.filter((id) => !commodities.has(id))
    if (missing.length) throw new Error(`Unknown commodity: ${missing.join(', ')}. Create it first (Master, Commodities).`)

    const source = await client.query(
      `INSERT INTO report_sources (site_id, plant_id, name, profile, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (site_id, name) DO UPDATE SET plant_id = EXCLUDED.plant_id, profile = EXCLUDED.profile, updated_at = NOW()
       RETURNING id`,
      [profile.siteId, profile.plantId, profile.name, JSON.stringify(profile), input.userId ?? null],
    )
    const sourceId = source.rows[0].id

    const { byCode, created } = await ensureTanks(client, profile, parsed, commodities)

    const days = parsed.days
    const report = {
      status: 'succeeded',
      applied: apply,
      range: { from: parsed.firstReportedOn, to: parsed.lastReportedOn },
      days: days.length,
      readings: days.reduce((n, d) => n + d.tanks.length, 0),
      tanksCreated: created,
      stats: parsed.stats,
      warnings: parsed.warnings.slice(0, 50),
      warningCount: parsed.warnings.length,
    }
    if (!days.length) {
      await client.query('ROLLBACK')
      return { ...report, status: 'nothing_to_load' }
    }

    const existing = await loadExisting(client, profile.plantId, parsed.firstReportedOn, parsed.lastReportedOn)
    const plan = planChanges(existing, days, { today, revisionWindowDays: profile.rules.revisionWindowDays })
    report.plan = { counts: plan.counts, changed: plan.changes.slice(0, 50), outsideWindow: plan.outsideWindow.length }

    // The same file again is a no-op, but only when the database already matches it. If a value was changed
    // after the load, loading the file again puts it back, so the guard looks at the diff, not just the hash.
    if (apply && fileHash && !input.force && plan.counts.new === 0 && plan.counts.changed === 0) {
      const same = await client.query(
        `SELECT id, started_at FROM report_ingest_runs WHERE source_id = $1 AND file_sha256 = $2 AND status = 'succeeded' ORDER BY id DESC LIMIT 1`,
        [sourceId, fileHash],
      )
      if (same.rows[0]) {
        await client.query('ROLLBACK')
        return { ...report, status: 'already_loaded', applied: false, runId: same.rows[0].id, loadedAt: same.rows[0].started_at }
      }
    }

    if (plan.outsideWindow.length && !input.allowRevisions) {
      await client.query('ROLLBACK')
      return { ...report, status: 'needs_confirmation', applied: false, message: `${plan.outsideWindow.length} past value(s) older than ${profile.rules.revisionWindowDays} days would change. Review them below and confirm.` }
    }

    const readings = []
    for (const day of days) {
      for (const t of day.tanks) {
        const commodity = commodities.get(t.commodityId ?? profile.commodityId)
        readings.push({ tankId: byCode.get(t.tankCode.toUpperCase()), date: day.recordedOn, t, commodity })
      }
    }

    // Stock: one round a day (round_index 1), never touching a row another source wrote.
    let stockBlocked = 0
    let soundings = 0
    for (const part of chunks(readings, CHUNK)) {
      const res = await client.query(
        `INSERT INTO soundings (site_id, plant_id, tank_id, submission_id, recorded_on, round_index, product_name, commodity_id, mass_kg, source, operational_status)
         SELECT $1, $2, u.tank_id, NULL, u.recorded_on, 1, u.product_name, u.commodity_id, u.mass_kg, 'excel', ''
         FROM unnest($3::text[], $4::date[], $5::text[], $6::text[], $7::numeric[]) AS u(tank_id, recorded_on, product_name, commodity_id, mass_kg)
         ON CONFLICT (tank_id, recorded_on, round_index) DO UPDATE
           SET product_name = EXCLUDED.product_name, commodity_id = EXCLUDED.commodity_id, mass_kg = EXCLUDED.mass_kg
           WHERE soundings.source = 'excel'
         RETURNING id`,
        [
          profile.siteId, profile.plantId,
          part.map((r) => r.tankId), part.map((r) => r.date), part.map((r) => r.commodity.name),
          part.map((r) => r.commodity.id), part.map((r) => r.t.stockKg),
        ],
      )
      soundings += res.rowCount
      stockBlocked += part.length - res.rowCount
    }
    report.soundings = soundings
    report.blockedByOtherSource = stockBlocked

    // Quality: only days that carry a figure. One certificate per tank and day, revision 1.
    const withQuality = readings.filter((r) => r.t.ffa != null || r.t.moistureImpurities != null)
    let certificates = 0
    for (const part of chunks(withQuality, CHUNK)) {
      const cert = await client.query(
        `INSERT INTO storage_certificates (site_id, plant_id, tank_id, submission_id, oil, commodity_id, analysis_date, snapshot_on, revision, quantity, source)
         SELECT $1, $2, u.tank_id, NULL, u.oil, u.commodity_id, u.day, u.day, 1, u.quantity, 'excel'
         FROM unnest($3::text[], $4::text[], $5::text[], $6::date[], $7::numeric[]) AS u(tank_id, oil, commodity_id, day, quantity)
         ON CONFLICT (tank_id, snapshot_on, revision) DO UPDATE
           SET oil = EXCLUDED.oil, commodity_id = EXCLUDED.commodity_id, analysis_date = EXCLUDED.analysis_date, quantity = EXCLUDED.quantity
           WHERE storage_certificates.source = 'excel'
         RETURNING id, tank_id, snapshot_on`,
        [
          profile.siteId, profile.plantId,
          part.map((r) => r.tankId), part.map((r) => r.commodity.code.toUpperCase()), part.map((r) => r.commodity.id),
          part.map((r) => r.date), part.map((r) => r.t.stockKg),
        ],
      )
      const idOf = new Map(cert.rows.map((c) => [`${c.tank_id}|${c.snapshot_on}`, c.id]))
      const ids = []
      const codes = []
      const values = []
      for (const r of part) {
        const id = idOf.get(`${r.tankId}|${r.date}`)
        if (!id) continue
        ids.push(id)
        if (r.t.ffa != null) { codes.push([id, 'lab.ffa', r.t.ffa]) }
        if (r.t.moistureImpurities != null) { codes.push([id, 'lab.mi', r.t.moistureImpurities]) }
      }
      for (const [id, code, value] of codes) values.push({ id, code, value })
      if (ids.length) {
        await client.query(`DELETE FROM certificate_parameters WHERE certificate_id = ANY($1::bigint[]) AND canonical_code IN ('lab.ffa', 'lab.mi')`, [ids])
        await client.query(
          `INSERT INTO certificate_parameters (certificate_id, canonical_code, numeric_value)
           SELECT * FROM unnest($1::bigint[], $2::text[], $3::numeric[])`,
          [values.map((v) => v.id), values.map((v) => v.code), values.map((v) => v.value)],
        )
      }
      certificates += ids.length
    }
    report.certificates = certificates

    // Capacity and bottom stock of a tank we just created, from the daily summary. Never overwrites a saved profile.
    if (input.daily?.tanks?.length) {
      let seeded = 0
      for (const d of input.daily.tanks) {
        const block = profile.blocks.find(
          (b) => !b.ignore && (b.tankCode.toUpperCase() === d.label.toUpperCase() || b.aliases.some((a) => a.toUpperCase() === d.label.toUpperCase())),
        )
        const tankId = block ? byCode.get(block.tankCode.toUpperCase()) : null
        if (!tankId || !(d.capacityKg > 0)) continue
        const res = await client.query(
          `INSERT INTO tank_profiles (tank_id, capacity, capacity_unit, bottom_stock, origin)
           VALUES ($1, $2, 'kg', $3, 'report') ON CONFLICT (tank_id) DO NOTHING`,
          [tankId, d.capacityKg, d.bottomStockKg ?? null],
        )
        seeded += res.rowCount
      }
      report.capacitySeeded = seeded
    }

    if (!apply) {
      await client.query('ROLLBACK')
      return report
    }

    const run = await client.query(
      `INSERT INTO report_ingest_runs (source_id, file_name, file_sha256, mode, status, range_from, range_to, detail, loaded_by, finished_at)
       VALUES ($1, $2, $3, $4, 'succeeded', $5, $6, $7::jsonb, $8, NOW()) RETURNING id`,
      [sourceId, input.file?.name ?? null, fileHash, mode, parsed.firstReportedOn, parsed.lastReportedOn, JSON.stringify(report), input.userId ?? null],
    )
    const runId = run.rows[0].id
    const history = plan.changes.flatMap((c) => c.diffs.map((d) => ({ ...c, ...d })))
    for (const part of chunks(history, CHUNK)) {
      await client.query(
        `INSERT INTO report_value_history (run_id, tank_id, recorded_on, metric, old_value, new_value)
         SELECT $1, u.tank_id, u.day, u.metric, u.old_value, u.new_value
         FROM unnest($2::text[], $3::date[], $4::text[], $5::numeric[], $6::numeric[]) AS u(tank_id, day, metric, old_value, new_value)`,
        [
          runId,
          part.map((h) => byCode.get(h.tankCode.toUpperCase())), part.map((h) => h.recordedOn),
          part.map((h) => METRIC_HISTORY[h.metric]), part.map((h) => h.from), part.map((h) => h.to),
        ],
      )
    }
    await client.query('UPDATE report_sources SET last_run_at = NOW(), last_run_ok = TRUE, last_error = NULL WHERE id = $1', [sourceId])
    await client.query('COMMIT')
    return { ...report, runId, sourceId }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
