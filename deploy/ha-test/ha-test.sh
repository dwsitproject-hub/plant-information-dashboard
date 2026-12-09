#!/usr/bin/env bash
# Local two-node HA test (guide Step 3). Run from anywhere:   bash deploy/ha-test/ha-test.sh
#   KEEP=1 bash ...    leave the containers running afterwards (default: remove them and their data)
# Needs Docker and curl. Uses ports 8095, 13001, 13002 on 127.0.0.1 only.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DC=(docker compose -f "$HERE/compose.yml")
WEB=http://127.0.0.1:8095
A1=http://127.0.0.1:13001
A2=http://127.0.0.1:13002
JAR="$(mktemp)"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS  $*"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL  $*"; }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
wait_ready() { for _ in $(seq 1 40); do [ "$(code "$1/api/v1/health/ready")" = 200 ] && return 0; sleep 1; done; return 1; }
cleanup() { rm -f "$JAR"; [ "${KEEP:-0}" = 1 ] || "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1; }
trap cleanup EXIT

echo "== Build and start =="
"${DC[@]}" up -d --build db api1 api2 web 2>&1 | tail -3
"${DC[@]}" run --rm --no-deps api1 npm run migrate >/dev/null 2>&1 || { echo "migrate failed"; exit 1; }
"${DC[@]}" run --rm --no-deps api1 npm run seed -- --confirm-site=bekasi >/dev/null 2>&1 || { echo "seed failed"; exit 1; }
"${DC[@]}" run --rm --no-deps -e SEED_ADMIN_PASSWORD=hatest-admin-password api1 npm run seed:admin >/dev/null 2>&1 || { echo "seed:admin failed"; exit 1; }
wait_ready "$A1" && wait_ready "$A2" || { echo "API nodes did not become ready"; "${DC[@]}" logs --tail 30 api1 api2; exit 1; }

echo "== 1. Both nodes and the web container are up =="
check "node 1 /health/ready is 200"          test "$(code "$A1/api/v1/health/ready")" = 200
check "node 2 /health/ready is 200"          test "$(code "$A2/api/v1/health/ready")" = 200
check "web /healthz is 200"                  test "$(code "$WEB/healthz")" = 200
check "/api through the web reaches a node"  test "$(code "$WEB/api/v1/health/ready")" = 200

echo "== 2. Sign in through the web; the session works on EITHER node =="
LOGIN=$(code -c "$JAR" -H 'Content-Type: application/json' -d '{"username":"admin","password":"hatest-admin-password"}' "$WEB/api/v1/auth/login")
check "sign-in through the web is 200"       test "$LOGIN" = 200
check "same cookie accepted by node 1"       test "$(code -b "$JAR" "$A1/api/v1/auth/me")" = 200
check "same cookie accepted by node 2"       test "$(code -b "$JAR" "$A2/api/v1/auth/me")" = 200

echo "== 3. Save on one node, read on the other =="
NAME="hatest-$(date +%s)"
CREATE=$(code -b "$JAR" -H 'Content-Type: application/json' -d "{\"username\":\"$NAME\",\"password\":\"hatest-pass-1\",\"roleIds\":[],\"siteIds\":[]}" "$A1/api/v1/admin/users")
check "user created on node 1 (201)"         test "$CREATE" = 201
check "user visible on node 2"               bash -c "curl -s -b '$JAR' '$A2/api/v1/admin/users' | grep -q '$NAME'"

echo "== 4. Stop node 1 in the middle of a stream of requests =="
FAILED=0; TOTAL=80
( sleep 2; docker stop -t 15 pid-hatest-api1-1 >/dev/null 2>&1 ) &
for _ in $(seq 1 $TOTAL); do
  [ "$(code -b "$JAR" "$WEB/api/v1/auth/me")" = 200 ] || FAILED=$((FAILED+1))
  sleep 0.1
done
wait
if [ "$FAILED" = 0 ]; then ok "$TOTAL of $TOTAL requests succeeded while node 1 stopped"; else bad "$FAILED of $TOTAL requests failed while node 1 stopped"; fi
EXIT1=$(docker inspect -f '{{.State.ExitCode}}' pid-hatest-api1-1 2>/dev/null || echo "?")
if [ "$EXIT1" = 0 ]; then ok "node 1 exited cleanly (code 0)"; else bad "node 1 exit code was $EXIT1 (expected 0)"; fi
"${DC[@]}" start api1 >/dev/null 2>&1
check "node 1 comes back healthy"            wait_ready "$A1"

echo "== 5. Node 2 drains: /health/ready turns 503 while it finishes =="
( docker stop -t 15 pid-hatest-api2-1 >/dev/null 2>&1 ) &
sleep 1
check "node 2 answers 503 on /health/ready once stopping" test "$(code "$A2/api/v1/health/ready")" = 503
wait
check "requests still work with node 2 gone" test "$(code -b "$JAR" "$WEB/api/v1/auth/me")" = 200
"${DC[@]}" start api2 >/dev/null 2>&1
check "node 2 comes back healthy"            wait_ready "$A2"

echo "== 6. The database drops every API connection =="
"${DC[@]}" exec -T db psql -U pid_user -d pid_hatest -qtAc "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = 'pid-api'" >/dev/null 2>&1
sleep 1
GOOD=0
for _ in 1 2 3 4 5; do [ "$(code -b "$JAR" "$WEB/api/v1/auth/me")" = 200 ] && GOOD=$((GOOD+1)); done
if [ "$GOOD" -ge 4 ]; then ok "API recovered after its DB sessions were killed ($GOOD of 5 requests ok)"; else bad "only $GOOD of 5 requests ok after DB sessions were killed"; fi

echo "== 7. The gauge poller runs once: a second run is refused while the first holds the lock =="
"${DC[@]}" exec -T db psql -U pid_user -d pid_hatest -qtAc "SELECT pg_advisory_lock(930932); SELECT pg_sleep(10)" >/dev/null 2>&1 &
sleep 2
OUT=$("${DC[@]}" exec -T api2 node scripts/run-tank-gauging-poll.js --now 2>&1)
if echo "$OUT" | grep -q '"skipped": true'; then ok "poller on node 2 skipped: the lock is held elsewhere"; else bad "poller did not skip while the lock was held: $OUT"; fi
wait

echo "== 8. Start-up refuses bad settings =="
if "${DC[@]}" run --rm --no-deps -e JWT_SECRET=short api1 node src/index.js >/dev/null 2>&1; then bad "a short JWT_SECRET with STRICT_SECRETS did not stop the start"; else ok "a short JWT_SECRET with STRICT_SECRETS stops the start"; fi
if "${DC[@]}" run --rm --no-deps -e DATABASE_SSL_MODE=prefer api1 node src/index.js >/dev/null 2>&1; then bad "an unknown DATABASE_SSL_MODE did not stop the start"; else ok "an unknown DATABASE_SSL_MODE stops the start"; fi

echo
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
