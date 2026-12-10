# PID Zone B pilot (HA guideline v4, Step 4)

An isolated rehearsal of the two-node setup on the **Zone B servers**: two API containers on the BE server, one
web container on the FE server, a **pilot copy of the production database on the staging RDS**, no Hub sign-in,
no cron, gauges switched off. Nothing in it can write to, or reach, a production system. It follows the
guideline's "Zone B pilot recipe"; the local rehearsal of the same checks is `deploy/ha-test/ha-test.sh`.

| Thing | Pilot setting |
|---|---|
| Servers | FE `172.28.96.50`, BE `172.28.96.51` (the guideline's Zone B addresses; confirm with Infra) |
| Containers | BE: `pid-pilot-api-1`, `pid-pilot-api-2`. FE: `pid-pilot-web` |
| Ports | BE `13011`, `13012`; FE `8092`. Defaults, **checked by preflight**: the PM pilot used 13001/13002/8082 on these servers |
| Database | `pid_pilot` on the staging RDS, restored from a production dump |
| Sign-in | Local password for `admin` (Hub off) |
| Settings | `/opt/pid-pilot` (`.env`, `pilot.env`, `secrets.pilot.env`), separate from the code checkout |
| Docker network | `pid_pilot_net`, a pinned `/24` **outside `172.16.0.0/12`** (preflight suggests one) |

## Before you start (ask Infra / the DBA)

1. Both Zone B servers are **clean**: no production `pid-api`/`pid-web`, no production cron (preflight checks).
2. An **empty database `pid_pilot`** and a user for it on the staging RDS (name must contain `pilot`).
3. A read-only login for the **production database**, for the one-time dump, and the BE server allowed to reach it.
4. The `PID_SUBNET` that preflight suggests, confirmed against the office/VPN ranges.
5. Outbound: GitHub, Docker registry, npm, the staging RDS (and the production RDS for the dump).

## Steps (each is a gate: do not start the next before it passes)

Run everything from your checkout of the SIT branch, e.g. `/opt/plant-information-dashboard` on **both** servers
(`git clone`, `git checkout sit`). Settings live in `/opt/pid-pilot`, so `git pull` never overwrites them.

1. **Is the server clean?** On each server: `bash deploy/zone-b-pilot/preflight.sh be` (BE) or `... fe` (FE).
   Add `RDS_HOST=<production db host>` on the BE. *Gate: no FAIL lines.*
2. **Settings.** `mkdir -p /opt/pid-pilot && chmod 700 /opt/pid-pilot`. Copy the examples in this folder:
   `compose.env.example` -> `/opt/pid-pilot/.env` (both servers), `pilot.env.example` -> `pilot.env` and
   `secrets.pilot.env.example` -> `secrets.pilot.env` (BE; `chmod 600` the secrets file). Fill every `FILL_`
   with `nano`. `openssl rand -hex 32` makes the two random values. *Gate: `preflight.sh` shows the same OK lines.*
3. **Copy the database (BE).** Copy `copy-db.env.example` -> `/opt/pid-pilot/copy-db.env` (`chmod 600`), fill it,
   run `bash deploy/zone-b-pilot/copy-db.sh`, then `rm /opt/pid-pilot/copy-db.env`.
   The script refuses to write to a database whose name lacks `pilot`, or to a non-empty one; it unlinks Hub
   users and switches off gauge sources and the DataHub sync in the copy. *Gate: "Copy complete." and all counts OK.*
4. **Deploy the BE, then the FE.** `deploy/zone-b-pilot/release.sh be sit`, then on the FE server
   `deploy/zone-b-pilot/release.sh fe sit`. The BE release applies the migrations once and replaces the two API
   containers one at a time. *Gate: both containers healthy; the FE answers `/healthz` and `/api/v1/health/ready`.*
5. **Local sign-in (BE).** `bash deploy/zone-b-pilot/set-local-password.sh` (asks for a 12+ character password).
6. **Run the checks (BE).**
   `PILOT_ADMIN_PASSWORD='...' bash deploy/zone-b-pilot/checks.sh 2>&1 | tee /opt/pid-pilot/checks-$(date +%F).log`
   It runs sign-in on either node, write on one node and read on the other, stop each node under load, the
   503-on-drain, killing the DB sessions, one-poller-at-a-time, and "nothing reaches production". Keep the log.
   Also open `http://172.28.96.50:8092` from the office and click around.
   *Gate: 0 failed; nothing reached a production system.*
7. **Optional, database TLS.** Put the ApsaraDB CA in `/opt/pid-pilot/certs/`, set `PID_PILOT_CERTS`,
   `DATABASE_SSL_MODE=require` and `DATABASE_SSL_CA=/app/certs/<file>` in `pilot.env`, release the BE again and
   rerun the checks. This proves guideline R7 against a real server.
8. **Write up** the results and findings (the checks log, anything that needed a workaround) and send them to the HA lead.
9. **Clean up.** `bash deploy/zone-b-pilot/cleanup.sh be --drop-db`, `... cleanup.sh fe`, then delete `/opt/pid-pilot`.

## What this does NOT prove

- The real ALB, its health-check timings and the internal listener (Step 5, with an Infra-provided test hostname).
- Routing a Zone A user to a Zone B node, the IPsec route for office users, or the Synology (PID needs none).
- The gauge route from Zone B: gauges are off in the pilot. `preflight.sh be` checks the network route; to test a
  real poll, enable one source in Master > Tank gauging yourself, knowing it reads that production gauge.
- Where the poll, purge and backup cron should run with two nodes (open decision D4).

## Rollback

`docker tag pid-api:prev pid-api:pilot && deploy/zone-b-pilot/dc.sh be up -d --force-recreate` (FE: `pid-web`).
The pilot never touches production, so the worst case is `cleanup.sh`.
