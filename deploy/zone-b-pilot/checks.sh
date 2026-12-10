#!/usr/bin/env bash
# Pilot step 7: the checks, run on the Zone B BE server against the REAL pilot (both API containers here, the
# web container on the FE server). Keep the whole output for the write-up.
#
#   PILOT_ADMIN_PASSWORD='...' bash deploy/zone-b-pilot/checks.sh 2>&1 | tee /opt/pid-pilot/checks-$(date +%F).log
#
# Same checks as deploy/ha-test/ha-test.sh (the local rehearsal), pointed at the pilot. Reads only the pilot's
# own settings; the only writes are one throwaway user in the PILOT database. It briefly stops each pilot API
# container in turn (the other keeps serving).
set -uo pipefail
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"
envval() { grep -sE "^$1=" "$RUN/.env" | head -1 | cut -d= -f2-; }
IP=$(envval PID_PILOT_BIND_IP); P1=$(envval PID_PILOT_API1_PORT); P2=$(envval PID_PILOT_API2_PORT)
WEB_BIND=$(envval PID_PILOT_WEB_BIND)
A1="http://${IP}:${P1:-13011}"; A2="http://${IP}:${P2:-13012}"
WEB="${PILOT_WEB_URL:-http://$WEB_BIND}"
: "${PILOT_ADMIN_PASSWORD:?set PILOT_ADMIN_PASSWORD (the password given to set-local-password.sh)}"
DBURL=$(grep -E '^DATABASE_URL=' "$RUN/secrets.pilot.env" | cut -d= -f2-)
case "${DBURL##*/}" in *pilot*) ;; *) echo "STOP - DATABASE_URL does not point at a pilot database"; exit 1 ;; esac
CLIENT="${PG_CLIENT_IMAGE:-postgres:18-alpine}"
JAR="$(mktemp)"; trap 'rm -f "$JAR"' EXIT
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS  $*"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL  $*"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
wait_ready() { for _ in $(seq 1 40); do [ "$(code "$1/api/v1/health/ready")" = 200 ] && return 0; sleep 1; done; return 1; }
psql_pilot() { docker run --rm -i -e "U=$DBURL" "$CLIENT" sh -c 'psql "$U" -qtA' ; }

echo "== Pilot checks $(date -Is): web $WEB, nodes $A1 $A2 =="
echo "== 1. Both nodes and the web container are up =="
check "node 1 /health/ready is 200"          test "$(code "$A1/api/v1/health/ready")" = 200
check "node 2 /health/ready is 200"          test "$(code "$A2/api/v1/health/ready")" = 200
check "web /healthz is 200"                  test "$(code "$WEB/healthz")" = 200
check "/api through the web reaches a node"  test "$(code "$WEB/api/v1/health/ready")" = 200

echo "== 2. Sign in through the web; the session works on EITHER node =="
BODY=$(printf '{"username":"admin","password":"%s"}' "$PILOT_ADMIN_PASSWORD")
check "sign-in through the web is 200"       test "$(code -c "$JAR" -H 'Content-Type: application/json' -d "$BODY" "$WEB/api/v1/auth/login")" = 200
check "same cookie accepted by node 1"       test "$(code -b "$JAR" "$A1/api/v1/auth/me")" = 200
check "same cookie accepted by node 2"       test "$(code -b "$JAR" "$A2/api/v1/auth/me")" = 200

echo "== 3. Save on one node, read on the other =="
NAME="pilotcheck-$(date +%s)"
check "user created on node 1 (201)"         test "$(code -b "$JAR" -H 'Content-Type: application/json' -d "{\"username\":\"$NAME\",\"password\":\"pilot-check-1\",\"roleIds\":[],\"siteIds\":[]}" "$A1/api/v1/admin/users")" = 201
check "user visible on node 2"               bash -c "curl -s -b '$JAR' '$A2/api/v1/admin/users' | grep -q '$NAME'"

stream() {  # which container to stop in the middle of 80 requests through the web
  local c="$1" failed=0
  ( sleep 2; docker stop -t 15 "$c" >/dev/null 2>&1 ) &
  for _ in $(seq 1 80); do [ "$(code -b "$JAR" "$WEB/api/v1/auth/me")" = 200 ] || failed=$((failed+1)); sleep 0.1; done
  wait
  if [ "$failed" = 0 ]; then ok "80 of 80 requests succeeded while $c stopped"; else bad "$failed of 80 requests failed while $c stopped"; fi
  local ec; ec=$(docker inspect -f '{{.State.ExitCode}}' "$c" 2>/dev/null || echo '?')
  if [ "$ec" = 0 ]; then ok "$c exited cleanly (code 0)"; else bad "$c exit code was $ec (expected 0)"; fi
}
echo "== 4. Stop node 1 in the middle of a stream of requests =="
stream pid-pilot-api-1
"$HERE/dc.sh" be start pid-api-1 >/dev/null 2>&1
check "node 1 comes back healthy"            wait_ready "$A1"
echo "== 5. Stop node 2 in the middle of a stream of requests (and watch it drain) =="
( sleep 1; curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$A2/api/v1/health/ready" > "$JAR.drain" ) &
stream pid-pilot-api-2
wait
[ "$(cat "$JAR.drain" 2>/dev/null)" = 503 ] && ok "node 2 answered 503 on /health/ready once stopping" || bad "node 2 did not answer 503 while stopping (got '$(cat "$JAR.drain" 2>/dev/null)'; its stop may have started later than the probe)"
rm -f "$JAR.drain"
"$HERE/dc.sh" be start pid-api-2 >/dev/null 2>&1
check "node 2 comes back healthy"            wait_ready "$A2"

echo "== 6. The database drops every pilot API connection =="
echo "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = 'pid-api' AND datname = current_database() AND pid <> pg_backend_pid()" | psql_pilot >/dev/null 2>&1
sleep 1
GOOD=0; for _ in 1 2 3 4 5; do [ "$(code -b "$JAR" "$WEB/api/v1/auth/me")" = 200 ] && GOOD=$((GOOD+1)); done
if [ "$GOOD" -ge 4 ]; then ok "API recovered after its DB sessions were killed ($GOOD of 5 requests ok)"; else bad "only $GOOD of 5 requests ok after DB sessions were killed"; fi

echo "== 7. The gauge poller runs once: a second run is refused while the first holds the lock =="
printf 'SELECT pg_advisory_lock(930932); SELECT pg_sleep(10)' | psql_pilot >/dev/null 2>&1 &
sleep 3
OUT=$(docker exec pid-pilot-api-2 node scripts/run-tank-gauging-poll.js --now 2>&1)
if echo "$OUT" | grep -q '"skipped": true'; then ok "poller on node 2 skipped: the lock is held elsewhere"; else bad "poller did not skip while the lock was held: $OUT"; fi
wait

echo "== 8. Nothing in the pilot can reach a production system =="
check "no gauge source is enabled in the pilot DB"   bash -c "[ \"\$(echo 'select count(*) from tank_gauging_sources where enabled' | docker run --rm -i -e 'U=$DBURL' $CLIENT sh -c 'psql \"\$U\" -qtA')\" = 0 ]"
check "Hub sign-in is off (OIDC and legacy bridge)"  bash -c "curl -s $A1/auth/sso/status | grep -q '\"oidcEnabled\":false' && curl -s $A1/auth/sso/status | grep -q '\"legacyBridgeEnabled\":false'"

echo
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
