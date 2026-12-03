#!/usr/bin/env bash
# I-sync-worker-soul.sh — deploy the canonical soul.md to the worker's Hermes identity.
#
# The hermes CLI loads ~/.hermes/SOUL.md on whichever machine it runs and that file
# REPLACES the built-in identity entirely. The worker (Lenovo) had a stale draft, so
# the worker drifted from the canonical soul.md kept in this repo. Run this whenever
# soul.md changes — it deploys and verifies, it never invents.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SOURCE="$REPO_ROOT/soul.md"
TARGET="${1:-${HERMES_LIFE_WORKER_SOUL:-$HOME/.hermes/SOUL.md}}"

say(){ printf '\n== %s\n' "$*"; }
die(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ -s "$SOURCE" ]] || die "canonical soul.md missing/empty at $SOURCE"
[[ -s "$TARGET" ]] || die "target missing (refusing first-run creation): $TARGET"

say "verify before deploy"
OLD_SRC=$(sha256sum "$SOURCE" | cut -d' ' -f1)
OLD_TGT=$(sha256sum "$TARGET" | cut -d' ' -f1)
if [[ "$OLD_SRC" == "$OLD_TGT" ]]; then
  echo "already in sync ($OLD_SRC)"; exit 0
fi

say "backup current worker identity"
BAK="$TARGET.bak-$(date +%Y%m%d-%H%M%S)"
cp "$TARGET" "$BAK"
echo "backup: $BAK"

say "deploy canonical identity"
cp "$SOURCE" "$TARGET"

NEW_TGT=$(sha256sum "$TARGET" | cut -d' ' -f1)
[[ "$NEW_TGT" == "$OLD_SRC" ]] || die "post-deploy hash mismatch — target was modified during copy"
echo "deployed $OLD_TGT -> $NEW_TGT (matches canonical)"
