#!/bin/sh
# Backs up a Docker install (see compose.yaml): the database, uploaded images and .dev.vars (it holds SETTINGS_KEY, without which the saved GitHub token can't be read).
# The app is stopped for a few seconds so the database files are consistent. Keeps the newest KEEP local archives.
# If .backup.env exists (scripts/offsite-setup.sh creates it), an encrypted copy also goes off the machine with restic.
# The result is reported to the app (Settings > Backups; a failure, or no report for a day and a half, shows up in Notifications).
#   scripts/backup.sh                 BACKUP_DIR (default ../cosycms-backups next to the app) and KEEP (default 14) can be set
#   crontab: 15 3 * * * /path/to/cosycms/scripts/backup.sh >> /path/to/cosycms-backups/backup.log 2>&1
set -eu
APP=${APP:-$(cd "$(dirname "$0")/.." && pwd)}
DEST=${BACKUP_DIR:-$APP/../cosycms-backups}; KEEP=${KEEP:-14}
umask 077 # the archive contains secrets
mkdir -p "$DEST"; cd "$APP"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$DEST/.backup.lock"
  flock -n 9 || { echo "another backup is already running" >&2; exit 0; }
fi
FILE="$DEST/cosycms-$(date +%Y%m%d-%H%M%S).tar.gz"
SNAP="$DEST/.snapshot" # the same path every night, so restic can tell what changed
STEP="stopping the app"; STOPPED=0; DETAIL=""
. "$APP/scripts/backup-lib.sh"
URL=${APP_URL:-$URL} # where the app answers on this machine (respects COSY_PORT from .env)
load_destination # asked now, while the app is still running

# However this ends: restart the app, tidy up, and tell the app how it went.
finish() {
  rc=$?
  set +e
  [ $STOPPED = 1 ] && compose start >/dev/null 2>&1
  rm -rf "$SNAP"
  TOKEN=$(sed -n 's/^TICK_TOKEN=//p' .dev.vars 2>/dev/null || true)
  if [ -n "$TOKEN" ]; then
    for _ in $(seq 1 30); do curl -sk -o /dev/null -m 3 "$URL/api/auth" && break; sleep 2; done
    if [ $rc = 0 ]; then
      SAFE=$(printf %s "$DETAIL" | tr -d '\000-\037"\\' | cut -c1-300)
      BODY="{\"ok\":true,\"detail\":\"$SAFE\"}"
    else
      SAFE=$(printf %s "Failed while $STEP (exit code $rc)." | tr -d '\000-\037"\\' | cut -c1-300)
      BODY="{\"ok\":false,\"detail\":\"$SAFE\"}"
    fi
    curl_auth -sk -m 20 -o /dev/null -X POST -H "content-type: application/json" -d "$BODY" "$URL/api/backup/report" || true
  fi
  exit $rc
}
trap finish EXIT

docker_stop() { compose stop -t 20 >/dev/null; }
docker_stop; STOPPED=1
STEP="writing the local archive"
tar -czf "$FILE.part" data .dev.vars && mv "$FILE.part" "$FILE"
OFFSITE=0; [ "$COSY_DEST" != none ] && OFFSITE=1
if [ $OFFSITE = 1 ]; then STEP="copying the data for the off-box upload"; rm -rf "$SNAP"; mkdir "$SNAP"; cp -a data .dev.vars "$SNAP"/; fi
STEP="restarting the app"; compose start >/dev/null; STOPPED=0
ls -1t "$DEST"/cosycms-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | while IFS= read -r old; do [ -n "$old" ] && rm -f -- "$old"; done
DETAIL="$(du -h "$FILE" | cut -f1) archive on this machine"

if [ $OFFSITE = 1 ]; then
  STEP="the off-box upload"
  if [ "$COSY_DEST" = file ]; then ensure_restic; else use_destination; fi
  rc cat config >/dev/null 2>&1 || rc init >/dev/null
  rc backup --quiet --tag cosycms --host cosycms "$SNAP"
  STEP="thinning old off-box snapshots"
  rc forget --quiet --tag cosycms --host cosycms --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
  DETAIL="$DETAIL; off-box: $(rc snapshots --compact --tag cosycms --host cosycms 2>/dev/null | tail -1)"
fi
echo "$(date -Iseconds) $FILE $DETAIL"
