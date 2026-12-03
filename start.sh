#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -d .venv ]]; then
  python3 -m venv .venv
fi
# Address the venv's interpreter BY PATH rather than sourcing bin/activate. This
# venv was copied from the worker host, so its activate script (and every console
# script's shebang) still points at /home/glenn/Projects/hermes-life/.venv — sourcing
# it leaves this venv off PATH and `exec uvicorn` dies with "uvicorn: not found",
# even though the interpreter itself is fine.
VENV="$PWD/.venv"
# Import the application module, not just the package: this is what actually
# pulls in fastapi/pydantic and every project module, so a venv broken by an
# incompatible dependency pair fails here instead of inside uvicorn later.
if ! .venv/bin/python -c 'import hermes_life.app, uvicorn' >/dev/null 2>&1; then
  echo 'Backend cannot import. Repair the environment with:' >&2
  echo '  .venv/bin/pip install -e ".[test]" && .venv/bin/pip check' >&2
  exit 1
fi
# Host configuration (this NUC): paths that belong to the controller, not the worker. Sourced first so
# an explicit value here wins over the code defaults. The Obsidian vault lives on the external disk
# labelled "black" (a udisks mount under /run/media), not under $HOME.
host_env="${HERMES_LIFE_HOST_ENV:-config/hermes-life-host.env}"
if [[ -f "$host_env" ]]; then
  # shellcheck disable=SC1090
  set -a  # export what the file sets: a plain `.` leaves them shell-local, invisible to uvicorn
  . "$host_env"
  set +a
  echo "host: vault=${HERMES_LIFE_OBSIDIAN_VAULT:-<unset>} (from $host_env)"
else
  echo "host: no config at $host_env; using code defaults (vault may not resolve)" >&2
fi
# HL-WORKER: load the coding-worker configuration so the backend never depends on being started by
# hand with the right environment (which is how the retired VM address used to leak back in).
# The Lenovo file below is the only worker configuration; HERMES_LIFE_WORKER_ENV only overrides the
# path for tests that need a throwaway worker definition.
worker_env="${HERMES_LIFE_WORKER_ENV:-config/hermes-life-lenovo.env}"
if [[ -f "$worker_env" ]]; then
  # shellcheck disable=SC1090
  set -a  # export what the file sets: a plain `.` leaves them shell-local, invisible to uvicorn
  . "$worker_env"
  set +a
  echo "worker: ${HERMES_LIFE_VM_USER:-?}@${HERMES_LIFE_VM_HOST:-?} transport=${HERMES_LIFE_TRANSPORT:-local} (from $worker_env)"
else
  echo "worker: none configured; transport=${HERMES_LIFE_TRANSPORT:-local}. Set one with HERMES_LIFE_WORKER_ENV." >&2
fi
# Encrypted vault (LUKS2 container, TPM auto-unlock via /etc/crypttab): the
# database lives on an encrypted volume so chats/memory/tasks are not plaintext
# at rest. Mounted at /home/gayzer/.local/share/hermes-life/vault by systemd.
# Fail CLOSED: if the vault is mounted but the DB is missing, refusing to start
# beats silently creating a fresh empty database that only LOOKS like your data.
VAULT_DB="/home/gayzer/.local/share/hermes-life/vault/life.db"
if [[ -d "$(dirname "$VAULT_DB")" ]]; then
  if [[ -f "$VAULT_DB" ]]; then
    export HERMES_LIFE_DB="$VAULT_DB"
    echo "db: encrypted vault ($HERMES_LIFE_DB)"
  else
    echo "FATAL: vault is mounted but $VAULT_DB is missing — not starting (empty-db guard)." >&2
    echo "If this follows a firmware/TPM change, see tools/pqc-credential-runbook.md." >&2
    exit 1
  fi
fi
# HL-AUTH-001: secrets (gate hash, cookie key, OpenRouter key) live in an
# encrypted, TPM2-bound systemd credential (see hermes-life-backend.service's
# LoadCredentialEncrypted). systemd decrypts it before the sandbox applies and
# exposes it read-only at $CREDENTIALS_DIRECTORY. The plaintext
# ~/.config/hermes-life/keys.env remains the fallback for manual starts.
if [[ -n "${CREDENTIALS_DIRECTORY:-}" && -f "$CREDENTIALS_DIRECTORY/keys.env" ]]; then
  set -a
  . "$CREDENTIALS_DIRECTORY/keys.env"
  set +a
  echo "secrets: TPM-bound credential (from $CREDENTIALS_DIRECTORY/keys.env)"
elif [[ ! -f "$HOME/.config/hermes-life/keys.env" ]]; then
  echo "host: WARNING no secrets found (neither credential nor $HOME/.config/hermes-life/keys.env) — gate disabled (fail-open) and chat balance unavailable" >&2
fi
exec "$VENV/bin/python" -m uvicorn hermes_life.app:create_app --factory --host 127.0.0.1 --port 8766
