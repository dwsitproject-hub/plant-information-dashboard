#!/usr/bin/env bash
# Docker Compose for the PID Zone B pilot containers. The compose files stay in the checkout; everything
# filled in on the server is read from /opt/pid-pilot (.env, pilot.env, secrets.pilot.env).
#
#   <checkout>/deploy/zone-b-pilot/dc.sh be ps          # on the Zone B BE server
#   <checkout>/deploy/zone-b-pilot/dc.sh fe logs -f     # on the Zone B FE server
set -euo pipefail
ROLE="${1:-}"
case "$ROLE" in be|fe) shift ;; *) echo "usage: dc.sh be|fe <docker compose command...>" >&2; exit 2 ;; esac
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export PID_SRC_DIR="$(cd "$HERE/../.." && pwd)"
exec docker compose --project-directory "$RUN" -f "$HERE/$ROLE.compose.yml" "$@"
