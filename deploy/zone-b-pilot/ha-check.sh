#!/usr/bin/env bash
# Pilot test T1 (+ T6, T8, T11 as far as one server can show them): the app checks ACROSS ZONES. Run on BE Zone B,
# which holds both the pilot's secrets and a route to BE Zone A Test. Keep the output for the write-up.
#
#   HA_NODE1=http://172.28.96.51:13011 HA_NODE2=http://172.28.85.51:13011 \
#   PILOT_ADMIN_PASSWORD='...' bash deploy/zone-b-pilot/ha-check.sh 2>&1 | tee /opt/pid-pilot/ha-check-$(date +%F).log
#
# NODE1 is the backend on THIS server (its container pid-pilot-api is inspected), NODE2 the other zone's. It
# stops nothing: stopping servers is T2-T5 (README Phase 8), done with the request loop on an office laptop.
# Its only writes: one throwaway user in the PILOT database (deleted again). Same checks as the local
# rehearsal, deploy/ha-test/ha-test.sh.
set -uo pipefail
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
: "${HA_NODE1:?set HA_NODE1, e.g. http://172.28.96.51:13011}"
: "${HA_NODE2:?set HA_NODE2, e.g. http://172.28.85.51:13011}"
: "${PILOT_ADMIN_PASSWORD:?set PILOT_ADMIN_PASSWORD (the password given to set-local-password.sh)}"
A1="$HA_NODE1"; A2="$HA_NODE2"
DBURL=$(grep -E '^DATABASE_URL=' "$RUN/secrets.pilot.env" | cut -d= -f2-)
DBNAME="${DBURL##*/}"; DBNAME="${DBNAME%%\?*}"
case "$DBNAME" in *pilot*) ;; *) echo "STOP - DATABASE_URL does not point at a pilot database"; exit 1 ;; esac
CLIENT="${PG_CLIENT_IMAGE:-postgres:18-alpine}"
JAR="$(mktemp)"; trap 'rm -f "$JAR"' EXIT
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS  $*"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL  $*"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
body() { curl -s --max-time 10 "$@" || true; }
sql() { printf '%s' "$1" | docker run --rm -i -e "U=$DBURL" "$CLIENT" sh -c 'psql "$U" -qtA' 2>&1; }

echo "== Pilot app checks $(date -Is) on $(hostname -I | awk '{print $1}'): node 1 $A1, node 2 $A2 =="
echo "== 1. Both backends, in both zones, are ready =="
check "node 1 /api/v1/health/ready is 200"   test "$(code "$A1/api/v1/health/ready")" = 200
check "node 2 /api/v1/health/ready is 200"   test "$(code "$A2/api/v1/health/ready")" = 200
check "/api/v1/health (live) is 200 on both" bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' $A1/api/v1/health) = 200 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' $A2/api/v1/health) = 200 ]"

echo "== 2. Sign in on one zone; the same session works in the OTHER zone (same JWT_SECRET) =="
BODY=$(printf '{"username":"admin","password":"%s"}' "$PILOT_ADMIN_PASSWORD")
check "sign-in on node 1 is 200"             test "$(code -c "$JAR" -H 'Content-Type: application/json' -d "$BODY" "$A1/api/v1/auth/login")" = 200
check "same cookie accepted by node 1"       test "$(code -b "$JAR" "$A1/api/v1/auth/me")" = 200
check "same cookie accepted by node 2"       test "$(code -b "$JAR" "$A2/api/v1/auth/me")" = 200

echo "== 3. Save on one node, read on the other, then delete =="
NAME="pilotcheck-$(date +%s)"
check "user created on node 1 (201)"         test "$(code -b "$JAR" -H 'Content-Type: application/json' -d "{\"username\":\"$NAME\",\"password\":\"pilot-check-1\",\"roleIds\":[],\"siteIds\":[]}" "$A1/api/v1/admin/users")" = 201
check "user visible on node 2"               bash -c "curl -s -b '$JAR' '$A2/api/v1/admin/users' | grep -q '$NAME'"
sql "DELETE FROM users WHERE username = '$NAME'" >/dev/null

echo "== 4. T6: the database drops every pilot connection (what an RDS failover does) =="
RESTARTS1=$(docker inspect -f '{{.RestartCount}}' pid-pilot-api 2>/dev/null || echo "?")
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pid-api' AND pid <> pg_backend_pid()" >/dev/null
sleep 1
GOOD=0; for _ in 1 2 3 4 5; do [ "$(code -b "$JAR" "$A1/api/v1/auth/me")" = 200 ] && [ "$(code -b "$JAR" "$A2/api/v1/auth/me")" = 200 ] && GOOD=$((GOOD+1)); done
if [ "$GOOD" -ge 4 ]; then ok "both nodes recovered after their DB sessions were killed ($GOOD of 5 rounds ok)"; else bad "only $GOOD of 5 rounds ok after DB sessions were killed"; fi
check "/health/ready is back to ok on both"  bash -c "[ \$(curl -s -o /dev/null -w '%{http_code}' $A1/api/v1/health/ready) = 200 ] && [ \$(curl -s -o /dev/null -w '%{http_code}' $A2/api/v1/health/ready) = 200 ]"
RESTARTS2=$(docker inspect -f '{{.RestartCount}}' pid-pilot-api 2>/dev/null || echo "?")
[ "$RESTARTS1" = "$RESTARTS2" ] && ok "node 1's container did not restart (restart count $RESTARTS2)" || bad "node 1's container restarted ($RESTARTS1 -> $RESTARTS2)"

echo "== 5. T8: the gauge poller runs once: a second run is refused while the first holds the lock =="
sql "SELECT pg_advisory_lock(930932); SELECT pg_sleep(10)" >/dev/null 2>&1 &
sleep 3
OUT=$(docker exec pid-pilot-api node scripts/run-tank-gauging-poll.js --now 2>&1)
if echo "$OUT" | grep -q '"skipped": true'; then ok "poller on node 1 skipped: the lock is held elsewhere"; else bad "poller did not skip while the lock was held: $OUT"; fi
wait

echo "== 6. T11: nothing in the pilot can reach a production system =="
check "no gauge source is enabled in the pilot DB" bash -c "[ \"\$(printf 'select count(*) from tank_gauging_sources where enabled' | docker run --rm -i -e 'U=$DBURL' $CLIENT sh -c 'psql \"\$U\" -qtA')\" = 0 ]"
check "DataHub sync is off in the pilot DB"        bash -c "[ \"\$(printf 'select enabled from datahub_config' | docker run --rm -i -e 'U=$DBURL' $CLIENT sh -c 'psql \"\$U\" -qtA')\" = f ]"
check "Hub sign-in is off (OIDC and legacy bridge)" bash -c "curl -s $A1/auth/sso/status | grep -q '\"oidcEnabled\":false' && curl -s $A1/auth/sso/status | grep -q '\"legacyBridgeEnabled\":false'"
echo "   (T11 also needs the before/after comparison of production containers, logs and database: README Phase 8)"

echo
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
