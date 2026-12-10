#!/usr/bin/env bash
# Remove PID's OWN leftovers (cloned from the production hosts) from a pilot server. Touches nothing of other apps.
# REVERSIBLE: nothing is deleted. Files are MOVED to /root/pid-quarantine-<date>; containers are stopped and set to
# restart=no, never removed. DRY RUN by default: it only prints what it would do.
#
#   cmd /c "ssh -p 1818 root@172.28.85.51 bash -s < deploy\zone-b-pilot\cleanup-pid-leftovers.sh"            # dry run
#   cmd /c "ssh -p 1818 root@172.28.85.51 bash -s -- --apply < deploy\zone-b-pilot\cleanup-pid-leftovers.sh"  # do it
#
# What it handles (only if present):
#   - /etc/cron.d/pid-production        production gauge poll, purge, backup: would run against production
#   - containers pid-api, pid-web       stopped, restart policy set to "no"
#   - /opt/pid/.env, production.env, secrets.production.env, backups/   copied production secrets and data dumps
# What it leaves alone: /opt/pid/src (the code copy), images, networks, /var/log/pid-*, everything of other apps.
set -uo pipefail
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
Q="/root/pid-quarantine-$(date +%Y%m%d)"
say() { printf '%s\n' "$*"; }
do_() { if [ "$APPLY" = 1 ]; then "$@" && say "  done: $*" || say "  FAILED: $*"; else say "  would: $*"; fi; }
say "host: $(hostname)  ip: $(hostname -I | awk '{print $1}')   mode: $([ $APPLY = 1 ] && echo APPLY || echo 'DRY RUN (add --apply to change anything)')"
[ "$APPLY" = 1 ] && { mkdir -p "$Q" && chmod 700 "$Q"; }

say; say "== cron =="
if [ -f /etc/cron.d/pid-production ]; then do_ mv /etc/cron.d/pid-production "$Q/pid-production.cron"; else say "  none"; fi

say; say "== containers =="
for c in pid-api pid-web; do
  if docker ps -a --format '{{.Names}}' | grep -qx "$c"; then
    docker ps --format '{{.Names}}' | grep -qx "$c" && do_ docker stop "$c"
    do_ docker update --restart=no "$c"
  fi
done
docker ps -a --format '{{.Names}}' | grep -qxE 'pid-api|pid-web' || say "  none"

say; say "== copied production secrets and dumps in /opt/pid =="
FOUND=0
for f in /opt/pid/.env /opt/pid/production.env /opt/pid/secrets.production.env /opt/pid/backups; do
  [ -e "$f" ] && { FOUND=1; do_ mv "$f" "$Q/$(basename "$f")"; }
done
[ "$FOUND" = 0 ] && say "  none"

say; say "== after =="
[ "$APPLY" = 1 ] && { ls -la "$Q"; ls /etc/cron.d | grep -i pid || echo "no pid cron"; docker ps -a --filter name=pid --format '{{.Names}}  {{.Status}}'; }
[ "$APPLY" = 1 ] || say "Dry run only. Nothing changed."
say "To undo: move the files back from $Q. When sure, delete $Q yourself (it holds production secrets)."
