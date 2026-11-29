"""§11/§13: chains + task outcome classes derived by the read-only resolver."""
import pytest

from hermes_life.workflow_status import WorkflowStatus


class FakeStore:
    """Minimal in-memory stand-in for the real store (lock/connection shape)."""

    def __init__(self, tables):
        self._tables = tables
        import threading
        self.lock = threading.RLock()

    @property
    def connection(self):
        return self  # rows() only executes SELECTs through it

    def execute(self, query):
        for name, rows in self._tables.items():
            if name in query:
                return list(dict(r) for r in rows)
        return []


class FakeRuntime:
    def __init__(self, tables):
        self.store = FakeStore(tables)


def build_runtime():
    discovery = {
        'id': 'd1', 'fingerprint': 'f', 'project': 'alpha', 'path': 'x.py', 'note': 'n',
        'state': 'approved', 'goal_id': None, 'created_at': '2026-11-01T00:00:00Z',
    }
    formulation = {'id': 'fo1', 'discovery_id': 'd1', 'goal_id': 'g1', 'state': 'approved',
                   'created_at': '2026-11-02T00:00:00Z'}
    goal = {'id': 'g1', 'state': 'completed', 'task_id': 't1', 'created_at': '2026-11-03T00:00:00Z',
            'prompt': 'x', 'title': 'x', 'priority': 5, 'error': None, 'updated_at': ''}
    task = {'id': 't1', 'state': 'completed', 'created_at': '2026-11-03T01:00:00Z',
            'prompt': 'x', 'result': 'ok', 'error': None, 'session_id': None, 'updated_at': ''}
    plan = {'id': 'p1', 'formulation_id': 'fo1', 'state': 'approved',
            'created_at': '2026-11-04T00:00:00Z'}
    run = {'id': 'r1', 'plan_id': 'p1', 'state': 'candidate_passed',
           'created_at': '2026-11-05T00:00:00Z', 'error': None, 'applied_at': None}
    tables = {
        'discoveries': [discovery], 'curiosity': [], 'formulated_goals': [formulation],
        'goals': [goal], 'tasks': [task], 'investigation_plans': [plan],
        'implementation_runs': [run], 'implementation_reviews': [], 'verification_runs': [],
    }
    return FakeRuntime(tables)


@pytest.fixture()
def status():
    return WorkflowStatus(build_runtime())


def test_chain_registered_under_every_record_id(status):
    snap = status.snapshot()
    chain = snap['chains']
    for rid in ('d1', 'fo1', 'g1', 't1', 'p1', 'r1'):
        assert rid in chain, 'chain missing under %s' % rid
    linked = chain['d1']
    assert linked['plan_id'] == 'p1'
    assert linked['run_id'] == 'r1'
    assert chain['r1'] is linked


def test_task_outcome_class_implementation_when_run_linked(status):
    tasks = status.snapshot()['tasks']
    assert tasks['t1']['outcome_class'] == 'implementation'


def test_task_without_linkage_is_report_with_task_only_chain():
    wf = WorkflowStatus(FakeRuntime({
        'discoveries': [], 'curiosity': [], 'formulated_goals': [], 'goals': [],
        'tasks': [{'id': 'solo', 'state': 'completed', 'created_at': '', 'prompt': 'x',
                   'result': 'ok', 'error': None, 'session_id': None, 'updated_at': ''}],
        'investigation_plans': [], 'implementation_runs': [], 'implementation_reviews': [],
        'verification_runs': [],
    }))
    snap = wf.snapshot()
    assert snap['tasks']['solo']['outcome_class'] == 'report'
    assert snap['chains']['solo'] == {
        'discovery_id': None, 'curiosity_id': None, 'formulation_id': None,
        'goal_id': None, 'task_id': 'solo', 'plan_id': None, 'run_id': None,
        'verification': None}


def test_orphan_goal_chain_links_through_formulation():
    formulation = {'id': 'fo9', 'discovery_id': None, 'goal_id': 'g9', 'state': 'approved',
                   'created_at': ''}
    goal = {'id': 'g9', 'state': 'completed', 'task_id': 't9', 'created_at': '',
            'prompt': 'x', 'title': 'x', 'priority': 5, 'error': None, 'updated_at': ''}
    task = {'id': 't9', 'state': 'completed', 'created_at': '', 'prompt': 'x',
            'result': 'ok', 'error': None, 'session_id': None, 'updated_at': ''}
    plan = {'id': 'p9', 'formulation_id': 'fo9', 'state': 'approved', 'created_at': ''}
    run = {'id': 'r9', 'plan_id': 'p9', 'state': 'applied', 'created_at': '', 'error': None,
           'applied_at': '2026-11-06T00:00:00Z'}
    wf = WorkflowStatus(FakeRuntime({
        'discoveries': [], 'curiosity': [], 'formulated_goals': [formulation],
        'goals': [goal], 'tasks': [task], 'investigation_plans': [plan],
        'implementation_runs': [run], 'implementation_reviews': [], 'verification_runs': [],
    }))
    snap = wf.snapshot()
    chain = snap['chains']['g9']
    assert chain['task_id'] == 't9' and chain['plan_id'] == 'p9' and chain['run_id'] == 'r9'
    assert snap['tasks']['t9']['outcome_class'] == 'implementation'


def test_investigation_class_without_plan(status):
    # goal+task linked but no plan: task outcome is an investigation report
    snap = status.snapshot()
    # the fixture's task IS linked to a plan; build a second scenario inline
    runtime = build_runtime()
    runtime.store._tables['investigation_plans'] = []
    wf = WorkflowStatus(runtime)
    assert wf.snapshot()['tasks']['t1']['outcome_class'] == 'investigation'
    # and the original resolver still saw it (sanity: the fixture did have a plan)
    assert 'p1' in status.snapshot()['chains']
