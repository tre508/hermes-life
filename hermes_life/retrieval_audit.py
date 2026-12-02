"""Retrieval audit + provenance labelling (MEM-AUD-07).

Two things the spec asks for and the code did not have:

1. **Provenance inside the context package.** The injected block used to say
   only `[Semantic]` / `[Episodic]` / `[Relational]`. The model therefore
   received claims with no evidence label, no source id and no timestamp —
   it could not tell a user-stated preference from a model inference, and it
   could not point back at where a claim came from. Now every injected item
   carries: source layer, memory id, evidence class, source anchor
   (message id / event / note) and timestamp.

2. **A request-level retrieval audit.** `record_applied_context` covered work
   TASKS only, and said nothing about timing, budget usage, status or the
   identity revision in force. Every retrieval now writes one row to
   `hl_retrieval_audit` (schema v50): request id, task id, identity
   revision, selected memory ids AND their revisions, status, timing and
   budget usage. "What was the model told?" becomes answerable after the
   fact instead of inferred from the prompt builder.
"""

import hashlib
import json
import time
import uuid

from .store import now


class RetrievalAudit:
    """Records and reads request-level retrieval audits."""

    def __init__(self, store):
        self.store = store

    # ---------------------------------------------------------------- write

    def record(self, *, request_id=None, task_id=None, audience=None,
               identity_revision=None, prompt=None, entries=None, status='ok',
               duration_ms=None, context_tokens=None, budget_total_tokens=None,
               error=None, provider=None, model=None, limitations=None):
        """Record one retrieval request.

        `entries` is the list of selected entries as dictionaries with at
        least `id`, `source` and `revision` (or `timestamp`) keys. The
        selected ids and their revisions are persisted together so a later
        inspection can tell WHICH version of a memory the model saw.
        """
        request_id = request_id or str(uuid.uuid4())
        entries = list(entries or [])
        selected_ids = [str(e.get('id')) for e in entries if e.get('id')]
        revisions = {}
        for entry in entries:
            ident = entry.get('id')
            if not ident:
                continue
            revisions[str(ident)] = {
                'revision': entry.get('revision') or entry.get('timestamp'),
                'evidence_class': entry.get('evidence_class'),
                'source': entry.get('source'),
                'source_anchor': entry.get('source_anchor'),
                # MEM-AT-09: who said it — an assistant claim must be
                # visible in the audit, not just in the context block.
                'origin': entry.get('origin'),
            }
        layers = sorted({str(e.get('source')) for e in entries if e.get('source')})
        prompt_digest = None
        if prompt:
            prompt_digest = hashlib.sha256(str(prompt).encode('utf-8')).hexdigest()[:32]
        ident = str(uuid.uuid4())
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_retrieval_audit
                   (id,request_id,task_id,audience,identity_revision,prompt_digest,
                    selected_ids,selected_revisions,layers,status,duration_ms,
                    context_tokens,budget_total_tokens,created_at,
                    provider,model,limitations)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (ident, request_id, task_id, audience, identity_revision, prompt_digest,
                 json.dumps(selected_ids), json.dumps(revisions), json.dumps(layers),
                 status, duration_ms, context_tokens, budget_total_tokens, now(),
                 provider, model, json.dumps(list(limitations or []))))
            self.store.connection.commit()
        self.store.emit('memory.retrieval_audited', {
            'request_id': request_id, 'task_id': task_id,
            'selected': len(selected_ids), 'status': status,
            'duration_ms': duration_ms}, origin='retrieval_audit')
        return {'id': ident, 'request_id': request_id, 'selected_ids': selected_ids}

    # ----------------------------------------------------------------- read

    def recent(self, limit=50, task_id=None, request_id=None):
        """Most recent audits, newest first."""
        with self.store.lock:
            if request_id:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_retrieval_audit WHERE request_id=? '
                    'ORDER BY created_at DESC LIMIT ?',
                    (request_id, min(max(int(limit), 1), 500))).fetchall()
            elif task_id:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_retrieval_audit WHERE task_id=? '
                    'ORDER BY created_at DESC LIMIT ?',
                    (task_id, min(max(int(limit), 1), 500))).fetchall()
            else:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_retrieval_audit ORDER BY created_at DESC LIMIT ?',
                    (min(max(int(limit), 1), 500),)).fetchall()
        audits = []
        for row in rows:
            record = dict(row)
            record['selected_ids'] = json.loads(record.get('selected_ids') or '[]')
            record['selected_revisions'] = json.loads(record.get('selected_revisions') or '{}')
            record['layers'] = json.loads(record.get('layers') or '[]')
            try:
                record['limitations'] = json.loads(record.get('limitations') or '[]')
            except (TypeError, ValueError):
                record['limitations'] = []
            audits.append(record)
        return audits

    def for_task(self, task_id):
        return self.recent(limit=100, task_id=task_id)

    def count(self):
        with self.store.lock:
            return self.store.connection.execute(
                'SELECT COUNT(*) FROM hl_retrieval_audit').fetchone()[0]


# ===================================================================== labels

def provenance_label(entry):
    """One-line provenance label for an injected memory.

    Shown to the MODEL inside the context package so it can weigh the claim
    (user-stated vs inference) and cite where it came from.
    """
    if not isinstance(entry, dict):
        return ''
    layer = entry.get('source') or entry.get('kind') or 'memory'
    evidence = entry.get('evidence_class') or 'unknown'
    ident = entry.get('id') or entry.get('memory_id') or ''
    anchor = entry.get('source_anchor')
    stamp = entry.get('timestamp') or ''
    parts = [f'{layer}:{evidence}']
    if ident:
        parts.append(f'id={ident[:8]}')
    if anchor:
        parts.append(f'source={anchor}')
    if stamp:
        parts.append(f'at={str(stamp)[:10]}')
    return '[' + '; '.join(parts) + ']'


class timed:
    """Context manager that measures wall time in milliseconds."""

    def __init__(self):
        self.start = None
        self.duration_ms = None

    def __enter__(self):
        self.start = time.perf_counter()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.duration_ms = int((time.perf_counter() - self.start) * 1000)
        return False


def add_retrieval_audit_routes(app, runtime):
    """Read the retrieval audit."""
    audit: RetrievalAudit = runtime.retrieval_audit

    @app.get('/api/memory/retrieval-audit')
    def retrieval_audit_list(limit: int = 50, task_id: str | None = None,
                              request_id: str | None = None):
        return {'audits': audit.recent(limit=limit, task_id=task_id,
                                       request_id=request_id),
                'count': audit.count()}

    @app.get('/api/memory/retrieval-audit/{task_id}')
    def retrieval_audit_for_task(task_id: str):
        return {'audits': audit.for_task(task_id)}
