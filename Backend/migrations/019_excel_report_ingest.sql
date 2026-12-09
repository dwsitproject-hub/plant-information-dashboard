-- Excel report ingest: sites that have no logsheet or gauge system and report stock in a workbook
-- (Palembang, Jambi: bulking in a rented 3rd-party plant). See Docs/Plan/Excel-Report-Ingest.md.
--
-- Stock lands in soundings (source 'excel', mass_kg), quality in storage_certificates (source 'excel').
-- A mapping profile per site says which sheet and columns to read. Runs and revised values are kept.

BEGIN;

-- A certificate from a workbook has no logsheet submission behind it (soundings already allow this, 011).
ALTER TABLE storage_certificates
  ALTER COLUMN submission_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'logsheet';

COMMENT ON COLUMN storage_certificates.source IS 'logsheet = from a QCO logsheet. excel = from a site workbook (Excel report ingest).';

-- One row per workbook feed. The profile JSON is validated by Backend/src/excelReport/profile.js.
CREATE TABLE IF NOT EXISTS report_sources (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  plant_id TEXT NOT NULL REFERENCES plants(id),
  name TEXT NOT NULL,
  profile JSONB NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  last_run_ok BOOLEAN,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_report_sources_site_name UNIQUE (site_id, name)
);

-- One row per file load. The same file (sha256) is not loaded twice unless forced.
CREATE TABLE IF NOT EXISTS report_ingest_runs (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES report_sources(id) ON DELETE CASCADE,
  file_name TEXT,
  file_sha256 TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('cli', 'upload', 'folder')),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'rejected')),
  range_from DATE,
  range_to DATE,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  loaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS report_ingest_runs_source_idx ON report_ingest_runs (source_id, started_at DESC);
CREATE INDEX IF NOT EXISTS report_ingest_runs_sha_idx ON report_ingest_runs (source_id, file_sha256);

-- A past day whose value was revised by a later file. Keeps what it was before.
CREATE TABLE IF NOT EXISTS report_value_history (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT REFERENCES report_ingest_runs(id) ON DELETE SET NULL,
  tank_id TEXT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  recorded_on DATE NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('stock_kg', 'ffa', 'moisture_impurities')),
  old_value NUMERIC,
  new_value NUMERIC,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS report_value_history_tank_idx ON report_value_history (tank_id, recorded_on);

-- Page right for the upload and profile screens. Administrator gets full access.
INSERT INTO permissions (resource_type, resource_key, can_view, can_edit, can_delete)
SELECT 'page', 'excel-reports', FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE resource_key = 'excel-reports');

INSERT INTO role_permissions (role_id, permission_id, can_view, can_edit, can_delete)
SELECT r.id, p.id, TRUE, TRUE, TRUE
FROM roles r
JOIN permissions p ON p.resource_key = 'excel-reports'
WHERE r.name = 'Administrator' AND r.is_system_role = TRUE
  AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id);

COMMIT;
