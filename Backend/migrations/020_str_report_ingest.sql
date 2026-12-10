-- Day-sheet workbooks (the Tanjung Pura STR): what the workbook said, kept apart from what the gauge says.
-- See Docs/Plan/STR-Tanjungpura-Ingest.md.

BEGIN;

-- One row per tank and day as the workbook reported it (cargo, capacity, level, temperature, quantity and the
-- quality cells as written). The gauge stays the source of stock unless the upload chooses manual; this keeps
-- the workbook's own figure either way, so the two can be compared and nothing is lost.
CREATE TABLE IF NOT EXISTS report_snapshots (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES report_sources(id) ON DELETE CASCADE,
  tank_id TEXT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  recorded_on DATE NOT NULL,
  sheet_name TEXT,
  cargo TEXT,
  capacity_kg NUMERIC,
  level NUMERIC,
  temperature_c NUMERIC,
  quantity_kg NUMERIC,
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  run_id BIGINT REFERENCES report_ingest_runs(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_report_snapshots UNIQUE (source_id, tank_id, recorded_on)
);
CREATE INDEX IF NOT EXISTS report_snapshots_tank_idx ON report_snapshots (tank_id, recorded_on);

-- History of a revised value is now any parameter (lab.ffa.bottom ...), numeric or text.
ALTER TABLE report_value_history DROP CONSTRAINT IF EXISTS report_value_history_metric_check;
ALTER TABLE report_value_history
  ADD COLUMN IF NOT EXISTS old_text TEXT,
  ADD COLUMN IF NOT EXISTS new_text TEXT;

COMMIT;
