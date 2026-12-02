"""MEM-AT-18 / MEM-AT-20 API surface: backup, restore and the retrieval
audit, over the real FastAPI app (in-process, no gate).

  * GET  /api/memory/backup          — the authoritative memory state
  * POST /api/memory/backup/restore  — restore it (requires confirm)
  * GET  /api/memory/retrieval-audit — what the model was told
"""
import pytest
from fastapi.testclient import TestClient

from hermes_life.app import create_app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(tmp_path / 'vault'))
    monkeypatch.delenv('HERMES_LIFE_GATE_PASSWORD_HASH', raising=False)
    app = create_app(database=tmp_path / 'test.db')
    with TestClient(app) as test_client:
        yield test_client


def test_backup_exports_the_authoritative_memory_state(client):
    client.post('/api/memories', json={
        'content': 'The user prefers teal interfaces in every application.',
        'kind': 'preference', 'origin': 'explicit'})
    response = client.get('/api/memory/backup')
    assert response.status_code == 200
    data = response.json()
    assert data['format'] == 'hermes-life-memory-backup'
    assert data['counts']['hl_memories'] >= 1
    assert 'hl_memories' in data['tables']


def test_restore_requires_an_explicit_confirm(client):
    client.post('/api/memories', json={
        'content': 'The user prefers teal interfaces in every application.',
        'kind': 'preference', 'origin': 'explicit'})
    backup = client.get('/api/memory/backup').json()
    refused = client.post('/api/memory/backup/restore', json={'backup': backup})
    assert refused.status_code == 422
    assert 'confirm' in refused.json()['detail']


def test_restore_rejects_a_foreign_payload(client):
    response = client.post('/api/memory/backup/restore',
                            json={'backup': {'format': 'something-else'}, 'confirm': True})
    assert response.status_code == 422


def test_retrieval_audit_is_readable_over_the_api(client):
    response = client.get('/api/memory/retrieval-audit')
    assert response.status_code == 200
    data = response.json()
    assert 'audits' in data
    assert isinstance(data['audits'], list)
    assert 'count' in data


def test_backup_restore_route_is_not_the_memory_control_restore(client):
    """'/api/memory/restore' restores ONE suppressed memory; the backup
    restore is a whole-store operation and must not shadow it."""
    paths = client.app.openapi()['paths']
    assert '/api/memory/restore' in paths
    assert '/api/memory/backup/restore' in paths
    assert paths['/api/memory/restore']['post']['operationId'] != \
        paths['/api/memory/backup/restore']['post']['operationId']
