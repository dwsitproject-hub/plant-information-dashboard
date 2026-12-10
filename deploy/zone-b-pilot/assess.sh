#!/usr/bin/env bash
# READ-ONLY survey of a pilot server: what runs, what is free, what the network looks like. Changes nothing,
# prints no secrets (mount passwords and cron text are masked/shortened). Run it on each of the four servers and
# keep the output; it decides what we ask Infra for.
#
# From your PC (asks for the password each time; port 1818):
#   ssh -p 1818 root@172.28.96.51 'bash -s' < deploy/zone-b-pilot/assess.sh | tee assess-172.28.96.51.txt
# or on the server itself:  bash assess.sh | tee assess-$(hostname -I | awk '{print $1}').txt
set -uo pipefail
h() { printf '\n== %s ==\n' "$*"; }
tcp() { timeout 4 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

h "who/where"
echo "date: $(date -Is)"; echo "host: $(hostname)  ip: $(hostname -I | awk '{print $1}')"
echo "os: $(. /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-?}")  kernel: $(uname -r)"
echo "uptime: $(uptime -p 2>/dev/null)  (booted $(uptime -s 2>/dev/null))"

h "capacity"
nproc | sed 's/^/cpus: /'
free -m | awk 'NR==2{printf "memory MB: total %s used %s available %s\n",$2,$3,$7}'
df -h / /opt 2>/dev/null | awk 'NR==1||!seen[$6]++'

h "tools"
for c in docker git curl python3 openssl nginx psql; do printf '%-8s %s\n' "$c" "$(command -v $c >/dev/null && ($c --version 2>&1 | head -1) || echo MISSING)"; done
docker compose version 2>/dev/null | head -1 || echo "docker compose: MISSING"

h "docker containers (all)"
docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' 2>&1 | cut -c1-170

h "docker networks and their subnets (a pilot /24 must not overlap these)"
for n in $(docker network ls -q 2>/dev/null); do docker network inspect -f '{{.Name}}  {{range .IPAM.Config}}{{.Subnet}} {{end}}' "$n"; done 2>/dev/null

h "docker images (names only, top 25 by recency)"
docker images --format '{{.Repository}}:{{.Tag}}  {{.Size}}' 2>/dev/null | head -25
echo "docker disk:"; docker system df 2>/dev/null | head -6

h "listening ports (who owns the ports we want: 8092 13011 13010 and 80/443/8080-8099/13000-13199)"
ss -ltnp 2>/dev/null | awk 'NR==1||$4 ~ /:(80|443|8[0-9][0-9][0-9]|13[0-9][0-9][0-9]|3[0-9][0-9][0-9])$/' | cut -c1-150
for p in 8093 13010 13011; do ss -ltn 2>/dev/null | grep -q ":$p " && echo "PORT $p: IN USE" || echo "PORT $p: free"; done

h "other apps' folders under /opt and /srv"
ls -1 /opt /srv 2>/dev/null | head -40

h "cron (root crontab, /etc/cron.d), text shortened"
crontab -l 2>&1 | grep -v '^#' | grep . | cut -c1-120 || true
ls /etc/cron.d 2>/dev/null; for f in /etc/cron.d/*; do [ -f "$f" ] && grep -v '^#' "$f" | grep . | cut -c1-120 | sed "s|^|$(basename $f): |"; done 2>/dev/null | head -30

h "host nginx / systemd services of interest"
for s in nginx docker cron; do printf '%-8s %s\n' "$s" "$(systemctl is-active $s 2>/dev/null || echo n/a)"; done

h "mounts (network mounts in fstab, passwords masked)"
grep -nE 'cifs|nfs' /etc/fstab 2>/dev/null | grep -v '^[0-9]*:#' | sed -E 's/(password|pass|credentials)=[^, ]*/\1=***/g' || true
mount | grep -E 'cifs|nfs' | sed -E 's/(password|pass)=[^, ]*/\1=***/g' | cut -c1-140 || true

h "routes (replies to office/Synology must go via the vSwitch gateway, not a br-* bridge)"
ip route | cut -c1-140
for t in 172.30.1.94 172.30.61.190; do echo "route to $t: $(ip route get $t 2>/dev/null | head -1)"; done

h "outbound reach"
echo "github.com: $(curl -sS -m 8 -o /dev/null -w '%{http_code}' https://github.com 2>&1 | tail -1)"
echo "docker hub: $(curl -sS -m 8 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/ 2>&1 | tail -1)  (401 = reachable)"
for t in 172.28.92.68:80 172.28.103.207:80 172.28.92.68:13010 172.28.103.207:13010 \
         pgm-d9jx9o06qae8gf3h.pgsql.ap-southeast-5.rds.aliyuncs.com:5432 \
         pgm-d9jn3khh0b3907w4.pgsql.ap-southeast-5.rds.aliyuncs.com:5432 \
         172.16.250.15:80 172.16.250.16:80 172.16.11.77:80 172.16.11.28:80; do
  tcp "${t%:*}" "${t##*:}" && echo "OPEN    $t" || echo "closed  $t"
done
echo "(RDS 'OPEN' only means the port answers here; the whitelist is checked at login time.)"

h "git checkout of PID already here?"
ls -d /opt/plant-information-dashboard* /opt/pid* 2>/dev/null || echo "none"
echo; echo "== end of survey =="
