#!/usr/bin/env bash
# PID two-zone pilot preflight - READ-ONLY, changes nothing (guideline Phase 2, step 5).
#
#   bash deploy/zone-b-pilot/preflight.sh be     # on BE Zone B and BE Zone A Test
#   bash deploy/zone-b-pilot/preflight.sh fe     # on FE Zone B and FE Zone A Test
#
# Reports: which server this is, is it clean (nothing copied from Zone A is running), do the host routes go via
# the vSwitch gateway (never a Docker bridge), are the pilot ports free, a /24 for
# PID_SUBNET OUTSIDE 172.16.0.0/12 that collides with no Docker network or route, and the outbound paths
# (both RDS hosts, the gauges, GitHub, registries). Every line starts with OK / WARN / FAIL / INFO; paste the
# whole output back for review.
#
# Settings (environment, all optional): PORTS, RDS_HOST (production database host, for the one-time dump),
# STAGING_RDS_HOST, GAUGES, TCP_CHECKS, ALB_ADDRS (FE: the ALB internal listener, default below).
set -u
ROLE="${1:-}"
case "$ROLE" in be|fe) ;; *) echo "usage: preflight.sh be|fe"; exit 2 ;; esac
RUN="${PID_PILOT_DIR:-/opt/pid-pilot}"
RDS_HOST="${RDS_HOST:-}"
STAGING_RDS_HOST="${STAGING_RDS_HOST:-pgm-d9jx9o06qae8gf3h.pgsql.ap-southeast-5.rds.aliyuncs.com}"
GAUGES="${GAUGES:-172.16.250.15:80 172.16.250.16:80 172.16.11.77:80 172.16.11.28:80}"
ALB_ADDRS="${ALB_ADDRS:-172.28.92.68:13010 172.28.103.207:13010}"
OFFICE_PROBE="${OFFICE_PROBE:-172.30.61.190}"   # any office laptop address
SYNOLOGY="${SYNOLOGY:-172.30.1.94}"
if [ "$ROLE" = be ]; then
  PORTS="${PORTS:-13011}"
  TCP_CHECKS="${TCP_CHECKS:-${RDS_HOST:+$RDS_HOST:5432 }$STAGING_RDS_HOST:5432 $GAUGES github.com:22 registry.npmjs.org:443 registry-1.docker.io:443}"
else
  PORTS="${PORTS:-8092}"
  TCP_CHECKS="${TCP_CHECKS:-github.com:22 registry.npmjs.org:443 registry-1.docker.io:443}"
fi

say() { printf '%-5s %s\n' "$1" "$2"; }
have() { command -v "$1" >/dev/null 2>&1; }
tcp() { timeout 6 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

echo "== PID Zone B pilot preflight ($ROLE) on $(hostname) ($(hostname -I 2>/dev/null | awk '{print $1}')) $(date '+%F %T')"
for t in docker ss ip python3 curl git; do have "$t" && say OK "tool $t" || say FAIL "tool $t missing"; done
docker compose version >/dev/null 2>&1 && say OK "docker compose v2 $(docker compose version --short 2>/dev/null)" || say FAIL "docker compose v2 missing"
say INFO "disk free: / $(df -h / | awk 'NR==2{print $4}'), /var/lib/docker $(df -h /var/lib/docker 2>/dev/null | awk 'NR==2{print $4}')"

# -- is this server clean? Zone B servers cloned from Zone A once ran production jobs (platform lessons) --
say INFO "containers on this host (running or stopped):"
docker ps -a --format '        {{.Names}}  {{.Image}}  {{.Status}}'
docker ps -a --format '{{.Names}}' | grep -qxE 'pid-api|pid-web' && say FAIL "a PRODUCTION container (pid-api / pid-web) exists here: stop and remove it before the pilot" || say OK "no production pid-api / pid-web container"
docker ps -a --format '{{.Names}}' | grep -q '^pid-pilot-' && say INFO "pilot containers already exist here (a rerun): $(docker ps -a --format '{{.Names}}' | grep '^pid-pilot-' | tr '\n' ' ')"
CRON=$( { crontab -l 2>/dev/null; cat /etc/cron.d/* 2>/dev/null; } | grep -vE '^\s*(#|$)' | grep -vE '^[A-Za-z_]+=')
[ -z "$CRON" ] && say OK "no cron lines on this host" || { say WARN "cron lines on this host - anything copied from Zone A must go before the pilot:"; echo "$CRON" | sed 's/^/        /'; }
[ -f /etc/cron.d/pid-production ] && say FAIL "/etc/cron.d/pid-production exists on a pilot server" || true
for d in "$RUN"; do [ -d "$d" ] && say INFO "$d exists: $(ls -A "$d" | tr '\n' ' ')" || say INFO "$d not created yet (mkdir -p $d; chmod 700 $d)"; done

# -- host routes (guideline Phase 2, step 2): the default route goes via the vSwitch gateway, and the office and
#    Synology lines must say "via <gateway> dev eth0", never "dev br-..." (a Docker network capturing the replies)
say INFO "default route: $(ip route | awk '/^default/{print; exit}')"
for t in "$SYNOLOGY" "$OFFICE_PROBE"; do
  R=$(ip route get "$t" 2>/dev/null | head -1)
  case "$R" in
    *" dev br-"*|*" dev docker"*) say FAIL "route to $t goes into a Docker bridge: $R (remove the cloned Docker network once its app is stopped)" ;;
    "") say FAIL "no route to $t" ;;
    *) say OK "route to $t: $R" ;;
  esac
done
say INFO "host nginx: $(systemctl is-active nginx 2>/dev/null || echo not installed)"
FST=$(grep -nE 'cifs|nfs' /etc/fstab 2>/dev/null | grep -v '^[0-9]*:#')
[ -z "$FST" ] && say OK "no network mounts in /etc/fstab" || { say WARN "network mounts in /etc/fstab (a clone carries production mounts - disable them before the next boot unless they are yours):"; echo "$FST" | sed 's/^/        /'; }

# -- ports: ss sees host services too; docker ps -a sees stopped containers' reservations --
LISTEN=$(ss -ltnH 2>/dev/null | awk '{print $4}' | sed -E 's/.*:([0-9]+)$/\1/' | sort -n | uniq)
RESERVED=$(docker ps -a --format '{{.Ports}}' | grep -oE ':[0-9]+->' | tr -d ':->' | sort -n | uniq)
say INFO "listening: $(echo $LISTEN)"
say INFO "published by containers (incl. stopped): $(echo $RESERVED)"
for P in $PORTS; do
  if echo "$LISTEN $RESERVED" | tr ' ' '\n' | grep -qx "$P"; then
    for q in $(seq "$P" $((P + 60))); do
      echo "$LISTEN $RESERVED" | tr ' ' '\n' | grep -qx "$q" || { say FAIL "port $P is taken - first free at or above it: $q (then change it in /opt/pid-pilot/.env)"; break; }
    done
  else
    say OK "port $P is free"
  fi
done

# -- a /24 for the pilot's Docker network: OUTSIDE 172.16.0.0/12 (guideline R8), colliding with nothing here --
SUBNETS=$(docker network ls -q 2>/dev/null | xargs -r docker network inspect --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null)
say INFO "docker networks:"; echo "$SUBNETS" | sed 's/^/        /'
docker network inspect pid_pilot_net >/dev/null 2>&1 && say INFO "pid_pilot_net exists: $(docker network inspect pid_pilot_net --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}') - keep that value"
SUGGEST=$(SUBNETS="$SUBNETS" ROUTES="$(ip -4 route show | awk '{print $1}' | grep -E '^[0-9]')" ADDRS="$(ip -4 -o addr show | awk '{print $4}')" python3 - <<'PY'
import ipaddress, os
taken = []
for tok in (os.environ["SUBNETS"] + " " + os.environ["ROUTES"] + " " + os.environ["ADDRS"]).split():
    try:
        taken.append(ipaddress.ip_network(tok, strict=False))
    except ValueError:
        pass
fence = [ipaddress.ip_network("172.16.0.0/12"), ipaddress.ip_network("10.0.0.0/8")]
for third in range(250, 31, -1):
    cand = ipaddress.ip_network(f"192.168.{third}.0/24")
    if not any(cand.overlaps(t) for t in taken + fence):
        print(cand)
        raise SystemExit
print("NONE")
PY
)
[ "$SUGGEST" = NONE ] && say FAIL "no free 192.168.32-250.0/24 - choose by hand with Infra" || say OK "suggested PID_SUBNET: $SUGGEST (outside 172.16.0.0/12; Infra must confirm the office/VPN ranges do not use it)"
if [ "$ROLE" = fe ]; then
  for hp in $ALB_ADDRS; do tcp "${hp%:*}" "${hp##*:}" && say OK "ALB internal listener $hp answers" || say INFO "ALB internal listener $hp not answering yet (expected before ALB setup, README Phase 7)"; done
fi

# -- outbound --
for hp in $TCP_CHECKS; do
  h="${hp%:*}"; p="${hp##*:}"
  tcp "$h" "$p" && say OK "$hp reachable" || say FAIL "$hp NOT reachable (firewall / whitelist / DNS)"
done
if [ "$ROLE" = be ]; then
  # Routes to the gauges: a Docker bridge holding their range would swallow the traffic (platform lesson).
  for hp in $GAUGES; do
    gip="${hp%:*}"; R=$(ip route get "$gip" 2>/dev/null | head -1)
    case "$R" in
      *" dev br-"*|*" dev docker"*) say FAIL "route to gauge $gip goes into a Docker bridge: $R" ;;
      "") say FAIL "no route to gauge $gip" ;;
      *) say OK "route to gauge $gip: $R" ;;
    esac
  done
  [ -z "$RDS_HOST" ] && say INFO "RDS_HOST not set - rerun with RDS_HOST=<production database host> to check the route for the one-time dump"
fi
[ -d .git ] || git rev-parse --git-dir >/dev/null 2>&1 && say INFO "checkout: $(git log --oneline -1 2>/dev/null); $(git status -sb 2>/dev/null | head -1)"
echo "== done"
