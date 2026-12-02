"""Durable memory-formation jobs (MEM-AUD-02; memory-and-identity.md §5.1).

The spec requires formation to be an automatic, restart-safe, idempotent,
retryable and observable pipeline. Before this module, formation ran INLINE in
Runtime.run_task: two blocking LLM calls delayed task settlement, idempotency
was an in-memory set that restarted with the process, and a crash between task
completion and extraction lost the work with no retry and no durable record.

This module owns the missing piece — a durable job store plus a bounded
background worker:

  hl_memory_jobs        one row per formation request, unique idempotency key,
                         status/attempts/error/result, timestamps
  hl_memory_job_attempts per-attempt audit trail (started, outcome, error)

Guarantees:
  * enqueue is idempotent — the same idempotency key never creates a second
    job, so a duplicate completion signal cannot double-form memories;
  * claim is atomic — exactly one worker takes a job (pending -> running);
  * failures are recorded, not discarded: the job goes back to pending until
    max_attempts is exhausted, then stays failed with its error;
  * restart-safe — jobs left 'running' by a crash are recovered to 'pending'
    on startup, and every attempt is auditable;
  * observable — status counts and job rows are queryable, and every state
    change emits an event.
"""
import json
import threading
import time
import uuid

from .store import now

JOBS_SCHEMA = """
CREATE TABLE IF NOT EXISTS hl_memory_jobs (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    conversation_id TEXT,
    task_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','running','done','failed','skipped')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    last_error TEXT,
    result TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_jobs_status ON hl_memory_jobs(status, created_at);

CREATE TABLE IF NOT EXISTS hl_memory_job_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    outcome TEXT,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_job_attempts_job ON hl_memory_job_attempts(job_id);
"""


class MemoryJobStore:
    """Durable store for memory-formation jobs."""

    def __init__(self, store):
        self.store = store
        with store.lock:
            store.connection.executescript(JOBS_SCHEMA)
            store.connection.commit()

    # ---- enqueue -------------------------------------------------------

    def enqueue(self, kind, conversation_id=None, task_id=None, key=None, max_attempts=3):
        """Create a job, or return the existing one for the same idempotency key.

        The key is what makes formation idempotent: a retried completion signal
        (or a restarted worker) resolves to the SAME job row, never a second
        extraction.
        """
        idempotency_key = key or f'{kind}:{task_id or uuid.uuid4()}'
        with self.store.lock:
            existing = self.store.connection.execute(
                'SELECT * FROM hl_memory_jobs WHERE idempotency_key=?',
                (idempotency_key,)).fetchone()
            if existing is not None:
                return dict(existing)
            ident = str(uuid.uuid4())
            stamp = now()
            self.store.connection.execute(
                """INSERT INTO hl_memory_jobs
                   (id,idempotency_key,kind,conversation_id,task_id,status,
                    attempts,max_attempts,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (ident, idempotency_key, kind, conversation_id, task_id, 'pending',
                 0, max(1, int(max_attempts)), stamp, stamp))
            self.store.connection.commit()
        self.store.emit('memory.job_enqueued', {
            'job_id': ident, 'kind': kind, 'task_id': task_id}, origin='memory_jobs')
        return self.get(ident)

    # ---- worker protocol -----------------------------------------------

    def claim(self):
        """Atomically take the next pending job. Returns the job dict or None."""
        with self.store.lock:
            row = self.store.connection.execute(
                "SELECT * FROM hl_memory_jobs WHERE status='pending' ORDER BY created_at LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            stamp = now()
            cursor = self.store.connection.execute(
                """UPDATE hl_memory_jobs
                   SET status='running', attempts=attempts+1, started_at=?, updated_at=?
                   WHERE id=? AND status='pending'""",
                (stamp, stamp, row['id']))
            if cursor.rowcount != 1:
                # Another worker won the race — let it take the job.
                return None
            attempt = row['attempts'] + 1
            self.store.connection.execute(
                """INSERT INTO hl_memory_job_attempts (job_id,attempt,started_at)
                   VALUES (?,?,?)""", (row['id'], attempt, stamp))
            self.store.connection.commit()
            job = dict(row)
            job['status'] = 'running'
            job['attempts'] = attempt
        self.store.emit('memory.job_started', {
            'job_id': job['id'], 'kind': job['kind'], 'attempt': attempt}, origin='memory_jobs')
        return job

    def complete(self, job_id, result=None):
        """Mark a job done, recording its result."""
        stamp = now()
        with self.store.lock:
            self.store.connection.execute(
                """UPDATE hl_memory_jobs
                   SET status='done', result=?, completed_at=?, updated_at=?, last_error=NULL
                   WHERE id=?""",
                (json.dumps(result, default=str) if result is not None else None,
                 stamp, stamp, job_id))
            self.store.connection.execute(
                """UPDATE hl_memory_job_attempts SET finished_at=?, outcome='done'
                   WHERE job_id=? AND outcome IS NULL""", (stamp, job_id))
            self.store.connection.commit()
        self.store.emit('memory.job_completed', {'job_id': job_id}, origin='memory_jobs')

    def fail(self, job_id, error, retry=True):
        """Record a failed attempt.

        Retryable failures go back to 'pending' until max_attempts is spent;
        the final failure stays 'failed' with its error — never discarded.
        """
        message = str(error)[:500]
        stamp = now()
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT attempts,max_attempts FROM hl_memory_jobs WHERE id=?', (job_id,)).fetchone()
            if row is None:
                return None
            exhausted = row['attempts'] >= row['max_attempts']
            status = 'failed' if (exhausted or not retry) else 'pending'
            self.store.connection.execute(
                """UPDATE hl_memory_jobs
                   SET status=?, last_error=?, updated_at=?, completed_at=?
                   WHERE id=?""",
                (status, message, stamp, stamp if status == 'failed' else None, job_id))
            self.store.connection.execute(
                """UPDATE hl_memory_job_attempts SET finished_at=?, outcome=?, error=?
                   WHERE job_id=? AND outcome IS NULL""",
                (stamp, 'failed', message, job_id))
            self.store.connection.commit()
        self.store.emit('memory.job_failed', {
            'job_id': job_id, 'error': message, 'status': status,
            'attempts': row['attempts'], 'max_attempts': row['max_attempts']}, origin='memory_jobs')
        return status

    def skip(self, job_id, reason):
        """Mark a job skipped (nothing to do) — a real outcome, not a silent drop."""
        stamp = now()
        with self.store.lock:
            self.store.connection.execute(
                """UPDATE hl_memory_jobs SET status='skipped', result=?, completed_at=?, updated_at=?
                   WHERE id=?""", (json.dumps({'skipped': str(reason)[:200]}), stamp, stamp, job_id))
            self.store.connection.execute(
                """UPDATE hl_memory_job_attempts SET finished_at=?, outcome='skipped'
                   WHERE job_id=? AND outcome IS NULL""", (stamp, job_id))
            self.store.connection.commit()
        self.store.emit('memory.job_skipped', {'job_id': job_id, 'reason': str(reason)[:200]},
                        origin='memory_jobs')

    def recover_running(self):
        """Crash recovery: jobs left 'running' go back to 'pending'.

        Called on startup — a process that died mid-extraction must not leave
        its job stranded.
        """
        with self.store.lock:
            rows = self.store.connection.execute(
                "SELECT id FROM hl_memory_jobs WHERE status='running'").fetchall()
            stamp = now()
            for row in rows:
                self.store.connection.execute(
                    """UPDATE hl_memory_jobs SET status='pending', updated_at=?
                       WHERE id=? AND status='running'""", (stamp, row['id']))
                self.store.connection.execute(
                    """UPDATE hl_memory_job_attempts SET finished_at=?, outcome='interrupted'
                       WHERE job_id=? AND outcome IS NULL""", (stamp, row['id']))
            self.store.connection.commit()
        if rows:
            self.store.emit('memory.jobs_recovered', {'count': len(rows)}, origin='memory_jobs')
        return len(rows)

    # ---- reads ---------------------------------------------------------

    def get(self, job_id):
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT * FROM hl_memory_jobs WHERE id=?', (job_id,)).fetchone()
        return dict(row) if row else None

    def by_key(self, idempotency_key):
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT * FROM hl_memory_jobs WHERE idempotency_key=?', (idempotency_key,)).fetchone()
        return dict(row) if row else None

    def jobs(self, status=None, limit=100):
        with self.store.lock:
            if status:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_memory_jobs WHERE status=? ORDER BY created_at DESC LIMIT ?',
                    (status, min(max(int(limit), 1), 500))).fetchall()
            else:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_memory_jobs ORDER BY created_at DESC LIMIT ?',
                    (min(max(int(limit), 1), 500),)).fetchall()
        return [dict(r) for r in rows]

    def attempts(self, job_id):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_memory_job_attempts WHERE job_id=? ORDER BY id', (job_id,)).fetchall()
        return [dict(r) for r in rows]

    def stats(self):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT status,COUNT(*) AS n FROM hl_memory_jobs GROUP BY status').fetchall()
        counts = {r['status']: r['n'] for r in rows}
        counts['total'] = sum(counts.values())
        return counts


class MemoryJobWorker(threading.Thread):
    """Bounded background worker: one job at a time, retries, no silent drops."""

    def __init__(self, store, job_store, handlers, poll_interval=0.25):
        super().__init__(name='memory-job-worker', daemon=True)
        self.store = store
        self.jobs = job_store
        self.handlers = handlers
        self.poll_interval = poll_interval
        self._stop = threading.Event()

    def stop(self):
        self._stop.set()

    def run(self):
        while not self._stop.is_set():
            try:
                job = self.jobs.claim()
            except Exception:
                job = None
            if job is None:
                self._stop.wait(self.poll_interval)
                continue
            handler = self.handlers.get(job['kind'])
            if handler is None:
                self.jobs.skip(job['id'], f'no handler for kind {job["kind"]}')
                continue
            try:
                result = handler(job)
            except Exception as exc:  # noqa: BLE001 — a failed job is recorded, not lost
                self.jobs.fail(job['id'], f'{type(exc).__name__}: {exc}', retry=True)
                continue
            if isinstance(result, dict) and result.get('skipped'):
                self.jobs.skip(job['id'], result.get('reason') or 'skipped')
            else:
                self.jobs.complete(job['id'], result)

    def drain(self, timeout=30.0):
        """Process pending jobs synchronously — used by tests and the manual route."""
        deadline = time.monotonic() + timeout
        processed = 0
        while time.monotonic() < deadline:
            job = self.jobs.claim()
            if job is None:
                return processed
            handler = self.handlers.get(job['kind'])
            if handler is None:
                self.jobs.skip(job['id'], f'no handler for kind {job["kind"]}')
                processed += 1
                continue
            try:
                result = handler(job)
            except Exception as exc:  # noqa: BLE001
                self.jobs.fail(job['id'], f'{type(exc).__name__}: {exc}', retry=True)
                processed += 1
                continue
            if isinstance(result, dict) and result.get('skipped'):
                self.jobs.skip(job['id'], result.get('reason') or 'skipped')
            else:
                self.jobs.complete(job['id'], result)
            processed += 1


def add_memory_job_routes(app, runtime):
    """Observability + manual control for the formation job queue."""
    jobs: MemoryJobStore = runtime.memory_jobs

    @app.get('/api/memory/jobs')
    def memory_jobs_list(status: str | None = None, limit: int = 100):
        return {'jobs': jobs.jobs(status=status, limit=limit), 'stats': jobs.stats()}

    @app.get('/api/memory/jobs/stats')
    def memory_jobs_stats():
        return jobs.stats()

    @app.get('/api/memory/jobs/{job_id}')
    def memory_job_detail(job_id: str):
        job = jobs.get(job_id)
        if job is None:
            from fastapi import HTTPException
            raise HTTPException(404, 'memory job not found')
        return {'job': job, 'attempts': jobs.attempts(job_id)}

    @app.post('/api/memory/jobs/{job_id}/retry')
    def memory_job_retry(job_id: str):
        """Re-queue a failed job — retries stay explicit and auditable."""
        job = jobs.get(job_id)
        if job is None:
            from fastapi import HTTPException
            raise HTTPException(404, 'memory job not found')
        if job['status'] not in ('failed', 'skipped'):
            from fastapi import HTTPException
            raise HTTPException(409, f'job status is {job["status"]}, not retryable')
        with jobs.store.lock:
            jobs.store.connection.execute(
                """UPDATE hl_memory_jobs SET status='pending', completed_at=NULL, updated_at=?
                   WHERE id=?""", (now(), job_id))
            jobs.store.connection.commit()
        jobs.store.emit('memory.job_requeued', {'job_id': job_id}, origin='memory_jobs')
        return jobs.get(job_id)
