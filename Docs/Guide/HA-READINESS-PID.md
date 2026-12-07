# PID (Storage Tank Monitor) - HA readiness, Step 1

Scored against "HA, API GW, Redis & DRC - Application Team Guideline v4" (R1-R10).
Branch `sit` @ `5ea5c0b`, 7 Dec 2026. Scored from the repository only; server-side values are marked **unverified**.

Guideline verdict for PID: "Config only - baseline only", effort S. This scoring finds more than baseline (R2, R3, R7, R8, R10), so the HA lead should confirm the effort.

## Scorecard

| # | Rule | Status | Finding | Where |
|---|---|---|---|---|
| R1 | No app TLS; trust proxy headers only from known hops | Partial | No TLS in the app. `TRUST_PROXY=172.28.80.50` is a single hop; behind the ALB it must trust ALB -> FE nginx. | `deploy/production/production.env`, `Backend/src/index.js:25` |
| R2 | Same FE image on both nodes, no state, no host-IP binds | **Fail** | `container_name: pid-api` / `pid-web`; ports bound to `172.28.80.50:3091` and `172.28.80.51:3011`. Cron and the logsheet loader call `pid-api` by name. | `deploy/production/be.compose.yml`, `fe.compose.yml`, `cron.pid-production` |
| R3 | BE exposes only `/api` + health; FE forwards `/api` to both BEs | **Fail** | Health endpoints exist (`/api/v1/health`, `/health/ready`) and the BE serves no pages. FE nginx has one `PID_BACKEND_URL`: no second upstream, no retry. | `deploy/production/nginx/pid-web.conf.template` |
| R4 | No session/cache/file in process memory or local disk | Pass (note) | JWT sign-in, no file writes. Rate limit and login throttle are in memory, so counts are per node (limits effectively double). | `Backend/src/rateLimit.js`, `loginThrottle.js` |
| R5 | Every job runs once, not once per node | Partial | Gauge poller takes a Postgres advisory lock. Poll/purge/backup cron exists on the BE host only. Windows jump-host tasks (logsheet, sounding, utility, refinery quality) are a single-instance dependency. | `Backend/src/tankgauging/poll.js`, `deploy/production/cron.pid-production`, `Frontend/scripts/install-*-task.ps1` |
| R6 | Redis | N/A | PID uses none. | - |
| R7 | DB by hostname, TLS on, reconnect after failover, migrations once | **Fail** | No SSL mode/CA in `db.js`; scripts use a bare `pg.Pool`. Pool error handler, `PG_POOL_MAX`, statement timeout and migration advisory lock are fine. 2 nodes = 20 connections: check `max_connections`. | `Backend/src/db.js`, `Backend/scripts/migrate.js` |
| R8 | No fixed IPs; Docker networks outside VPC/office ranges | **Fail** | `172.28.80.50/.51` hard-coded as defaults and in `production.env`; Hub pinned via `extra_hosts`. Subnet is already pinned through `PID_SUBNET` (value **unverified**). | compose files, `production.env`, `preflight.sh` |
| R9 | Starts from image + env alone (DR) | Partial | Settings live in `/opt/pid`, outside the checkout. Image is built on the server by `release.sh`; DR needs it in a registry (open decision D5). | `deploy/production/release.sh` |
| R10 | Staging uses same images and env names as production | **Fail** | Staging uses `docker-compose.app.yml` and `docker-compose.backend-api-only.yml`; production uses `be.compose.yml` / `fe.compose.yml`. | repo root, `deploy/production/` |

Also required by the guideline:

- **Health checks:** FE `/healthz` present. BE `/api/v1/health` (live) and `/api/v1/health/ready` (DB) present. No file-store check needed (PID writes no files).
- **Graceful stop:** SIGTERM handler exists, but `/health/ready` does not fail first, and the force-exit is 10 s (guideline: ~25 s).
- **Connection budget:** `PG_POOL_MAX=10` from env. Good.
- **Weak secrets:** `JWT_SECRET` is required, but there is no weak-value check.

## Inventory

**Hostnames:** `pid.kpndomain.com` (internal), `dwshub.kpndomain.com` (private Hub, OIDC). Callback: `http://pid.kpndomain.com/auth/oidc/callback`. CORS also lists `http://172.28.80.50:3091`.

**Ports:** FE 3091 (container 80), BE 3011 (container 3010).

**Jobs (BE host, `/etc/cron.d/pid-production`):**

| Job | Schedule | Notes |
|---|---|---|
| Gauge poll | every 5 min | advisory lock key 930932 |
| Gauge sample purge | daily 02:20 | |
| DB backup | daily 01:40 | `backup.sh` |

**Jobs off-box:** Windows jump-host scheduled tasks (logsheet sync/bridge, analytical, sounding, utility, refinery quality, RFA004A/B, TNF004). They send data to staging and production over SSH. **Unverified:** their connection target and how they will behave with two BEs.

**Outside systems:** gauge hosts `172.16.250.15:80`, `172.16.250.16:80`, `172.16.11.77:80`, `172.16.11.28:80` (need a route from Zone B). DWS Hub (OIDC). Data Hub client target: **unverified**.

**Files:** none (no Synology mount needed).

## Unverified / to confirm with Infra

1. Real `DATABASE_URL` host, and whether the instance allows TLS.
2. `PID_SUBNET` value in `/opt/pid/.env`, outside `172.16.0.0/12` and office ranges.
3. Route from Zone B to the four gauge hosts.
4. Internal ALB listener name and port for the PID BE (open decision D3).
5. Where the poll/purge/backup cron should run once there are two BE nodes (open decision D4).
6. Jump-host SSH target after cutover.
7. Image registry for DR (D5).

## Gate

Step 1 passes when the HA lead has reviewed this list.
