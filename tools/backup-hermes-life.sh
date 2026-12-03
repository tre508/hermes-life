#!/usr/bin/env bash
# Encrypted backup of Hermes Life state → restic repo on the 'black' drive.
# restic encrypts client-side (AES-256); the repo password is in
# ~/.config/hermes-life/restic-password (mode 600). Losing that file = losing
# the backups. Run manually or via the hermes-life-backup systemd user timer.
set -euo pipefail

export RESTIC_REPOSITORY=/run/media/gayzer/black/backups/hermes-life
export RESTIC_PASSWORD_FILE="$HOME/.config/hermes-life/restic-password"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# life.db is live SQLite (WAL): a raw file copy can be torn. Use the sqlite3
# online-backup API through Python (no sqlite3 CLI on this box) to stage a
# consistent snapshot under a stable path, then let restic dedupe it.
# DB path matches start.sh: the LUKS vault copy when mounted, legacy path otherwise.
LIFE_DB=/home/gayzer/.local/share/hermes-life/vault/life.db
[ -f "$LIFE_DB" ] || LIFE_DB=/home/gayzer/.local/share/hermes-life/life.db
mkdir -p "$STAGE/hermes-life"
python3 - "$STAGE/hermes-life/life.db" "$LIFE_DB" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[2])
dst = sqlite3.connect(sys.argv[1])
src.backup(dst)
dst.close(); src.close()
PY
# Fail hard if the stage is missing or empty — a DB-less snapshot must never
# look like a successful backup (restic exits 0 on partial backup targets).
[ -s "$STAGE/hermes-life/life.db" ] || { echo "FATAL: staged life.db missing/empty — aborting" >&2; exit 1; }

# Config + identity: app config (non-secret), gate passkey store, editor prefs,
# the runbook, and the restic password itself (needed to restore anything else).
restic backup \
  "$STAGE/hermes-life/life.db" \
  /home/gayzer/.config/hermes-life \
  /home/gayzer/Apps/hermes-life/config \
  /home/gayzer/Apps/hermes-life/tools/pqc-credential-runbook.md \
  --tag hermes-life

# Retention: 7 daily, 5 weekly, 12 monthly. Prune only unreferenced data.
restic forget --keep-daily 7 --keep-weekly 5 --keep-monthly 12 --prune
restic check --read-data-subset=5% 2>/dev/null || restic check

# Second destination (drive-death coverage): an sftp repo on the Lenovo worker,
# same password, same snapshot set. restic copy is incremental — it only sends
# packs the remote doesn't have. If the worker is down, the local backup above
# still succeeded; the mirror catches up next run.
OFFSITE='sftp:glenn@192.168.178.37:backups/hermes-life'
OFFOPT=(-o 'sftp.command=ssh -i /home/gayzer/.ssh/hermes-lenovo -o BatchMode=yes glenn@192.168.178.37 -s sftp')
if restic -r "$OFFSITE" "${OFFOPT[@]}" cat config >/dev/null 2>&1; then
  restic -r "$OFFSITE" "${OFFOPT[@]}" copy \
    --from-repo /run/media/gayzer/black/backups/hermes-life \
    --from-password-file "$RESTIC_PASSWORD_FILE"
  restic -r "$OFFSITE" "${OFFOPT[@]}" forget --keep-daily 7 --keep-weekly 5 --keep-monthly 12 --prune
  echo "off-site mirror updated: $OFFSITE"
else
  echo "WARNING: off-site repo unreachable — local-only backup this run" >&2
fi
echo "backup complete: $(restic snapshots --latest 1 --compact | tail -2 | head -1)"
