import { Router } from 'express'
import { query } from '../db.js'
import { requireAny, requireAuth, requireSiteAccess, requireSiteModule } from '../access.js'
import { loadCatalog, tankIdsByCode } from '../catalog.js'
import { evaluateStorage, limitsFor, loadStorageRules, valuesFromTests } from '../qualityRules.js'
import { labParameters, labSamples } from '../domain/lab.js'
import { massToKg, stockFromGauge, stockFromProfile } from '../domain/stock.js'
import { assessStorage, oilFamilyOf, presentLogistics, presentTank } from '../domain/present.js'
import { gaugeMeta, liveSounding, loadGaugedTanks, newestReading } from '../tankgauging/live.js'
import { localDate } from '../tankgauging/rounds.js'
import { calendarDay, rejectBadDays } from '../dates.js'

const router = Router()

const NO_STOCK = { capacityKg: null, quantityKg: null, emptySpaceKg: null, loadableKg: null, levelRatio: null }

/** The stock figures one history point carries, named as the screens read them. */
function stockFields(stock) {
  return {
    capacityKg: stock.capacityKg ?? null,
    quantityKg: stock.quantityKg ?? null,
    emptySpaceKg: stock.emptySpaceKg ?? null,
    loadableKg: stock.loadableKg ?? null,
    fillRatio: stock.levelRatio ?? null,
  }
}

function num(value) {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function compareTanks(a, b) {
  const aTank = /^T\d+$/.test(a)
  const bTank = /^T\d+$/.test(b)
  if (aTank && bTank) return Number(a.slice(1)) - Number(b.slice(1))
  if (aTank) return -1
  if (bTank) return 1
  return a.localeCompare(b)
}

export async function siteOf(siteId) {
  const result = await query(
    `SELECT s.id, s.name, s.timezone, s.hub_code AS site_code,
            c.name AS company_name, COALESCE(c.hub_code, c.code) AS company_code
     FROM sites s JOIN companies c ON c.id = s.company_id
     WHERE s.id = $1`,
    [siteId],
  )
  return result.rows[0] ?? null
}

function soundingFrom(row) {
  return {
    roundIndex: row.round_index,
    recordedOn: row.recorded_on,
    tankId: row.tank_code,
    productName: row.product_name ?? '',
    soundingLevelM: num(row.level_m),
    temperatureC: num(row.temperature_c),
    operationalStatus: row.operational_status ?? '',
    massKg: num(row.mass_kg),
    densityKgM3: num(row.density_kg_m3),
    volumeLitre: num(row.volume_litre),
    readingAt: row.sampled_at ?? null,
    tankPk: row.tank_pk ?? null,
  }
}

/** Capacity and bottom stock, in kilograms, for tanks read by a gauge system. Keyed by tank id. */
async function loadGaugeProfiles(tankIds) {
  const out = new Map()
  if (tankIds.length === 0) return out
  const result = await query(
    'SELECT tank_id, capacity, capacity_unit, bottom_stock FROM tank_profiles WHERE tank_id = ANY($1::text[])',
    [tankIds],
  )
  for (const row of result.rows) {
    out.set(row.tank_id, {
      capacityKg: massToKg(num(row.capacity), row.capacity_unit),
      bottomStockKg: massToKg(num(row.bottom_stock), row.capacity_unit),
    })
  }
  return out
}

function labFrom(row) {
  return {
    tankId: row.tank_code,
    productName: row.product_name ?? '',
    analysisDate: row.analysis_date,
    snapshotOn: row.snapshot_on,
    temperatureC: num(row.temperature_c),
    parameters: labParameters(row.tests),
    samples: labSamples(row.tests),
    judged: row.judged ?? null,
    commodityId: row.commodity_id ?? null,
    limits: row.limits ?? [],
  }
}

/** What assessStorage needs from a lab row: the verdict, the limits broken, and the product's limits. */
export function labJudgement(lab) {
  return { ...(lab?.judged ?? {}), commodityId: lab?.commodityId ?? null, limits: lab?.limits ?? [] }
}

async function certificateLabs(siteId) {
  const result = await query(
    `SELECT t.code AS tank_code, c.oil AS product_name, c.analysis_date, c.snapshot_on, c.temperature_c, c.odor,
            COALESCE(c.commodity_id, a.commodity_id, al.commodity_id) AS commodity_id,
            p.canonical_code, p.numeric_value, p.text_value
     FROM storage_certificates c
     JOIN tanks t ON t.id = c.tank_id
     LEFT JOIN commodity_aliases a ON a.site_id = c.site_id AND a.source_text = c.oil
     LEFT JOIN commodity_aliases al ON al.site_id = c.site_id AND al.source_text = LOWER(c.oil)
     LEFT JOIN certificate_parameters p ON p.certificate_id = c.id
     WHERE c.site_id = $1
     ORDER BY c.snapshot_on, t.code`,
    [siteId],
  )
  const grouped = new Map()
  for (const row of result.rows) {
    const key = `${row.tank_code}|${row.snapshot_on}|${row.analysis_date}`
    if (!grouped.has(key)) grouped.set(key, { ...row, tests: [] })
    if (row.canonical_code) grouped.get(key).tests.push(row)
  }
  // Each result is judged against its commodity's storage limits for this site (Master > Commodities).
  const rules = await loadStorageRules({ query }, siteId)
  for (const row of grouped.values()) {
    row.judged = evaluateStorage(rules.get(row.commodity_id), valuesFromTests(row.tests, row.odor))
    row.limits = limitsFor(rules.get(row.commodity_id))
  }
  return [...grouped.values()]
}

function certificateAsOf(rows, day) {
  return rows
    .filter((lab) => lab.analysisDate && day && lab.analysisDate <= day)
    .sort((left, right) => (left.analysisDate ?? '').localeCompare(right.analysisDate ?? ''))
    .at(-1) ?? null
}

// Every route under /sites needs a session. The site in the URL must be one the user holds, and the
// data routes also need a right on a page that shows operational data.
router.use('/sites', requireAuth)
router.use('/sites', rejectBadDays)
router.use('/sites/:siteId', requireSiteAccess)
router.use(
  ['/sites/:siteId/snapshot', '/sites/:siteId/live', '/sites/:siteId/tanks', '/sites/:siteId/analytics', '/sites/:siteId/stock-history'],
  requireAny([['live-ops', 'view'], ['ops-analytics', 'view']]),
  requireSiteModule('live-ops'),
)

router.get('/sites', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT s.id, s.name, s.timezone, c.name AS "companyName"
       FROM sites s JOIN companies c ON c.id = s.company_id
       WHERE s.is_activated AND s.id = ANY($1::text[])
       ORDER BY s.name`,
      [req.sessionUser.sites.map((site) => site.id)],
    )
    res.json(result.rows)
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    res.json({
      companyName: site.company_name,
      companyCode: site.company_code,
      siteName: site.name,
      siteCode: site.site_code,
      timezone: site.timezone,
    })
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId/snapshot', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    const soundings = await query(
      `SELECT recorded_on, round_index FROM soundings WHERE site_id = $1`,
      [site.id],
    )
    const labs = await query(
      `SELECT snapshot_on, analysis_date FROM storage_certificates WHERE site_id = $1`,
      [site.id],
    )
    const logistics = await query(
      `SELECT sampled_on FROM logistics_events WHERE site_id = $1`,
      [site.id],
    )
    // A site read by a gauge system always has today: its tanks are read live, with rounds for earlier days.
    const gauged = await loadGaugedTanks({ query }, site.id)
    const liveDay = gauged.length ? localDate(new Date(), site.timezone) : null
    const liveAsOf = newestReading(gauged)
    const dates = [...new Set([...soundings.rows.map((row) => row.recorded_on), liveDay].filter(Boolean))].sort()
    const activity = new Set()
    for (const row of soundings.rows) if (row.recorded_on) activity.add(row.recorded_on)
    if (liveDay) activity.add(liveDay)
    for (const row of labs.rows) {
      if (row.snapshot_on) activity.add(row.snapshot_on)
      if (row.analysis_date) activity.add(row.analysis_date)
    }
    for (const row of logistics.rows) if (row.sampled_on) activity.add(row.sampled_on)
    const rounds = new Set(soundings.rows.map((row) => row.round_index))
    const period = dates.length ? `${dates[0]} – ${dates[dates.length - 1]}` : null
    res.json({
      dataSource: 'api',
      soundingAsOf: dates.at(-1) ?? null,
      soundingDates: dates,
      periodLabel: period,
      dataDates: [...activity].sort(),
      roundCount: rounds.size,
      liveAsOf: liveAsOf ? liveAsOf.toISOString() : null,
      // Whether any lab result exists for this site. Screens hide the lab area when it does not.
      hasLabData: labs.rows.length > 0,
    })
  } catch (error) {
    next(error)
  }
})

/**
 * The tanks of a site on one day, as Live Ops shows them: today live for a gauged site, otherwise the
 * latest day with data. `asked` is a date to look at instead. Also used by the management overview.
 */
export async function loadSiteTanks(site, asked = null) {
  const soundings = await query(
    `SELECT t.code AS tank_code, t.id AS tank_pk, s.recorded_on, s.round_index, s.product_name,
            s.level_m, s.temperature_c, s.operational_status, s.mass_kg, s.density_kg_m3, s.volume_litre, s.sampled_at
     FROM soundings s JOIN tanks t ON t.id = s.tank_id
     WHERE s.site_id = $1
     ORDER BY s.recorded_on, s.round_index`,
    [site.id],
  )
  const labs = { rows: await certificateLabs(site.id) }

  // A site read by a gauge system shows its tanks live for today and its daily rounds for earlier days.
  const gauged = await loadGaugedTanks({ query }, site.id)
  const gaugedByCode = new Map(gauged.map((row) => [row.code, row]))
  const today = gauged.length ? localDate(new Date(), site.timezone) : null

  const dates = [...new Set(soundings.rows.map((row) => row.recorded_on).filter(Boolean))].sort()
  const day = asked ?? today ?? dates.at(-1) ?? null
  const live = today != null && day === today
  const known = new Set([
    ...soundings.rows.map((row) => row.tank_code),
    ...labs.rows.map((row) => row.tank_code),
    ...gauged.map((row) => row.code),
  ])
  const thatDay = new Map()
  for (const row of soundings.rows) {
    if (row.recorded_on === day) thatDay.set(row.tank_code, soundingFrom(row))
  }
  if (live) for (const row of gauged) thatDay.set(row.code, liveSounding(row, day))

  const catalog = await loadCatalog()
  const idOf = await tankIdsByCode(site.id)
  const gaugeProfiles = await loadGaugeProfiles(gauged.map((row) => row.id))
  // Tanks reported by workbook carry their commodity group, since they have no gauge product to read it from.
  const reportGroups = new Map((await query("SELECT t.code, t.stock_group FROM tanks t JOIN plants p ON p.id = t.plant_id WHERE p.site_id = $1 AND t.source = 'excel' AND t.stock_group IS NOT NULL", [site.id])).rows.map((row) => [row.code, row.stock_group]))
  const massProfiles = await loadGaugeProfiles([...thatDay.values()].filter((row) => row.massKg != null && row.tankPk).map((row) => row.tankPk))
  const tanks = [...known].map((tankId) => {
    const sounding = thatDay.get(tankId) ?? {
      roundIndex: 0,
      recordedOn: day,
      tankId,
      productName: '',
      soundingLevelM: null,
      temperatureC: null,
      operationalStatus: '',
    }
    const lab = certificateAsOf(labs.rows.filter((row) => row.tank_code === tankId).map(labFrom), sounding.recordedOn)
    const meta = gaugedByCode.get(tankId)
    let stock = NO_STOCK
    if (meta) {
      // A gauged tank has its own mass, so no calibration table is used for it.
      if (sounding.massKg != null) {
        stock = stockFromGauge(sounding.massKg, gaugeProfiles.get(meta.id), {
          capacityLitre: num(meta.max_capacity_litre),
          volumeLitre: sounding.volumeLitre,
          densityKgM3: sounding.densityKgM3,
        })
      } else {
        // The gauge has no reading, but the tank still counts toward the group's capacity. The density
        // used is the last good one it reported, so the tank is listed as NO DATA instead of vanishing.
        const capacityKg = stockFromGauge(0, gaugeProfiles.get(meta.id), {
          capacityLitre: num(meta.max_capacity_litre),
          densityKgM3: num(meta.ref_density_kg_m3),
        }).capacityKg
        stock = { ...NO_STOCK, capacityKg }
      }
    } else if (sounding.massKg != null) {
      // A tank reported in mass (an Excel report site) has no level to calibrate from. Use the mass as given,
      // with the tank's own capacity and bottom stock.
      stock = stockFromGauge(sounding.massKg, massProfiles.get(sounding.tankPk ?? idOf.get(tankId)), {
        volumeLitre: sounding.volumeLitre,
        densityKgM3: sounding.densityKgM3,
      })
    } else {
      const profile = catalog.profiles.get(idOf.get(tankId))
      if (profile) stock = stockFromProfile(profile, catalog.tables, sounding.soundingLevelM, sounding.temperatureC, sounding.operationalStatus)
    }
    const present = presentTank(sounding, lab, stock, site.timezone)
    if (meta) return { ...present, ...gaugeMeta(meta, live ? 'live' : 'round', live ? meta.fetched_at : sounding.readingAt) }
    return reportGroups.has(tankId) ? { ...present, stockGroup: reportGroups.get(tankId) } : present
  })
  tanks.sort((a, b) => compareTanks(a.tankId, b.tankId))
  return { tanks, day, live }
}

router.get('/sites/:siteId/live/tanks', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    const asked = req.query.on === undefined || req.query.on === '' ? null : req.query.on
    res.json((await loadSiteTanks(site, asked)).tanks)
  } catch (error) {
    next(error)
  }
})

function currentLab(rows, from, to) {
  const filtered = rows.filter((lab) => {
    if (!from && !to) return true
    const day = lab.analysisDate
    if (day == null) return false
    if (from && day < from) return false
    if (to && day > to) return false
    return true
  })
  return filtered
    .sort((a, b) => {
      const analysis = (a.analysisDate ?? '').localeCompare(b.analysisDate ?? '')
      if (analysis !== 0) return analysis
      return (a.snapshotOn ?? '').localeCompare(b.snapshotOn ?? '')
    })
    .at(-1)
}

router.get('/sites/:siteId/live/logistics', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    const result = await query(
      `SELECT id, mode, name, commodity, direction, target_label, ffa, moisture,
              sampled_on, remark, sample_breach, detail_lines
       FROM logistics_events WHERE site_id = $1`,
      [site.id],
    )
    const rows = result.rows.map((row) => presentLogistics({
      id: row.id,
      mode: row.mode,
      name: row.name,
      commodity: row.commodity,
      direction: row.direction,
      targetLabel: row.target_label,
      ffa: num(row.ffa),
      moisture: num(row.moisture),
      sampledOn: row.sampled_on,
      remark: row.remark,
      sampleBreach: row.sample_breach,
      detailLines: row.detail_lines ?? [],
    }))
    rows.sort((a, b) => {
      if (a.routingLocked !== b.routingLocked) return a.routingLocked ? -1 : 1
      if (a.mode !== b.mode) return a.mode === 'vessel' ? -1 : 1
      return (b.sampledOn ?? '').localeCompare(a.sampledOn ?? '')
    })
    res.json(rows)
  } catch (error) {
    next(error)
  }
})

/** One tank's readings over time, with the capacity at each point. Also used by the management overview. */
/** Sounding rows with what stock needs, for one tank or every tank of a site, optionally between two days. */
async function historyRows(siteId, { tankId = null, from = null, to = null } = {}) {
  const result = await query(
    `SELECT t.id AS tank_pk, t.code AS tank_code, s.recorded_on, s.round_index, s.level_m, s.temperature_c,
            s.operational_status, s.mass_kg, s.density_kg_m3, s.volume_litre,
            p.capacity, p.capacity_unit, p.bottom_stock, i.max_capacity_litre
     FROM soundings s JOIN tanks t ON t.id = s.tank_id
     LEFT JOIN tank_profiles p ON p.tank_id = t.id
     LEFT JOIN tank_gauging_info i ON i.tank_id = t.id
     WHERE s.site_id = $1
       AND ($2::text IS NULL OR t.code = $2)
       AND ($3::date IS NULL OR s.recorded_on >= $3)
       AND ($4::date IS NULL OR s.recorded_on <= $4)
     ORDER BY t.code, s.recorded_on, s.round_index`,
    [siteId, tankId, from, to],
  )
  return result.rows
}

/**
 * One history point with its stock worked out on the server, gauge or manual, from this site's own
 * calibration. The browser no longer needs calibration tables, and one tank code at two sites cannot mix.
 */
function pointFromRow(row, catalog) {
  let stock = NO_STOCK
  const massKg = num(row.mass_kg)
  if (massKg != null) {
    stock = stockFromGauge(
      massKg,
      { capacityKg: massToKg(num(row.capacity), row.capacity_unit), bottomStockKg: massToKg(num(row.bottom_stock), row.capacity_unit) },
      { capacityLitre: num(row.max_capacity_litre), volumeLitre: num(row.volume_litre), densityKgM3: num(row.density_kg_m3) },
    )
  } else {
    const profile = catalog.profiles.get(row.tank_pk)
    if (profile) stock = stockFromProfile(profile, catalog.tables, num(row.level_m), num(row.temperature_c), row.operational_status ?? '')
  }
  return {
    roundIndex: row.round_index,
    recordedOn: row.recorded_on,
    soundingLevelM: num(row.level_m),
    temperatureC: num(row.temperature_c),
    operationalStatus: row.operational_status ?? '',
    massKg,
    ...stockFields(stock),
    storageVerdict: 'spec-pending',
  }
}

/** Today's point for a gauged tank, from its latest reading. It is newer than any round. */
async function livePoint(gauged, today) {
  const sounding = liveSounding(gauged, today)
  const profile = (await loadGaugeProfiles([gauged.id])).get(gauged.id)
  const gauge = {
    capacityLitre: num(gauged.max_capacity_litre),
    volumeLitre: sounding.volumeLitre,
    densityKgM3: sounding.densityKgM3 ?? num(gauged.ref_density_kg_m3),
  }
  const stock = sounding.massKg != null
    ? stockFromGauge(sounding.massKg, profile, gauge)
    : { ...NO_STOCK, capacityKg: stockFromGauge(0, profile, gauge).capacityKg }
  return {
    roundIndex: 0,
    recordedOn: today,
    soundingLevelM: sounding.soundingLevelM,
    temperatureC: sounding.temperatureC,
    operationalStatus: sounding.operationalStatus,
    massKg: sounding.massKg,
    ...stockFields(stock),
    storageVerdict: 'spec-pending',
  }
}

/** One tank's readings over time, with the capacity at each point. Also used by the management overview. */
export async function loadTankHistory(siteId, tankId) {
  const catalog = await loadCatalog()
  const points = (await historyRows(siteId, { tankId })).map((row) => pointFromRow(row, catalog))
  const site = await siteOf(siteId)
  const gauged = site ? (await loadGaugedTanks({ query }, site.id)).find((row) => row.code === tankId) : null
  if (gauged) points.push(await livePoint(gauged, localDate(new Date(), site.timezone)))
  return points
}

/**
 * Every tank of a site with its daily readings between two days (inclusive), in one query. A gauged
 * site also gets today's live reading when today is in the range. Feeds the stock movement views.
 */
export async function loadSiteHistory(site, from, to) {
  const catalog = await loadCatalog()
  const byTank = new Map()
  for (const row of await historyRows(site.id, { from, to })) {
    if (!byTank.has(row.tank_code)) byTank.set(row.tank_code, [])
    byTank.get(row.tank_code).push(pointFromRow(row, catalog))
  }
  const today = localDate(new Date(), site.timezone)
  if ((!from || today >= from) && (!to || today <= to)) {
    for (const gauged of await loadGaugedTanks({ query }, site.id)) {
      const points = byTank.get(gauged.code) ?? []
      // The live reading replaces today's round, if one was already written.
      byTank.set(gauged.code, [...points.filter((point) => point.recordedOn !== today), await livePoint(gauged, today)])
    }
  }
  return [...byTank.entries()].map(([tankId, points]) => ({ tankId, points }))
}

/** One tank's lab results over time, newest analysis per day, judged against its product's limits. */
export async function loadTankLabs(site, tankId) {
  const rows = (await certificateLabs(site.id)).filter((row) => row.tank_code === tankId)
  const byAnalysis = new Map()
  for (const row of rows) {
    const lab = labFrom({ ...row, tank_code: tankId })
    byAnalysis.set(lab.analysisDate ?? lab.snapshotOn ?? tankId, lab)
  }
  const series = [...byAnalysis.values()].sort((a, b) => (a.analysisDate ?? '').localeCompare(b.analysisDate ?? ''))
  return series.map((lab) => {
    const quality = assessStorage(oilFamilyOf(lab.productName), lab.parameters, lab.analysisDate, site.timezone, labJudgement(lab))
    return {
      snapshotOn: lab.snapshotOn,
      analysisDate: lab.analysisDate,
      parameters: quality.parameters,
      samples: lab.samples,
      storageVerdict: quality.storageVerdict,
    }
  })
}

/** A real day as YYYY-MM-DD, or null (2026-02-30 is not one). */
const isoDay = calendarDay

// Every tank's daily stock between two days, for the Commodity Stock Movement section.
router.get('/sites/:siteId/stock-history', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    const from = isoDay(req.query.from)
    const to = isoDay(req.query.to)
    if (!from || !to || from > to) return res.status(400).json({ error: 'invalid_range' })
    res.json(await loadSiteHistory(site, from, to))
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId/tanks/:tankId/soundings', async (req, res, next) => {
  try {
    res.json(await loadTankHistory(req.params.siteId, req.params.tankId))
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId/tanks/:tankId/labs', async (req, res, next) => {
  try {
    const site = await siteOf(req.params.siteId)
    if (!site) return res.status(404).json({ error: 'Site not found' })
    res.json(await loadTankLabs(site, req.params.tankId))
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId/analytics/summary', async (req, res, next) => {
  try {
    const siteId = req.params.siteId
    const tankId = req.query.tankId || null
    const soundings = await query(
      `SELECT t.code AS tank_code, s.recorded_on, s.round_index, s.level_m, s.temperature_c
       FROM soundings s JOIN tanks t ON t.id = s.tank_id
       WHERE s.site_id = $1 AND ($2::text IS NULL OR t.code = $2)
       ORDER BY s.recorded_on, s.round_index`,
      [siteId, tankId],
    )
    let rows = soundings.rows
    if (!tankId) {
      const byTank = new Map()
      for (const row of rows) {
        const previous = byTank.get(row.tank_code)
        if (!previous || (row.recorded_on ?? '') >= (previous.recorded_on ?? '')) byTank.set(row.tank_code, row)
      }
      rows = [...byTank.values()]
    }
    const logistics = await query(
      `SELECT commodity, direction, ffa, moisture, sample_breach FROM logistics_events WHERE site_id = $1`,
      [siteId],
    )
    const judged = logistics.rows
      .map((row) => presentLogistics({
        id: '',
        mode: 'truck',
        name: '',
        commodity: row.commodity,
        direction: row.direction,
        targetLabel: null,
        ffa: num(row.ffa),
        moisture: num(row.moisture),
        sampledOn: null,
        remark: null,
        sampleBreach: row.sample_breach,
        detailLines: [],
      }))
      .filter((item) => item.oilFamily === 'CPO' && item.verdict !== 'spec-pending')
    const passed = judged.filter((item) => item.verdict === 'pass').length
    res.json({
      tankId,
      averageLevelM: average(rows.map((row) => num(row.level_m))),
      averageTempC: average(rows.map((row) => num(row.temperature_c))),
      throughputTon: null,
      approvalRate: tankId || judged.length === 0 ? null : passed / judged.length,
      approvalScope: tankId || judged.length === 0 ? null : 'inbound-cpo',
    })
  } catch (error) {
    next(error)
  }
})

router.get('/sites/:siteId/analytics/movements', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT commodity, direction FROM analytics_movements WHERE site_id = $1`,
      [req.params.siteId],
    )
    const totals = new Map()
    for (const movement of result.rows) {
      const row = totals.get(movement.commodity) ?? {
        commodity: movement.commodity,
        inbound: 0,
        outbound: 0,
        unknown: 0,
      }
      if (movement.direction === 'inbound') row.inbound += 1
      else if (movement.direction === 'outbound') row.outbound += 1
      else row.unknown += 1
      totals.set(movement.commodity, row)
    }
    const body = [...totals.values()].sort(
      (a, b) => (b.inbound + b.outbound + b.unknown) - (a.inbound + a.outbound + a.unknown),
    )
    res.json(body)
  } catch (error) {
    next(error)
  }
})

function average(values) {
  const nums = values.filter((value) => value != null)
  if (nums.length === 0) return null
  return nums.reduce((sum, value) => sum + value, 0) / nums.length
}

export default router
