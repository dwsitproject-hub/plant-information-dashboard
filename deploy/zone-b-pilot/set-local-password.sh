#!/usr/bin/env bash
# Pilot step 6: give the pilot a LOCAL sign-in for testers (the Hub is off in the pilot). BE server only.
#
#   bash deploy/zone-b-pilot/set-local-password.sh
#
# Creates the user "admin" with the Administrator role in the PILOT database, or resets its password and
# reactivates it. The password (12+ characters) is asked for here and never printed or stored; it only reaches
# the pilot database. Give it to testers through the password vault, not chat.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
printf 'New pilot admin password (12+ characters, not shown): '
read -rs PW; echo
[ "${#PW}" -ge 12 ] || { echo "STOP - at least 12 characters" >&2; exit 1; }
printf 'Again: '
read -rs PW2; echo
[ "$PW" = "$PW2" ] || { echo "STOP - the two entries differ" >&2; exit 1; }
SEED_ADMIN_PASSWORD="$PW" "$HERE/dc.sh" be exec -T -e SEED_ADMIN_PASSWORD pid-api-1 npm run seed:admin -- --reset-password
