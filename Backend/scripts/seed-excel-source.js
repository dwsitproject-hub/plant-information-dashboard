#!/usr/bin/env node
/**
 * Onboard a site to Excel report loading: store its mapping (from a profile file) as a report source, so the
 * "Excel report load" screen shows it. Checks the site, the plant and the commodity first.
 *
 *   node scripts/seed-excel-source.js --profile=scripts/excel-profiles/palembang.json --site-id=SITE-0014 --plant-id=<plant id>
 *   (add --apply to write; without it, it only checks and says what it would do)
 *
 * Safe to run again: it updates the stored mapping of the same source. Run it on each server (staging, production).
 * The mapping itself can then be refined on the screen by an Administrator.
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { mappingFingerprint } from '../src/excelReport/folder.js'
import { validateProfile } from '../src/excelReport/profile.js'

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=')
  return [k, v.length ? v.join('=') : true]
}))
const fail = (m) => { console.error(m); process.exit(1) }
if (!args.profile || !args['site-id']) fail('Usage: seed-excel-source.js --profile=<file> --site-id=<site id> [--plant-id=<plant id>] [--apply]')
if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set')

let profile
try {
  const raw = JSON.parse(fs.readFileSync(path.resolve(String(args.profile)), 'utf8'))
  profile = validateProfile({ ...raw, siteId: args['site-id'], plantId: args['plant-id'] ?? raw.plantId })
} catch (error) {
  fail(`Profile problem: ${error.errors ? error.errors.join('; ') : error.message}`)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  const site = (await pool.query('SELECT id, name FROM sites WHERE id = $1', [profile.siteId])).rows[0]
  if (!site) fail(`Site ${profile.siteId} does not exist here. Pull it from DataHub first (Administration, DataHub).`)
  console.log(`Site:      ${site.id} ${site.name}`)

  const plants = (await pool.query('SELECT id, name FROM plants WHERE site_id = $1 ORDER BY name', [profile.siteId])).rows
  if (!profile.plantId) fail(`No --plant-id. Plants of this site: ${plants.map((p) => `${p.id} (${p.name})`).join(', ') || 'none yet. Pull the plant from DataHub, or create it under Master, Plant.'}`)
  const plant = plants.find((p) => p.id === profile.plantId)
  if (!plant) fail(`Plant ${profile.plantId} is not a plant of ${profile.siteId}. Plants: ${plants.map((p) => `${p.id} (${p.name})`).join(', ') || 'none'}`)
  console.log(`Plant:     ${plant.id} ${plant.name}`)

  const wanted = [...new Set(profile.blocks.filter((b) => !b.ignore).map((b) => b.commodityId ?? profile.commodityId))]
  const have = (await pool.query('SELECT id FROM commodities WHERE id = ANY($1::text[])', [wanted])).rows.map((r) => r.id)
  const missing = wanted.filter((id) => !have.includes(id))
  if (missing.length) fail(`Commodity not found: ${missing.join(', ')}. Create it first (Master, Commodities).`)
  console.log(`Commodity: ${wanted.join(', ')}`)

  const stored = (await pool.query('SELECT id, profile FROM report_sources WHERE site_id = $1 AND name = $2', [profile.siteId, profile.name])).rows[0]
  const same = stored && mappingFingerprint(stored.profile) === mappingFingerprint(profile)
  console.log(`Source:    "${profile.name}" - ${!stored ? 'not stored yet' : same ? 'already stored with this mapping' : 'stored with a DIFFERENT mapping (would be replaced)'}`)
  console.log(`Loads from ${profile.rules.loadFrom ?? 'the first reported day'}, ${profile.layout === 'daySheets' ? 'one sheet per day, tanks matched to the plant by code' : `${profile.blocks.filter((b) => !b.ignore).length} tank block(s)`}.`)

  if (!args.apply) {
    console.log('\nChecked only. Add --apply to store it.')
  } else {
    await pool.query(
      `INSERT INTO report_sources (site_id, plant_id, name, profile) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (site_id, name) DO UPDATE SET plant_id = EXCLUDED.plant_id, profile = EXCLUDED.profile, updated_at = NOW()`,
      [profile.siteId, profile.plantId, profile.name, JSON.stringify(profile)],
    )
    console.log('\nStored. It now shows on Excel report load for this site.')
  }
} finally {
  await pool.end()
}
