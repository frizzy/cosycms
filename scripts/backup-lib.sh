#!/bin/sh
# Shared by backup.sh and backup-test.sh (sourced, not run). Needs APP and URL set.
# The off-server destination is chosen in the admin (Settings > Backups). load_destination asks the app for it and sets what restic needs;
# `rc` is restic with the extra ssh options when the destination is an ssh server. Without a destination from the app, a .backup.env made by
# offsite-setup.sh is used if there is one.
PATH="$HOME/bin:$PATH"
SFTP_ARGS=""

ensure_restic() {
  PATH="$HOME/bin:$PATH" command -v restic >/dev/null && return 0
  RESTIC_VERSION=${RESTIC_VERSION:-0.20.0}
  case $(uname -m) in aarch64|arm64) ARCH=arm64;; x86_64) ARCH=amd64;; *) echo "no restic build chosen for $(uname -m); install restic yourself" >&2; return 1;; esac
  TMP=$(mktemp -d); BASE=https://github.com/restic/restic/releases/download/v$RESTIC_VERSION; FILE=restic_${RESTIC_VERSION}_linux_$ARCH.bz2
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE" && curl -fsSL "$BASE/SHA256SUMS" -o "$TMP/SHA256SUMS" || { rm -rf "$TMP"; return 1; }
  (cd "$TMP" && grep " $FILE\$" SHA256SUMS | sha256sum -c - >/dev/null) || { echo "restic download failed its checksum" >&2; rm -rf "$TMP"; return 1; }
  mkdir -p "$HOME/bin"; bzip2 -dc "$TMP/$FILE" > "$HOME/bin/restic"; chmod 755 "$HOME/bin/restic"; rm -rf "$TMP"
}

# Read COSY_PORT from $APP/.env when PORT isn't set, so multi-instance installs hit their own port.
resolve_port() {
  if [ -z "${PORT:-}" ] && [ -f "$APP/.env" ]; then
    PORT=$(sed -n 's/^COSY_PORT=//p' "$APP/.env" 2>/dev/null | tail -1 || true)
  fi
  PORT=${PORT:-8787}
}
resolve_port
[ -n "${URL:-}" ] || URL="https://localhost:$PORT"

# Read COSY_RUNTIME (docker | podman) from $APP/.env when unset; defaults to docker.
resolve_runtime() {
  if [ -z "${COSY_RUNTIME:-}" ] && [ -f "$APP/.env" ]; then
    COSY_RUNTIME=$(sed -n 's/^COSY_RUNTIME=//p' "$APP/.env" 2>/dev/null | tail -1 || true)
  fi
  case ${COSY_RUNTIME:-docker} in
    docker|podman) COSY_RUNTIME=${COSY_RUNTIME:-docker} ;;
    *) echo "unsupported COSY_RUNTIME: $COSY_RUNTIME (expected docker or podman)" >&2; exit 1 ;;
  esac
}
resolve_runtime
compose() { "$COSY_RUNTIME" compose "$@"; }

# Pass Authorization header via stdin (-K -) so TICK_TOKEN never appears in ps / /proc/<pid>/cmdline.
curl_auth() {
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl -K - "$@"
}

# Parse strict KEY='value' lines for an allowlist of known variables without eval or sourcing.
parse_job_lines() {
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    key=${line%%=*}
    val=${line#*=}
    case $key in
      COSY_DEST|COSY_TEST|RESTIC_REPOSITORY|RESTIC_PASSWORD|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_DEFAULT_REGION|COSY_SSH_PORT) ;;
      *) continue ;;
    esac
    case $val in
      \'*\')
        val=${val#\'}
        val=${val%\'}
        val=$(printf %s "$val" | sed "s/'\\\\''/'/g")
        ;;
    esac
    case $key in
      COSY_DEST) COSY_DEST=$val ;;
      COSY_TEST) COSY_TEST=$val ;;
      RESTIC_REPOSITORY) RESTIC_REPOSITORY=$val ;;
      RESTIC_PASSWORD) RESTIC_PASSWORD=$val ;;
      AWS_ACCESS_KEY_ID) AWS_ACCESS_KEY_ID=$val ;;
      AWS_SECRET_ACCESS_KEY) AWS_SECRET_ACCESS_KEY=$val ;;
      AWS_DEFAULT_REGION) AWS_DEFAULT_REGION=$val ;;
      COSY_SSH_PORT) COSY_SSH_PORT=$val ;;
    esac
  done
}

# A key of its own for the backup server, made once. The app shows its public half so the owner can allow it on the destination.
ensure_ssh_key() {
  KEY="$HOME/.ssh/cosycms_backup"
  mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"
  [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "cosycms-backup@$(hostname)" -f "$KEY" || return 1
  PUB=$(cut -d' ' -f1,2 "$KEY.pub")
  curl_auth -fsSk -m 20 -o /dev/null -X POST -H "content-type: application/json" -d "{\"key\":\"$PUB cosycms-backup\"}" "$URL/api/backup/pubkey" || true
}

# Sets COSY_DEST (none | r2 | ssh) and COSY_TEST from the app; returns 1 when the app can't be asked.
load_destination() {
  TOKEN=$(sed -n 's/^TICK_TOKEN=//p' "$APP/.dev.vars" 2>/dev/null || true)
  COSY_DEST=none; COSY_TEST=0; JOB=""
  if [ -n "$TOKEN" ]; then
    JOB=$(curl_auth -fsSk -m 20 "$URL/api/backup/job" 2>/dev/null) || JOB=""
    [ -z "$JOB" ] || parse_job_lines <<EOF
$JOB
EOF
  fi
  # Remembered for restore.sh, which has to work when the app is down. Not in the backup itself: the copies can't be opened without it.
  CACHE="$APP/.backup.cache"
  if [ -n "$JOB" ]; then
    if [ "$COSY_DEST" != none ]; then
      ( umask 077; printf '%s\n' "$JOB" | grep -v '^COSY_TEST=' > "$CACHE.tmp" && mv "$CACHE.tmp" "$CACHE" ) || true
    else
      rm -f "$CACHE"
    fi
    return 0
  fi
  if [ -f "$CACHE" ]; then parse_job_lines < "$CACHE"; [ "$COSY_DEST" != none ] && return 0; fi
  if [ -f "$APP/.backup.env" ]; then set -a; . "$APP/.backup.env"; set +a; COSY_DEST=file; fi
  return 0
}

# Makes restic ready for the chosen destination (installing it, and the ssh key, when needed).
use_destination() {
  [ "$COSY_DEST" != none ] || return 1
  ensure_restic || return 1
  export RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION
  SFTP_ARGS=""
  if [ "$COSY_DEST" = ssh ]; then
    ensure_ssh_key || return 1
    SFTP_ARGS="-p ${COSY_SSH_PORT:-22} -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
  fi
}
rc() { if [ -n "$SFTP_ARGS" ]; then restic -o "sftp.args=$SFTP_ARGS" "$@"; else restic "$@"; fi; }
