# PID two-zone pilot (HA guideline v4: runbook phases 2-9)

The isolated test of the two-zone setup, on the four test servers, **through ALB-Local**: one backend container
per backend server, one frontend container per frontend server, a **pilot copy of the production database on the
staging RDS**, Hub sign-in off, no cron, gauges switched off. Nothing in it can write to, or reach, a production
system. It follows the guideline's runbook; PM Tool's pilot is the model (`deploy/zone-b-pilot/` on its HA branch).
The local rehearsal of the same checks is `deploy/ha-test/ha-test.sh`.

| Node | IP | Runs | Port |
|---|---|---|---|
| FE Zone A Test | 172.28.85.50 | `pid-pilot-web` (nginx: pages, /healthz, /api + /auth proxy) | 8093 |
| FE Zone B | 172.28.96.50 | the same image | 8093 |
| BE Zone A Test | 172.28.85.51 | `pid-pilot-api` | 13011 |
| BE Zone B | 172.28.96.51 | `pid-pilot-api` | 13011 |
| ALB-Local | 172.28.92.68 (A), 172.28.103.207 (B) | HTTP:80 rule `pid-pilot.kpndomain.com` -> both frontends; internal HTTP:**13010** (frontends only) -> both backends | 80, 13010 |

Ports are PID's own. 8092 is taken by the Overtime pilot on FE Zone A Test, so PID uses 8093; 13011 and 13010 were free on 10 Dec. Confirm all three are in Infra's register (preflight checks the host side). Request path: browser -> ALB :80 -> FE
:8093 -> nginx sends /api to the ALB :13010 -> BE :13011 -> staging RDS.

What PID does **not** need from the runbook: **Phase 3 (Synology)** and the **mail catcher**. PID stores no files
(the Excel parser only uses a scratch temp folder) and sends no e-mail. Everything else applies.

Settings live in `/opt/pid-pilot` (outside the checkout, so `git pull` never touches them): `.env` (all four
servers), `pilot.env` and `secrets.pilot.env` (both backends, **identical**), copied from the `*.example` files
here. Passwords go in with `nano`, never on a command line. `FILL_` marks a value to edit.

## Phase 1: Infra prerequisites (confirm, do not assume)

PM's pilot used these same servers, so most should hold. Confirm with Infra before you start:

1. Servers: they are clones, not clean (surveyed 10 Dec with `assess.sh`). Clean up only PID's own leftovers: `/etc/cron.d/pid-production` on both BEs, the production `pid-api` / `pid-web` containers (FE Zone B's is running) and `/opt/pid` (copied production secrets).
2. Internet through the NAT gateway: `curl -sS -m 10 -o /dev/null -w "%{http_code}\n" https://github.com` prints 200 on all four.
3. Each vSwitch is on route table `vtb-k1aud9ikcs1qclmxrigna`, and the office is routed to whole ranges `172.28.80.0/20` and `172.28.96.0/20`.
4. **Security group KPN-EUP**, one rule per line with a description naming PID: FE port **8093** and BE port **13011** from `172.28.80.0/20` and `172.28.96.0/20`.
5. **RDS whitelist:** both backend IPs (172.28.85.51, 172.28.96.51) on the staging RDS; BE Zone B also on the production RDS, read once for the copy. Check `SHOW max_connections;` against 2 x `PG_POOL_MAX` (10).
6. **Port and subnet register:** PID's FE 8093, BE 13011, ALB internal listener 13010 and a Docker `/24` per server.
7. **Test hostname** `pid-pilot.kpndomain.com`: no DNS record, testers use a hosts-file line (Phase 7).

## Phase 2: prepare every server (all four)

Run as root over PuTTY; **`hostname -I | awk '{print $1}'` first**, it must print the server you meant.

1. **What already runs.** `docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'`, `crontab -l; ls /etc/cron.d`, `systemctl is-active nginx`, `grep -nE 'cifs|nfs' /etc/fstab`. These servers also host the JPS and PM Tool pilots, so expect their containers: leave them alone. On a clone, get Infra's agreement before stopping anything that is not yours (JPS found leftover production cron and Synology mounts on BE Zone A Test).
2. **Host routes.** `ip route`, `ip route get 172.30.1.94`, `ip route get 172.30.61.190`. They must say `via <vSwitch gateway> dev eth0` (Zone A 172.28.95.253, Zone B 172.28.111.253), never `dev br-...`. The guideline's Phase 2 step 2 has the fixes.
3. **Code.** `cd /opt && git clone https://github.com/dwsitproject-hub/plant-information-dashboard.git && git -C /opt/plant-information-dashboard checkout sit`
4. **Settings folder.** `mkdir -p /opt/pid-pilot && chmod 700 /opt/pid-pilot`, then copy the examples in (below).
5. **Preflight (read-only).** `bash /opt/plant-information-dashboard/deploy/zone-b-pilot/preflight.sh be` on a backend, `... fe` on a frontend. Add `RDS_HOST=<production db host>` on BE Zone B.

**Phase 2 is done when** preflight shows no FAIL line on any of the four servers and the routes show the gateway.
Preflight prints a `PID_SUBNET` for **that server**: put it in that server's `.env`. Subnets must be unique per app on a shared server (PM 192.168.250.0/24, JPS 192.168.251.0/24): PID uses **192.168.247.0/24** on all four (free everywhere on 10 Dec; preflight's own suggestion may differ per server, ignore it).

## Phase 4: test database (BE Zone B)

1. In DMS on the staging instance (privileged account): `CREATE USER pid_pilot WITH PASSWORD 'FILL_PASSWORD'; CREATE DATABASE pid_pilot OWNER pid_pilot;` Keep the password in the vault.
2. Optionally copy `copy-db.env.example` to `/opt/pid-pilot/copy-db.env` (hosts, users, database names: no passwords). Run `bash deploy/zone-b-pilot/copy-db.sh`: it asks for the missing values and the two passwords (not shown). It opens the pilot database first, refuses a name without `pilot` or a non-empty database, dumps production read-only, restores, **makes the copy harmless** (unlinks Hub users, switches off gauge sources and the DataHub sync) and prints row counts.
3. The dump in `/opt/pid-pilot/backups` is production data: `cleanup.sh` deletes it.
4. Write `DATABASE_URL` into `secrets.pilot.env` with the password percent-encoded (the header of that file has the one-liner).

**Phase 4 is done when** the row counts match production and "gauge sources still enabled in the pilot: 0".

## Phase 5: backends (BE Zone B first, then BE Zone A Test)

1. `.env`: `PID_SUBNET` (this server), `PID_PILOT_BIND_IP` = **this server's own IP**. `pilot.env` and `secrets.pilot.env`: fill, `chmod 600` the secrets. `JWT_SECRET` (`openssl rand -hex 32`) is generated once and **identical on both backends**, or a sign-in in one zone is rejected by the other.
2. `bash /opt/plant-information-dashboard/deploy/zone-b-pilot/release.sh be sit`, then `curl -s http://<this IP>:13011/api/v1/health/ready` -> `{"ok":true,"db":"ok"}`.
3. **BE Zone A Test:** copy BE Zone B's three settings files and change only `PID_PILOT_BIND_IP` (and its own `PID_SUBNET`). Run preflight again, then `release.sh be sit --skip-migrate`.
4. `bash deploy/zone-b-pilot/set-local-password.sh` on BE Zone B (the Hub is off; this gives testers a local `admin` sign-in).

**Phase 5 is done when** both backends answer `/api/v1/health/ready` with ok and `docker ps` on each shows exactly one `pid-pilot-api`, healthy.

## Phase 6: frontends

1. `.env` on each frontend: `PID_SUBNET`, `PID_PILOT_FE_IP` and `PID_PILOT_WEB_BIND` = **this server's IP** (a copied value makes the container exit with code 255). Before Phase 7 exists, set `PID_BACKEND_SERVERS` to the two backends directly (the commented line in `compose.env.example`), then switch to the ALB addresses.
2. `bash /opt/plant-information-dashboard/deploy/zone-b-pilot/release.sh fe sit`. It prints `/healthz -> 200`, the ready check and the upstream block. nginx keeps idle backend connections 10 s (the ALB's is 75 s), retries a failed GET on the other address, and does not re-send a failed POST.

**Phase 6 is done when** both frontends answer `/healthz` with 200 and `/api/v1/health/ready` with ok.

## Phase 7: ALB (Infra, or you with console access): Server Load Balancer -> ALB -> ALB-Local

| Step | Setting |
|---|---|
| 1. Server group `pid-pilot-web` | FE 172.28.85.50 and 172.28.96.50 on **8093**, weight 100. Health check HTTP **HEAD `/healthz`**, timeout 2 s, interval 2 s, healthy 2, unhealthy 2, `http_2xx` only. Draining on, 30 s. Session persistence off |
| 2. Rule on HTTP:80 | Domain `pid-pilot.kpndomain.com` -> forward to `pid-pilot-web`. Leave the default action alone |
| 3. Server group `pid-pilot-api` | BE 172.28.85.51 and 172.28.96.51 on **13011**, weight 100. Health check HTTP **GET `/api/v1/health/ready`**, same 2 s / 2 s / 2 / 2, `http_2xx`. Draining on, 30 s |
| 4. Internal listener | HTTP **13010**, name `pid-pilot-api-internal`, default action -> `pid-pilot-api`. Request timeout 120 s, idle timeout **75 s**, add X-Forwarded-For |
| 5. `sg-alb-local` (the ALB's own group) | Allow TCP 13010 from 172.28.85.50/32 and 172.28.96.50/32 (priority 1); **Deny TCP 13010 from 0.0.0.0/0** (priority 100); default Allow 80/443 from anywhere. Never put that Deny in KPN-EUP |
| 6. Testers' laptops | As administrator add `172.28.92.68 pid-pilot.kpndomain.com` to `C:\Windows\System32\drivers\etc\hosts`, then `ipconfig /flushdns` |

Now put the ALB addresses in each frontend's `.env` (`PID_BACKEND_SERVERS`, see `compose.env.example`) and run
`release.sh fe sit` again. PID's health paths differ from the guideline's examples (`/healthz`, `/api/v1/health`),
so the ALB checks above use PID's paths.

| Check | Where | Command | Pass |
|---|---|---|---|
| Groups healthy | ALB console | both server groups | every server Healthy |
| Through the ALB | Office laptop | `.\loop.ps1 -Count 40 -DelayMs 0` | 40 x 200 |
| Zone B address | Office laptop | `1..10 \| % { curl.exe -s -o NUL -w "%{http_code} " -H "Host: pid-pilot.kpndomain.com" http://172.28.103.207/api/v1/health }` | 10 x 200 |
| Both frontends serve | Laptop, then each FE | 40 requests to `/?albtest=N`, then `docker logs pid-pilot-web 2>&1 \| grep -c albtest` on each FE | the two counts add up to 40 |
| Internal listener closed to users | Office laptop | `curl.exe -s -m 5 -o NUL -w "%{http_code}" http://172.28.92.68:13010/api/v1/health/ready` | 000 |
| Internal listener open to frontends | Each FE | `curl -s -o /dev/null -w "%{http_code}\n" http://172.28.92.68:13010/api/v1/health/ready` | 200 |

## Phase 8: tests (through the ALB, with `loop.ps1` running on an office laptop)

Keep each output. A test passes only if the loop shows no failed request, unless the table says otherwise.

| # | Test | How | Pass |
|---|---|---|---|
| T1 | App checks across zones | On BE Zone B: `HA_NODE1=http://172.28.96.51:13011 HA_NODE2=http://172.28.85.51:13011 PILOT_ADMIN_PASSWORD='...' bash deploy/zone-b-pilot/ha-check.sh 2>&1 \| tee /opt/pid-pilot/ha-check-$(date +%F).log` | all checks pass |
| T2 | One frontend down | Loop running; on FE Zone B `docker stop pid-pilot-web`, wait 30 s, `docker start pid-pilot-web` | all 200 |
| T3 | One backend down | Loop running; `docker stop pid-pilot-api` on one BE, wait 30 s, start it | all 200 |
| T4 | Every backend down | Stop it on both BEs, then start both | 502 while down; 200 within about 10 s of the start |
| T5 | Zone B outage | Stop FE Zone B's web and BE Zone B's api together | a few failures for at most about 8 s, then all 200 |
| T6 | Database connections dropped | Part of `ha-check.sh` (kills the pilot's DB sessions) | containers stay up, 0 restarts, ready back to ok |
| T7 | Files across zones | Not applicable: PID stores no files | n/a |
| T8 | Jobs run once | `ha-check.sh` shows the poller is refused while another run holds the lock. PID sends no e-mail | pass |
| T9 | Users stay signed in | Signed in in a browser during T2-T5; open and save a record | no sign-out, saves land |
| T10 | Backends closed to users | Laptop: `Test-NetConnection 172.28.96.51 -Port 13011` and the internal-listener check above | False / 000 |
| T11 | Production untouched | Compare production containers, logs and database before and after; `ha-check.sh` shows gauges, DataHub and Hub are off | no change |

Known gap (guideline): in KPN-EUP the servers reach each other on every port, so a frontend can still call a
backend directly; production closes it with one security group per role.

**Phase 8 is done when** T1-T11 pass and the write-up (results, findings, an owner per finding) is with the HA lead.
Optional database TLS test: put the ApsaraDB CA in `/opt/pid-pilot/certs/`, set `PID_PILOT_CERTS`,
`DATABASE_SSL_MODE=require` and `DATABASE_SSL_CA=/app/certs/<file>` in `pilot.env`, release both backends again and rerun T1.

## Phase 9: day to day

One server at a time, drained in the ALB first: set its weight to **0**, wait 30 s, run `release.sh be|fe <branch|tag>`,
check `curl -s http://<IP>:13011/api/v1/health/ready` (BE) or `.../healthz` (FE), set the weight back to **100** and
wait for Healthy, then the next server. Backends first, then frontends (schema changes are additive).
Rollback (same drain): `docker tag pid-api:prev pid-api:pilot && deploy/zone-b-pilot/dc.sh be up -d --force-recreate`
(frontend: `pid-web`). Never on a shared server: `systemctl restart docker`, `docker system prune`, `netplan apply`,
or touching another app's container, network, volume or mount.

## Clean-up (Phase 11, test leftovers)

`bash deploy/zone-b-pilot/cleanup.sh be --drop-db` on BE Zone B, `cleanup.sh be` on BE Zone A Test, `cleanup.sh fe`
on both frontends; then delete `/opt/pid-pilot`; remove the `pid-pilot-web` / `pid-pilot-api` server groups, the
hostname rule and the 13010 listener from ALB-Local, the testers' hosts-file lines, the backend IPs from the RDS
whitelists, and PID's rules from KPN-EUP.

## What this does NOT prove

Production cutover (phase 10), the WAF, and a real gauge poll from Zone B (gauges are off; `preflight.sh be`
checks the network route; to test one, enable a source in Master > Tank gauging yourself, knowing it reads that
production gauge). Where the poll, purge and backup cron should run with two nodes is still open (decision D4).
Another single-node dependency: the Windows task that sends Excel reports and logsheets over SSH runs
`docker exec pid-api` on one backend; it needs the same decision.
