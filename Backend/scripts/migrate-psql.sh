#!/usr/bin/env bash
# Apply Backend/migrations with psql, one file at a time, and stop at the first error with the file,
# line and statement. Same bookkeeping as `npm run migrate` (the schema_migrations table), so the two
# can be mixed. Use it when the migrate step in the deploy fails and you need to see why.
#
#   export DATABASE_URL='postgresql://pid_user:PASSWORD@HOST:5432/pid_db'
#   bash Backend/scripts/migrate-psql.sh            apply what is pending
#   bash Backend/scripts/migrate-psql.sh --list     only show applied and pending
#
# Needs psql (apt-get install -y postgresql-client). URL-encode special characters in the password.

set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL}"
DIR="$(cd "$(dirname "$0")/../migrations" && pwd)"
LIST_ONLY=0
[[ "${1:-}" == "--list" ]] && LIST_ONLY=1

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c \
  "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"

pending=0
for file in $(ls "$DIR"/*.sql | LC_ALL=C sort); do
  name="$(basename "$file")"
  applied="$(psql "$DATABASE_URL" -At -c "SELECT 1 FROM schema_migrations WHERE id = '$name'")"
  if [[ -n "$applied" ]]; then
    echo "skip     $name"
    continue
  fi
  pending=$((pending + 1))
  if [[ "$LIST_ONLY" == "1" ]]; then
    echo "pending  $name"
    continue
  fi
  echo "applying $name ..."
  if ! psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$file"; then
    echo >&2
    echo "FAILED on $name. Nothing after it was run. Fix the cause, then run this script again." >&2
    exit 1
  fi
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "INSERT INTO schema_migrations (id) VALUES ('$name') ON CONFLICT DO NOTHING"
  echo "applied  $name"
done

echo "done. pending before this run: $pending"
