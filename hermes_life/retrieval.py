"""Enhanced contextual retrieval pipeline (memory-and-identity.md §5.3 (retrieval)).

Multi-stage pipeline combining semantic, episodic, and relational memory
layers into a single coordinated, scored, deduplicated, and budgeted
context block for prompt injection.

Stages:
  1. Entity extraction & query enrichment
  2. Multi-layer candidate generation
  3. Unified scoring (token overlap, entity match, recency, reinforcement)
  4. Diversity pruning (cross-layer dedup)
  5. Context budget management (proportional allocation)
  6. Unified formatting
"""
import json
import re
from datetime import datetime, timezone, timedelta

from .conversation_recall import tokens
from . import context_budget as context_budget
from .retrieval_audit import provenance_label

# ------------------------------------------------------------------- constants

# Regex for entity extraction
_CAPITALIZED_PHRASE = re.compile(r'[A-Z][a-zA-Z0-9]+(?:[\s-][A-Z][a-zA-Z0-9]+)*')
_SECTION_REF = re.compile(r'§[0-9A-Z.]+')
_SNAKE_CASE = re.compile(r'[a-z]+_[a-z][a-z_0-9]*')
_KEBAB_CASE = re.compile(r'[a-z]+-[a-z][a-z-]*')

# Default context budget in characters (roughly 500 tokens)
DEFAULT_BUDGET = 2000

# Budget proportions per layer
BUDGET_PROPORTIONS = {
    'semantic': 0.25,
    'episodic': 0.35,
    'relational': 0.35,
    'vault': 0.05,
}

# Minimum entries per layer (allows dropping below budget share)
MIN_PER_LAYER = 1

# Minimum remaining entries after pruning
MIN_TOTAL = 3

# MEM-AUD-08: evidence-quality weights. The spec asks ranking to weigh
# evidence quality, not only recency or similarity: a user-stated fact and a
# verified execution outrank a model inference about the same subject.
EVIDENCE_WEIGHTS = {
    'user_stated': 2.5,
    'verified_execution': 2.5,
    'external': 1.5,
    'observed': 1.0,
    'inference': 0.2,
    'unknown': 0.0,
}

# Similarity threshold for clustering (Jaccard on trigger keywords)
CLUSTER_THRESHOLD = 0.4

# Recency buckets in days
RECENCY = [
    (1, 3.0),    # today → +3
    (7, 2.0),    # this week → +2
    (30, 1.0),   # this month → +1
    (365, 0.5),  # this year → +0.5
]

# Stop words for entity extraction
_ENTITY_STOP = frozenset({
    'The', 'A', 'An', 'This', 'That', 'These', 'Those', 'It', 'Its',
    'And', 'Or', 'But', 'For', 'With', 'From', 'Into', 'About',
    'Would', 'Could', 'Should', 'Will', 'Can', 'May', 'Might',
    'Has', 'Have', 'Had', 'Was', 'Were', 'Been', 'Being',
    'There', 'Their', 'They', 'Them', 'All', 'Each', 'Every',
    'Some', 'Any', 'None', 'One', 'Two', 'First', 'Last', 'Next',
    'New', 'Old', 'More', 'Less', 'Very', 'Just', 'Also', 'Then',
    'Than', 'Because', 'While', 'When', 'Where', 'What', 'Which',
    'How', 'Why', 'Not', 'No', 'Yes', 'Please', 'Her', 'His',
    'My', 'Your', 'Our', 'Its',
})


# ------------------------------------------------------------------- helpers

def _now_utc():
    return datetime.now(timezone.utc)


def _parse_timestamp(ts):
    """Parse an ISO timestamp string, returning None on failure."""
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace('Z', '+00:00'))
    except (ValueError, TypeError, AttributeError):
        return None


def _days_ago(dt):
    """Days between now and dt (absolute, fractional)."""
    if dt is None:
        return 999
    return abs((_now_utc() - dt).total_seconds()) / 86400


def _recency_bonus(days):
    """Score boost based on age in days."""
    for threshold, bonus in RECENCY:
        if days <= threshold:
            return bonus
    return 0.0


def _keywords(text):
    """Extract lowercase keyword tokens for clustering."""
    return {w.lower() for w in re.findall(r'[a-z][a-z0-9_/.-]{2,}', text.lower())}


# ======================================================================= Entity Extraction

class EntityExtractor:
    """Extract named entities from a prompt for enriched matching."""

    def __init__(self):
        # Known project/feature terms (lowercase canonical → display forms)
        self._known: dict[str, set[str]] = {}
        self._register_defaults()

    def _register_defaults(self):
        known = [
            'hermes life', 'hermes-life', 'hl',
            'episodic memory', 'relational memory',
            'semantic memory', 'procedural memory',
            'memory consolidation', 'autonomous formation',
            'contextual retrieval', 'retrieval pipeline',
            'knowledge library', 'knowledge workspace',
            'project workspace', 'project knowledge',
            'vault memory', 'obsidian vault',
            'personality adapter', 'personality',
            'conversation recall', 'conversation memory',
            'technical memory', 'learned profile',
            'decision engine', 'discovery', 'autonomy',
            'goal formulation', 'investigation', 'implementation',
            'verification', 'formulation',
            'troubleshooting', 'debugging',
            'memory context', 'relevant context',
        ]
        for term in known:
            canonical = term.lower().replace('-', ' ').strip()
            self._known.setdefault(canonical, set()).add(term)

    def extract(self, prompt):
        """Return (entities, expansions) where:
          entities: list of (canonical_entity, display_form, match_type)
          expansions: set of additional search terms derived from entities
        """
        entities = []
        expansions = set()

        # 1. Known multi-word terms via substring match
        lower = prompt.lower()
        for canonical, forms in self._known.items():
            if canonical in lower:
                display = sorted(forms, key=len, reverse=True)[0]
                entities.append((canonical, display, 'known'))
                # Add all forms as expansions
                expansions.update(forms)
                # Add hyphenated/no-hyphen variants
                if ' ' in canonical:
                    expansions.add(canonical.replace(' ', '-'))
                    expansions.add(canonical.replace(' ', ''))

        # 2. Capitalized phrases (project names, feature names)
        for match in _CAPITALIZED_PHRASE.finditer(prompt):
            phrase = match.group().strip()
            if len(phrase) >= 4 and phrase not in _ENTITY_STOP:
                canonical = phrase.lower()
                if canonical not in {e[0] for e in entities}:
                    entities.append((canonical, phrase, 'capitalized'))
                    expansions.add(phrase.lower())

        # 3. Section references (§6A.2, §6A.7, etc.)
        for match in _SECTION_REF.finditer(prompt):
            ref = match.group()
            entities.append((ref.lower(), ref, 'section_ref'))

        # 4. Snake_case and kebab identifiers
        for match in _SNAKE_CASE.finditer(prompt):
            ident = match.group()
            if len(ident) >= 5:
                entities.append((ident.lower(), ident, 'identifier'))
                expansions.add(ident.lower().replace('_', ' '))
                expansions.add(ident.lower().replace('_', '-'))
        for match in _KEBAB_CASE.finditer(prompt):
            ident = match.group()
            if len(ident) >= 5:
                entities.append((ident.lower(), ident, 'identifier'))
                expansions.add(ident.lower().replace('-', ' '))
                expansions.add(ident.lower().replace('-', '_'))

        return entities, expansions


# ======================================================================= Memory Entry

class MemoryEntry:
    """A scored candidate from any memory layer."""

    def __init__(self, source, entry_id, title, text, score,
                 kind=None, timestamp=None, triggers=None,
                 evidence_class=None, source_anchor=None, revision=None,
                 dispute_state=None, verification_status=None, origin=None):
        self.source = source           # 'semantic', 'episodic', 'relational'
        self.entry_id = entry_id
        self.title = title
        self.text = text               # full text/summary for context
        self.base_score = score        # score from the source's own scoring
        self.kind = kind               # memory kind/category
        self.timestamp = timestamp     # ISO datetime string
        self.triggers = triggers or []  # retrieval trigger keywords
        # MEM-AUD-07: provenance travels with the entry into the context
        # package — evidence class, source anchor and revision.
        self.evidence_class = evidence_class
        self.source_anchor = source_anchor
        self.revision = revision
        self.dispute_state = dispute_state
        # MEM-AUD-13: whether the record has been verified — not a numeric
        # confidence score.
        self.verification_status = verification_status
        # MEM-AT-09: who the claim came from ('user_stated',
        # 'assistant_generated', 'observed', 'unknown').
        self.origin = origin

        # Filled by scoring stage
        self.fts_rank = 0.0        # MEM-AUD-08: bm25 relevance from FTS5
        self.evidence_boost = 0.0  # MEM-AUD-08: evidence-quality weight
        self.entity_boost = 0.0
        self.recency_boost = 0.0
        self.reinforcement_boost = 0.0
        self.final_score = 0.0

        # Filled by diversity stage
        self.cluster_id = None

    #: ScoredEntry tuple for backward compat — (score, dict)
    def as_tuple(self):
        return (self.final_score, self.as_dict())

    def as_dict(self):
        return {
            'id': self.entry_id,
            'source': self.source,
            'title': self.title,
            'text': self.text,
            'score': round(self.final_score, 1),
            'kind': self.kind,
            'timestamp': self.timestamp,
            'evidence_class': self.evidence_class,
            'source_anchor': self.source_anchor,
            'revision': self.revision,
            'dispute_state': self.dispute_state,
            'verification_status': self.verification_status,
            # MEM-AT-09: who the claim came from.
            'origin': self.origin,
            'fts_rank': round(self.fts_rank, 4),
        }


# ======================================================================= RetrievalPipeline

#: Phrases that mean "you should remember this" — used by MEM-AT-07 to
#: decide whether the absence of history is worth stating out loud.
_HISTORY_CUES = (
    'remember', 'recall', 'we discussed', 'we talked', 'earlier', 'last time',
    'previously', 'you said', 'i told you', 'what did i', 'what did we',
    'did i mention', 'did we', 'before', 'back then', 'our conversation',
    'you know about', 'the thing with', 'again', 'same as', 'as we',
)


def asks_about_history(prompt):
    """True when the prompt refers to something that should be remembered."""
    text = (prompt or '').lower()
    if not text:
        return False
    return any(cue in text for cue in _HISTORY_CUES)


class RetrievalPipeline:
    """Multi-stage contextual retrieval pipeline.

    Coordinates retrieval across all memory layers and produces a single
    unified, scored, deduplicated context block.
    """

    def __init__(self, store, recall=None, episodic_memory=None,
                 relational_memory=None, vault_memory=None):
        self.store = store
        self.recall = recall
        self.episodic_memory = episodic_memory
        self.relational_memory = relational_memory
        self.vault_memory = vault_memory
        self.extractor = EntityExtractor()
        # MEM-AUD-08: the entity vocabulary is mined from the stored memories
        # themselves (plus the product-term floor), and FTS5 provides bm25
        # relevance on top of the keyword overlap.
        self.mined_entities = []
        self._mined_fingerprint = None

    # ------------------------------------------------------------------- public

    def retrieve(self, prompt, config=None, project_scope=None):
        """Run the full retrieval pipeline.

        project_scope (str, optional): the caller's project scope (MEM-AUD-04).
        A project-scoped memory is only retrieved inside that project;
        user-global memories are retrieved everywhere.

        config (dict, optional):
          - context_budget (int): max chars for the formatted block (default 2000)
          - diversity (bool): enable cross-layer dedup (default True)
          - temporal_decay (bool): enable recency bonus (default True)
          - entity_extraction (bool): enable entity matching (default True)
          - min_total (int): minimum entries to return (default 3)
          - max_per_layer (int): max candidates per layer before pruning (default 8)

        Returns ContextResult.
        """
        cfg = self._resolve_config(config)
        cfg['project_scope'] = project_scope

        # Stage 1: Entity extraction
        entities, expansions = self._extract(prompt, cfg)

        # Stage 2: Generate candidates from all layers
        candidates = self._generate(prompt, expansions, cfg)
        # MEM-AUD-08: FTS5 bm25 relevance over the memory corpus. Entries the
        # keyword overlap missed (different phrasing, inflected words,
        # multi-word names) can now be found and ranked by SQLite's own
        # relevance model.
        fts_hits = self._fts_candidates(prompt, cfg)
        if fts_hits:
            by_id = {c.entry_id: c for c in candidates if c.entry_id}
            for hit in fts_hits:
                existing = by_id.get(hit['id'])
                if existing is not None:
                    # The keyword path already found it — the bm25 relevance
                    # still applies on top.
                    existing.fts_rank = max(existing.fts_rank, hit['score'])
                    continue
                candidate = self._candidate_by_id(hit['source'], hit['id'])
                if candidate is None:
                    continue
                candidate.fts_rank = hit['score']
                candidates.append(candidate)
                by_id[candidate.entry_id] = candidate

        if not candidates:
            # MEM-AT-07: "If no adequate history exists, say so instead of
            # inventing it." The pipeline says so explicitly in the context
            # package when the prompt is about the past, so the model has a
            # truthful statement to make instead of a blank it may fill.
            history_requested = asks_about_history(prompt)
            block = ''
            if history_requested:
                block = ('[Memory context — no adequate history was found for this '
                         'request. Do not invent a prior exchange, decision or '
                         'preference; say that it is not recorded.]\n\n')
            return ContextResult(context_block=block, entries=[], metadata={
                'total_candidates': 0,
                'final_count': 0,
                'entities_found': len(entities),
                'layers_contributed': [],
                'history_requested': history_requested,
                'history_found': False,
            })

        # Stage 3: Unified scoring
        candidates = self._score(candidates, entities, cfg)

        # Stage 4: Diversity pruning
        if cfg.get('diversity', True):
            candidates = self._prune(candidates, cfg)

        # Stage 5: Context budget
        candidates = self._budget(candidates, cfg)

        # Stage 6: Format
        context_block = self._format(candidates)

        # Build metadata
        layers = list({c.source for c in candidates})
        metadata = {
            'total_candidates': len(candidates),
            'final_count': len(candidates),
            'entities_found': len(entities),
            'layers_contributed': layers,
            'context_chars': len(context_block),
            'by_layer': {},
            # MEM-AT-07: the retrieval state is explicit, so a caller can
            # tell "no history because there is none" from "no history
            # because the query did not ask for any".
            'history_requested': asks_about_history(prompt),
            'history_found': True,
        }
        for layer in ('semantic', 'episodic', 'relational'):
            count = sum(1 for c in candidates if c.source == layer)
            if count:
                metadata['by_layer'][layer] = count

        return ContextResult(
            context_block=context_block,
            entries=[c.as_dict() for c in candidates],
            entry_ids=[c.entry_id for c in candidates if c.entry_id],
            metadata=metadata,
        )

    # ------------------------------------------------------------------- stages

    def _resolve_config(self, config):
        cfg = dict(config or {})
        cfg.setdefault('context_budget', DEFAULT_BUDGET)
        cfg.setdefault('diversity', True)
        cfg.setdefault('temporal_decay', True)
        cfg.setdefault('entity_extraction', True)
        cfg.setdefault('min_total', MIN_TOTAL)
        cfg.setdefault('max_per_layer', 8)
        return cfg

    def _extract(self, prompt, cfg):
        """Stage 1: Entity extraction & query enrichment."""
        if not cfg.get('entity_extraction'):
            return [], set()
        entities, expansions = self.extractor.extract(prompt)
        # MEM-AUD-08: entities mined from real memory records. A phrase that
        # occurs across several memories is a name in this system's world;
        # the hardcoded product terms were the only vocabulary before.
        if cfg.get('mined_entities', True):
            try:
                mined = self._mine_entities()
            except Exception:
                mined = []
            if mined:
                known = {e[0] for e in entities}
                lower = prompt.lower()
                for phrase in mined:
                    if phrase in known:
                        continue
                    if phrase in lower:
                        entities.append((phrase, phrase, 'mined'))
                        expansions.add(phrase)
        return entities, expansions

    def _mine_entities(self):
        """Mined entity phrases, refreshed when the memory corpus changes."""
        from . import memory_fts
        fingerprint = None
        try:
            with self.store.lock:
                row = self.store.connection.execute(
                    "SELECT COUNT(*) AS n FROM hl_memories").fetchone()
                fingerprint = str(row['n'])
        except Exception:
            pass
        if fingerprint is not None and fingerprint == self._mined_fingerprint:
            return self.mined_entities
        mined = memory_fts.mine_entities(self.store)
        self.mined_entities = mined
        self._mined_fingerprint = fingerprint
        return mined

    def _generate(self, prompt, expansions, cfg):
        """Stage 2: Generate candidates from all layers."""
        candidates = []
        max_per = cfg.get('max_per_layer', 8)

        # Semantic memory (Recall.hl_memories)
        if self.recall is not None:
            try:
                sem_entries = self.recall.relevant_context(
                    prompt, limit=max_per, project_scope=cfg.get('project_scope'))
                for entry in sem_entries:
                    mem_id = entry.get('memory_id') or ''
                    text = entry.get('text', '')
                    candidates.append(MemoryEntry(
                        source='semantic',
                        entry_id=mem_id,
                        title=text[:80],
                        text=text[:800],
                        score=1.0 + len(_keywords(prompt) & _keywords(text)),
                        kind=entry.get('memory_kind', 'memory'),
                        timestamp=entry.get('timestamp'),
                        evidence_class=entry.get('evidence_class'),
                        source_anchor=entry.get('source_anchor'),
                        revision=entry.get('revision'),
                        dispute_state=entry.get('dispute_state'),
                        verification_status=entry.get('verification_status'),
                    ))
            except Exception:
                pass  # Layer failure doesn't crash pipeline

        # Episodic memory
        if self.episodic_memory is not None:
            try:
                ep_entries = self.episodic_memory.relevant_context(
                    prompt, limit=max_per, project_scope=cfg.get('project_scope'))
                for score, entry in ep_entries:
                    candidates.append(MemoryEntry(
                        source='episodic',
                        entry_id=entry.get('id', ''),
                        title=entry.get('title', ''),
                        text=entry.get('summary', '')[:800],
                        score=float(score),
                        kind=entry.get('kind', ''),
                        timestamp=entry.get('significant_at') or entry.get('created_at'),
                        triggers=json.loads(entry.get('retrieval_triggers', '[]')) if isinstance(entry.get('retrieval_triggers'), str) else (entry.get('retrieval_triggers') or []),
                        evidence_class=entry.get('evidence_class'),
                        source_anchor=(f"turn:{entry['source_turn_id']}"
                                       if entry.get('source_turn_id') else
                                       (f"conversation:{entry['conversation_id']}"
                                        if entry.get('conversation_id') else None)),
                        revision=entry.get('updated_at'),
                        dispute_state=entry.get('dispute_state'),
                        verification_status=entry.get('verification_status'),
                    ))
            except Exception:
                pass

        # Relational memory
        if self.relational_memory is not None:
            try:
                rel_entries = self.relational_memory.relevant_context(
                    prompt, limit=max_per, project_scope=cfg.get('project_scope'))
                for score, entry in rel_entries:
                    candidates.append(MemoryEntry(
                        source='relational',
                        entry_id=entry.get('id', ''),
                        title=entry.get('title', ''),
                        text=entry.get('context', '')[:800],
                        score=float(score),
                        kind=entry.get('category', ''),
                        timestamp=entry.get('last_reinforced_at') or entry.get('created_at'),
                        triggers=json.loads(entry.get('retrieval_triggers', '[]')) if isinstance(entry.get('retrieval_triggers'), str) else (entry.get('retrieval_triggers') or []),
                        evidence_class=entry.get('evidence_class'),
                        source_anchor=None,
                        revision=entry.get('updated_at'),
                        dispute_state=entry.get('dispute_state'),
                        verification_status=entry.get('verification_status'),
                    ))
            except Exception:
                pass

        return candidates

    def _fts_candidates(self, prompt, cfg):
        """FTS5 hits for the prompt, with the matched records rebuilt as
        entries so the rest of the pipeline scores them normally."""
        if not cfg.get('fts', True):
            return []
        try:
            from . import memory_fts
            hits = memory_fts.search(self.store, prompt,
                                     limit=cfg.get('max_per_layer', 8) * 3,
                                     project_scope=cfg.get('project_scope'))
        except Exception:
            return []
        return hits

    def _candidate_by_id(self, source, ident):
        """Rebuild a pipeline entry from a stored memory row (FTS path)."""
        try:
            with self.store.lock:
                if source == 'semantic':
                    row = self.store.connection.execute(
                        'SELECT id,content,kind,evidence_class,dispute_state,updated_at'
                        ' FROM hl_memories WHERE id=?', (ident,)).fetchone()
                    if row is None:
                        return None
                    text = row['content'] or ''
                    return MemoryEntry(source='semantic', entry_id=row['id'],
                                       title=text[:80], text=text[:800], score=0.0,
                                       kind=row['kind'] or 'memory',
                                       timestamp=row['updated_at'],
                                       evidence_class=row['evidence_class'],
                                       revision=row['updated_at'],
                                       dispute_state=row['dispute_state'])
                if source == 'episodic':
                    row = self.store.connection.execute(
                        'SELECT id,title,summary,kind,evidence_class,dispute_state,updated_at'
                        ' FROM hl_episodic_memories WHERE id=?', (ident,)).fetchone()
                    if row is None:
                        return None
                    return MemoryEntry(source='episodic', entry_id=row['id'],
                                       title=row['title'] or '', text=(row['summary'] or '')[:800],
                                       score=0.0, kind=row['kind'] or '',
                                       timestamp=row['updated_at'],
                                       evidence_class=row['evidence_class'],
                                       revision=row['updated_at'],
                                       dispute_state=row['dispute_state'])
                if source == 'relational':
                    row = self.store.connection.execute(
                        'SELECT id,title,context,category,evidence_class,dispute_state,updated_at'
                        ' FROM hl_relational_memories WHERE id=?', (ident,)).fetchone()
                    if row is None:
                        return None
                    return MemoryEntry(source='relational', entry_id=row['id'],
                                       title=row['title'] or '', text=(row['context'] or '')[:800],
                                       score=0.0, kind=row['category'] or '',
                                       timestamp=row['updated_at'],
                                       evidence_class=row['evidence_class'],
                                       revision=row['updated_at'],
                                       dispute_state=row['dispute_state'],
                                       origin=row['origin'])
        except Exception:
            return None
        return None

    def _score(self, candidates, entities, cfg):
        """Stage 3: Unified scoring with entity match, recency, reinforcement."""
        entity_terms = {e[0] for e in entities}
        entity_display = {e[0]: e[1] for e in entities}

        for c in candidates:
            # Entity boost
            if entity_terms and cfg.get('entity_extraction'):
                keywords = _keywords(c.text + ' ' + (c.title or ''))
                overlap = keywords & entity_terms
                # Also check entity display forms against title
                title_lower = (c.title or '').lower()
                for canonical, display in entity_display.items():
                    if display.lower() in title_lower:
                        overlap.add(canonical)
                    # Check known expansions (memory system → memory, system)
                    parts = canonical.split()
                    for part in parts:
                        if part in title_lower:
                            overlap.add(canonical)
                c.entity_boost = min(len(overlap) * 2.0, 8.0)

            # Recency bonus
            if cfg.get('temporal_decay') and c.timestamp:
                dt = _parse_timestamp(c.timestamp)
                if dt:
                    days = _days_ago(dt)
                    c.recency_boost = _recency_bonus(days)

            # Relational reinforcement — extracted from triggers count
            if c.source == 'relational' and c.triggers:
                # Approximate reinforcement from trigger count (more triggers = more reinforced)
                c.reinforcement_boost = min(len(c.triggers) * 0.3, 3.0)

            # MEM-AUD-08: evidence quality participates in the ranking.
            c.evidence_boost = EVIDENCE_WEIGHTS.get(c.evidence_class or 'unknown', 0.0)
            # A disputed memory is never presented as an established fact, so
            # it must not outrank the undisputed alternative.
            if c.dispute_state == 'disputed':
                c.evidence_boost -= 1.5

            # Final score
            c.final_score = (c.base_score * 10.0
                             + c.fts_rank * 4.0
                             + c.entity_boost
                             + c.evidence_boost
                             + c.recency_boost
                             + c.reinforcement_boost)

        # Sort by final score descending
        candidates.sort(key=lambda c: -c.final_score)
        return candidates

    def _prune(self, candidates, cfg):
        """Stage 4: Diversity pruning — cluster similar entries, keep best per cluster."""
        if len(candidates) <= cfg.get('min_total', 3):
            return candidates

        # Build trigger keyword sets for clustering
        clustered: list[tuple[set[str], list[MemoryEntry]]] = []
        for c in candidates:
            kw: set[str] = _keywords(c.text + ' ' + (c.title or '')) | set(c.triggers)
            if not kw:
                kw = {c.source, c.kind or ''}
            # Try to assign to an existing cluster
            assigned = False
            for cluster_kw, cluster_members in clustered:
                overlap = kw & cluster_kw
                union = kw | cluster_kw
                similarity = len(overlap) / len(union) if union else 0
                if similarity >= CLUSTER_THRESHOLD:
                    cluster_members.append(c)
                    c.cluster_id = id(cluster_members)
                    assigned = True
                    break
            if not assigned:
                c.cluster_id = id(kw)
                clustered.append((kw, [c]))

        # Keep highest-scored entry per cluster
        kept = []
        for _, members in clustered:
            members.sort(key=lambda x: -x.final_score)
            kept.append(members[0])

        # Ensure cross-layer coverage: at least 1 from each layer if any exist
        by_layer: dict[str, list[MemoryEntry]] = {}
        for c in candidates:
            by_layer.setdefault(c.source, []).append(c)

        added_from = set()
        for layer, layer_candidates in by_layer.items():
            if not any(k.source == layer for k in kept):
                # Add the highest-scored from this layer not already kept
                for lc in layer_candidates:
                    if lc not in kept:
                        kept.append(lc)
                        added_from.add(layer)
                        break

        kept.sort(key=lambda c: -c.final_score)
        return kept

    def _budget(self, candidates, cfg):
        """Stage 5: Apply context budget — trim lowest-scored per layer."""
        if not candidates:
            return candidates

        budget = cfg.get('context_budget', DEFAULT_BUDGET)
        min_total = cfg.get('min_total', MIN_TOTAL)

        # MEM-AUD-11: the pipeline budget is also expressed in TOKENS, so the
        # context block cannot outgrow the model's room even when the
        # character estimate and the token estimate disagree.
        token_budget = cfg.get('token_budget')
        per_entry_char = 200  # average formatted size
        max_entries = max(min_total, budget // per_entry_char)
        if token_budget:
            per_entry_tokens = context_budget.estimate_tokens('x' * per_entry_char)
            max_entries = min(max_entries,
                              max(min_total, token_budget // max(1, per_entry_tokens)))

        if len(candidates) <= max_entries:
            return candidates

        # Proportional allocation
        by_layer: dict[str, list[MemoryEntry]] = {}
        for c in candidates:
            by_layer.setdefault(c.source, []).append(c)

        allocation: dict[str, int] = {}
        total_proportion = sum(BUDGET_PROPORTIONS.get(l, 0.1) for l in by_layer)
        for layer in by_layer:
            proportion = BUDGET_PROPORTIONS.get(layer, 0.1) / total_proportion
            allocation[layer] = max(MIN_PER_LAYER, int(max_entries * proportion))

        # Distribute any remaining slots
        allocated = sum(allocation.values())
        remaining = max_entries - allocated
        if remaining > 0:
            # Give remaining slots to layers with more candidates
            sorted_layers = sorted(by_layer.keys(),
                                   key=lambda l: len(by_layer[l]),
                                   reverse=True)
            for layer in sorted_layers:
                if remaining <= 0:
                    break
                if len(by_layer[layer]) > allocation[layer]:
                    allocation[layer] += 1
                    remaining -= 1

        result = []
        for layer, layer_candidates in by_layer.items():
            limit = allocation.get(layer, 2)
            result.extend(layer_candidates[:limit])

        result.sort(key=lambda c: -c.final_score)
        return result

    def _format(self, candidates):
        """Stage 6: Unified formatting into a single context block."""
        if not candidates:
            return ''

        lines = ['[Contextual memory — retrieved from past interactions]']
        for c in candidates:
            label = {
                'semantic': 'Semantic',
                'episodic': 'Episodic',
                'relational': 'Relational',
                'vault': 'Vault',
            }.get(c.source, c.source)

            # MEM-AUD-07: every injected item carries its evidence class,
            # memory id, source anchor and timestamp — the model can weigh
            # the claim and point at where it came from.
            provenance = provenance_label(c.as_dict())
            parts = [f'- [{label}] {c.title}']
            if c.kind:
                parts[0] += f' ({c.kind})'
            parts[0] += f' {provenance}'
            # Add the body text (trimmed)
            body = c.text[:500]
            if body and body != c.title:
                parts.append(f'  {body}')
            # Recency indicator
            if c.recency_boost >= 2.0:
                parts.append('  (recent)')
            elif c.recency_boost >= 1.0:
                parts.append('  (this month)')
            lines.extend(parts)

        lines.append('[/Contextual memory]')
        return '\n'.join(lines) + '\n\n'


# ======================================================================= ContextResult

class ContextResult:
    """Result of a retrieval pipeline run."""

    def __init__(self, context_block='', entries=None, entry_ids=None, metadata=None):
        self.context_block = context_block
        self.entries = entries or []
        self.entry_ids = entry_ids or []
        self.metadata = metadata or {}

    def __bool__(self):
        return bool(self.context_block)


# ======================================================================= API routes

def add_retrieval_routes(app, runtime):
    """Register /api/retrieval/* endpoints on the FastAPI app."""
    retrieval: RetrievalPipeline = runtime.retrieval

    @app.get('/api/retrieval/status')
    def retrieval_status():
        """Pipeline configuration and latest stats."""
        return {
            'pipeline_version': 1,
            'entity_extraction': True,
            'diversity_pruning': True,
            'temporal_decay': True,
            'default_budget': DEFAULT_BUDGET,
            'layers': {
                'semantic': retrieval.recall is not None,
                'episodic': retrieval.episodic_memory is not None,
                'relational': retrieval.relational_memory is not None,
            },
        }

    @app.post('/api/retrieval/search')
    def retrieval_search(payload: dict):
        """Run the pipeline for a given prompt and return results."""
        q = (payload.get('query') or payload.get('q', '')).strip()
        if not q:
            return {'context_block': '', 'entries': [], 'metadata': {}}
        config = payload.get('config', {})
        result = retrieval.retrieve(q, config)
        # MEM-AUD-07: a manual retrieval is a request too — it is audited.
        audit = getattr(runtime, 'retrieval_audit', None)
        if audit is not None:
            try:
                audit.record(request_id=payload.get('request_id'),
                            audience='api', prompt=q, entries=result.entries,
                            status='ok',
                            context_tokens=len(result.context_block) // 4)
            except Exception:
                pass
        return {
            'context_block': result.context_block,
            'entries': result.entries,
            'metadata': result.metadata,
        }

    @app.post('/api/retrieval/entities')
    def retrieval_entities(payload: dict):
        """Extract entities from a query without running full pipeline."""
        q = (payload.get('query') or payload.get('q', '')).strip()
        if not q:
            return {'entities': [], 'expansions': []}
        entities, expansions = retrieval.extractor.extract(q)
        return {
            'entities': [{'canonical': e[0], 'display': e[1], 'type': e[2]} for e in entities],
            'expansions': sorted(expansions),
        }