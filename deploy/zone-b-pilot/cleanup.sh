#!/usr/bin/env bash
# Pilot step 9: clean up when the pilot is done. Run on EACH pilot server (role be|fe).
#
#   bash deploy/zone-b-pilot/cleanup.sh be [--drop-db]
#   bash deploy/zone-b-pilot/cleanup.sh fe
#
# Removes the pilot containers, the pilot images and (be) the dumps in /opt/pid-pilot/backups. With --drop-db
# (be) it also drops the pilot database - only when its name contains "pilot". It leaves /opt/pid-pilot's
# settings and your checkout alone, and tells you what is left to delete by hand.
set -euo pipefail
ROLE="${1:-}"
case "$ROLE" in be|fe) ;; *) echo "usage: cleanup.sh be|fe [--drop-db]" >&2; exit 2 ;; esac
DROP=0; [ "${2:-}" = --drop-db ] && DROP=1
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "Removing the pilot containers..."
"$HERE/dc.sh" "$ROLE" down --remove-orphans || true
IMAGES="pid-web:pilot pid-web:prev"; [ "$ROLE" = be ] && IMAGES="pid-api:pilot pid-api:prev"
for i in $IMAGES; do docker image rm "$i" >/dev/null 2>&1 && echo "removed image $i" || true; done
docker network rm pid_pilot_net >/dev/null 2>&1 && echo "removed network pid_pilot_net" || true

if [ "$ROLE" = be ]; then
  rm -f "$RUN"/backups/production-copy-*.dump "$RUN"/copy-db.env 2>/dev/null && echo "removed the production dump and copy-db.env"
  if [ "$DROP" = 1 ]; then
    URL=$(grep -E '^DATABASE_URL=' "$RUN/secrets.pilot.env" | cut -d= -f2-)
    DB="${URL##*/}"; DB="${DB%%\?*}"
    case "$DB" in *pilot*) ;; *) echo "STOP - '$DB' does not contain 'pilot'; not dropping it" >&2; exit 1 ;; esac
    BASE="${URL%/*}"
    echo "Dropping database $DB ..."
    docker run --rm -e "U=$BASE/postgres" -e "DB=$DB" "${PG_CLIENT_IMAGE:-postgres:18-alpine}" sh -c 'psql "$U" -qc "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)"' || echo "(could not drop it: ask the database admin to drop $DB)"
  else
    echo "The pilot database is still there. Re-run with --drop-db, or ask the database admin to drop it."
  fi
fi
echo "Left for you: remove $RUN (rm -rf $RUN) and, if you cloned it only for the pilot, the repository checkout."
