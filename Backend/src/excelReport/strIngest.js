/**
 * Load parsed STR day sheets (see strParse.js) into the database.
 *
 * Tanks are matched to the plant's tanks by code. A STR row with no tank in the plant is skipped and listed: the
 * STR never creates tanks. What lands:
 *   - report_snapshots        what the STR said per tank and day (cargo, level, temperature, quantity), always
 *   - storage_certificates    one per tank and day that has quality (source 'excel', the STR cargo in `oil`)
 *   - certificate_parameters  each test; a top and bottom pair as code.top and code.bottom
 *   - soundings               only when the quantity source is "manual", and only where the gauge has no round that
 *                             day, so a manual load never overwrites the gauge
 * One transaction per file; apply = false does everything, returns the same report, and rolls back.
 * A past value that a later file changes is checked first, like ingest.js: older than the revision window needs
 * allowRevisions, and the old value is kept in report_value_history.
 */
import { daysBetween } from './ingest.js'
import { sha256 } from './readWorkbook.js'
import { flattenReading } from './strParse.js'

const CHUNK = 400
const EPSILON = { stock_kg: 0.001, other: 1e-6 }

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

const sameNumber = (a, b, eps) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) <= eps)

/** Pure. Compare readings from the file with what the database holds, per tank, day and metric. */
export function planStrChanges(existing, readings, { today, revisionWindowDays }) {
  const counts = { new: 0, unchanged: 0, changed: 0 }
  const changes = []
  const outsideWindow = []
  for (const r of readings) {
    const before = existing.get(`${r.tankCode}|${r.date}`)
    if (!before) {
      counts.new += 1
      continue
    }
    const diffs = []
    for (const [metric, now] of r.flat) {
      const was = before.get(metric)
      if (!was) {
        diffs.push({ metric, from: null, to: now.n ?? now.t })
        continue
      }
      if (now.n != null) {
        if (!sameNumber(was.n, now.n, metric === 'stock_kg' ? EPSILON.stock_kg : EPSILON.other)) diffs.push({ metric, from: was.n ?? was.t, to: now.n })
      } else if (was.t !== now.t) {
        diffs.push({ metric, from: was.n ?? was.t, to: now.t })
      }
    }
    if (!diffs.length) {
      counts.unchanged += 1
      continue
    }
    counts.changed += 1
    const change = { tankCode: r.tankCode, recordedOn: r.date, diffs, ageDays: daysBetween(r.date, today) }
    changes.push(change)
    if (change.ageDays > revisionWindowDays) outsideWindow.push(change)
  }
  return { counts, changes, outsideWindow }
}

async function loadExisting(db, sourceId, plantId, from, to) {
  const existing = new Map()
  const snaps = await db.query(
    `SELECT t.code, s.recorded_on, s.quantity_kg
     FROM report_snapshots s JOIN tanks t ON t.id = s.tank_id
     WHERE s.source_id = $1 AND s.recorded_on BETWEEN $2 AND $3`,
    [sourceId, from, to],
  )
  for (const row of snaps.rows) {
    existing.set(`${String(row.code).toUpperCase()}|${row.recorded_on}`, new Map([['stock_kg', { n: row.quantity_kg == null ? null : Number(row.quantity_kg), t: null }]]))
  }
  const params = await db.query(
    `SELECT t.code, c.snapshot_on, p.canonical_code, p.numeric_value, p.text_value
     FROM storage_certificates c
     JOIN tanks t ON t.id = c.tank_id
     JOIN certificate_parameters p ON p.certificate_id = c.id
     WHERE c.plant_id = $1 AND c.source = 'excel' AND c.revision = 1 AND c.snapshot_on BETWEEN $2 AND $3`,
    [plantId, from, to],
  )
  for (const row of params.rows) {
    const entry = existing.get(`${String(row.code).toUpperCase()}|${row.snapshot_on}`)
    if (entry) entry.set(row.canonical_code, { n: row.numeric_value == null ? null : Number(row.numeric_value), t: row.text_value ?? null })
  }
  return existing
}

/** What the gauge holds for the same tanks and days: the first round of the day, in kg. */
async function loadGauge(db, plantId, from, to) {
  const res = await db.query(
    `SELECT DISTINCT ON (s.tank_id, s.recorded_on) t.code, s.recorded_on, s.mass_kg
     FROM soundings s JOIN tanks t ON t.id = s.tank_id
     WHERE s.plant_id = $1 AND s.source = 'atg' AND s.mass_kg IS NOT NULL AND s.recorded_on BETWEEN $2 AND $3
     ORDER BY s.tank_id, s.recorded_on, s.round_index`,
    [plantId, from, to],
  )
  return new Map(res.rows.map((r) => [`${String(r.code).toUpperCase()}|${r.recorded_on}`, Number(r.mass_kg)]))
}

/**
 * @param {import('pg').Pool} pool
 * @param {object} input profile (daySheets, plantId set), parsed (parseStrWorkbook), file, mode, today, apply,
 *   allowRevisions, force, quantitySource ('atg' | 'manual', default from the profile), userId
 */
export async function ingestStrReport(pool, input) {
  const { profile, parsed, mode, today } = input
  const apply = Boolean(input.apply)
  const quantitySource = input.quantitySource ?? profile.quantity.source
  if (!profile.plantId) throw new Error('The profile has no plantId. Set it to the plant of the site (Master, Plant).')
  const plainHash = input.file?.sha256 ?? (input.file?.buffer ? sha256(input.file.buffer) : null)
  // The same file loaded with the other quantity source is a different load, not a repeat.
  const fileHash = plainHash && quantitySource === 'manual' ? `${plainHash}#manual` : plainHash

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const plant = await client.query('SELECT id FROM plants WHERE id = $1 AND site_id = $2', [profile.plantId, profile.siteId])
    if (!plant.rows[0]) throw new Error(`Plant ${profile.plantId} is not a plant of site ${profile.siteId}`)

    const source = await client.query(
      `INSERT INTO report_sources (site_id, plant_id, name, profile, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (site_id, name) DO UPDATE SET plant_id = EXCLUDED.plant_id, profile = EXCLUDED.profile, updated_at = NOW()
       RETURNING id`,
      [profile.siteId, profile.plantId, profile.name, JSON.stringify(profile), input.userId ?? null],
    )
    const sourceId = source.rows[0].id

    const tankRows = await client.query('SELECT id, code FROM tanks WHERE plant_id = $1', [profile.plantId])
    const byCode = new Map(tankRows.rows.map((r) => [String(r.code).toUpperCase(), r.id]))
    const alias = (code) => profile.tankAliases[code] ?? code

    const days = parsed.days
    const readings = []
    const unmatched = new Map()
    for (const day of days) {
      for (const t of day.tanks) {
        const code = alias(t.tankCode).toUpperCase()
        const tankId = byCode.get(code)
        if (!tankId) {
          const u = unmatched.get(t.tankCode) ?? { code: t.sourceCode, cargo: t.cargo, days: 0 }
          u.days += 1
          unmatched.set(t.tankCode, u)
          continue
        }
        readings.push({ tankId, tankCode: code, date: day.recordedOn, sheet: day.sheet, t, flat: flattenReading(t) })
      }
    }

    const report = {
      status: 'succeeded',
      applied: apply,
      layout: 'daySheets',
      quantitySource,
      range: { from: parsed.firstReportedOn, to: parsed.lastReportedOn },
      days: days.length,
      readings: readings.length,
      tanksCreated: [],
      unmatched: [...unmatched.values()].sort((a, b) => b.days - a.days),
      stats: parsed.stats,
      warnings: parsed.warnings.slice(0, 50),
      warningCount: parsed.warnings.length,
    }
    if (!days.length || !readings.length) {
      await client.query('ROLLBACK')
      return { ...report, status: 'nothing_to_load' }
    }

    const existing = await loadExisting(client, sourceId, profile.plantId, parsed.firstReportedOn, parsed.lastReportedOn)
    const plan = planStrChanges(existing, readings, { today, revisionWindowDays: profile.rules.revisionWindowDays })
    report.plan = { counts: plan.counts, changed: plan.changes.slice(0, 50), outsideWindow: plan.outsideWindow.length }

    // The STR next to the gauge, for the preview only: it never blocks a load.
    const gauge = await loadGauge(client, profile.plantId, parsed.firstReportedOn, parsed.lastReportedOn)
    let both = 0
    let differ = 0
    for (const r of readings) {
      const g = gauge.get(`${r.tankCode}|${r.date}`)
      if (g == null) continue
      both += 1
      if (Math.abs(g - r.t.quantityKg) > Math.max(1000, 0.02 * Math.max(g, r.t.quantityKg))) differ += 1
    }
    report.gaugeCompared = { days: both, differing: differ }
    const latest = days[days.length - 1].recordedOn
    report.latest = {
      date: latest,
      tanks: readings
        .filter((r) => r.date === latest)
        .map((r) => ({
          tankCode: r.tankCode,
          cargo: r.t.cargo,
          section: r.t.section,
          strKg: r.t.quantityKg,
          gaugeKg: gauge.get(`${r.tankCode}|${r.date}`) ?? null,
          quality: r.t.quality.map((q) => ({
            code: q.code, label: q.label, kind: q.kind,
            value: q.kind === 'single' ? q.value : null, top: q.kind === 'sample' ? q.top : null,
            bottom: q.kind === 'sample' ? q.bottom : null, text: q.kind === 'text' ? q.raw : null,
          })),
        })),
    }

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

    // What the STR said, always.
    for (const part of chunks(readings, CHUNK)) {
      await client.query(
        `INSERT INTO report_snapshots (source_id, tank_id, recorded_on, sheet_name, cargo, capacity_kg, level, temperature_c, quantity_kg, raw)
         SELECT $1, u.tank_id, u.day, u.sheet, u.cargo, u.capacity, u.level, u.temp, u.qty, u.raw::jsonb
         FROM unnest($2::text[], $3::date[], $4::text[], $5::text[], $6::numeric[], $7::numeric[], $8::numeric[], $9::numeric[], $10::text[])
           AS u(tank_id, day, sheet, cargo, capacity, level, temp, qty, raw)
         ON CONFLICT (source_id, tank_id, recorded_on) DO UPDATE
           SET sheet_name = EXCLUDED.sheet_name, cargo = EXCLUDED.cargo, capacity_kg = EXCLUDED.capacity_kg, level = EXCLUDED.level,
               temperature_c = EXCLUDED.temperature_c, quantity_kg = EXCLUDED.quantity_kg, raw = EXCLUDED.raw, updated_at = NOW()`,
        [
          sourceId,
          part.map((r) => r.tankId), part.map((r) => r.date), part.map((r) => r.sheet), part.map((r) => r.t.cargo),
          part.map((r) => r.t.capacityKg), part.map((r) => r.t.level), part.map((r) => r.t.temperatureC), part.map((r) => r.t.quantityKg),
          part.map((r) => JSON.stringify({ row: r.t.row, onProgressKg: r.t.onProgressKg ?? null, quality: Object.fromEntries(r.t.quality.map((q) => [q.label, q.raw ?? q.value ?? null])) })),
        ],
      )
    }

    // Manual quantity: stock for days the gauge has no reading. The gauge is never overwritten.
    if (quantitySource === 'manual') {
      let written = 0
      for (const part of chunks(readings, CHUNK)) {
        const res = await client.query(
          `INSERT INTO soundings (site_id, plant_id, tank_id, submission_id, recorded_on, round_index, product_name, commodity_id, mass_kg, source, operational_status)
           SELECT $1, $2, u.tank_id, NULL, u.day, 1, u.cargo, NULL, u.qty, 'excel', ''
           FROM unnest($3::text[], $4::date[], $5::text[], $6::numeric[]) AS u(tank_id, day, cargo, qty)
           WHERE NOT EXISTS (
             SELECT 1 FROM soundings g WHERE g.tank_id = u.tank_id AND g.recorded_on = u.day AND g.source = 'atg'
           )
           ON CONFLICT (tank_id, recorded_on, round_index) DO UPDATE SET product_name = EXCLUDED.product_name, mass_kg = EXCLUDED.mass_kg
             WHERE soundings.source = 'excel'
           RETURNING id`,
          [profile.siteId, profile.plantId, part.map((r) => r.tankId), part.map((r) => r.date), part.map((r) => r.t.cargo), part.map((r) => r.t.quantityKg)],
        )
        written += res.rowCount
      }
      report.soundings = written
      report.keptGauge = readings.length - written
    }

    // Quality: one certificate per tank and day that carries a test.
    const withQuality = readings.filter((r) => r.flat.size > 1)
    let certificates = 0
    for (const part of chunks(withQuality, CHUNK)) {
      const cert = await client.query(
        `INSERT INTO storage_certificates (site_id, plant_id, tank_id, submission_id, oil, commodity_id, analysis_date, snapshot_on, revision, capacity, quantity, temperature_c, source)
         SELECT $1, $2, u.tank_id, NULL, u.oil, NULL, u.day, u.day, 1, u.capacity, u.qty, u.temp, 'excel'
         FROM unnest($3::text[], $4::text[], $5::date[], $6::numeric[], $7::numeric[], $8::numeric[]) AS u(tank_id, oil, day, capacity, qty, temp)
         ON CONFLICT (tank_id, snapshot_on, revision) DO UPDATE
           SET oil = EXCLUDED.oil, analysis_date = EXCLUDED.analysis_date, capacity = EXCLUDED.capacity, quantity = EXCLUDED.quantity,
               temperature_c = EXCLUDED.temperature_c
           WHERE storage_certificates.source = 'excel'
         RETURNING id, tank_id, snapshot_on`,
        [
          profile.siteId, profile.plantId,
          part.map((r) => r.tankId), part.map((r) => r.t.cargo), part.map((r) => r.date),
          part.map((r) => r.t.capacityKg), part.map((r) => r.t.quantityKg), part.map((r) => r.t.temperatureC),
        ],
      )
      const idOf = new Map(cert.rows.map((c) => [`${c.tank_id}|${c.snapshot_on}`, c.id]))
      const ids = []
      const codes = []
      const nums = []
      const texts = []
      for (const r of part) {
        const id = idOf.get(`${r.tankId}|${r.date}`)
        if (!id) continue
        certificates += 1
        for (const [code, v] of r.flat) {
          if (code === 'stock_kg') continue
          ids.push(id)
          codes.push(code)
          nums.push(v.n)
          texts.push(v.t)
        }
      }
      if (ids.length) {
        // An upsert, so a value the file leaves blank this time never erases a result already saved.
        await client.query(
          `INSERT INTO certificate_parameters (certificate_id, canonical_code, numeric_value, text_value)
           SELECT * FROM unnest($1::bigint[], $2::text[], $3::numeric[], $4::text[])
           ON CONFLICT (certificate_id, canonical_code) DO UPDATE SET numeric_value = EXCLUDED.numeric_value, text_value = EXCLUDED.text_value`,
          [ids, codes, nums, texts],
        )
      }
    }
    report.certificates = certificates

    if (!apply) {
      await client.query('ROLLBACK')
      return report
    }

    const run = await client.query(
      `INSERT INTO report_ingest_runs (source_id, file_name, file_sha256, mode, status, range_from, range_to, detail, loaded_by, finished_at)
       VALUES ($1, $2, $3, $4, 'succeeded', $5, $6, $7::jsonb, $8, NOW()) RETURNING id`,
      [sourceId, input.file?.name ?? null, fileHash, mode, parsed.firstReportedOn, parsed.lastReportedOn, JSON.stringify({ ...report, latest: undefined }), input.userId ?? null],
    )
    const runId = run.rows[0].id
    await client.query('UPDATE report_snapshots SET run_id = $1 WHERE source_id = $2 AND tank_id = ANY($3::text[]) AND recorded_on BETWEEN $4 AND $5', [
      runId, sourceId, [...new Set(readings.map((r) => r.tankId))], parsed.firstReportedOn, parsed.lastReportedOn,
    ])
    const history = plan.changes.flatMap((c) => c.diffs.map((d) => ({ ...c, ...d })))
    for (const part of chunks(history, CHUNK)) {
      const isText = (v) => typeof v === 'string'
      await client.query(
        `INSERT INTO report_value_history (run_id, tank_id, recorded_on, metric, old_value, new_value, old_text, new_text)
         SELECT $1, u.tank_id, u.day, u.metric, u.old_value, u.new_value, u.old_text, u.new_text
         FROM unnest($2::text[], $3::date[], $4::text[], $5::numeric[], $6::numeric[], $7::text[], $8::text[])
           AS u(tank_id, day, metric, old_value, new_value, old_text, new_text)`,
        [
          runId,
          part.map((h) => byCode.get(h.tankCode)), part.map((h) => h.recordedOn), part.map((h) => h.metric),
          part.map((h) => (isText(h.from) ? null : h.from)), part.map((h) => (isText(h.to) ? null : h.to)),
          part.map((h) => (isText(h.from) ? h.from : null)), part.map((h) => (isText(h.to) ? h.to : null)),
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
