import express, { Router } from 'express'
import { pool } from '../db.js'
import { requireAuth, requirePermission, requireSiteAccess } from '../access.js'
import { ParseRefused } from '../excelReport/isolated.js'
import { loadWorkbook } from '../excelReport/service.js'
import { validateProfile } from '../excelReport/profile.js'
import { looksLikeXlsx, MAX_WORKBOOK_BYTES } from '../excelReport/readWorkbook.js'

const router = Router({ mergeParams: true })

// A session, the page right, and a site the user holds. A site PIC loads only their own site.
router.use(requireAuth, requirePermission('excel-reports', 'view'), requireSiteAccess)
const edit = requirePermission('excel-reports', 'edit')

// The workbook is the request body as is (no multipart), so no upload library is needed.
const rawBody = express.raw({ type: 'application/octet-stream', limit: MAX_WORKBOOK_BYTES })

function toSource(row) {
  const profile = row.profile ?? {}
  return {
    id: Number(row.id),
    siteId: row.site_id,
    plantId: row.plant_id,
    name: row.name,
    enabled: row.enabled,
    lastRunAt: row.last_run_at,
    lastRunOk: row.last_run_ok,
    lastError: row.last_error,
    summary: {
      layout: profile.layout ?? 'dateColumn',
      quantitySource: profile.quantity?.source ?? null,
      dateCell: profile.dateCell ?? null,
      formCode: profile.formCode ?? null,
      sheet: profile.sheet,
      dateColumn: profile.dateColumn,
      commodityId: profile.commodityId,
      unit: profile.unit,
      loadFrom: profile.rules?.loadFrom ?? null,
      revisionWindowDays: profile.rules?.revisionWindowDays ?? null,
      filePattern: profile.filePattern ?? null,
      blocks: (profile.blocks ?? []).map((b) => ({
        startColumn: b.startColumn,
        ignore: Boolean(b.ignore),
        sourceLabel: b.sourceLabel ?? null,
        tankCode: b.tankCode ?? null,
        aliases: b.aliases ?? [],
        commodityId: b.commodityId ?? profile.commodityId ?? null,
      })),
    },
    profile,
  }
}

async function sourceOf(req) {
  const id = Number(req.params.sourceId)
  if (!Number.isInteger(id)) return null
  const r = await pool.query('SELECT * FROM report_sources WHERE id = $1 AND site_id = $2', [id, req.params.siteId])
  return r.rows[0] ?? null
}

router.get('/', async (req, res, next) => {
  try {
    const r = await pool.query('SELECT * FROM report_sources WHERE site_id = $1 ORDER BY name', [req.params.siteId])
    res.json(r.rows.map(toSource))
  } catch (error) {
    next(error)
  }
})

// Create or replace the mapping profile. The mapping decides which cells become stock, so it is an
// Administrator's change, not every uploader's.
router.put('/profile', edit, async (req, res, next) => {
  try {
    if (!req.sessionUser.isAdministrator) return res.status(403).json({ error: 'only_administrator_can_change_profile' })
    const body = req.body ?? {}
    let profile
    try {
      profile = validateProfile({ ...body.profile, siteId: req.params.siteId, plantId: body.plantId })
    } catch (error) {
      if (error.code === 'invalid_profile') return res.status(400).json({ error: 'invalid_profile', problems: error.errors })
      throw error
    }
    if (!profile.plantId) return res.status(400).json({ error: 'invalid_profile', problems: ['plantId is required'] })
    const plant = await pool.query('SELECT 1 FROM plants WHERE id = $1 AND site_id = $2', [profile.plantId, req.params.siteId])
    if (!plant.rows[0]) return res.status(400).json({ error: 'plant_not_in_site' })
    const saved = await pool.query(
      `INSERT INTO report_sources (site_id, plant_id, name, profile, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (site_id, name) DO UPDATE SET plant_id = EXCLUDED.plant_id, profile = EXCLUDED.profile,
         updated_at = NOW(), updated_by = EXCLUDED.updated_by
       RETURNING *`,
      [req.params.siteId, profile.plantId, profile.name, JSON.stringify(profile), req.sessionUser.id],
    )
    res.json(toSource(saved.rows[0]))
  } catch (error) {
    next(error)
  }
})

router.get('/:sourceId/runs', async (req, res, next) => {
  try {
    const source = await sourceOf(req)
    if (!source) return res.status(404).json({ error: 'not_found' })
    const r = await pool.query(
      `SELECT r.id, r.file_name, r.mode, r.status, r.range_from, r.range_to, r.detail, r.started_at, u.display_name AS loaded_by
       FROM report_ingest_runs r LEFT JOIN users u ON u.id = r.loaded_by
       WHERE r.source_id = $1 ORDER BY r.id DESC LIMIT 30`,
      [source.id],
    )
    res.json(
      r.rows.map((row) => ({
        id: Number(row.id),
        fileName: row.file_name,
        mode: row.mode,
        status: row.status,
        rangeFrom: row.range_from,
        rangeTo: row.range_to,
        startedAt: row.started_at,
        loadedBy: row.loaded_by,
        readings: row.detail?.readings ?? null,
        message: row.detail?.message ?? null,
      })),
    )
  } catch (error) {
    next(error)
  }
})

async function handleUpload(req, res, next, apply) {
  try {
    const source = await sourceOf(req)
    if (!source) return res.status(404).json({ error: 'not_found' })
    if (!source.enabled) return res.status(409).json({ error: 'source_disabled' })
    const buffer = req.body
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return res.status(400).json({ error: 'file_required' })
    if (!looksLikeXlsx(buffer)) return res.status(400).json({ error: 'not_xlsx' })
    const fileName = decodeURIComponent(String(req.get('x-file-name') ?? 'workbook.xlsx')).slice(0, 200)
    const result = await loadWorkbook(pool, source, buffer, {
      fileName,
      mode: 'upload',
      apply,
      allowRevisions: apply && req.query.allowRevisions === '1',
      force: apply && req.query.force === '1',
      quantitySource: ['atg', 'manual'].includes(req.query.quantity) ? req.query.quantity : undefined,
      userId: req.sessionUser.id,
    })
    // A rejected workbook is the person's to fix (wrong file, shifted sheet): 422 with the reasons.
    res.status(result.status === 'rejected' ? 422 : 200).json(result)
  } catch (error) {
    // Too many workbooks being read at once: the person retries, nothing is wrong with their file.
    if (error instanceof ParseRefused) return res.status(429).json({ error: error.code, message: error.message })
    next(error)
  }
}

// Preview: parse and compare with the database, write nothing.
router.post('/:sourceId/preview', edit, rawBody, (req, res, next) => handleUpload(req, res, next, false))
// Apply: the same file again, saved. The browser still holds it, so nothing is kept on the server between the two.
router.post('/:sourceId/apply', edit, rawBody, (req, res, next) => handleUpload(req, res, next, true))

export default router
