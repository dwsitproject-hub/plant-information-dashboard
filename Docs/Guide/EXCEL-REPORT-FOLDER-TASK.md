# Excel report folder task (Palembang, Jambi)

The two bulking sites report stock in a workbook that the 3rd-party PIC fills and the EUP PIC on the site reviews. This task reads the **final workbook from a shared folder**, parses it on a PC, and sends it to staging (and production when configured) through the same outbox and inbox as the logsheet sync. The people who prefer to load a file by hand use the **Excel report load** screen instead; both ways load through the same code and can be mixed.

```mermaid
flowchart TD
  runNode[Task runs every hour]
  pick[Pick the newest matching workbook in the folder]
  wait[Open in Excel or just saved: wait for the next run]
  copy[Read a copy and parse it with the site profile]
  reject[Header does not match: send nothing, report FAILED]
  queue[Queue one payload in the outbox]
  send[Send the outbox to the API host]
  load[ingest-excel-report-payload.js loads it]
  review[Old values would change: park it, shown on the screen]

  runNode --> pick --> wait
  pick --> copy --> reject
  copy --> queue --> send --> load
  load --> review
```

## What the PC needs

- The repo, Node, and `npm ci` in `Frontend`. **Not** `npm ci` in `Backend`, and no database: the task imports only the Backend's pure parser files.
- Read access to the share, for the account the task runs as.
- The same SSH push settings (`Frontend/.env.staging-push`, optionally `.env.production-push`) and mail settings (`Frontend/.env`) as the logsheet task. See [STAGING-LOGSHEET-HANDOFF.md](STAGING-LOGSHEET-HANDOFF.md).

## Set it up

1. Copy `Frontend/excel-report-sources.example.json` to `Frontend/excel-report-sources.json` (not committed: the folders are this PC's) and set, per site, the `folder` and the `plantId` of the rented facility.
2. Try it without sending anything:

```powershell
cd Frontend
node scripts/sync-excel-report.mjs --dry-run
```

   Each site prints one line: what it would send, or why it waits.
3. Register the task (hourly from 06:00; or give a start time and a number of minutes):

```powershell
.\scripts\install-excel-report-task.ps1
```

4. Run it once for real and check **Excel report load** in the app for the site.

## What each run does, per site

| Situation | Result |
| --- | --- |
| Folder not reachable | `FAILED`, in the mail |
| No workbook matches the profile's file pattern | `OK`, note says so |
| Newest workbook has a lock file (`~$...`) beside it, i.e. it is open in Excel | waits. **An older copy is never used instead.** A lock file older than 12 hours is treated as left behind |
| Newest workbook saved less than 5 minutes ago (`settleMinutes`) | waits |
| Same file (sha256) as the last send | `OK`, nothing queued |
| Sheet missing, or the header cells no longer say what the profile expects (a column was inserted) | `FAILED`, **nothing is sent**, the reason names the cell |
| Reported days in range | one payload queued, then sent with the rest of the outbox |

The task keeps `Docs/exports/excel-report-sync/state.json` (last file sent per site), `sync-report.txt`, `sync.log` and `last-sync.json`. Run with `--force` to send a file again, `--source=<siteId>` for one site. These files are not committed.

## What staging does with a payload

`Backend/scripts/ingest-excel-report-payload.js` (added to `apply-staging-inbox.sh` and `staging-outbox.mjs`) checks the payload and loads it. One JSON line comes back:

| Status | Meaning | Exit |
| --- | --- | --- |
| `succeeded` | loaded | 0 |
| `already_loaded` | the database already matches this file | 0 |
| `nothing_to_load` | no reported days in range | 0 |
| `needs_review` | a past value **older than the revision window** (default 7 days) would change. Nothing is loaded. The source shows "Needs review" on the Excel report load screen: a person chooses the same workbook there, checks the changes and confirms. The file is not retried | 0 |
| error | the **mapping stored for the site differs from the profile file on the PC**, or the payload is damaged. The reason is the last line and appears in the PC's mail | 1 |

### Keeping the PC profile and the stored mapping the same

The PC parses with `Backend/scripts/excel-profiles/<site>.json`. The screen edits the mapping stored in the database. Each payload carries a fingerprint of the mapping (sheet, date column, header rows, tank blocks, rules) and staging refuses it if the stored mapping has a different one. So a change to the mapping is made in **both** places: the profile file in git, and the screen (or the first load after the file is deployed). Plant, name and file pattern are not part of the comparison.

## Backfill

The profiles load from `2026-11-01` (`rules.loadFrom`). To load earlier history once, use the screen with a temporary earlier `loadFrom`, or the CLI: `node scripts/ingest-excel-report.js --profile=... --file=... --from=2024-12-31 --apply`. The folder task keeps to the profile.

## When something looks wrong

| Symptom | Look at |
| --- | --- |
| Mail says FAILED for a site | `Docs/exports/excel-report-sync/sync-report.txt` on the PC, the line under the site |
| Nothing arrives although the PIC saved | Is the workbook still open (lock file)? Does the file name match `filePattern` in the profile? |
| "mapping ... differs" | The two mappings (above) are out of step |
| Screen says "Needs review" | Open Excel report load, choose the same workbook, check the listed changes, confirm |
| A day looks wrong | The workbook is the source of record. Fix it there, save, and the next run corrects the database; the old value stays in `report_value_history` |
