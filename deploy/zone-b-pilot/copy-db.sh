#!/usr/bin/env bash
# ONE-TIME: copy the PRODUCTION database into the EMPTY pilot database on the staging RDS (guideline Phase 4,
# step 2). Run on BE Zone B (whitelisted on both RDS instances).
#
#   bash deploy/zone-b-pilot/copy-db.sh
#
# Asks for anything not in /opt/pid-pilot/copy-db.env (hosts, users, databases: no secrets) and ALWAYS asks for the
# two passwords: typed, not shown, never on a command line, percent-encoded here. In order, stopping at the first
# problem:
#   1. opens the PILOT database first, so nothing is read from production if the pilot side is not ready; refuses
#      unless its name contains "pilot", differs from the source, and is empty;
#   2. pg_dump of production (custom format, no owners or grants, read only) into /opt/pid-pilot/backups;
#   3. pg_restore into the pilot database;
#   4. makes the copy harmless: unlinks every user from the Hub, switches OFF every gauge source and the DataHub
#      sync, so nothing in the pilot can reach a production system (PID sends no e-mail and has no webhooks);
#   5. compares row counts.
# The dump is production data: cleanup.sh deletes it.
set -euo pipefail
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
ENVF="$RUN/copy-db.env"
CLIENT="${PG_CLIENT_IMAGE:-postgres:18-alpine}"   # production runs PostgreSQL 18; a client reads any server up to its own version
stop() { echo "STOP - $*" >&2; exit 1; }
command -v python3 >/dev/null || stop "python3 is needed (percent-encoding the passwords)"

if [ -f "$ENVF" ]; then
  grep -qE '^[^#]*FILL_' "$ENVF" && stop "fill in the FILL_ values in $ENVF (or delete the file and answer the questions)"
  set -a; . "$ENVF"; set +a
fi
ask() {  # ask VAR "label" [default]
  local var="$1" label="$2" def="${3:-}" val
  if [ -z "${!var:-}" ]; then
    read -r -p "$label${def:+ [$def]}: " val
    printf -v "$var" '%s' "${val:-$def}"
  fi
  [ -n "${!var}" ] || stop "$var is empty"
}
ask SOURCE_HOST "Production database host"
ask SOURCE_PORT "Production port" 5432
ask SOURCE_USER "Production READ-ONLY user"
ask SOURCE_DB   "Production database name"
ask TARGET_HOST "Pilot database host (staging RDS)"
ask TARGET_PORT "Pilot port" 5432
ask TARGET_USER "Pilot user" pid_pilot
ask TARGET_DB   "Pilot database name (must contain 'pilot')" pid_pilot
case "$TARGET_DB" in *pilot*) ;; *) stop "the pilot database name '$TARGET_DB' does not contain 'pilot'. This script only ever writes to a pilot database." ;; esac
[ "$SOURCE_HOST:$SOURCE_PORT/$SOURCE_DB" != "$TARGET_HOST:$TARGET_PORT/$TARGET_DB" ] || stop "source and target are the same database"

enc() { python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.stdin.read().rstrip("\n"),safe=""))'; }
read -rs -p "Password of production user $SOURCE_USER (not shown): " SPW; echo
read -rs -p "Password of pilot user $TARGET_USER (not shown): " TPW; echo
export SOURCE_URL="postgresql://$SOURCE_USER:$(printf '%s' "$SPW" | enc)@$SOURCE_HOST:$SOURCE_PORT/$SOURCE_DB"
export TARGET_URL="postgresql://$TARGET_USER:$(printf '%s' "$TPW" | enc)@$TARGET_HOST:$TARGET_PORT/$TARGET_DB"
unset SPW TPW

mkdir -p "$RUN/backups" && chmod 700 "$RUN/backups"
NAME="production-copy-$(date +%Y%m%d-%H%M%S).dump"

docker run --rm -i -e SOURCE_URL -e TARGET_URL -e NAME="$NAME" -v "$RUN/backups:/backups" "$CLIENT" sh -eu <<'INNER'
echo "source (read only): ${SOURCE_URL##*@}"
echo "target (pilot):     ${TARGET_URL##*@}"

# Pilot side first: nothing is read from production if the pilot is not ready.
PV=$(psql "$TARGET_URL" -Atc 'show server_version') || { echo "STOP - cannot sign in to the PILOT database: user, password, database name, RDS whitelist"; exit 1; }
n=$(psql "$TARGET_URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'")
[ "$n" = 0 ] || { echo "STOP - the pilot database is not empty ($n tables). Drop and recreate it first (cleanup.sh be --drop-db)."; exit 1; }
SV=$(psql "$SOURCE_URL" -Atc 'show server_version') || { echo "STOP - cannot sign in to the PRODUCTION database: user, password, database name, RDS whitelist for this server"; exit 1; }
echo "production server: $SV"
echo "pilot server:      $PV"

echo "Dumping production (read only)..."
pg_dump --format=custom --no-owner --no-acl --file="/backups/$NAME" "$SOURCE_URL"
echo "dump: /backups/$NAME ($(du -h "/backups/$NAME" | cut -f1)) = production data, deleted by cleanup.sh"

echo "Restoring into the pilot database..."
# Without --exit-on-error: harmless lines (for example about transaction_timeout or the public schema) must not abort
# the copy; the row counts below are the real check.
pg_restore --no-owner --no-acl --dbname="$TARGET_URL" "/backups/$NAME" || echo "(pg_restore reported the warnings above - see the counts below)"

echo "Making the copy harmless..."
psql "$TARGET_URL" -q -v ON_ERROR_STOP=1 <<'SQL'
UPDATE users SET hub_user_id = NULL, updated_at = NOW() WHERE hub_user_id IS NOT NULL;
UPDATE tank_gauging_sources SET enabled = FALSE, updated_at = NOW() WHERE enabled;
UPDATE datahub_config SET enabled = FALSE, updated_at = NOW() WHERE enabled;
SQL
echo "  users unlinked from the Hub; gauge sources and DataHub sync switched off"

echo "Row counts (production / pilot):"
bad=0
for t in schema_migrations companies sites users roles user_roles user_sites tanks soundings storage_certificates quality_rules tank_gauging_sources tank_gauging_round_runs; do
  s=$(psql "$SOURCE_URL" -Atc "select count(*) from $t" 2>/dev/null || echo "-")
  p=$(psql "$TARGET_URL" -Atc "select count(*) from $t" 2>/dev/null || echo "-")
  # Production may keep writing while this runs, so production slightly AHEAD is expected; a missing table, or
  # the pilot holding MORE rows than production, is not.
  if [ "$p" = "-" ] || { [ "$s" != "-" ] && [ "$p" -gt "$s" ]; }; then mark=FAIL; bad=1
  elif [ "$s" = "$p" ]; then mark=OK
  else mark="WARN production wrote $((s - p)) more after the dump"; fi
  printf '  %-26s %10s %10s  %s\n' "$t" "$s" "$p" "$mark"
done
active=$(psql "$TARGET_URL" -Atc "select count(*) from tank_gauging_sources where enabled")
[ "$active" = 0 ] && echo "  gauge sources still enabled in the pilot: 0  OK" || { echo "  gauge sources still enabled in the pilot: $active  FAIL"; bad=1; }
[ "$bad" = 0 ] && echo "Copy complete." || { echo "STOP - a table is missing or larger in the pilot, or a gauge source is still on"; exit 1; }
INNER
echo "Done. Phase 4 is done when the counts match production. Next: delete $ENVF if you made one, then the backend release (README Phase 5)."
