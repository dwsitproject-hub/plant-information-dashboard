#!/usr/bin/env bash
# PID Zone B pilot release on ONE server (pilot step 5): builds the image from the checkout as it is (your SIT
# branch), keeps the old one as :prev, then
#   be  applies the migrations ONCE, then replaces the two API containers one at a time, each only after the
#       previous one reports healthy (a rolling release);
#   fe  rebuilds and recreates the web container.
#
#   deploy/zone-b-pilot/release.sh be [SIT]       # BE server first
#   deploy/zone-b-pilot/release.sh fe [SIT]       # then the FE server
#   ... be SIT --skip-migrate   leave the database schema alone
#
# [SIT] is the branch to check out (default: the branch the checkout is on). Refuses when the checkout has
# local edits or a settings file still holds FILL_ values.
set -euo pipefail
ROLE="${1:-}"; REF="${2:-}"
case "$ROLE" in be|fe) ;; *) echo "usage: release.sh be|fe [branch] [--skip-migrate]" >&2; exit 2 ;; esac
[ "${REF#--}" = "$REF" ] || REF=""
MIGRATE=1
for arg in "$@"; do [ "$arg" = --skip-migrate ] && MIGRATE=0; done

RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$HERE/../.." && pwd)"
DC="$HERE/dc.sh $ROLE"
stop() { echo "STOP - $*" >&2; exit 1; }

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
  git -C "$SRC" fetch origin "$REF" && git -C "$SRC" checkout -q "$REF" && git -C "$SRC" merge -q --ff-only "origin/$REF" || stop "cannot update branch $REF"
fi
SHA=$(git -C "$SRC" rev-parse --short HEAD)
echo "Releasing $(git -C "$SRC" rev-parse --abbrev-ref HEAD) @ $SHA: $(git -C "$SRC" log -1 --format=%s | cut -c1-70)"

wait_healthy() {  # container, seconds
  local s=starting
  for _ in $(seq 1 "${2:-45}"); do
    s=$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null || echo missing)
    [ "$s" = healthy ] && break
    sleep 2
  done
  echo "  $1: $s"
  [ "$s" = healthy ]
}

if [ "$ROLE" = be ]; then
  docker image inspect pid-api:pilot >/dev/null 2>&1 && docker tag pid-api:pilot pid-api:prev
  docker build -t pid-api:pilot "$SRC/Backend"
  if [ "$MIGRATE" = 1 ]; then
    echo "Applying database migrations (once)..."
    $DC run --rm --no-deps pid-api-1 npm run migrate
  fi
  for n in 1 2; do
    echo "Replacing API container $n..."
    $DC up -d --no-deps --force-recreate "pid-api-$n"
    wait_healthy "pid-pilot-api-$n" || { docker logs --tail 40 "pid-pilot-api-$n" >&2; stop "pid-pilot-api-$n is not healthy: the other one is still running the old version (rollback: docker tag pid-api:prev pid-api:pilot && $DC up -d --force-recreate)"; }
  done
  P1=$(grep -sE '^PID_PILOT_API1_PORT=' "$RUN/.env" | cut -d= -f2); P2=$(grep -sE '^PID_PILOT_API2_PORT=' "$RUN/.env" | cut -d= -f2)
  IP=$(grep -sE '^PID_PILOT_BIND_IP=' "$RUN/.env" | cut -d= -f2)
  for p in "${P1:-13011}" "${P2:-13012}"; do curl -sS "http://$IP:$p/api/v1/health/ready" && echo; done
else
  docker image inspect pid-web:pilot >/dev/null 2>&1 && docker tag pid-web:pilot pid-web:prev
  docker build --build-arg VITE_DATA_SOURCE=api --build-arg VITE_API_URL=/api/v1 --build-arg "VITE_GIT_SHA=$SHA" -t pid-web:pilot "$SRC/Frontend"
  $DC up -d --force-recreate
  wait_healthy pid-pilot-web 30 || { docker logs --tail 40 pid-pilot-web >&2; stop "pid-pilot-web is not healthy"; }
  BIND=$(grep -sE '^PID_PILOT_WEB_BIND=' "$RUN/.env" | cut -d= -f2)
  curl -fsS "http://$BIND/healthz"
  curl -sS "http://$BIND/api/v1/health/ready" && echo
fi
IMG=pid-web; [ "$ROLE" = be ] && IMG=pid-api
echo "Pilot $ROLE is running $SHA. Rollback: docker tag $IMG:prev $IMG:pilot && $DC up -d --force-recreate"
