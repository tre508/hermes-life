"""Memory consolidation service (memory-and-identity.md §5.2 (consolidation)).

Periodically associates related memories, identifies recurring themes,
reduces redundancy, and marks outdated understanding. Follows the same
threading pattern as DecisionEngine and Autonomy.

Consolidation never deletes data — it supersedes, merges, or archives.
All actions are logged as events for user inspection.
"""
import json
import math
import re
import threading
from datetime import datetime, timezone, timedelta
from uuid import uuid4
from .store import now
from .memory_evidence import MemoryEvidence
from .vault_writer import VaultWriter

# Kinds that can be consolidated (superseded/merged).
CONSOLIDATABLE_EPISODIC_KINDS = frozenset({
    'significant_conversation', 'shared_discovery', 'milestone',
    'unfinished_discussion', 'lesson_learned', 'humorous_exchange',
    'important_decision',
})
CONSOLIDATABLE_RELATIONAL_CATEGORIES = frozenset({
    'shared_reference', 'conversational_dynamic', 'collaborative_pattern',
    'evolving_understanding', 'shared_humour', 'recurring_theme',
})

# Minimum age (days) before a memory is eligible for consolidation.
MIN_AGE_DAYS = 1

# Words that carry no theme signal. The old theme pass flagged any 4+ char
# word shared by three memories, which made "testing" / "worker" / "project"
# themes — generic vocabulary, not durable knowledge (MEM-AUD-10).
THEME_STOPWORDS = frozenset({
    'this', 'that', 'with', 'from', 'have', 'been', 'were', 'what', 'when',
    'where', 'which', 'about', 'into', 'their', 'them', 'then', 'they',
    'just', 'also', 'could', 'said', 'there', 'more', 'some', 'would',
    'other', 'than', 'very', 'after', 'well', 'even', 'still', 'such',
    'because', 'should', 'shall', 'does', 'doing', 'done', 'does', 'will',
    'were', 'been', 'being', 'both', 'each', 'every', 'while', 'under',
    'over', 'made', 'make', 'many', 'most', 'much', 'must', 'only', 'same',
    'some', 'such', 'than', 'then', 'these', 'those', 'through', 'until',
    'used', 'using', 'need', 'needs', 'want', 'know', 'like', 'knows',
    'task', 'tasks', 'please', 'hermes', 'work', 'works', 'worked',
    'working', 'thing', 'things', 'something', 'anything', 'everything',
    'nothing', 'really', 'quite', 'rather', 'maybe', 'perhaps', 'again',
})


class MemoryConsolidation:
    """Periodic memory consolidation — association, dedup, theme detection.

    Designed for API control (configure, trigger, status), following the same
    threaded-loop pattern as DecisionEngine.
    """

    def __init__(self, store, writer=None):
        self.store = store
        self.stop_event = threading.Event()
        self.worker = None
        # MEM-AUD-06: consolidation supersedes records, so it must also move
        # the vault projection — otherwise the vault keeps advertising a
        # superseded memory as active.
        self.writer = writer or VaultWriter(store)

    # ------------------------------------------------------------------- settings

    def settings(self):
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT * FROM consolidation_settings WHERE id=1'
            ).fetchone()
            base = dict(row) if row else {}
            # Defaults for a row that exists but may have partial values
            return {
                'enabled': bool(base.get('enabled', False)),
                'interval_seconds': int(base.get('interval_seconds', 21600)),
                'last_run': base.get('last_run'),
                'next_run': base.get('next_run'),
                'last_error': base.get('last_error'),
                'total_consolidated': int(base.get('total_consolidated', 0)),
                # MEM-AUD-09: the merge thresholds are settings, not constants.
                'episodic_similarity_threshold': float(
                    base.get('episodic_similarity_threshold', 0.80)),
                'relational_trigger_threshold': float(
                    base.get('relational_trigger_threshold', 0.70)),
                'min_age_days': int(base.get('min_age_days', MIN_AGE_DAYS)),
                'time_proximity_days': int(base.get('time_proximity_days', 30)),
                'require_corroboration': bool(
                    base.get('require_corroboration', 1)),
            }

    def configure(self, enabled, interval=None, **thresholds):
        if interval is not None and not 3600 <= interval <= 86400:
            raise ValueError('Consolidation interval must be 3600–86400 seconds')
        # MEM-AUD-09: the merge thresholds are configurable — an operator can
        # make consolidation stricter or looser without editing code.
        allowed = {
            'episodic_similarity_threshold': (0.5, 1.0),
            'relational_trigger_threshold': (0.3, 1.0),
            'min_age_days': (0, 365),
            'time_proximity_days': (1, 3650),
            'require_corroboration': (0, 1),
        }
        updates = {}
        for name, value in thresholds.items():
            if name not in allowed:
                raise ValueError(f'Unknown consolidation setting: {name}')
            if value is None:
                continue
            low, high = allowed[name]
            number = float(value)
            if not low <= number <= high:
                raise ValueError(
                    f'{name} must be between {low} and {high}')
            updates[name] = int(number) if name in (
                'min_age_days', 'time_proximity_days',
                'require_corroboration') else number
        with self.store.lock:
            if interval is None:
                self.store.connection.execute(
                    'UPDATE consolidation_settings SET enabled=? WHERE id=1',
                    (int(enabled),))
            else:
                self.store.connection.execute(
                    'UPDATE consolidation_settings SET enabled=?,interval_seconds=? WHERE id=1',
                    (int(enabled), interval))
            for name, value in updates.items():
                self.store.connection.execute(
                    f'UPDATE consolidation_settings SET {name}=? WHERE id=1',
                    (value,))
            self.store.connection.commit()
        self.store.emit('consolidation.configured',
                        {'enabled': enabled, 'interval': interval})
        return self.settings()

    # ------------------------------------------------------------------- tick

    def tick(self, force=False):
        """One consolidation pass.

        Returns a dict describing what happened so the API and loop can report it.
        """
        cfg = self.settings()
        if not cfg['enabled'] and not force:
            return {'action': 'paused'}

        # Cooldown check — skip if next_run hasn't elapsed (unless forced)
        if not force and cfg.get('next_run'):
            try:
                next_dt = datetime.fromisoformat(cfg['next_run'])
                if datetime.now(timezone.utc) < next_dt:
                    return {'action': 'rest',
                            'reason': 'next consolidation in '
                                      f'{(next_dt - datetime.now(timezone.utc)).seconds}s'}
            except (ValueError, TypeError):
                pass

        try:
            self.store.connection.execute('SELECT 1').fetchone()
        except Exception:
            return {'action': 'error', 'reason': 'database not connected'}

        try:
            # Run the three consolidation passes
            ep_result = self._consolidate_episodic()
            rel_result = self._consolidate_relational()
            theme_result = self._identify_recurring_themes()

            total = (ep_result.get('actioned', 0)
                     + rel_result.get('actioned', 0)
                     + theme_result.get('themes_found', 0))

            # Update settings
            cutoff = now()
            interval = cfg['interval_seconds']
            next_dt = datetime.now(timezone.utc) + timedelta(seconds=interval)

            with self.store.lock:
                self.store.connection.execute(
                    '''UPDATE consolidation_settings
                       SET last_run=?, next_run=?, last_error=NULL,
                           total_consolidated=total_consolidated+?
                       WHERE id=1''',
                    (cutoff, next_dt.isoformat(), total))
                self.store.connection.commit()

            result = {
                'action': 'consolidated',
                'episodic': ep_result,
                'relational': rel_result,
                'themes': theme_result,
                'total_actioned': total,
            }
            self.store.emit('consolidation.completed', result)
            return result

        except Exception as exc:
            err_msg = f'{type(exc).__name__}: {exc}'
            with self.store.lock:
                self.store.connection.execute(
                    'UPDATE consolidation_settings SET last_error=?,last_run=? WHERE id=1',
                    (err_msg[:500], now()))
                self.store.connection.commit()
            self.store.emit('consolidation.error', {'error': err_msg})
            return {'action': 'error', 'reason': err_msg}

    # ------------------------------------------------------------------- passes

    def _consolidate_episodic(self):
        """Pass 1: Find and merge duplicate/redundant episodic memories.

        Two memories are considered candidates for consolidation when they share
        the same kind AND have significant keyword overlap in their summaries.
        """
        actioned = 0  # number of memories superseded or merged
        details = []

        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, kind, summary, retrieval_triggers, context, significance,
                          created_at
                   FROM hl_episodic_memories
                   WHERE status='active'
                   ORDER BY kind, created_at ASC'''
            ).fetchall()

        if len(rows) < 2:
            return {'actioned': 0, 'details': []}

        # Group by kind for pairwise comparison within each group
        by_kind: dict[str, list[dict]] = {}
        for r in rows:
            k = str(r['kind'])
            by_kind.setdefault(k, []).append(dict(r))

        cfg = self.settings()
        threshold = cfg['episodic_similarity_threshold']
        min_age = cfg['min_age_days']
        proximity_days = cfg['time_proximity_days']
        require_corroboration = cfg['require_corroboration']
        corrections = self._correction_map()

        for kind, group in by_kind.items():
            if kind not in CONSOLIDATABLE_EPISODIC_KINDS:
                continue
            if len(group) < 2:
                continue

            # Compare each pair within the same kind
            to_supersede: set[str] = set()
            for i in range(len(group)):
                if group[i]['id'] in to_supersede:
                    continue
                for j in range(i + 1, len(group)):
                    if group[j]['id'] in to_supersede:
                        continue
                    # MEM-AUD-09: a memory that is too young, or explicitly
                    # corrected by the user, is never auto-merged. Similarity
                    # is a CANDIDATE match, not proof of equivalence.
                    if not self._eligible_for_merge(group[i], min_age):
                        continue
                    if not self._eligible_for_merge(group[j], min_age):
                        continue
                    score = self._keyword_overlap(
                        group[i]['summary'] + ' ' + str(group[i].get('context', '')),
                        group[j]['summary'] + ' ' + str(group[j].get('context', '')),
                    )
                    if score < threshold:
                        continue
                    if require_corroboration and not self._corroborated(
                            group[i], group[j], proximity_days):
                        details.append({
                            'action': 'candidate_only',
                            'kind': kind,
                            'kept': group[i]['id'],
                            'removed': group[j]['id'],
                            'similarity': round(score, 2),
                            'reason': 'similarity alone is not proof — no corroboration',
                        })
                        continue
                    # MEM-AUD-09: an explicit correction wins over the older
                    # record. A corrected-but-once-recorded memory must not be
                    # buried by an inference that merely shares vocabulary.
                    older, newer = self._pick_survivor(
                        group[i], group[j], corrections)
                    if older is None:
                        continue
                    survivor, superseded = older, newer
                    self._supersede_episodic(superseded['id'], survivor['id'],
                                             f'Consolidation: merged duplicate {kind} '
                                             f'(similarity {score:.0%}, corroborated)')
                    to_supersede.add(superseded['id'])
                    actioned += 1
                    details.append({
                        'action': 'superseded',
                        'kind': kind,
                        'kept': survivor['id'],
                        'removed': superseded['id'],
                        'similarity': round(score, 2),
                    })

        return {'actioned': actioned, 'details': details}

    def _consolidate_relational(self):
        """Pass 2: Merge duplicate relational memories (same category, overlapping triggers)."""
        actioned = 0
        details = []

        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, category, title, retrieval_triggers, context,
                          created_at, reinforced_count, last_reinforced_at
                   FROM hl_relational_memories
                   WHERE status='active'
                   ORDER BY category, reinforced_count DESC'''
            ).fetchall()

        if len(rows) < 2:
            return {'actioned': 0, 'details': []}

        by_cat: dict[str, list[dict]] = {}
        for r in rows:
            c = str(r['category'])
            by_cat.setdefault(c, []).append(dict(r))

        cfg = self.settings()
        threshold = cfg['relational_trigger_threshold']
        min_age = cfg['min_age_days']
        proximity_days = cfg['time_proximity_days']
        require_corroboration = cfg['require_corroboration']
        corrections = self._correction_map()

        for cat, group in by_cat.items():
            if cat not in CONSOLIDATABLE_RELATIONAL_CATEGORIES:
                continue
            if len(group) < 2:
                continue

            to_supersede: set[str] = set()
            for i in range(len(group)):
                if group[i]['id'] in to_supersede:
                    continue
                for j in range(i + 1, len(group)):
                    if group[j]['id'] in to_supersede:
                        continue
                    if not self._eligible_for_merge(group[i], min_age):
                        continue
                    if not self._eligible_for_merge(group[j], min_age):
                        continue
                    score = self._trigger_overlap(
                        json.loads(group[i].get('retrieval_triggers', '[]')),
                        json.loads(group[j].get('retrieval_triggers', '[]')),
                    )
                    if score < threshold:
                        continue
                    if require_corroboration and not self._corroborated(
                            group[i], group[j], proximity_days):
                        details.append({
                            'action': 'candidate_only',
                            'category': cat,
                            'kept': group[i]['id'],
                            'removed': group[j]['id'],
                            'similarity': round(score, 2),
                            'reason': 'trigger overlap alone is not proof — no corroboration',
                        })
                        continue
                    # MEM-AUD-09: correction-aware selection. A corrected
                    # memory survives; reinforcement count no longer decides
                    # on its own.
                    survivor, superseded = self._pick_survivor(
                        group[i], group[j], corrections)
                    if survivor is None:
                        continue
                    self._supersede_relational(superseded['id'], survivor['id'],
                                                f'Consolidation: merged {cat} '
                                                f'(trigger overlap {score:.0%}, corroborated)')
                    to_supersede.add(superseded['id'])
                    actioned += 1
                    details.append({
                        'action': 'superseded',
                        'category': cat,
                        'kept': survivor['id'],
                        'removed': superseded['id'],
                        'similarity': round(score, 2),
                    })

        return {'actioned': actioned, 'details': details}

    # ------------------------------------------------------- merge guards

    def _eligible_for_merge(self, row, min_age_days):
        """MIN_AGE_DAYS was declared and never used — a brand-new memory is
        not yet settled enough to be merged into an older one."""
        if not min_age_days:
            return True
        stamp = row.get('created_at')
        if not stamp:
            return True
        try:
            created = datetime.fromisoformat(str(stamp).replace('Z', '+00:00'))
        except (TypeError, ValueError):
            return True
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        age_days = (datetime.now(timezone.utc) - created).total_seconds() / 86400
        return age_days >= min_age_days

    def _corroborated(self, row_a, row_b, proximity_days):
        """Similarity is a CANDIDATE match, not proof of equivalence.

        Two memories are only treated as the same when they agree on
        WHEN they happened (time proximity) AND on WHAT they are about
        (shared explicit retrieval triggers). Two different events that share
        vocabulary — two "greeting method" discussions a year apart — stay
        separate.
        """
        try:
            a = datetime.fromisoformat(str(row_a.get('created_at')).replace('Z', '+00:00'))
            b = datetime.fromisoformat(str(row_b.get('created_at')).replace('Z', '+00:00'))
            if a.tzinfo is None:
                a = a.replace(tzinfo=timezone.utc)
            if b.tzinfo is None:
                b = b.replace(tzinfo=timezone.utc)
            near_in_time = abs((a - b).total_seconds()) <= proximity_days * 86400
        except (TypeError, ValueError):
            near_in_time = False
        triggers_a = set(json.loads(row_a.get('retrieval_triggers') or '[]'))
        triggers_b = set(json.loads(row_b.get('retrieval_triggers') or '[]'))
        return near_in_time and bool(triggers_a & triggers_b)

    def _correction_map(self):
        """memory id -> number of explicit corrections against it."""
        try:
            with self.store.lock:
                rows = self.store.connection.execute(
                    "SELECT memory_id, COUNT(*) AS n FROM hl_memory_corrections"
                    " GROUP BY memory_id").fetchall()
        except Exception:
            return {}
        return {row['memory_id']: int(row['n']) for row in rows}

    def _pick_survivor(self, row_a, row_b, corrections):
        """Choose which of two similar memories survives the merge.

        The explicit correction wins: if the user corrected one of them, that
        one is the current truth and the other is the outdated claim. With no
        correction, the older, more established record survives.
        """
        corrected_a = corrections.get(row_a['id'], 0)
        corrected_b = corrections.get(row_b['id'], 0)
        if corrected_a and not corrected_b:
            return row_a, row_b
        if corrected_b and not corrected_a:
            return row_b, row_a
        if corrected_a and corrected_b:
            # Both were corrected — leave both alone rather than guess.
            return None, None
        older = row_a if str(row_a.get('created_at') or '') <= str(row_b.get('created_at') or '') else row_b
        newer = row_b if older['id'] == row_a['id'] else row_a
        return older, newer

    def _identify_recurring_themes(self):
        """Pass 3: identify recurring themes — as DURABLE, linked records.

        The old pass flagged any 4+ character word shared by three memories.
        Words like "testing", "worker" or "project" hit that threshold
        constantly, so the output was noise; it was never persisted, never
        linked back to the memories behind it, and the event fired once per
        kind while the observation list kept accumulating across kinds (so
        the payload mixed kinds after the first iteration).

        Now a theme is a PHRASE (two or more meaningful words) that recurs
        across distinct memories, is persisted with the memories that
        produced it, is linked to those memories with a 'recurring_reference'
        relation, and produces exactly ONE event per pass.
        """
        min_memories = 3
        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, kind, title, summary, context, retrieval_triggers, created_at
                   FROM hl_episodic_memories
                   WHERE status='active'
                   ORDER BY created_at ASC''').fetchall()
            relational = self.store.connection.execute(
                '''SELECT id, category, title, context, retrieval_triggers, created_at
                   FROM hl_relational_memories
                   WHERE status='active'
                   ORDER BY created_at ASC''').fetchall()
        memories = [dict(r) for r in rows]
        for row in relational:
            record = dict(row)
            record['kind'] = f'relational:{record.get("category") or "other"}'
            memories.append(record)
        if len(memories) < min_memories:
            return {'themes_found': 0, 'observations': [], 'persisted': []}

        phrase_docs: dict[str, set[str]] = {}
        phrase_kinds: dict[str, set[str]] = {}
        for memory in memories:
            text = ' '.join([
                str(memory.get('title') or ''),
                str(memory.get('summary') or memory.get('context') or ''),
            ]).lower()
            for phrase in self._candidate_phrases(text):
                phrase_docs.setdefault(phrase, set()).add(memory['id'])
                phrase_kinds.setdefault(phrase, set()).add(str(memory.get('kind') or ''))

        observations = []
        total = len(memories)
        for phrase, docs in phrase_docs.items():
            if len(docs) < min_memories:
                continue
            # IDF-style weighting: a phrase in EVERY memory is the topic of
            # the corpus, not a recurring theme, so it scores lower than a
            # phrase that recurs across a meaningful SUBSET of memories.
            score = len(docs) * math.log(1 + total / len(docs))
            observations.append({
                'theme': phrase,
                'kinds': sorted(phrase_kinds.get(phrase, set())),
                'memory_ids': sorted(docs)[:20],
                'count': len(docs),
                'score': round(score, 3),
            })
        observations.sort(key=lambda o: (-o['score'], -o['count'], o['theme']))

        persisted = []
        for observation in observations[:20]:
            record = self._persist_theme(observation, memories)
            persisted.append(record)

        # ONE event per pass — the payload now matches the observations.
        if observations:
            self.store.emit('consolidation.themes_found', {
                'themes': observations[:5],
                'theme_count': len(observations),
            })

        return {'themes_found': len(observations), 'observations': observations[:20],
                'persisted': persisted}

    # -------------------------------------------------------- theme helpers

    def _candidate_phrases(self, text):
        """Meaningful two-or-three word phrases in a piece of text.

        Single words are excluded on purpose: they are the noise source the
        audit found ("testing", "worker", "project"). Punctuation and
        stopwords break the phrase, so "the candidate workspace rebuild" and
        "candidate workspace rebuild" are different candidates.
        """
        words = [w for w in re.findall(r"[a-z0-9][a-z0-9_\-']*", text.lower())]
        cleaned = [w for w in words if w not in THEME_STOPWORDS and len(w) >= 3]
        phrases = set()
        for size in (2, 3):
            for index in range(len(cleaned) - size + 1):
                phrase = ' '.join(cleaned[index:index + size])
                if len(phrase) >= 8:
                    phrases.add(phrase)
        return phrases

    def _persist_theme(self, observation, memories):
        """Persist a theme and LINK it to the memories that produced it."""
        theme = observation['theme']
        memory_ids = observation['memory_ids']
        kinds = observation['kinds']
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT id FROM hl_memory_themes WHERE theme=?', (theme,)).fetchone()
            if row is None:
                theme_id = str(uuid4())
                self.store.connection.execute(
                    '''INSERT INTO hl_memory_themes
                       (id,theme,kinds,summary,memory_ids,occurrences,status,created_at,updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?)''',
                    (theme_id, theme, json.dumps(kinds),
                     self._theme_summary(observation, memories),
                     json.dumps(memory_ids), observation['count'], 'active',
                     now(), now()))
            else:
                theme_id = row['id']
                self.store.connection.execute(
                    '''UPDATE hl_memory_themes
                       SET kinds=?, summary=?, memory_ids=?, occurrences=?,
                           updated_at=? WHERE id=?''',
                    (json.dumps(kinds), self._theme_summary(observation, memories),
                     json.dumps(memory_ids), observation['count'], now(), theme_id))
            self.store.connection.commit()
        # Link the theme to its memories so a theme is traceable to its
        # provenance (spec §7 relations).
        try:
            evidence = MemoryEvidence(self.store)
            for memory_id in memory_ids[:20]:
                evidence.link('semantic', theme_id, 'semantic', memory_id,
                              relation='recurring_reference',
                              note=f'theme: {theme}')
        except Exception:
            pass  # relation tables may be absent on minimal databases
        self.store.emit('memory.theme_recorded', {
            'theme': theme, 'theme_id': theme_id, 'kinds': kinds,
            'occurrences': observation['count']}, origin='consolidation')
        return {'id': theme_id, 'theme': theme, 'kinds': kinds,
                'count': observation['count'], 'memory_ids': memory_ids}

    @staticmethod
    def _theme_summary(observation, memories):
        """A concise summary WITH provenance — the theme plus where it came from."""
        theme = observation['theme']
        count = observation['count']
        kinds = ', '.join(observation['kinds'][:3])
        return (f'Recurring theme "{theme}" observed in {count} memories '
                f'({kinds}).')

    # ------------------------------------------------------------------- helpers

    def _keyword_overlap(self, text_a, text_b):
        """Jaccard-style similarity on keyword tokens between two texts."""
        stop = {'the', 'and', 'this', 'that', 'with', 'from', 'have', 'been',
                'were', 'what', 'when', 'where', 'which', 'into', 'their',
                'them', 'then', 'they', 'just', 'also', 'could', 'said',
                'there', 'more', 'some', 'would', 'other', 'than', 'very',
                'after', 'well', 'even', 'still', 'such', 'was', 'are',
                'has', 'had', 'but', 'not', 'for', 'all', 'its', 'how',
                'about', 'your', 'you', 'our', 'one', 'two', 'new', 'hermes',
                'task', 'please', 'make', 'use', 'using', 'does', 'done',
                'now', 'then', 'can', 'will', 'should', 'may', 'need'}
        set_a = {w.lower().strip('.,!?;:()[]{}"\'-') for w in text_a.split()
                 if len(w.strip('.,!?;:()[]{}"\'-')) >= 3
                 and w.lower().strip('.,!?;:()[]{}"\'-') not in stop}
        set_b = {w.lower().strip('.,!?;:()[]{}"\'-') for w in text_b.split()
                 if len(w.strip('.,!?;:()[]{}"\'-')) >= 3
                 and w.lower().strip('.,!?;:()[]{}"\'-') not in stop}
        if not set_a or not set_b:
            return 0.0
        intersection = set_a & set_b
        union = set_a | set_b
        return len(intersection) / len(union) if union else 0.0

    def _trigger_overlap(self, triggers_a, triggers_b):
        """Jaccard similarity on retrieval trigger lists."""
        set_a = {str(t).lower() for t in triggers_a}
        set_b = {str(t).lower() for t in triggers_b}
        if not set_a or not set_b:
            return 0.0
        intersection = set_a & set_b
        union = set_a | set_b
        return len(intersection) / len(union) if union else 0.0

    def _supersede_episodic(self, old_id, new_id, rationale):
        """Supersede an episodic memory AND persist why (MEM-AUD-05).

        The rationale used to be accepted and thrown away, so a consolidation
        and a mistake looked identical from the record.
        """
        with self.store.lock:
            self.store.connection.execute(
                '''UPDATE hl_episodic_memories
                   SET status='superseded', superseded_by=?, updated_at=?
                   WHERE id=? AND status='active' ''',
                (new_id, now(), old_id))
            self.store.connection.commit()
        try:
            MemoryEvidence(self.store).record_supersede('episodic', old_id, new_id, rationale)
        except Exception:
            pass  # relation tables may be absent on minimal databases
        # MEM-AUD-06: the projection follows the record.
        try:
            self.writer.set_status(old_id, 'superseded', rationale)
        except Exception:
            pass

    def _supersede_relational(self, old_id, new_id, rationale):
        """Supersede a relational memory AND persist why (MEM-AUD-05)."""
        with self.store.lock:
            self.store.connection.execute(
                '''UPDATE hl_relational_memories
                   SET status='superseded', superseded_by=?, updated_at=?
                   WHERE id=? AND status='active' ''',
                (new_id, now(), old_id))
            self.store.connection.commit()
        try:
            MemoryEvidence(self.store).record_supersede('relational', old_id, new_id, rationale)
        except Exception:
            pass
        # MEM-AUD-06: the projection follows the record.
        try:
            self.writer.set_status(old_id, 'superseded', rationale)
        except Exception:
            pass

        # Also merge retrieval triggers from the superseded into the kept memory
        with self.store.lock:
            old_row = self.store.connection.execute(
                'SELECT retrieval_triggers FROM hl_relational_memories WHERE id=?',
                (old_id,)).fetchone()
            new_row = self.store.connection.execute(
                'SELECT retrieval_triggers FROM hl_relational_memories WHERE id=?',
                (new_id,)).fetchone()
            if old_row and new_row:
                old_triggers = set(json.loads(old_row['retrieval_triggers']))
                new_triggers = set(json.loads(new_row['retrieval_triggers']))
                merged = sorted(old_triggers | new_triggers)
                new_count = min(int(new_row.get('reinforced_count', 1)) + 1, 999)
                self.store.connection.execute(
                    '''UPDATE hl_relational_memories
                       SET retrieval_triggers=?, reinforced_count=?,
                           last_reinforced_at=?, updated_at=?
                       WHERE id=?''',
                    (json.dumps(merged), new_count, now(), now(), new_id))
                self.store.connection.commit()

    # --------------------------------------------------------------- lifecycle

    def start(self):
        if self.worker and self.worker.is_alive():
            return
        self.stop_event.clear()
        self.worker = threading.Thread(
            target=self.loop, daemon=True, name='hermes-life-consolidation')
        self.worker.start()

    def stop(self):
        self.stop_event.set()
        if self.worker:
            self.worker.join(timeout=3)

    def loop(self):
        while not self.stop_event.wait(30):  # check every 30s, but only runs on interval
            try:
                self.tick()
            except Exception:
                pass  # Errors are stored in consolidation_settings and emitted as events


# =============================================================================
# API routes
# =============================================================================

def add_consolidation_routes(app, runtime):
    """Register /api/consolidation/* endpoints on the FastAPI app."""
    consolidation: MemoryConsolidation = runtime.consolidation

    @app.get('/api/consolidation/status')
    def consolidation_status():
        return consolidation.settings()

    @app.put('/api/consolidation/configure')
    def consolidation_configure(payload: dict):
        enabled = bool(payload.get('enabled', True))
        interval = payload.get('interval_seconds')
        if interval is not None:
            interval = int(interval)
        # MEM-AUD-09: the merge thresholds are configurable settings.
        thresholds = {name: payload.get(name) for name in (
            'episodic_similarity_threshold', 'relational_trigger_threshold',
            'min_age_days', 'time_proximity_days', 'require_corroboration')
            if name in payload}
        try:
            return consolidation.configure(enabled, interval, **thresholds)
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))

    @app.post('/api/consolidation/run')
    def consolidation_run():
        return consolidation.tick(force=True)

    @app.get('/api/memory/themes')
    def memory_themes(limit: int = 50):
        """Durable recurring themes (MEM-AUD-10)."""
        with consolidation.store.lock:
            rows = consolidation.store.connection.execute(
                'SELECT * FROM hl_memory_themes WHERE status=?'
                ' ORDER BY occurrences DESC, updated_at DESC LIMIT ?',
                ('active', min(max(int(limit), 1), 200))).fetchall()
        themes = []
        for row in rows:
            record = dict(row)
            record['kinds'] = json.loads(record.get('kinds') or '[]')
            record['memory_ids'] = json.loads(record.get('memory_ids') or '[]')
            themes.append(record)
        return {'themes': themes}