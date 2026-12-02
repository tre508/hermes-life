"""Evidence classes, unresolved contradictions, relations and source anchors
(MEM-AUD-05; memory-and-identity.md §5.1, §5.2, §7).

Before this module a memory said WHAT it claimed and where it came from
(only for semantic memories), but not:

  * HOW it is known — an evidence class (user-stated / observed / verified
    execution / external / inference);
  * that it is DISPUTED — two memories that contradict each other must stay
    disputed instead of one silently replacing the other;
  * how it relates to other memories (supports / supersedes / contradicts /
    related / recurring-reference);
  * where its supporting source actually was (message / event / note anchors
    with an excerpt).

Also fixed here: the supersede paths DROPPED their rationale. A consolidation
that replaces one memory with another must say why, or "superseded" is
unfalsifiable.
"""
import json
import uuid

from .store import now

#: The evidence vocabulary (spec §5.1). 'unknown' is used for rows that
#: predate classification — never guessed.
EVIDENCE_CLASSES = (
    'user_stated',      # the user said it
    'observed',         # seen in a real exchange or artifact
    'verified_execution',  # backed by a verified run/test result
    'external',         # came from an external source (note, web, registry)
    'inference',        # the model inferred it
    'unknown',          # not classified
)

#: Relations between memories (spec §7).
RELATIONS = ('supports', 'supersedes', 'contradicts', 'related', 'recurring_reference')

_TABLES = {
    'semantic': 'hl_memories',
    'episodic': 'hl_episodic_memories',
    'relational': 'hl_relational_memories',
}

#: Source-anchor kinds.
SOURCE_KINDS = ('message', 'event', 'note', 'execution', 'external')

#: Verification statuses (MEM-AUD-13). The spec asks for a verification
#: STATUS, not an arbitrary confidence score.
VERIFICATION_STATUSES = ('unverified', 'source_anchored', 'verified', 'refuted')


def _table(kind):
    if kind not in _TABLES:
        raise ValueError(f'Unsupported memory kind: {kind}')
    return _TABLES[kind]


def _columns(store, table):
    with store.lock:
        return {r[1] for r in store.connection.execute(f'PRAGMA table_info({table})')}


class MemoryEvidence:
    """Evidence classification, disputes, relations and source anchors."""

    def __init__(self, store):
        self.store = store

    # ---- evidence class -----------------------------------------------

    def classify(self, kind, ident, evidence_class, excerpt=None,
                 source_kind=None, source_id=None, note=None):
        """Set the evidence class of a memory and anchor its source.

        A memory is never re-classified silently: the previous class is kept
        as a 'related' relation note so the change is inspectable.
        """
        if evidence_class not in EVIDENCE_CLASSES:
            raise ValueError(f'Unsupported evidence class: {evidence_class}')
        table = _table(kind)
        columns = _columns(self.store, table)
        if 'evidence_class' not in columns:
            raise ValueError('memory table has no evidence_class column')
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT evidence_class FROM {table} WHERE id=?', (ident,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            previous = row['evidence_class']
            self.store.connection.execute(
                f"UPDATE {table} SET evidence_class=? WHERE id=?",
                (evidence_class, ident))
            self.store.connection.commit()
        if previous and previous != evidence_class:
            self.link(kind, ident, kind, ident, relation='related',
                      note=f'evidence class changed from {previous} to {evidence_class}'
                           + (f': {note}' if note else ''))
        if source_kind:
            self.add_source(kind, ident, source_kind, source_id, excerpt)
        self.store.emit('memory.evidence_classified', {
            'kind': kind, 'id': ident, 'evidence_class': evidence_class,
            'previous': previous}, origin='memory_evidence')
        return {'kind': kind, 'id': ident, 'evidence_class': evidence_class,
                'previous_evidence_class': previous}

    def evidence_class(self, kind, ident):
        table = _table(kind)
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT evidence_class FROM {table} WHERE id=?', (ident,)).fetchone()
        if row is None:
            raise ValueError(f'{kind} memory not found')
        return row['evidence_class']

    # ---- verification status -------------------------------------------

    def set_verification(self, kind, ident, status, note=None, actor=None):
        """Set whether a memory has been VERIFIED — not a confidence number.

        'unverified'    nothing checked it yet
        'source_anchored' the record is tied to a source anchor
        'verified'      checked against evidence and confirmed
        'refuted'       checked and found wrong
        """
        if status not in VERIFICATION_STATUSES:
            raise ValueError(f'Unsupported verification status: {status}')
        table = _table(kind)
        if 'verification_status' not in _columns(self.store, table):
            raise ValueError('memory table has no verification_status column')
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT verification_status FROM {table} WHERE id=?', (ident,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            previous = row['verification_status']
            self.store.connection.execute(
                f'UPDATE {table} SET verification_status=? WHERE id=?',
                (status, ident))
            self.store.connection.commit()
        if note:
            self.link(kind, ident, kind, ident, relation='related',
                      note=f'verification {previous} -> {status}: {note}')
        self.store.emit('memory.verification_changed', {
            'kind': kind, 'id': ident, 'status': status, 'previous': previous,
            'actor': actor}, origin='memory_evidence')
        return {'kind': kind, 'id': ident, 'verification_status': status,
                'previous_verification_status': previous}

    def verification_status(self, kind, ident):
        table = _table(kind)
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT verification_status FROM {table} WHERE id=?', (ident,)).fetchone()
        if row is None:
            raise ValueError(f'{kind} memory not found')
        return {'verification_status': row['verification_status']}

    # ---- disputes ------------------------------------------------------

    def mark_disputed(self, kind, ident, reason, contradicting_id=None):
        """Mark a memory as disputed (MEM-AUD-05).

        An unresolved contradiction is NOT resolved by picking a winner: both
        memories stay visible, flagged, and linked by a 'contradicts'
        relation so the conflict can be inspected.
        """
        table = _table(kind)
        columns = _columns(self.store, table)
        if 'dispute_state' not in columns:
            raise ValueError('memory table has no dispute_state column')
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT id FROM {table} WHERE id=?', (ident,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            self.store.connection.execute(
                f"UPDATE {table} SET dispute_state='disputed', dispute_reason=? WHERE id=?",
                ((reason or '').strip()[:500] or None, ident))
            self.store.connection.commit()
        if contradicting_id:
            self.link(kind, ident, kind, contradicting_id, relation='contradicts',
                      note=reason)
        self.store.emit('memory.disputed', {
            'kind': kind, 'id': ident, 'reason': reason,
            'contradicting_id': contradicting_id}, origin='memory_evidence')
        return {'kind': kind, 'id': ident, 'dispute_state': 'disputed', 'reason': reason}

    def resolve_dispute(self, kind, ident, reason, resolved_by=None):
        """Resolve a dispute — with a reason. The evidence history stays."""
        table = _table(kind)
        columns = _columns(self.store, table)
        if 'dispute_state' not in columns:
            raise ValueError('memory table has no dispute_state column')
        if not (reason or '').strip():
            raise ValueError('Resolving a dispute requires a reason')
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT id FROM {table} WHERE id=?', (ident,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            self.store.connection.execute(
                f"UPDATE {table} SET dispute_state='resolved', dispute_reason=? WHERE id=?",
                ((reason or '').strip()[:500], ident))
            self.store.connection.commit()
        self.store.emit('memory.dispute_resolved', {
            'kind': kind, 'id': ident, 'reason': reason,
            'resolved_by': resolved_by}, origin='memory_evidence')
        return {'kind': kind, 'id': ident, 'dispute_state': 'resolved', 'reason': reason}

    def dispute_state(self, kind, ident):
        table = _table(kind)
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT dispute_state, dispute_reason FROM {table} WHERE id=?', (ident,)).fetchone()
        if row is None:
            raise ValueError(f'{kind} memory not found')
        return {'dispute_state': row['dispute_state'], 'reason': row['dispute_reason']}

    # ---- relations -----------------------------------------------------

    def link(self, from_kind, from_id, to_kind, to_id, relation='related', note=None):
        """Record a relation between two memories."""
        if relation not in RELATIONS:
            raise ValueError(f'Unsupported relation: {relation}')
        ident = str(uuid.uuid4())
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_memory_relations
                   (id,from_id,to_id,relation,note,created_at)
                   VALUES (?,?,?,?,?,?)""",
                (ident, from_id, to_id, relation,
                 (note or '').strip()[:500] or None, now()))
            self.store.connection.commit()
        self.store.emit('memory.relation_recorded', {
            'from_id': from_id, 'to_id': to_id, 'relation': relation}, origin='memory_evidence')
        return {'id': ident, 'from_id': from_id, 'to_id': to_id, 'relation': relation}

    def relations(self, kind=None, ident=None, limit=200):
        """Relations touching a memory (or all relations)."""
        with self.store.lock:
            if ident:
                rows = self.store.connection.execute(
                    """SELECT * FROM hl_memory_relations
                       WHERE from_id=? OR to_id=? ORDER BY created_at DESC LIMIT ?""",
                    (ident, ident, min(max(int(limit), 1), 500))).fetchall()
            else:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_memory_relations ORDER BY created_at DESC LIMIT ?',
                    (min(max(int(limit), 1), 500),)).fetchall()
        return [dict(r) for r in rows]

    # ---- source anchors -------------------------------------------------

    def add_source(self, kind, ident, source_kind, source_id=None, excerpt=None):
        """Anchor a memory to the message / event / note it came from."""
        if source_kind not in SOURCE_KINDS:
            raise ValueError(f'Unsupported source kind: {source_kind}')
        anchor = str(uuid.uuid4())
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_memory_sources
                   (id,memory_id,source_kind,source_id,excerpt,created_at)
                   VALUES (?,?,?,?,?,?)""",
                (anchor, ident, source_kind,
                 str(source_id)[:200] if source_id else None,
                 (excerpt or '').strip()[:500] or None, now()))
            self.store.connection.commit()
        return {'id': anchor, 'memory_id': ident, 'source_kind': source_kind,
                'source_id': source_id}

    def sources(self, kind, ident):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_memory_sources WHERE memory_id=? ORDER BY created_at',
                (ident,)).fetchall()
        return [dict(r) for r in rows]

    # ---- supersede rationale -------------------------------------------

    def record_supersede(self, kind, old_id, new_id, rationale=None):
        """Persist WHY one memory superseded another.

        The supersede paths used to drop their rationale entirely, which made
        "superseded" unfalsifiable: you could not tell a consolidation from a
        mistake.
        """
        if not (rationale or '').strip():
            raise ValueError('A supersede requires a rationale')
        self.link(kind, new_id, kind, old_id, relation='supersedes', note=rationale)
        self.store.emit('memory.superseded', {
            'kind': kind, 'old_id': old_id, 'new_id': new_id,
            'rationale': rationale}, origin='memory_evidence')
        return {'old_id': old_id, 'new_id': new_id, 'rationale': rationale}

    # ---- contradiction detection ----------------------------------------

    def detect_contradiction(self, kind, ident, text):
        """Flag a NEW memory as disputed when it contradicts an existing one.

        MEM-AUD-05: an unresolved contradiction stays DISPUTED — both records
        remain visible, linked by a 'contradicts' relation. Nothing is
        auto-resolved and nothing is deleted.
        """
        table = _table(kind)
        columns = _columns(self.store, table)
        if 'dispute_state' not in columns:
            return None
        with self.store.lock:
            rows = self.store.connection.execute(
                f"""SELECT id, {'content' if kind == 'semantic' else ('summary' if kind == 'episodic' else 'context')}
                    FROM {table}
                    WHERE status='active' AND dispute_state='none' AND id != ?
                    ORDER BY created_at DESC LIMIT 50""", (ident,)).fetchall()
        for row in rows:
            if contradicts(text or '', row[1] or ''):
                self.mark_disputed(kind, ident,
                                   f'contradicts memory {row["id"][:8]}',
                                   contradicting_id=row['id'])
                self.mark_disputed(kind, row['id'],
                                   f'contradicted by memory {ident[:8]}',
                                   contradicting_id=ident)
                return {'contradicting_id': row['id']}
        return None


def contradicts(text_a, text_b):
    """Conservative contradiction signal between two memory texts.

    Negation vs assertion over the same subject: one side says "not/never/
    don't" while the other asserts the same phrase. It is a SIGNAL for a
    dispute, never an automatic resolution (MEM-AUD-05).
    """
    import re as _re
    neg = _re.compile(r"\b(not|never|don\'t|doesn't|didn't|won\'t|no longer|stopped)\b", _re.I)
    words = lambda t: {w for w in _re.findall(r"[a-z0-9]{4,}", (t or '').lower())}
    overlap = words(text_a) & words(text_b)
    if len(overlap) < 3:
        return False
    return bool(neg.search(text_a or '')) != bool(neg.search(text_b or ''))

def add_memory_evidence_routes(app, runtime):
    """Evidence classification, disputes, relations and source anchors."""
    evidence: MemoryEvidence = runtime.memory_evidence

    @app.get('/api/memory/relations')
    def memory_relations(id: str | None = None, limit: int = 200):
        return {'relations': evidence.relations(ident=id, limit=limit)}

    @app.get('/api/memory/sources')
    def memory_sources(kind: str, id: str):
        try:
            return {'sources': evidence.sources(kind, id)}
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))

    @app.post('/api/memory/evidence')
    def memory_classify(payload: dict):
        try:
            return evidence.classify(
                str(payload.get('kind') or ''), str(payload.get('id') or ''),
                str(payload.get('evidence_class') or ''),
                excerpt=payload.get('excerpt'),
                source_kind=payload.get('source_kind'),
                source_id=payload.get('source_id'),
                note=payload.get('note'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))

    @app.post('/api/memory/dispute')
    def memory_dispute(payload: dict):
        action = str(payload.get('action') or 'mark')
        try:
            if action == 'resolve':
                return evidence.resolve_dispute(
                    str(payload.get('kind') or ''), str(payload.get('id') or ''),
                    reason=payload.get('reason'),
                    resolved_by=payload.get('resolved_by'))
            return evidence.mark_disputed(
                str(payload.get('kind') or ''), str(payload.get('id') or ''),
                reason=payload.get('reason'),
                contradicting_id=payload.get('contradicting_id'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))

    @app.post('/api/memory/verification')
    def memory_verification(payload: dict):
        try:
            return evidence.set_verification(
                str(payload.get('kind') or ''), str(payload.get('id') or ''),
                str(payload.get('status') or ''), note=payload.get('note'),
                actor=payload.get('actor'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))

    @app.post('/api/memory/relation')
    def memory_link(payload: dict):
        try:
            return evidence.link(
                str(payload.get('from_kind') or 'semantic'), str(payload.get('from_id') or ''),
                str(payload.get('to_kind') or 'semantic'), str(payload.get('to_id') or ''),
                relation=str(payload.get('relation') or 'related'),
                note=payload.get('note'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))
