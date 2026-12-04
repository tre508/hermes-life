"""Credential screening for every memory formation path (MEM-AUD-14).

The spec (§9, data minimization) says: screen before context reaches an
external model, and never store credentials as memories.

Before this module the screen was one regex in `autonomous_memory.py`, it
ran on the USER message only, and only on the autonomous episodic/relational
path. An assistant echo of a secret, a vault extraction, a semantic memory
written through the API and the generated mirror notes all went unscreened.

Now there is ONE screen, used by every path:

  * `contains_secret(text)` — is there a credential in here?
  * `redact(text)` — the same text with the credential replaced by
    `[redacted]`, so the surrounding meaning survives;
  * `screen(text)` — both answers in one call.

The screen is deliberately conservative about FALSE POSITIVES: a pattern
needs credential-shaped context (an assignment, a known token prefix, a
key block, a URL with inline credentials). The bare word "password" in
prose is not a secret.
"""

import re

_PATTERNS = (
    r'(?i)\b(?:password|passwd|pwd|passphrase)\s*(?:[:=]|\bis\b|\bwas\b)\s*["\']?[^\s"\']{3,}',
    r'(?i)\b(?:api[_ -]?key|apikey|api[_ -]?secret|access[_ -]?key|access[_ -]?token'
    r'|auth[_ -]?token|client[_ -]?secret|refresh[_ -]?token|secret[_ -]?key'
    r'|private[_ -]?key|encryption[_ -]?key|signing[_ -]?key|token)\s*[:=]\s*["\']?[^\s"\']{6,}',
    r'(?i)\b(?:authorization|proxy-authorization)\s*[:=]\s*bearer\s+[a-z0-9._\-]{8,}',
    r'(?i)\bbearer\s+[a-z0-9._\-]{12,}',
    r'(?i)\bsk-[a-z0-9][a-z0-9_\-]{7,}',
    r'\bAKIA[0-9A-Z]{12,}',
    r'\bgh[pousr]_[A-Za-z0-9]{16,}',
    r'\bgithub_pat_[A-Za-z0-9_]{20,}',
    r'\bxox[baprs]-[A-Za-z0-9\-]{10,}',
    r'\bAIza[0-9A-Za-z_\-]{20,}',
    r'\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{5,}',
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----',
    r'(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|ftp|sftp)://'
    r'[^\s:@/]+:[^\s@/]{3,}@',
    r'(?im)^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|APIKEY|API_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S{6,}',
)

_SCANNERS = tuple(re.compile(pattern) for pattern in _PATTERNS)

REDACTION = '[redacted]'

def contains_secret(text):
    """True when the text carries something credential-shaped."""
    if not text:
        return False
    raw = str(text)
    return any(scanner.search(raw) for scanner in _SCANNERS)

def redact(text):
    """The text with every credential-shaped span replaced."""
    if not text:
        return text

    raw = str(text)
    for scanner in _SCANNERS:
        raw = scanner.sub(_replace_span, raw)
    return raw

def _replace_span(match):
    span = match.group(0)
    if len(span) <= len(REDACTION):
        return REDACTION
    return f'{span[0]}{REDACTION}{span[-1]}'

def screen(text):
    """(contains_secret, redacted_text) in one call."""
    if not text:
        return False, text
    return contains_secret(text), redact(text)

def screen_pair(user_text, assistant_text=None):
    """Screen both sides of an exchange.

    The old screen only looked at the user message, so an assistant echo of
    a secret — or a secret the user only mentioned in the reply — was stored
    as a memory.
    """
    user_secret, user_clean = screen(user_text)
    if assistant_text is None:
        return user_secret, user_clean, None
    assistant_secret, assistant_clean = screen(assistant_text)
    return user_secret, user_clean, assistant_clean
