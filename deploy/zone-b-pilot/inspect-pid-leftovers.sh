#!/usr/bin/env bash
# READ-ONLY look at what PID left on a pilot server (cloned from the production hosts). Changes nothing.
# Secrets are never printed: .env files show KEY NAMES only, with a note whether the value looks filled.
#
#   cmd /c "ssh -p 1818 root@172.28.96.51 bash -s < deploy\zone-b-pilot\inspect-pid-leftovers.sh" | Tee-Object pid-left-96.51.txt
set -uo pipefail
h() { printf '\n== %s ==\n' "$*"; }
echo "host: $(hostname)  ip: $(hostname -I | awk '{print $1}')  $(date -Is)"

h "/opt/pid (top two levels, sizes)"
ls -la /opt/pid 2>&1 | head -30
find /opt/pid -maxdepth 2 -mindepth 1 -type d 2>/dev/null | head -20
du -sh /opt/pid 2>/dev/null

h "settings files: key names only (value shown as set/empty), no secrets printed"
for f in $(find /opt/pid -maxdepth 3 \( -name '.env' -o -name '*.env' -o -name 'secrets*' \) -type f 2>/dev/null | head -12); do
  echo "-- $f  (mode $(stat -c %a "$f"), modified $(stat -c %y "$f" | cut -d. -f1))"
  grep -vE '^\s*(#|$)' "$f" | awk -F= '{k=$1; v=substr($0,length(k)+2); printf "   %-34s %s\n", k, (v==""?"empty":"set")}' | head -40
done

h "cron file and the logs it writes"
cat /etc/cron.d/pid-production 2>&1 | grep -v '^#' | grep . | cut -c1-170
ls -la /var/log/pid-* 2>/dev/null
for f in /var/log/pid-*; do [ -f "$f" ] && { echo "-- tail $f"; tail -n 3 "$f" | cut -c1-160; }; done

h "PID containers (any state) and how they restart"
docker ps -a --filter name=pid --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' | cut -c1-170
for c in $(docker ps -a --filter name=pid --format '{{.Names}}'); do
  echo "-- $c: restart=$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' $c) created=$(docker inspect -f '{{.Created}}' $c | cut -c1-19) networks=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' $c)"
done

h "pid-web (frontend): where it sends /api, who reaches it, recent traffic"
if docker ps -a --format '{{.Names}}' | grep -qx pid-web; then
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' pid-web 2>/dev/null | grep -E '^PID_(BACKEND|SUBNET|FE_HOST)'
  echo "requests in the last hour: $(docker logs --since 1h pid-web 2>&1 | grep -c '"' )"
  echo "last 3 lines:"; docker logs --tail 3 pid-web 2>&1 | cut -c1-200
else echo "no pid-web container"; fi

h "host nginx: anything for PID or port 3010 (no secrets in server blocks, first 40 matching lines)"
ss -ltnp 2>/dev/null | grep -E ':3010 |:3011 ' | cut -c1-140
grep -rnE 'pid|3010|3011|172\.28\.80\.5' /etc/nginx/conf.d /etc/nginx/sites-enabled 2>/dev/null | cut -c1-170 | head -40

h "PID images and compose projects"
docker images --format '{{.Repository}}:{{.Tag}}  {{.CreatedSince}}  {{.Size}}' | grep -iE '^pid'
docker compose ls -a 2>/dev/null | grep -iE 'pid|NAME'

h "scheduled tasks or scripts elsewhere that mention PID"
grep -rlE 'pid-api|/opt/pid' /etc/cron* /var/spool/cron /etc/systemd/system 2>/dev/null | head
echo; echo "== end =="
