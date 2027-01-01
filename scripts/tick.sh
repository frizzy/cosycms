#!/bin/sh
# Runs the scheduler once (scheduled publishing and deploys). Call it every minute from cron; scripts/deploy.mjs sets that up.
# Needs TICK_TOKEN in .dev.vars. On Cloudflare Workers a cron trigger does this instead (see wrangler.jsonc).
APP=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${PORT:-}" ] && [ -f "$APP/.env" ]; then PORT=$(sed -n 's/^COSY_PORT=//p' "$APP/.env" 2>/dev/null | tail -1 || true); fi
PORT=${PORT:-8787}
TOKEN=$(sed -n 's/^TICK_TOKEN=//p' "$APP/.dev.vars" 2>/dev/null)
[ -n "$TOKEN" ] || exit 0
if command -v flock >/dev/null 2>&1; then
  exec 9>"$APP/.tick.lock"
  flock -n 9 || exit 0
fi
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl -K - -fsSk -m 55 -X POST "https://localhost:$PORT/api/tick"; RC=$?
echo
sh "$APP/scripts/backup-test.sh" >/dev/null 2>&1 || true # a destination test the owner asked for in Settings
exit $RC
