"""MEM-AUD-11: one configurable token budget across the whole prompt.

Covers:
  * estimate_tokens is monotonic and roughly 4 chars per token;
  * the budget reserves response + conversation room;
  * fit() trims the least valuable section first and never truncates the
    user's own prompt or the identity;
  * compose_prompt applies the budget to the assembled prompt;
  * the recalled-history block is bounded by tokens;
  * the retrieval pipeline honours a token budget;
  * the run records the context token count (tasks.context_tokens).
"""
import tempfile
import pathlib

import pytest

from hermes_life.context_budget import ContextBudget, estimate_tokens
from hermes_life.personality import compose_prompt


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def test_estimate_tokens_scales_with_length():
    assert estimate_tokens('') == 0
    short = estimate_tokens('hello')
    long = estimate_tokens('hello' * 100)
    assert 0 < short < long
    # roughly four characters per token
    assert estimate_tokens('x' * 400) == 100


def test_budget_reserves_response_and_conversation_room():
    budget = ContextBudget(total_tokens=1000, response_reserve=300, conversation_reserve=200)
    assert budget.available_tokens == 500


def test_fit_trims_least_valuable_section_first():
    budget = ContextBudget(total_tokens=1000, response_reserve=400, conversation_reserve=100)
    library = 'L' * 4000          # low priority — trimmed first
    identity = 'I' * 100          # high priority — kept
    prompt = 'P' * 100            # highest priority — kept
    text, report = budget.fit([
        ('library', library, 10),
        ('identity', identity, 90),
        ('prompt', prompt, 100),
    ])
    assert 'P' * 100 in text
    assert 'I' * 100 in text
    assert text.count('L') < 4000
    assert report['used_tokens'] <= budget.available_tokens
    assert any(d['section'] == 'library' for d in report['dropped'])


def test_fit_never_truncates_the_user_prompt():
    budget = ContextBudget(total_tokens=200, response_reserve=50, conversation_reserve=50)
    text, _report = budget.fit([
        ('library', 'L' * 10000, 10),
        ('prompt', 'THE USER PROMPT', 100),
    ])
    assert 'THE USER PROMPT' in text


def test_compose_prompt_respects_the_budget():
    budget = ContextBudget(total_tokens=800, response_reserve=200, conversation_reserve=100)
    profile = {'persona': 'IDENTITY CORE'}
    prompt = compose_prompt(
        library='LIBRARY ' * 3000,
        profile=profile,
        learned_profile=[],
        task_knowledge=None,
        episodic_context='EPISODE ' * 2000,
        relational_context=None,
        memory_context=None,
        lessons='LESSON ' * 2000,
        reflections='REFLECT ' * 2000,
        prompt='USER ASK',
        budget=budget)
    assert 'IDENTITY CORE' in prompt
    assert 'USER ASK' in prompt
    report = getattr(compose_prompt, 'last_report')
    assert report['used_tokens'] <= budget.available_tokens
    assert report['dropped']


def test_recall_history_is_bounded_by_tokens():
    store = _store()
    from hermes_life.conversation_recall import Recall
    recall = Recall(store)
    for i in range(30):
        recall.remember(f'Memory number {i} about the deployment pipeline and its behaviour.',
                        kind='workflow', origin='explicit')
    entries = recall.relevant_context('deployment pipeline behaviour', max_tokens=40)
    assert len(entries) <= 4
    used = sum(estimate_tokens(e['text']) for e in entries)
    assert used <= 40


def test_retrieval_pipeline_honours_token_budget():
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.retrieval import RetrievalPipeline
    recall = Recall(store)
    for i in range(25):
        recall.remember(f'Deployment note {i}: the release checklist includes regression tests.',
                        kind='workflow', origin='explicit')
    pipeline = RetrievalPipeline(store, recall)
    result = pipeline.retrieve('release checklist regression', {'token_budget': 60})
    text = result.context_block
    assert text
    assert len(text) <= 60 * 4 + 400


def test_run_records_context_tokens():
    from hermes_life.schema import migrate
    store = _store()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('t-budget','hello','running','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()
    from hermes_life.personality import Personality
    personality = Personality(store)
    personality.record_applied_context('t-budget', 'abc123', ['m1'], ['l1'], context_tokens=1234)
    with store.lock:
        row = store.connection.execute(
            'SELECT context_tokens FROM tasks WHERE id=?', ('t-budget',)).fetchone()
    assert row['context_tokens'] == 1234
