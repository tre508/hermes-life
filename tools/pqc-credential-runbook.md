# TPM-Bound Secrets Runbook — hermes-life-backend

State as of 2026-12-03. The backend's secrets (gate password hash, gate cookie
key, OpenRouter API key) live ONLY in `/etc/credstore.encrypted/keys.env.cred`,
a systemd credential sealed to this NUC's TPM (PCR 7 / Secure Boot state).
The plaintext `~/.config/hermes-life/keys.env` was shredded after verification.

## Normal startup

`hermes-life-backend.service` (systemd unit, ExecStart=start.sh) receives the
decrypted file at `$CREDENTIALS_DIRECTORY/keys.env`; start.sh sources it.
Journal line to expect:

    secrets: TPM-bound credential (from /run/credentials/hermes-life-backend.service/keys.env)

## Symptom: backend boots with gate DISABLED / "no secrets found"

Cause: PCR 7 changed — a firmware, Secure Boot, shim, or GRUB update re-measured
the TPM's Secure Boot state, so the old seal no longer unbinds. The backend
fails SAFE (gate disabled, no secrets loaded); nothing leaked.

Fix — re-seal to the current PCR state. The encrypted blob can only be opened
while BOTH the TPM is present AND PCR 7 matches what it was sealed against.
If PCR 7 moved permanently, use the recovery copy (ROTATION section below).

Simplest reliable flow after a firmware update:

    # 1. get a plaintext copy back (only works if the TPM can still satisfy the
    #    old policy; if PCRs moved permanently, use the recovery copy or rotate)
    sudo systemd-creds decrypt --name=keys.env \
      /etc/credstore.encrypted/keys.env.cred > /tmp/keys.env   # root only, chmod 600
    sudo systemd-creds encrypt --name=keys.env /tmp/keys.env \
      /etc/credstore.encrypted/keys.env.cred
    sudo shred -u /tmp/keys.env
    sudo systemctl restart hermes-life-backend
    journalctl -u hermes-life-backend -n 5      # expect "secrets: TPM-bound credential"

## If the TPM itself dies / PCRs can never match again

The gate cookie key and password hash are NOT recoverable from the blob.
Recovery = rotation:

    # gate password: the repo ships a rotation tool
    tools/rotate-gate-password.py            # see its --help
    # cookie key: generate a new one, put it in a fresh keys.env, re-seal
    python3 -c "import secrets;print('HERMES_LIFE_GATE_COOKIE_KEY='+secrets.token_urlsafe(48))"

Rotating the cookie key invalidates all existing sessions (everyone logs in
again) — acceptable. The OpenRouter key is always recoverable from the
OpenRouter dashboard regardless of this machine.

## Planned change: disable PCR binding instead (Option B)

If firmware-update friction outweighs the tamper-resistance benefit, re-seal
without PCRs (TPM presence only — still useless off this mainboard):

    sudo systemd-creds encrypt --tpm2-pcrs= --name=keys.env <plaintext> \
      /etc/credstore.encrypted/keys.env.cred

## Manual (non-systemd) starts

start.sh falls back to `$HOME/.config/hermes-life/keys.env` if the credential
is absent. To run by hand, recreate that file (mode 600) first — contents are
the same exports that keys.env used to hold, listed in the OpenRouter
dashboard + the two gate values from the current credential:
    sudo systemd-creds decrypt --name=keys.env \
      /etc/credstore.encrypted/keys.env.cred   # prints the exports

## Verification checklist (after any change)

    systemctl is-active hermes-life-backend
    journalctl -u hermes-life-backend -n 8 | grep -E "secrets:|gate state|worker:"
    curl -s http://127.0.0.1:8766/api/entrance/status   # expect "enabled":true
    # public path:
    curl -s https://dev.hermeshaplease.com/api/entrance/status

## Key rotation cadence (2026-12-03)

| Secret | Cadence | How |
|---|---|---|
| Gate password | on suspicion, or ~6 months | `tools/rotate-gate-password.py` (see its --help), then re-seal the credential (same decrypt→encrypt flow above) and restart the backend |
| Gate cookie key | ~12 months, or any suspected leak | new value = `python3 -c "import secrets;print(secrets.token_urlsafe(48))"`; invalidates all sessions; re-seal + restart |
| OpenRouter API key | ~3 months (provider-side roll) | create/roll in the OpenRouter dashboard, replace the value, re-seal + restart; revoke the old key on the dashboard only AFTER the new one is live |
| Restic repo password | effectively never | if ever: `restic key add` (sets new), update restic-password file, `restic key remove <old-id>` — repo data stays readable |
| SSH worker key (`~/.ssh/hermes-lenovo`) | ~12 months | generate new, append `.pub` to worker's `~/.ssh/authorized_keys`, verify, then remove old line; update `config/hermes-life-lenovo.env` VM_KEY if path changes |
| Git signing key (`~/.ssh/id_ed25519`) | on compromise only | regenerate, update `~/.ssh/allowed_signers` (and any host that verifies, e.g. GitHub Settings → SSH keys) |

Rule that covers everything: **rotate on suspicion immediately; the cadence
above is the floor, not the schedule.** After ANY rotation: re-seal the
credential if the value lives inside it, restart the backend, and run the
verification checklist at the bottom of this file.

## Git commit signing (set up 2026-12-03)

- `gpg.format=ssh`, `commit.gpgsign=true`, `tag.gpgsign=true` (global).
- Signing key: `~/.ssh/id_ed25519` (dedicated, no passphrase — the threat model
  is repudiation/tampering of history, not disk theft; that part is LUKS's job).
- Verification trust: `~/.ssh/allowed_signers` (mode 600) maps the committer
  email to the key; `git log --show-signature` shows `Good "git" signature`.
- If the repo ever gets a remote (GitHub etc.), upload the PUBLIC key there and
  mark it a Signing Key — the local allowed_signers file only covers local checks.
- Note: repo-local git config once contained a bogus `user.signingkey` that
  broke signing silently (fixed 2026-12-03). If signing ever errors with
  "Couldn't load public key", check `git config --show-origin --get-all user.signingkey`.

## Encrypted vault — life.db at rest (set up 2026-12-03)

- Container: `/var/lib/hermes-life-vault.img` (2G, LUKS2), TPM-enrolled
  (`systemd-cryptenroll --tpm2-device=auto`), unlocked by /etc/crypttab entry
  `hermes-vault` with `tpm2-device=auto,x-systemd.requires-mounts-for=/var/lib`.
- Mount: `/home/gayzer/.local/share/hermes-life/vault` (ext4, /etc/fstab, nofail).
- The backend unit carries `RequiresMountsFor=<mountpoint>`: if the vault does
  not unlock, the backend REFUSES TO START (start.sh's empty-db guard also
  aborts). Data never gets silently replaced by a fresh empty DB.
- start.sh sets `HERMES_LIFE_DB=<vault>/life.db` when the mounted copy exists;
  the legacy unencrypted path is only a pre-migration fallback.
- Backups read the vault copy when present (tools/backup-hermes-life.sh).
- SAME PCR 7 caveat as the credential: a firmware/Secure Boot/shim update can
  break the unlock. Fix: `sudo systemd-cryptenroll --tpm2-device=auto
  /var/lib/hermes-life-vault.img` re-enrolls against the new PCR state
  (re-running enroll ADDS a new key slot; old dead slots can be listed with
  `sudo systemd-cryptenroll /var/lib/hermes-life-vault.img` and removed with
  `--wipe-slot=tpm2` first if you want exactly one).
- If the TPM/PCRs are unrecoverable: the data inside is gone — restore from the
  restic repo (that is what the backups are for). This is why the backup ran
  BEFORE the migration and the old plaintext file is only shredded after the
  vault copy is verified live.
- Verify after any change: `ls -la <mountpoint>/life.db` (owned by gayzer,
  non-zero size) and `journalctl -u hermes-life-backend | grep 'db: encrypted'`.
