# Excel report ingest: Palembang and Jambi (bulking sites on a 3rd-party plant)

Status (2026-12-09): **Phases 1 to 3 built and verified** (migration, parser, load, CLI, tests, upload API, screen, folder task). What remains is onboarding and rollout. Written after reading both workbooks and the existing sounding, tank-gauging and DataHub code.

## Decisions

| Question | Decision |
| --- | --- |
| Commodity | CPO only for now, but **configurable**: `commodityId` on the profile, overridable per tank block. Unknown commodity stops the load. |
| DataHub | `SITE-0040` Jambi and `SITE-0014` Palembang exist. Palembang has a plant. **Jambi has no plant yet**: ask the DataHub owner to add it. Until then create a local plant with exactly the name DataHub will use (for example "Bulking Pelita"); the next plant pull matches a local plant without a hub code by name under its site and links it instead of duplicating it. |
| Quality rule | **No rule for these two sites for now.** Rules stay per site (`quality_rules`), so QC adds them later on Master > Commodities. With no rule a commodity shows "spec pending" and no tank is quarantined (Jambi T30 FFA 5.7 is stored, not judged). Migration 015 only seeded sites that already had storage results, so these sites get nothing automatically. |
| M&I | New parameter **`lab.mi`** (Moisture & impurities, short code `MNI`), separate from `lab.moisture`. Added to the lab labels, the spec parameter list and the QC storage endpoint (`moistureImpurities`). The Master > Commodities screen lists it automatically. The frontend QC table does not show it yet. |
| Jambi tank names | Confirmed by the cross-check: `Stok per PT` T49 = `Report harian` T26 and T60 = T27 (T30 is the same in both). Tank codes follow `Stok per PT`, the daily-report names are aliases. |

## What is built (Phase 1)

| Piece | File |
| --- | --- |
| Migration: `report_sources`, `report_ingest_runs`, `report_value_history`, `storage_certificates.source`, nullable `submission_id`, page right `excel-reports` | `Backend/migrations/019_excel_report_ingest.sql` |
| Profile validation (lists every problem at once) | `Backend/src/excelReport/profile.js` |
| Pure parser, header fingerprint, daily-report cross-check | `Backend/src/excelReport/parse.js` |
| Workbook reader (named sheets only, `xlsx` 0.18.5) | `Backend/src/excelReport/readWorkbook.js` |
| Load: tanks, stock groups, soundings, certificates, capacity, diff, history, audit | `Backend/src/excelReport/ingest.js` |
| CLI: parse only, `--dry-run`, `--apply` | `Backend/scripts/ingest-excel-report.js` |
| Profiles | `Backend/scripts/excel-profiles/palembang.json`, `jambi.json` |
| Tests (14) | `Backend/src/excelReport/excelReport.test.js`, added to `npm test` |

Verified on the real files, against a throwaway Postgres with all 19 migrations:

| | Palembang | Jambi |
| --- | --- | --- |
| Days read | 697 (2024-12-31 to 2026-12-07) | 707 (same range) |
| Tank readings loaded | 778 (T1 687, T4 68, T8 23) | 2,031 |
| Quality certificates | 739 | 1,137 |
| Text "adjusment" rows skipped | 25 | 24 |
| Future calendar days dropped | none (blank) | 18 (zeros) |
| Cross-check with `Report harian` on 2026-12-07 | all tanks equal | all 3 tanks equal, via aliases |
| Data problems caught | none | FFA 459% and 430% on 2025-01-17 skipped with a warning |

Also verified: dry-run writes nothing; the same file loaded twice is a no-op; a changed value older than 7 days stops with `needs_confirmation` until `--allow-revisions`, and the old value is kept in `report_value_history`.

Not built: capacity for Palembang T8 (the daily report lists only T1 and T4, so set it in Master, Tank), upload and profile screens (Phase 2), folder task and outbox allowlist (Phase 3).

Try it (parse only, no database):

```powershell
cd Backend
node scripts/ingest-excel-report.js --profile=scripts/excel-profiles/palembang.json --file="<path to workbook>"
```

Add `--dry-run` to compare with the database, `--apply` to save. `--plant-id=<id>` is needed until the profile files carry the real plant ids.

## 1. What the two sites are

Palembang (SIP QQ LKS) and Jambi (BSU QQ Pelita) have no plant of their own. EUP rents tanks at a 3rd-party plant and only bulks. The 3rd-party PIC fills a daily workbook, and the EUP PIC on the site reviews and revises it. There is no LogSheet application behind these sites, so the workbook **is** the source of record.

Third source type next to the two we have:

| Source type | Sites | How data arrives |
| --- | --- | --- |
| LogSheet | Bekasi and the other plants | PC task downloads logsheet days, outbox, staging inbox |
| Tank gauge (ATG) | Bontang, Tanjung Pura | API poller writes rounds |
| **Excel report (new)** | **Palembang, Jambi** | **Workbook upload or watched folder, parsed by a mapping profile** |

## What is built (Phase 3)

Setup and operation are in [EXCEL-REPORT-FOLDER-TASK.md](../Guide/EXCEL-REPORT-FOLDER-TASK.md).

| Piece | File |
| --- | --- |
| Dependency-free reader core (the xlsx library is passed in, so the PC needs no Backend `node_modules`) | `Backend/src/excelReport/sheetRows.js` |
| Pure helpers: pick the workbook (newest only, lock and settle wait), mapping fingerprint, payload build and validation | `Backend/src/excelReport/folder.js` |
| PC task: folder to parsed payload to outbox, state, report | `Frontend/scripts/sync-excel-report.mjs`, wrapper `sync-excel-and-push.mjs`, `install-excel-report-task.ps1`, `excel-report-sources.example.json` |
| Staging loader (allowlisted in the outbox and in `apply-staging-inbox.sh`) | `Backend/scripts/ingest-excel-report-payload.js`, `Backend/src/excelReport/payloadLoad.js` |
| Mail report reuses the notifier with a title and report list | `Frontend/scripts/notify-run.mjs` |

Decisions made in Phase 3:

- **The PC parses, staging loads.** The workbook (13 MB) is not sent every day; the payload is about 8 to 15 KB for the loaded range.
- **Never an older copy.** If the newest workbook is open in Excel or just saved, the run waits instead of reading an older one.
- **One authority for the mapping at a time.** A payload whose mapping fingerprint differs from the stored mapping is refused with a clear reason.
- **Unattended runs never overwrite old history.** A change to a value older than the revision window is parked as "needs review" on the screen, and a person confirms it there.

Verified with the two real workbooks, two folders and a throwaway database: lock file and settle wait, an older decoy copy never chosen, payloads queued, unchanged file skipped on the next run, staging load (37 Palembang and 109 Jambi readings), the same payload again, a revised past value parked, a mapping mismatch refused, a damaged payload refused.

Not verified here: the SSH push and the `docker exec` step of `apply-staging-inbox.sh` (they need the staging host), and the Windows task registration itself.

## What is built (Phase 2)

| Piece | File |
| --- | --- |
| Shared entry point: read, parse, cross-check, load (used by upload now, folder task next) | `Backend/src/excelReport/service.js` |
| API under `/api/v1/sites/:siteId/excel-reports`: `GET /` sources, `PUT /profile` (Administrator), `POST /:id/preview`, `POST /:id/apply?allowRevisions=1&force=1`, `GET /:id/runs`. The workbook is the raw request body (`application/octet-stream`, name in `X-File-Name`), so no upload library | `Backend/src/routes/excel-reports.js` |
| Page right `excel-reports` (view = see, edit = preview and apply), site access enforced per site | `Backend/src/access.js` |
| Screen "Excel report load": mapping summary, choose file, automatic preview (counts, cross-check, changed past values, warnings), confirm, Apply, recent loads, Administrator mapping editor | `Frontend/src/features/excel-reports/ExcelReportsPage.tsx`, route `/data-load/excel-reports`, sidebar entry, role label |
| Request body limit 64 MB for `/api/` (JSON stays at the API's own 100 kb) | the four nginx configs |

Verified in a real browser against a throwaway database with the real Jambi workbook: preview, cross-check, a tampered past value shown and confirmed, apply, run history. Also verified by API: wrong file is rejected with cell-level reasons (422) and logged as a rejected run, a non-xlsx is refused, a plant of another site is refused, a user without the site gets 403.

Found and fixed while testing: the "same file already loaded" guard blocked a legitimate repair. A repeated file is now a no-op only when the database already matches it; otherwise it restores the differing values.

Not in the screen yet: a visual column-picker for the mapping (it is a JSON editor with server-side validation that lists every problem), and tank capacity editing (use Master, Tank).

## 2. What is in the files (verified, not assumed)

Both files are the same template (sheets `Report harian`, `Pengapalan`, `Pivot OS DO`, `Data base penerimaan`, `Stok per PT`; Jambi also has `Stock ISCC & Non-ISCC`). `Stok per PT` is one very wide sheet: one column block per company (PT), one row per calendar day.

| | Palembang | Jambi |
| --- | --- | --- |
| Sheet | `Stok per PT` (1,620 rows x 374 cols) | `Stok per PT` (762 rows x 1,168 cols) |
| Our block | `LU` to `MI` | `AQS` to `ARA` |
| Date column | `B` | `B` |
| Header rows | row 10 band, **row 11 tank name**, **row 12 STOCK / FFA / M&I** | same |
| First data row | 13 (2024-12-31) | 13 (2024-12-31) |
| Tank blocks | 5 triplets: `LU` "TANK 1", `LX` "TANK 4", `MA` "TANK 8", `MD` and `MG` unnamed | 3 triplets: `AQS` "T30", `AQV` "T49", `AQY` "T 60" |
| Tanks that carry data | Tank 1 and Tank 8 (Tank 4 is 0, last two empty) | all three |
| Last real day | 2026-12-07 | 2026-12-07 |
| Unit | STOCK in **kg** (for example 1,554,268), FFA in %, M&I in % | same |

Palembang is filled by hand (the cells hold typed values). Both sheets are read with cached values, so the file must have been saved by Excel.

### Things in the data that the parser must handle

1. **Calendar is pre-filled into the future.** Palembang dates run to 2027-06, Jambi to 2026-12-25. Jambi shows `0` for those future days, Palembang shows blank. A zero is **not** proof of a report: a real all-zero day exists (Palembang 2025-04-09, empty tank). Rule: ingest nothing after the *last day with a non-zero stock in our block*, and nothing after today in the site timezone. Inside that range a `0` is a real value and a blank cell is "not reported" (skipped, not written as 0).
2. **Text rows inside the date column.** About 25 rows per file read "adjusment bulan ..." in column `B` and carry month-end adjustment numbers. They are not a day. Skip them, count them in the run report.
3. **Tank names differ between sheets of the same file.** In Jambi, `Report harian` calls our tanks **T26, T27, T30**, while `Stok per PT` calls them **T30, T49, T60**. The numbers match (T49 = T26 = 1,620,130 kg on 2026-12-07; T60 = T27 = 1,602,510 kg). So the profile maps a *source label* to a *tank code*, with aliases, and never assumes the label equals the tank code.
4. **Unnamed tank blocks** (Palembang `MD`, `MG`). Keep them in the profile as `ignore: true` so a name appearing there later is flagged instead of silently loaded.
5. **Columns are addressed by letter, and the template says "do not insert rows or columns".** People still do. Before reading any day, check a **header fingerprint**: row 12 of each block must read STOCK, FFA, M&I and row 11 must match the expected tank labels. On a mismatch, reject the whole file with a message naming the cell. Never load shifted data.
6. **`Report harian` is a free cross-check and a capacity source.** It holds one day (date typed in a cell): tank, cargo, **capacity**, level, temp, quantity (kg), bottom stock. Use it to (a) verify that the latest `Stok per PT` quantity equals the daily report, and (b) seed `tank_profiles` capacity and bottom stock (Palembang T1 3,050,000, T4 3,000,000; Jambi 3,150,000 each).
7. **Quality.** Jambi T30 shows FFA 5.7 on 2026-12-07. The current CPO storage rule (`quality_rules`, FFA max 5, severity reject) would **quarantine that tank** on the dashboard. Decide whether these sites use `watch` instead (see open questions).

## 3. Recommendation: one core, two doors

Do **not** pick (1) or (2). Build one parser and one load path, and put both doors on it.

```mermaid
flowchart TD
  upload[Door A: PIC uploads workbook in the app]
  folder[Door B: PC task reads the shared folder]
  profile[Mapping profile per site: sheet, date column, blocks, tank aliases]
  parse[Parser: pure, config driven, header fingerprint, row rules]
  preview[Preview and diff against the database]
  load[ingestExcelReportDays: soundings, quality, audit]
  screens[Existing screens: Stock Overview, Live Ops, QC]

  upload --> parse
  folder --> parse
  profile --> parse
  parse --> preview --> load --> screens
```

Why this shape:

- **The mapping is the product.** Both files already disagree with themselves (point 3 above), so a human must confirm the mapping once per site. That is the "upload with mapping" you described, and it becomes the setup screen for Door B too.
- **Door A (upload) first.** It needs no network access to a file share, gives the site PIC an explicit "I reviewed this, publish it" step, and handles the backfill (2024-12-31 onward is about 700 days per site) and any later correction.
- **Door B (folder) second.** Reuse the dedicated-PC pattern already in `Docs/Guide/STAGING-LOGSHEET-HANDOFF.md`: a scheduled task on the PC that can see the share reads the workbook, writes a JSON day file to `staging-outbox`, and `apply-staging-inbox.sh` loads it with a new allowlisted script `ingest-excel-report.js`. The API host never needs to see the share. Reason for not reading the share from the API: staging and production API hosts are separate servers and the share is on the office network.
- The folder door must read a **copy** of the file, skip `~$*.xlsx` lock files, and only act when the file's modified time has been stable for a few minutes, so it never reads a workbook someone is saving.

## 4. Design

### 4.1 Mapping profile (data, not code)

One row per site source, edited on a new Master screen, stored as JSON so a third site with the same template needs no code:

```json
{
  "siteId": "palembang",
  "plantId": "<rented-plant-id>",
  "commodityId": "cpo",
  "timezone": "Asia/Jakarta",
  "filePattern": "Laporan Harian SIP QQ LKS*.xlsx",
  "sheet": "Stok per PT",
  "dateColumn": "B",
  "firstDataRow": 13,
  "headerRows": { "tankName": 11, "metric": 12 },
  "unit": "kg",
  "blocks": [
    { "startColumn": "LU", "sourceLabel": "STORAGE TANK 1", "tankCode": "T1",
      "metrics": { "stock": "STOCK", "ffa": "FFA", "moisture": "M&I" } },
    { "startColumn": "LX", "sourceLabel": "STORAGE TANK 4", "tankCode": "T4", "metrics": { "stock": "STOCK", "ffa": "FFA", "moisture": "M&I" } },
    { "startColumn": "MA", "sourceLabel": "STORAGE TANK 8", "tankCode": "T8", "metrics": { "stock": "STOCK", "ffa": "FFA", "moisture": "M&I" } },
    { "startColumn": "MD", "ignore": true },
    { "startColumn": "MG", "ignore": true }
  ],
  "rules": {
    "skipTextDateRows": true,
    "stopAfterLastNonZero": true,
    "blankMeans": "notReported",
    "revisionWindowDays": 7
  },
  "crossCheck": { "sheet": "Report harian", "enabled": true }
}
```

Metrics are located by the row 12 label inside the block, not by a fixed offset, so a block with a different column order still works. Jambi is the same file shape with `startColumn` `AQS`, `AQV`, `AQY`, and tank aliases `T49 = T26`, `T60 = T27`.

### 4.2 Where the data lands (existing structure, minimal additions)

| Data | Table | Notes |
| --- | --- | --- |
| Daily stock per tank | `soundings` | `mass_kg` = STOCK, `round_index` 1, `recorded_on` = row date, **new `source = 'excel'`**. Stock already uses `mass_kg` directly when present (migration 011), and the logsheet ingest only deletes `source = 'logsheet'`, so it cannot overwrite these. `submission_id` is already nullable. Level and temperature stay empty. |
| Tank master | `tanks` (+ `tank_profiles`) | `tanks.source = 'excel'`. Capacity and bottom stock come from `Report harian` (origin `report`). |
| FFA and M&I | `storage_certificates` + `certificate_parameters` | Canonical codes `lab.ffa` and `lab.moisture` (or a new `lab.mi`, see open questions). One daily result per tank. |
| Commodity card | `tanks.stock_group` / `commodity_id` | CPO for both sites at the start (the sheet says "Penerimaan CPO"). Confirm. |
| Source profile and files | **new** `report_sources`, `report_ingest_runs` | Run row holds file name, sha256, who or what loaded it, counts, rejected cells, and which past days changed. Same sha256 again is a no-op. |
| Site modules | `site_modules` | Both sites get **only `live-ops`** (stock and tank dashboard), like Bontang and Tanjung Pura. No qc, utility or daily-production until real data exists. |

Load is one transaction per file: replace the dates in range for `source = 'excel'` rows, upsert, write the run row. A file that fails validation changes nothing.

### 4.3 Review and revision control (3rd party writes, site PIC revises)

- Door A is the review gate: only a user with the new page right `excel-reports` (edit) for that site can upload. The folder door only ever reads the file the site PIC has saved as final in the agreed folder.
- Every load shows a **diff before saving**: new days, unchanged days, and **changed days that already exist in the database**. Changes older than `revisionWindowDays` need an explicit confirm and the run keeps the previous values so a revision is traceable (same idea as `submission_history`).
- Cross-check failures (daily report quantity differs from the stock sheet for the latest day) are warnings with the numbers, not silent.

### 4.4 Code layout (follows the repo)

- `Backend/src/excelReport/profile.js`: validate and normalise a profile.
- `Backend/src/excelReport/parse.js`: **pure** function `(workbookSheetRows, profile, today) -> { days[], warnings[], rejected[] }`. No database, no filesystem, so it is unit tested with small fixtures cut from the two real files.
- `Backend/src/excelReport/ingest.js`: `ingestExcelReportDays()`, same shape as `ingestSoundingDays` (one transaction, returns a detail object).
- `Backend/src/routes/excel-reports.js`: profile CRUD, `POST preview` (multipart, no save), `POST apply`, run history.
- `Backend/scripts/ingest-excel-report.js`: stdin JSON, added to the allowlist in `apply-staging-inbox.sh` (Door B).
- `Frontend/scripts/sync-excel-report.mjs` + `install-excel-report-task.ps1`: folder watcher, writes the outbox file, same wrapper and mail report as the other tasks.
- Frontend: Master > Excel report sources (profile editor with a live grid preview of the chosen columns) and a Data load screen (upload, preview, diff, apply).
- Workbook reading: the Backend has no spreadsheet library. `Frontend` already uses `xlsx` (SheetJS) for the sync scripts. Use it for Door B. For Door A add `exceljs` or `xlsx` to the Backend and **read only the named sheet** (the files carry an 11,742-row pivot sheet that must not be parsed). Limit upload size and accept `.xlsx` only.

## 5. Onboarding Palembang and Jambi, in order

### Step 0: Facts to confirm with the PICs (before any code)

- Both sites hold CPO only? (The `Report harian` sheet says CPO.)
- Is `Stok per PT` or `Report harian` the number the PIC treats as official when they differ?
- Jambi tank naming: confirm T49 = T26 and T60 = T27, and which of the three is our contract tank.
- What FFA and M&I mean for a bulking tank (per tank, per day, measured by whom) and whether FFA above 5 should quarantine the tank.
- Where the final file will live (share path) and who saves the final version.

### Step 1: DataHub (company, site, plant)

Company, Site and Plant are pulled from DataHub (migration 009: pull, review, apply; the id of an existing site is kept, ids of new ones come from the hub code). The proper order is:

1. In DataHub, check that EUP, **Palembang** and **Jambi** exist as sites. If not, ask the DataHub owner to add them first. Do not create them by hand, because the next pull would stage a duplicate for review.
2. Check that each site has a **plant** record for the rented facility. Tanks are plants' children (`tanks.plant_id`), so a site with no plant cannot hold tanks. If DataHub has no plant for a rented facility, agree with the DataHub owner on a naming such as "Bulking LKS" and "Bulking Pelita" (the `Report harian` titles already use those names).
3. Run **Admin > DataHub** pull for company, then site, then plant, approve, apply. Tanks, commodities, aliases and capacities are **not** in DataHub, so they stay local, as for Bontang and Tanjung Pura.
4. Pick stable site ids (for example `palembang`, `jambi`) and note them in the profile. Migration 013 and the gauge screens already rely on fixed ids for `bontang` and `tanjung-pura`, so keep to short lowercase slugs.

### Step 2: Local master data

- Migration `019_excel_report_ingest.sql`: `report_sources`, `report_ingest_runs`, allow `soundings.source = 'excel'` and `tanks.source = 'excel'`, add page right `excel-reports` (Administrator gets all, as `admin-datahub` did), extend `site_modules` as needed.
- Activate the two companies and sites (migration 010: new sites are off until switched on).
- `site_modules`: `live-ops` only for both sites.
- Create the tanks (Palembang T1, T4, T8; Jambi T30, T49, T60 with the aliases) and load capacities. This is a small JSON in the same style as `scripts/tank-capacities/tanjung-pura.json`.
- Commodity alias for CPO per site (`commodity_aliases`) and the storage quality rule decision.
- Users and roles: give the site PICs their site and the upload right, give management the Management Viewer role.

### Step 3: Profiles and a dry run on the real files

Create the two profiles, upload each file in **preview only**, and compare the preview to the workbook for 5 chosen days (month ends, the all-zero day, a day with two tanks). Zero rows saved at this point.

### Step 4: Backfill, then daily

1. Backfill from 2024-12-31 once through Door A (about 700 days per site), after the PIC signs off the preview.
2. Daily: PIC uploads, or (Phase 3) the folder task picks the file up.
3. Staging first, then production, using the same rollout flow as `STAGING-ROLLOUT-BONTANG-TJ-PURA.md`: code through git and the deploy scripts, site data as an exported JSON file loaded with a dry run then `--apply`. Do not restore the staging dump.

## 6. Phases

| Phase | Scope | Done when |
| --- | --- | --- |
| 0 | Confirm the open facts above; DataHub check for the two sites and plants | Answers recorded here |
| 1 | Migration, profile validation, pure parser with tests from both real files, `ingestExcelReportDays`, CLI dry run | Parser reproduces the 5 hand-checked days for both sites; bad header is rejected |
| 2 | Routes and screens: profile editor, upload, preview, diff, apply, run history | A PIC can load a file end to end on staging |
| 3 | Folder watcher task and outbox allowlist, mail report | A file dropped in the share appears in staging within one run |
| 4 | Backfill, switch on sites, users, production rollout | Stock Overview shows both sites with today's stock |

Phase 1 can be built and tested without waiting for Phase 0 answers except the commodity and tank naming.

## 7. Risks

| Risk | Handling |
| --- | --- |
| Someone inserts a column | Header fingerprint rejects the file before anything is written |
| Reading a half-saved or locked workbook | Stable-mtime check, read a copy, skip `~$` files |
| Zeros mistaken for reports | Cutoff at the last non-zero day and today; blank means not reported |
| A revised past day silently changes history | Diff, confirm outside the revision window, keep previous values in the run |
| Formulas with no cached value (file not saved by Excel) | Detect `null` where a formula exists and fail with a clear message |
| 3rd party changes the template or adds a tank | Profile edit plus a new fingerprint; new tank name in an `ignore` block is flagged |
| Workbook size (1,168 columns, 11k-row pivot) | Read only the named sheet, row by row |

## 8. Still open

1. Jambi plant: name to use in DataHub and its id once pulled (profiles currently have `plantId: null`, pass `--plant-id`).
2. Real site and plant ids after the DataHub pull. The profiles assume site ids `palembang` and `jambi`, which is what the pull generates from the names, but confirm.
3. Is `Stok per PT` or `Report harian` the official number when they differ? (They agree on 2026-12-07 for both sites.)
4. Folder door on production at first, or is upload enough for the first month?
5. Security of the upload door: `xlsx` 0.18.5 has known advisories for untrusted files. Fine for the CLI on a trusted PC. Before Phase 2 accepts uploads from users, either move to a maintained parser (for example `exceljs`) or run the parse in a separate process with a size and time limit.
