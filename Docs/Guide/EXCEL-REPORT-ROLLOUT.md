# Excel report upload: rollout to staging and production

Scope: the **upload** door only (Data load, Excel report load). The folder task is later. Design: [Excel-Report-Ingest.md](../Plan/Excel-Report-Ingest.md).

## What ships

| Piece | Where it matters |
| --- | --- |
| Migration `019_excel_report_ingest.sql` (new tables, page right for Administrator) | API host, applied by the deploy script |
| API route `/api/v1/sites/:siteId/excel-reports`, parser in a **separate restricted process** | API host |
| Excel report load screen | Frontend host |
| nginx: 64 MB uploads on `/api/` | Frontend host (staging nginx, `pid-web`, and for production the **host vhost**) |
| `scripts/seed-excel-source.js` | run once per server per site |

The parser (`xlsx` 0.18.5) has known weaknesses with hostile files. The API never opens a workbook itself: a child process with no secrets in its environment, a 1 GB heap cap, a 60 s limit and at most 2 at a time reads it and returns plain JSON. A bad file fails its own request only. Limits can be tuned with `EXCEL_PARSE_TIMEOUT_MS`, `EXCEL_PARSE_HEAP_MB`, `EXCEL_PARSE_PARALLEL`. Leave 1.5 GB of free memory on the API host/container for two parallel reads of the 13 MB workbooks (a real read took about 1.5 s).

## Before you start (people, not servers)

1. **Palembang and Jambi exist** in the target environment (Administration, DataHub: sync companies and sites). Ids: `SITE-0014` Palembang, `SITE-0040` Jambi.
2. **Plants:** Palembang has one in DataHub. Jambi's is still open: ask the DataHub owner. Until then create a local plant under the site with the exact DataHub name; a later plant pull links it by name.
3. **Commodity `cpo`** exists (Master, Commodities).
4. Decide who uploads (the site PIC) and who may edit the mapping (Administrator only).

## Staging (branch `sit`)

1. Merge/push the work to `sit` and let CI pass.
2. API host:
```bash
cd /opt/plant-information-dashboard && export DEPLOY_BRANCH=sit RUN_MIGRATE=1 && bash Backend/scripts/deploy-staging-api.sh deploy
```
3. App host:
```bash
cd /opt/plant-information-dashboard && export DEPLOY_BRANCH=sit && bash Backend/scripts/deploy-staging-frontend.sh deploy
```
4. Store the mapping (API host, inside the API container; replace the plant ids; first without `--apply` to check):
```bash
docker exec -i pid-api node scripts/seed-excel-source.js --profile=scripts/excel-profiles/palembang.json --site-id=SITE-0014 --plant-id=FILL_PLANT_ID
docker exec -i pid-api node scripts/seed-excel-source.js --profile=scripts/excel-profiles/palembang.json --site-id=SITE-0014 --plant-id=FILL_PLANT_ID --apply
```
   Same for Jambi (`jambi.json`, `SITE-0040`) once its plant exists.
5. Roles (Administration, Roles): grant the page **Excel report load** to the site PIC roles, with access to their site. Administrator already has it.
6. Smoke test as a site PIC: open Excel report load, choose the real workbook, check the preview (Palembang: 37 days from 2026-11-01, tank T1 only has data so far), confirm, apply. Check Tank stock shows the days. Choose the same file again: it must say already loaded. Choose a non-Excel file: it must be refused in plain words.
7. Let the PICs use it for a few days before production.

## Production (tag from `main`)

Follow [PRODUCTION-DEPLOYMENT.md](PRODUCTION-DEPLOYMENT.md) §12.

1. PR `sit` to `main`, merge, tag (`git tag -a vX.Y.Z origin/main`, push the tag).
2. BE, then FE:
```bash
/opt/pid/src/deploy/production/release.sh be vX.Y.Z
```
```bash
/opt/pid/src/deploy/production/release.sh fe vX.Y.Z
```
   `release.sh be` applies migration 019 before the new API starts. `release.sh fe` rebuilds `pid-web` with the 64 MB limit.
3. **Host nginx (FE server, once):** the host vhost has a new location for uploads, so reinstall it. The installer is safe to repeat (it only reloads, checks every other site before and after, and rolls back on a failure). As root on 172.28.80.50:
```bash
/opt/pid/src/deploy/production/nginx/install-host-vhost.sh --check
```
```bash
/opt/pid/src/deploy/production/nginx/install-host-vhost.sh
```
   Without this step, uploads over 1 MB fail with HTTP 413 even though everything else works.
4. Seed the mapping on the BE host (same commands as staging, with the production plant ids):
```bash
docker exec -i pid-api node scripts/seed-excel-source.js --profile=scripts/excel-profiles/palembang.json --site-id=SITE-0014 --plant-id=FILL_PLANT_ID --apply
```
   (If the production container name differs, use the name in `docker ps`.)
5. Roles and smoke test as on staging.

## Rollback

Migration 019 only adds tables and columns, so the previous code runs on it. Roll back the API and frontend as usual (`release.sh` prints the instant rollback; staging: the runbook's rollback). Loaded readings stay: they are marked `source = 'excel'` and each run is in `report_ingest_runs`, with replaced values in `report_value_history`. To remove the vhost change: `install-host-vhost.sh --remove` removes the whole PID vhost, so prefer reinstalling the previous version of the file instead.

## If something fails

| Symptom | Cause |
| --- | --- |
| HTTP 413 on upload | nginx limit: host vhost not reinstalled (production) or old frontend image |
| "Another workbook is being read" | two reads already running; retry in a minute |
| "took longer than 60 seconds" | very large or damaged workbook; try the file saved again from Excel |
| "the reader stopped" | the file ran the reader out of memory; check the file size and the host's free memory |
| "header ... does not match" | someone inserted or moved columns in the workbook; the mapping must be updated (Administrator) before loading |
| Site missing on the screen | no source stored yet (step 4) or the user's role lacks the page right |
| Plant not found when seeding | Jambi plant not created or pulled yet |

## Still open after this rollout

Real plant ids per environment; Jambi plant in DataHub; Palembang T8 capacity (Master, Tank); quality rules for these sites (none for now); the folder task (later).
