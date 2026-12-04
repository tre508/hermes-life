"""Prompt context budget (MEM-AUD-11; memory-and-identity.md §5.3.8).

The spec requires a configurable TOKEN budget that reserves room for the
current conversation and the response. What existed before this module:

  * the retrieval pipeline counted CHARACTERS (2000 chars ≈ 500 tokens) and
    only covered its own layers;
  * `Recall.relevant_context` — the LARGEST context source — had no budget at
    all: up to 500 memories × 1000 chars plus 450 past turns × 650 chars,
    injected wholesale into every prompt;
  * `compose_prompt` concatenated library + profile + learned profile +
    recalled history + memory + lessons + reflections + the user prompt with
    no ceiling, so a long history grew the prompt without limit.

This module owns one budget and applies it to the WHOLE assembled prompt:

  estimate_tokens()  a cheap, documented token estimate (no tokenizer dep)
  ContextBudget      total tokens, reserved response/conversation room, and
                     a priority-ordered fit() that trims the least valuable
                     sections first and NEVER trims the identity or the
                     user's own prompt.

Environment:
  HERMES_LIFE_CONTEXT_TOKENS        total prompt budget in tokens (default 16000)
  HERMES_LIFE_CONTEXT_RESERVE       tokens reserved for the response (default 4000)
  HERMES_LIFE_CONTEXT_CONVERSATION  tokens reserved for the current
                                    conversation (default 1000)
"""

import math
import os

#: Characters per token used by the estimate. Four is the usual English
#: average; it is an estimate, not a tokenizer, and is documented as such.
CHARS_PER_TOKEN = 4

DEFAULT_TOTAL_TOKENS = 16000
DEFAULT_RESPONSE_RESERVE = 4000
DEFAULT_CONVERSATION_RESERVE = 1000


def estimate_tokens(text):
    """Approximate token count of a string.

    Cheap and dependency-free: ~4 characters per token. Used for budgeting,
    never for billing.
    """
    if not text:
        return 0
    return max(1, math.ceil(len(str(text)) / CHARS_PER_TOKEN))


def _env_int(name, default):
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


class ContextBudget:
    """A token budget for one assembled prompt."""

    def __init__(self, total_tokens=None, response_reserve=None, conversation_reserve=None):
        self.total_tokens = total_tokens or _env_int('HERMES_LIFE_CONTEXT_TOKENS', DEFAULT_TOTAL_TOKENS)
        self.response_reserve = (response_reserve if response_reserve is not None
                                 else _env_int('HERMES_LIFE_CONTEXT_RESERVE', DEFAULT_RESPONSE_RESERVE))
        self.conversation_reserve = (conversation_reserve if conversation_reserve is not None
                                     else _env_int('HERMES_LIFE_CONTEXT_CONVERSATION',
                                                   DEFAULT_CONVERSATION_RESERVE))

    @property
    def available_tokens(self):
        """Tokens the CONTEXT may use (total minus the reserved room)."""
        return max(0, self.total_tokens - self.response_reserve - self.conversation_reserve)

    def fit(self, sections):
        """Fit ordered sections into the budget.

        `sections` is a list of (name, text, priority) where a HIGHER
        priority means "keep this longer". The identity and the user's own
        prompt are passed with priority 100 and are never trimmed below their
        full size unless the budget cannot hold them at all (in which case the
        caller is told).

        Returns (assembled_text, report) where report records the token cost
        per section and what was dropped.
        """
        sections = [(name, text or '', priority) for name, text, priority in sections]
        available = self.available_tokens
        used = 0
        parts = []
        report = {'total_tokens': self.total_tokens,
                  'available_tokens': available,
                  'response_reserve': self.response_reserve,
                  'conversation_reserve': self.conversation_reserve,
                  'sections': [], 'dropped': []}

        # HIGHEST priority is served FIRST: the identity and the user's own
        # prompt claim their space before the least valuable context does.
        # Sections are still emitted in the original (documented) order.
        order = sorted(range(len(sections)), key=lambda i: (-sections[i][2], i))
        allowance = {i: None for i in range(len(sections))}  # None = keep whole
        remaining = available
        for i in order:
            name, text, _priority = sections[i]
            cost = estimate_tokens(text)
            if cost <= remaining:
                allowance[i] = len(text)
                remaining -= cost
                continue
            if remaining <= 0:
                allowance[i] = 0
                report['dropped'].append({'section': name, 'tokens': cost, 'reason': 'budget'})
                continue
            # Trim this section to what is left.
            keep_chars = remaining * CHARS_PER_TOKEN
            allowance[i] = keep_chars
            remaining = 0
            report['dropped'].append({'section': name, 'tokens': cost,
                                      'reason': 'trimmed to fit'})

        for i, (name, text, _priority) in enumerate(sections):
            keep = allowance[i]
            piece = text if keep is None or keep >= len(text) else text[:keep].rstrip()
            used += estimate_tokens(piece)
            report['sections'].append({'section': name, 'tokens': estimate_tokens(piece),
                                        'original_tokens': estimate_tokens(text)})
            parts.append(piece)
        report['used_tokens'] = used
        return ''.join(parts), report
