# Tanjung Pura STR ingest (plan, nothing built yet)

Status: PLAN. Based on `STR 2026 (1).xlsx` (form F/PPC-004, "PPIC - EUP Tanjungpura") and the Tj Pura data in the dev DB.
Builds on the Excel report ingest ([Excel-Report-Ingest.md](Excel-Report-Ingest.md)): same profile, preview/diff/confirm, revision control and upload screen.

## Decisions so far (from the owner)

| Topic | Decision |
|---|---|
| Quantity source | User chooses per site (and per load): **ATG** (poller) or **Manual** (the STR's own quantity). |
| Quality | Pull from the STR for as many blocks as the data allows (oils, POME, FAME, glycerin, fatty matter...). |
| Top / bottom samples | **Keep everything**. UI/UX to be designed (see below). |
| Source of the file | Upload first (Door A), folder task later (Door B). Logsheet as a quality source comes later. |
| Scope | Current months only, `loadFrom` cutoff, hidden 2024 sheets ignored. |
| Quality rules | None for now, rules stay per site. |

## What the STR looks like

- One sheet per day. The date is cell D5 (sheet names are unreliable: "1 MEY", "23 APRIL "). 07.00 WIB snapshot.
- Tank rows by block (raw material, CO product, edible, POME, biodiesel, fatty matter, enzymatic reactors, solids, chemicals).
- Columns: C code, D cargo, E capacity, F level, G temp, H quantity (MT), I loadable, J..N quality (header row differs per block).
- Quality cells are text: `T=5.48/B=5.21` (top / bottom), `T=-/B=1.620` (top missing), `B=0.042` (bottom only), `2.11/5.8` (no prefix), `T=3.2/32/B=5.0/.50` (colour with several numbers), or plain numbers (DOBI, POME moisture at bottom / 30 cm / middle / top).
- Tank cargo labels drift (5201 = RBDPL, RPOME, "RBDPL IV 56"), so match by tank code inside a block, not by row number or cargo.
- Not tanks, skip: TOTAL, "OIP ...", SCAN JET, Drop Tank, LOCK LOCO, loadable helper rows (negative numbers in I), solids and chemicals rows (no quality).

## What already exists for Tj Pura (dev DB)

- Site `tanjung-pura` (SITE-0017), plant `tanjung-pura-default` with 60 tanks, 26 of them match STR codes and have a product.
- Capacities already loaded from the same form (`Backend/scripts/tank-capacities/tanjung-pura.json`).
- Gauge poller saves rounds (default 06:30 / 14:30, per site) into `soundings`. No quality rules, no certificates yet.
- `certificate_parameters` is key/value (`canonical_code`, `numeric_value` or `text_value`), unique per certificate and code. It cannot hold two values for one code today.

## Design

### 1. Parser mode: one sheet per day
Add to the profile `layout: "daySheets"` (Palembang/Jambi stay `layout: "dateColumn"`).
- Sheet filter: sheets whose D5 is a date >= `loadFrom` (hidden or visible does not matter; the 2024 sheets fall out by date). Duplicate dates (two sheets same day): take the later sheet in workbook order and warn.
- Blocks defined in the profile by title row ("Shore Tank (KB)", "CO Product Edible", "Product Edible", POME, "Product Biodiesel", fatty matter...) with a column map per block (which column is FFA, which is M% 30 cm...). Header fingerprint per block rejects a shifted layout, as before.
- Tanks matched by code to `tanks.code`; unknown codes become a warning list ("not in plant", with a one-click add later), not a failure.
- Gaps in dates are reported, not filled.

### 2. Quality values: keep top and bottom
Smallest change that keeps everything: let `certificate_parameters` hold a sample position.
- Add a nullable `sample_position` (`'top' | 'bottom' | 'mid' | '30cm'`, null = single value) and change the unique key to `(certificate_id, canonical_code, coalesce(sample_position,''))`.
- Existing reads keep working if they ignore rows with a position, or take a rule: **the headline value = bottom if present, else top, else the single value**. This rule is one function, easy to change later.
- Unparseable colour/LC strings (`T=21/70/5.0/B=Brown`) are kept as `text_value` with the raw string, so nothing is lost; parsed numbers only where unambiguous.
- New parameter codes needed (to confirm against `lab.js`): MC, AV, MG/TG, TC, free/total glycerin, DOBI/IV are probably present or trivial; "M&I by oven" maps to `lab.mi` (already added). Unknown block columns are listed in the preview as "not mapped" so nothing is silently dropped.
- Blank / `-` = not reported (as Phase 1). 0 stock placeholders nulled as before.

### 3. Quantity source switch: ATG or Manual
Per site setting (profile `quantity.source`), overridable at upload time on the screen.
- **ATG**: STR quantity is ignored for stock. We still store it in the run's value history for comparison. Certificates carry quantity from the 06:30 gauge round (or none if the round is missing).
- **Manual**: the STR quantity (H, MT) is written as `soundings` with `source='excel'`, one per tank per day (round 1), same as Palembang/Jambi. When ATG rounds also exist for that day, the screen shows both and the chosen source wins in reports. Switching the setting never deletes data of the other source.
- Preview shows a per-tank comparison table either way: STR vs ATG, difference MT and %, so the user can see disagreement before choosing. Disagreement is information only, no blocking.
- Open detail: where reports pick "the" stock for a day when both sources exist. Proposed: a per-site `stock_source` setting read by the existing stock queries, defaulting to ATG for Tj Pura.

### 4. Upload and folder
- Upload: same `/api/v1/sites/:siteId/excel-reports` endpoints, profile selects `daySheets`. The 7.7 MB / 150 sheet file is fine under the 64 MB limit, but parse only sheets >= `loadFrom` to keep it fast and safe. Preview shows the day list and the revision diff per day.
- Folder task (later): reuse Phase 3 (`sync-excel-report`), once the share path and who saves the final STR are known. The workbook is one growing file, so the "same sha is no-op, otherwise diff" logic fits.
- Logsheet quality later: certificates already carry `source`, so a day can have an `excel` and a `logsheet` certificate. Precedence rule to be decided then (not now).

## UI/UX to think through (top / bottom kept)

Proposed starting point, to review before building:
- Tank table (certificates view): one row per tank, headline column = bottom (or single) value, small `T` / `B` chips beside it; hover/expand row shows all samples and the raw STR text.
- Trend charts use the headline value, with an optional "show top and bottom" toggle drawing two lines.
- Excel report screen preview: per tank per day cell shows `top / bottom`, differences in a revision highlighted per sample.
- Open question for the owner: should the headline default be bottom, or let each parameter choose (FFA: worse of the two; moisture: bottom)?

## Build phases

1. Profile + parser `daySheets`, tests with the real STR (parse-only CLI first, as Phase 1). Quality token parser with a table of real cell examples as tests.
2. Migration: `sample_position`, any new parameter codes, quantity-source setting. Ingest changes (landing top/bottom, quantity per source).
3. Screen: source switch, STR vs ATG comparison, top/bottom display. Needs the UX review above.
4. Tj Pura onboarding: profile, tank code map for the 26 matched tanks (the other STR codes need a decision: add tanks or ignore), grant `excel-reports` right to the site PIC roles.
5. Folder task and logsheet quality: later.

## Decisions, round 2

| Topic | Decision |
|---|---|
| Headline value | None forced: show **both** top and bottom everywhere (two values side by side, no single "winner"). Reports that need one number use a per-parameter choice later. |
| STR tank codes without a tank (RC1-4, DT tanks...) | Ignored for now, listed in the preview as "skipped, not in plant". Revisit later. |
| Product on a certificate | `storage_certificates.oil` = the STR cargo as written that day (history stays true). Grouping and reports keep using the tank's own stock group. When they differ, the preview warns (e.g. 3103 "FATTY MATTER" vs a CPO tank). |
| STR vs ATG difference | Upload preview only. The STR quantity is always stored (value history / `soundings` rows with `source='excel'`) even when ATG is the chosen source, so nothing is lost. |

Effect on the design above: drop the "headline = bottom" rule. The screens show `Top | Bottom` columns, and charts get two lines (or a toggle). Section 2 keeps `sample_position`; the headline function becomes optional and only used where a single number is unavoidable.

## Confirmed

- Duplicate date sheets: the later sheet in the workbook wins (a warning is shown in the preview).
- `T=` is the top sample and `B=` the bottom in every block, including FAME `MC`.

No open questions. Next: phase 1 (parser, parse-only against the real STR).

## Built: parser and upload (status)

Done and tested (backend suite 132 tests, real STR file, throwaway Postgres, browser):
- `Backend/src/excelReport/strQuality.js` (cell parser), `strParse.js` (day sheets), `strIngest.js` (load), migration `020_str_report_ingest.sql`, profile `scripts/excel-profiles/tanjung-pura.json` (`layout: "daySheets"`), upload screen changes.
- Result on the real file (7 sheets from 1 Dec): 216 tank-days, 31 tanks matched, 148 certificates; the full file (157 sheets back to Apr 2024) also parses in about 2 seconds.

Where it differs from the plan above:
- Top/bottom are stored as parameter codes (`lab.ffa.top`, `lab.ffa.bottom`), not a `sample_position` column. `lab.ffa`, `lab.mi`, `lab.dobi`, `lab.iv` also carry one value (bottom, else top) so existing screens keep working. Other screens do not show top/bottom yet.
- Manual quantity writes stock only for days the gauge has no reading. It never overwrites the gauge. A full "STR wins" switch needs the stock readers changed (later).
- The STR's own quantity, cargo, level and temperature go to `report_snapshots` always.
- Not built: cargo-vs-stock-group warning, folder task, logsheet quality, Tj Pura on production (needs the profile seeded with `seed-excel-source.js` and the page right granted).

Things found in the real file:
- Quantity can sit in the "On Progress (Pipe Line)" column (3203 on 3 Dec, 5101 on 7-8 Dec). It is read as the tank's quantity.
- Top/bottom is typed many ways ("T=87.89/Bottom= 85.84", "T=1.797 Bottom =1.764"). All are read.
- Code 5701 is both a FAME and a methanol tank, 1201 is a sodium tank and an empty glycerin line. The row with a capacity wins; two real tanks: the first in the sheet.
- Two 2024 sheets share a date (26 Apr, 22 Jun). The later sheet is used.
