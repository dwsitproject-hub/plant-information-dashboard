#!/usr/bin/env bash
# PID two-zone pilot release on ONE server (guideline Phase 5 step 3 / Phase 6 step 3): checks out the exact
# commit, keeps the running image as :prev (rollback), builds, and
#   be  runs the schema migration ONCE as a one-off step before the container (the migration takes a Postgres
#       advisory lock, so a second server finding nothing pending, or two at once, cannot collide), then
#       recreates the ONE backend container and waits up to 90 s for it to be healthy;
#   fe  rebuilds and recreates the ONE web container.
#
#   deploy/zone-b-pilot/release.sh be SIT        # BE Zone B first, then BE Zone A Test
#   deploy/zone-b-pilot/release.sh fe SIT        # then each frontend
#   ... be SIT --skip-migrate   leave the database schema alone (e.g. the second backend)
#
# SIT is the branch, a tag or a commit (default: what the checkout is on). Refuses when the checkout has local
# edits or a settings file still holds FILL_ values. Deploy one server at a time with its ALB weight at 0 (README
# Phase 9): schema changes are additive, so backends first, then frontends.
set -euo pipefail
ROLE="${1:-}"; REF="${2:-}"
case "$ROLE" in be|fe) ;; *) echo "usage: release.sh be|fe [branch|tag|commit] [--skip-migrate]" >&2; exit 2 ;; esac
[ "${REF#--}" = "$REF" ] || REF=""
MIGRATE=1
for arg in "$@"; do [ "$arg" = --skip-migrate ] && MIGRATE=0; done

RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$HERE/../.." && pwd)"
DC="$HERE/dc.sh $ROLE"
stop() { echo "STOP - $*" >&2; exit 1; }
echo "This server: $(hostname -I | awk '{print $1}')"

need_filled() {
  [ -f "$RUN/$1" ] || stop "$RUN/$1 is missing (copy it from deploy/zone-b-pilot/*.example)"
  if grep -nE '^[^#]*FILL_' "$RUN/$1"; then stop "fill in the FILL_ values above in $RUN/$1"; fi
}
need_filled .env
if [ "$ROLE" = be ]; then
  need_filled pilot.env
  need_filled secrets.pilot.env
  [ "$(stat -c %a "$RUN/secrets.pilot.env")" = 600 ] || stop "chmod 600 $RUN/secrets.pilot.env"
  grep -qE '^DATABASE_URL=.*/[^/]*pilot' "$RUN/secrets.pilot.env" || stop "DATABASE_URL in secrets.pilot.env must point at a database whose name contains 'pilot'"
fi

[ -z "$(git -C "$SRC" status --porcelain --untracked-files=no)" ] || { git -C "$SRC" status -sb; stop "the checkout $SRC has local changes"; }
if [ -n "$REF" ]; then
  git -C "$SRC" fetch --tags --force origin
  if git -C "$SRC" show-ref -q --verify "refs/remotes/origin/$REF"; then
    git -C "$SRC" -c advice.detachedHead=false checkout -q -B "$REF" "origin/$REF"
  else
    git -C "$SRC" -c advice.detachedHead=false checkout -q "$REF" || stop "cannot check out $REF"
  fi
fi
SHA=$(git -C "$SRC" rev-parse --short HEAD)
echo "Releasing $(git -C "$SRC" rev-parse --abbrev-ref HEAD) @ $SHA: $(git -C "$SRC" log -1 --format=%s | cut -c1-70)"

wait_healthy() {  # container, tries of 2 s
  local s=starting
  for _ in $(seq 1 "$2"); do
    s=$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null || echo missing)
    [ "$s" = healthy ] && break
    sleep 2
  done
  echo "  $1: $s"
  [ "$s" = healthy ]
}
envval() { grep -sE "^$1=" "$RUN/.env" | head -1 | cut -d= -f2-; }

if [ "$ROLE" = be ]; then
  docker image inspect pid-api:pilot >/dev/null 2>&1 && docker tag pid-api:pilot pid-api:prev
  docker build -t pid-api:pilot "$SRC/Backend"
  if [ "$MIGRATE" = 1 ]; then
    echo "Applying database migrations (once, before the container)..."
    $DC run --rm --no-deps pid-api npm run migrate
  fi
  $DC up -d --force-recreate pid-api
  wait_healthy pid-pilot-api 45 || { docker logs --tail 30 pid-pilot-api >&2; stop "pid-pilot-api is not healthy (rollback: docker tag pid-api:prev pid-api:pilot && $DC up -d --force-recreate)"; }
  P=$(envval PID_PILOT_API_PORT)
  curl -sS "http://$(envval PID_PILOT_BIND_IP):${P:-13011}/api/v1/health/ready"; echo
else
  docker image inspect pid-web:pilot >/dev/null 2>&1 && docker tag pid-web:pilot pid-web:prev
  docker build --build-arg VITE_DATA_SOURCE=api --build-arg VITE_API_URL=/api/v1 --build-arg "VITE_GIT_SHA=$SHA" -t pid-web:pilot "$SRC/Frontend"
  $DC up -d --force-recreate pid-web
  wait_healthy pid-pilot-web 45 || { docker logs --tail 30 pid-pilot-web >&2; stop "pid-pilot-web is not healthy (a bind address copied from the other zone makes it exit with code 255)"; }
  BIND=$(envval PID_PILOT_WEB_BIND)
  curl -s -o /dev/null -w "/healthz -> %{http_code}\n" "http://$BIND/healthz"
  curl -sS "http://$BIND/api/v1/health/ready"; echo
  docker exec pid-pilot-web sh -c "sed -n '1,/^}/p' /etc/nginx/conf.d/default.conf | grep -E 'upstream|server '"
fi
IMG=pid-web; [ "$ROLE" = be ] && IMG=pid-api
echo "Pilot $ROLE on $(hostname -I | awk '{print $1}') is running $SHA. Rollback: docker tag $IMG:prev $IMG:pilot && $DC up -d --force-recreate"
