#!/usr/bin/env bash
# ONE-TIME: copy the PRODUCTION database into the EMPTY pilot database on the staging RDS (pilot step 4). BE server only.
#
#   bash deploy/zone-b-pilot/copy-db.sh
#
# Reads /opt/pid-pilot/copy-db.env (chmod 600, delete it afterwards): SOURCE_URL (production, only READ) and
# TARGET_URL (the pilot database). In order, stopping at the first problem:
#   1. refuses unless the TARGET database name contains "pilot", differs from the source (host+name), and is empty;
#   2. pg_dump of production (custom format, no owners or grants) into /opt/pid-pilot/backups;
#   3. pg_restore into the pilot database;
#   4. makes the copy safe: unlinks every user from the Hub, switches OFF every gauge source and the DataHub
#      sync, so nothing in the pilot can reach a production system;
#   5. compares row counts.
set -euo pipefail
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
ENVF="$RUN/copy-db.env"
CLIENT="${PG_CLIENT_IMAGE:-postgres:18-alpine}"   # production runs PostgreSQL 18; a client reads any server up to its own version
stop() { echo "STOP - $*" >&2; exit 1; }

[ -f "$ENVF" ] || stop "$ENVF is missing (copy deploy/zone-b-pilot/copy-db.env.example there)"
[ "$(stat -c %a "$ENVF")" = 600 ] || stop "chmod 600 $ENVF"
grep -qE '^[^#]*FILL_' "$ENVF" && stop "fill in the FILL_ values in $ENVF"
mkdir -p "$RUN/backups" && chmod 700 "$RUN/backups"
NAME="production-copy-$(date +%Y%m%d-%H%M%S).dump"

docker run --rm -i --env-file "$ENVF" -e NAME="$NAME" -v "$RUN/backups:/backups" "$CLIENT" sh -eu <<'INNER'
# Where each URL points, without the password.
where() { echo "$1" | sed -E 's#^[a-z]+://[^@]*@##; s#\?.*$##'; }
SRC=$(where "$SOURCE_URL"); DST=$(where "$TARGET_URL")
echo "source (read only): $SRC"
echo "target (pilot):     $DST"
DBNAME="${DST##*/}"
case "$DBNAME" in *pilot*) ;; *) echo "STOP - the target database name '$DBNAME' does not contain 'pilot'. This script only ever writes to a pilot database."; exit 1 ;; esac
[ "$SRC" != "$DST" ] || { echo "STOP - source and target are the same database"; exit 1; }

# Stop at the first login that fails, before anything is dumped or written.
SV=$(psql "$SOURCE_URL" -Atc 'show server_version') || { echo "STOP - cannot sign in to the PRODUCTION database (SOURCE_URL): user, password (percent-encoded?), database name, whitelist"; exit 1; }
PV=$(psql "$TARGET_URL" -Atc 'show server_version') || { echo "STOP - cannot sign in to the PILOT database (TARGET_URL): user, password (percent-encoded?), database name, whitelist"; exit 1; }
echo "production server: $SV"
echo "pilot server:      $PV"
n=$(psql "$TARGET_URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'")
[ "$n" = 0 ] || { echo "STOP - the pilot database is not empty ($n tables). Drop and recreate it first (cleanup.sh --drop-db)."; exit 1; }

echo "Dumping production (read only)..."
pg_dump --format=custom --no-owner --no-acl --file="/backups/$NAME" "$SOURCE_URL"
echo "dump: /opt/pid-pilot/backups/$NAME ($(du -h "/backups/$NAME" | cut -f1))"

echo "Restoring into the pilot database..."
# Without --exit-on-error: a harmless line about the public schema must not abort the copy; the counts below are the check.
pg_restore --no-owner --no-acl --dbname="$TARGET_URL" "/backups/$NAME" || echo "(pg_restore reported the warnings above - see the counts below)"

echo "Making the copy safe..."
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
echo "Done. Now: rm $ENVF, then deploy/zone-b-pilot/set-local-password.sh after the backend release."
