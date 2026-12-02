import sqlite3
"""Explicit, versioned schema setup and single-owner restart recovery."""
from .store import now

SCHEMA_VERSION = 56
DDL = r'''

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY, prompt TEXT NOT NULL, state TEXT NOT NULL,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                result TEXT, error TEXT, session_id TEXT,
                applied_persona_sha256 TEXT, applied_memory_ids TEXT, applied_lesson_ids TEXT
            );
            CREATE TABLE IF NOT EXISTS events (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE, task_id TEXT,
                type TEXT NOT NULL, timestamp TEXT NOT NULL, payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS agent_state (
                id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL,
                current_task TEXT, updated_at TEXT NOT NULL
            );
            INSERT OR IGNORE INTO agent_state VALUES (1, 'idle', NULL, '');
            CREATE TABLE IF NOT EXISTS world_state (
                id INTEGER PRIMARY KEY CHECK(id=1),
                room TEXT NOT NULL, activity TEXT NOT NULL,
                agent_x INTEGER NOT NULL, agent_y INTEGER NOT NULL,
                last_sequence INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );
            INSERT OR IGNORE INTO world_state VALUES
                (1, 'rest', 'idle', 0, 0, 0, '');
            

                CREATE TABLE IF NOT EXISTS autonomy_settings (
                  id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0
                );
                INSERT OR IGNORE INTO autonomy_settings(id,enabled) VALUES(1,0);
                CREATE TABLE IF NOT EXISTS goals (
                  id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL,
                  state TEXT NOT NULL, priority INTEGER NOT NULL, created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL, task_id TEXT, error TEXT
                );
            

    CREATE TABLE IF NOT EXISTS discoveries (
     id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE,
     project TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL,
     note TEXT NOT NULL, proposed_prompt TEXT NOT NULL,
     rationale TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'proposed',
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL, goal_id TEXT
    );
   

    CREATE TABLE IF NOT EXISTS decision_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
      scan_interval_seconds INTEGER NOT NULL DEFAULT 3600, last_scan TEXT,
      last_error TEXT
    );
    INSERT OR IGNORE INTO decision_settings(id,enabled) VALUES (1,0);
    CREATE TABLE IF NOT EXISTS curiosity (
      id TEXT PRIMARY KEY, discovery_id TEXT NOT NULL UNIQUE, question TEXT NOT NULL,
      category TEXT NOT NULL, priority INTEGER NOT NULL, state TEXT NOT NULL,
      rationale TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
   

                CREATE TABLE IF NOT EXISTS formulated_goals (
                  id TEXT PRIMARY KEY, discovery_id TEXT NOT NULL UNIQUE,
                  title TEXT NOT NULL, action TEXT NOT NULL,
                  rationale TEXT NOT NULL, acceptance TEXT NOT NULL,
                  prompt TEXT NOT NULL, priority INTEGER NOT NULL,
                  state TEXT NOT NULL, goal_id TEXT,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
            
'''

def migrate(connection):
    version = connection.execute('PRAGMA user_version').fetchone()[0]
    if version > SCHEMA_VERSION:
        raise RuntimeError(f'Database schema {version} is newer than supported {SCHEMA_VERSION}')
    if version < 1:
        connection.executescript(DDL)
        connection.execute('PRAGMA user_version=1')
        connection.commit()
    # Registry-driven ladder (see _build_registry at the bottom of this file):
    # each upgrade runs at most once, in ascending target order. A database left
    # behind by an upgrade that forgot its own PRAGMA is corrected by the safety
    # net below rather than silently skipped.
    for target, upgrade in sorted(_MIGRATIONS.items()):
        if version < target:
            upgrade(connection)
            current = connection.execute('PRAGMA user_version').fetchone()[0]
            if current < target:
                connection.execute(f'PRAGMA user_version={target}')
                connection.commit()
    # Repair partially-applied v4 installations without touching earlier data.
    has_personality = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_personality'"
    ).fetchone()
    if not has_personality:
        _upgrade_to_v4(connection)
        # A repair must record the CURRENT version: a stale literal here silently downgrades a
        # database that has already been upgraded past it (found while adding v30).
        connection.execute(f'PRAGMA user_version={SCHEMA_VERSION}')
        connection.commit()
    else:
        connection.execute("""INSERT OR IGNORE INTO agent_personality
            VALUES (1, 'Hermes', 'curious', 80, 75, 60, 'concise', '')""")
        connection.commit()

def _upgrade_to_v2(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS investigation_plans (
      id TEXT PRIMARY KEY, formulation_id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL, report TEXT NOT NULL, created_at TEXT NOT NULL
    )""")

def _upgrade_to_v3(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_runs (
      id TEXT PRIMARY KEY, plan_id TEXT NOT NULL UNIQUE, project TEXT NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      candidate_path TEXT, baseline_path TEXT, baseline_json TEXT,
      candidate_json TEXT, response TEXT, error TEXT,
      applied_at TEXT, apply_sha256 TEXT
    )""")

def _upgrade_to_v4(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS agent_personality (
        id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL,
        temperament TEXT NOT NULL, curiosity INTEGER NOT NULL,
        persistence INTEGER NOT NULL, caution INTEGER NOT NULL,
        communication_style TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    connection.execute("""INSERT OR IGNORE INTO agent_personality
        VALUES (1, 'Hermes', 'curious', 80, 75, 60, 'concise', '')""")

def _upgrade_to_v5(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS persona_experiences (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, goal_id TEXT,
        state TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_persona_experiences_task'
                       ' ON persona_experiences(task_id)')

def _upgrade_to_v6(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS reflective_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL, category TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('completed','failed')),
        terms_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
        lesson TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_reflective_runs_category ON reflective_runs(category, id)')

def recover_interrupted(connection):
    stamp = now()
    connection.execute("UPDATE tasks SET state='interrupted', updated_at=? WHERE state IN ('running','queued')", (stamp,))
    connection.execute("UPDATE goals SET state='interrupted', updated_at=? WHERE state='running'", (stamp,))
    connection.execute("UPDATE agent_state SET state='idle', current_task=NULL, updated_at=? WHERE id=1", (stamp,))
    connection.commit()


def _upgrade_to_v7(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS technical_lessons (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, created_at TEXT NOT NULL,
        category TEXT NOT NULL, topic TEXT NOT NULL, lesson TEXT NOT NULL,
        applicability TEXT NOT NULL, evidence_excerpt TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL, evidence_kind TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('supported','unverified')),
        reuse_count INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (run_id) REFERENCES reflective_runs(id)
    )""")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_technical_lessons_category ON technical_lessons(category, id)")
    connection.execute("""CREATE TABLE IF NOT EXISTS lesson_reuse (
        lesson_id INTEGER NOT NULL, run_id INTEGER NOT NULL, outcome TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY(lesson_id, run_id)
    )""")


def _upgrade_to_v8(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS technical_lesson_evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lesson_id INTEGER NOT NULL REFERENCES technical_lessons(id),
        run_id INTEGER REFERENCES reflective_runs(id),
        excerpt TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(lesson_id,run_id,evidence_sha256)
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS lesson_application (
        lesson_id INTEGER NOT NULL REFERENCES technical_lessons(id),
        run_id INTEGER NOT NULL REFERENCES reflective_runs(id),
        excerpt TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(lesson_id,run_id)
    )""")
    # Backfill pre-existing source evidence without modifying lessons or reuse counts.
    connection.execute("""INSERT OR IGNORE INTO technical_lesson_evidence
        (lesson_id,run_id,excerpt,evidence_sha256,created_at)
        SELECT id,run_id,evidence_excerpt,evidence_sha256,created_at
        FROM technical_lessons WHERE state='supported' AND evidence_sha256<>''""")
    # One-time conservative merge of existing supported duplicates.
    # Keep the oldest lesson ID, preserve distinct exposure records and source evidence.
    from .technical_memory import equivalent
    rows = connection.execute("SELECT id,lesson FROM technical_lessons WHERE state='supported' ORDER BY id").fetchall()
    canonical=[]
    for current in rows:
        duplicate=next((r for r in canonical if equivalent({'lesson':r[1]},{'lesson':current[1]})),None)
        if duplicate is None:
            canonical.append(current)
            continue
        keep,remove=duplicate[0],current[0]
        connection.execute("""INSERT OR IGNORE INTO technical_lesson_evidence
            (lesson_id,run_id,excerpt,evidence_sha256,created_at)
            SELECT ?,run_id,excerpt,evidence_sha256,created_at
            FROM technical_lesson_evidence WHERE lesson_id=?""",(keep,remove))
        connection.execute("""INSERT OR IGNORE INTO lesson_reuse (lesson_id,run_id,outcome,created_at)
            SELECT ?,run_id,outcome,created_at FROM lesson_reuse WHERE lesson_id=?""",(keep,remove))
        connection.execute('DELETE FROM technical_lesson_evidence WHERE lesson_id=?',(remove,))
        connection.execute('DELETE FROM lesson_reuse WHERE lesson_id=?',(remove,))
        connection.execute('DELETE FROM technical_lessons WHERE id=?',(remove,))
        connection.execute("UPDATE technical_lessons SET reuse_count=(SELECT COUNT(*) FROM lesson_reuse WHERE lesson_id=?) WHERE id=?",(keep,keep))


def _upgrade_to_v9(connection):
    pass
    """Consolidate existing equivalent findings and preserve every evidence trail."""
    from .technical_memory import equivalent
    rows = connection.execute(
        "SELECT id,lesson FROM technical_lessons WHERE state='supported' ORDER BY id"
    ).fetchall()
    canonical = []
    for current in rows:
        duplicate = next((r for r in canonical if equivalent({'lesson':r[1]}, {'lesson':current[1]})), None)
        if duplicate is None:
            canonical.append(current)
            continue
        keep, remove = duplicate[0], current[0]
        connection.execute("""INSERT OR IGNORE INTO technical_lesson_evidence
            (lesson_id,run_id,excerpt,evidence_sha256,created_at)
            SELECT ?,run_id,excerpt,evidence_sha256,created_at
            FROM technical_lesson_evidence WHERE lesson_id=?""", (keep,remove))
        connection.execute("""INSERT OR IGNORE INTO lesson_reuse
            (lesson_id,run_id,outcome,created_at)
            SELECT ?,run_id,outcome,created_at FROM lesson_reuse WHERE lesson_id=?""", (keep,remove))
        connection.execute("""INSERT OR IGNORE INTO lesson_application
            (lesson_id,run_id,excerpt,evidence_sha256,created_at)
            SELECT ?,run_id,excerpt,evidence_sha256,created_at
            FROM lesson_application WHERE lesson_id=?""", (keep,remove))
        connection.execute('DELETE FROM technical_lesson_evidence WHERE lesson_id=?',(remove,))
        connection.execute('DELETE FROM lesson_reuse WHERE lesson_id=?',(remove,))
        connection.execute('DELETE FROM lesson_application WHERE lesson_id=?',(remove,))
        connection.execute('DELETE FROM technical_lessons WHERE id=?',(remove,))
        connection.execute("""UPDATE technical_lessons SET reuse_count=(
            SELECT COUNT(*) FROM lesson_reuse WHERE lesson_id=?) WHERE id=?""",(keep,keep))


def _upgrade_to_v10(connection):
    # Contradictions are claims accompanied by observable tool results, not
    # automatic truth judgments. Each distinct run counts at most once.
    connection.execute("""CREATE TABLE IF NOT EXISTS technical_lesson_challenges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lesson_id INTEGER NOT NULL REFERENCES technical_lessons(id),
        run_id INTEGER NOT NULL REFERENCES reflective_runs(id),
        claim TEXT NOT NULL, evidence_excerpt TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(lesson_id,run_id,evidence_sha256)
    )""")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_lesson_challenges_lesson ON technical_lesson_challenges(lesson_id)")


def _upgrade_to_v11(connection):
    pass
    connection.execute("""CREATE TABLE IF NOT EXISTS technical_lesson_resolutions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lesson_id INTEGER NOT NULL REFERENCES technical_lessons(id),
        challenge_max_id INTEGER NOT NULL,
        verdict TEXT NOT NULL CHECK(verdict IN ('upheld','retired')),
        rationale TEXT NOT NULL,
        verification_run_id INTEGER NOT NULL REFERENCES reflective_runs(id),
        verification_excerpt TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(lesson_id,challenge_max_id)
    )""")


def _upgrade_to_v12(connection):
    # Plan-approval gate (spec 8.6 / HL-FLOW-001): implementation must not start
    # from an unapproved plan. Pre-existing plans are treated as awaiting approval.
    # Self-sufficient: create the table if an earlier partial install lacked it.
    connection.execute("""CREATE TABLE IF NOT EXISTS investigation_plans (
      id TEXT PRIMARY KEY, formulation_id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL, report TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'proposed', approved_at TEXT,
      created_at TEXT NOT NULL
    )""")
    columns = {r[1] for r in connection.execute('PRAGMA table_info(investigation_plans)').fetchall()}
    if 'state' not in columns:
        connection.execute("ALTER TABLE investigation_plans ADD COLUMN state TEXT NOT NULL DEFAULT 'proposed'")
    if 'approved_at' not in columns:
        connection.execute("ALTER TABLE investigation_plans ADD COLUMN approved_at TEXT")
    connection.execute("UPDATE investigation_plans SET state='proposed' WHERE state IS NULL OR state=''")


def _upgrade_to_v13(connection):
    # FIX-002: Add applied_at and apply_sha256 columns to implementation_runs
    columns = {r[1] for r in connection.execute('PRAGMA table_info(implementation_runs)').fetchall()}
    if 'applied_at' not in columns:
        connection.execute("ALTER TABLE implementation_runs ADD COLUMN applied_at TEXT")
    if 'apply_sha256' not in columns:
        connection.execute("ALTER TABLE implementation_runs ADD COLUMN apply_sha256 TEXT")


def _upgrade_to_v14(connection):
    # No new tables; v13 added applied_at and apply_sha256 to implementation_runs
    pass


def _upgrade_to_v15(connection):
    # FIX-001 scope enforcement: no schema change, just version bump for tracking
    pass


def _upgrade_to_v16(connection):
    # FIX-002 apply_to_host: no schema change beyond v13, version bump for tracking
    pass


def _upgrade_to_v17(connection):
    # FIX-005: Directed study subsystem (HL-STUDY-001..004)
    connection.execute("""CREATE TABLE IF NOT EXISTS study_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uri TEXT NOT NULL,
        title TEXT,
        sha256 TEXT,
        pages_total INTEGER NOT NULL,
        pages_indexed INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'pdf',
        registered_at TEXT NOT NULL
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS study_units (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id INTEGER NOT NULL REFERENCES study_sources(id),
        ordinal INTEGER NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        start_page INTEGER NOT NULL,
        end_page INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('not_queued','queued','running','completed','failed','blocked')) DEFAULT 'not_queued',
        goal_id TEXT,
        report_path TEXT,
        checks_path TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(source_id, ordinal)
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_study_units_source_state ON study_units(source_id, state)')


def _upgrade_to_v18(connection):
    # FIX-006: Event envelope linking fields (HL-EVENT-001, HL-EVENT-002)
    # Add nullable columns for workflow traceability
    columns = {r[1] for r in connection.execute('PRAGMA table_info(events)').fetchall()}
    new_columns = [
        ('project_id', 'TEXT'),
        ('goal_id', 'TEXT'),
        ('discovery_id', 'TEXT'),
        ('formulation_id', 'TEXT'),
        ('plan_id', 'TEXT'),
        ('run_id', 'TEXT'),
        ('attempt_id', 'TEXT'),
        ('origin', 'TEXT NOT NULL DEFAULT \'unknown\''),
        ('correlation_id', 'TEXT'),
        ('error', 'TEXT'),
    ]
    for col_name, col_type in new_columns:
        if col_name not in columns:
            connection.execute(f'ALTER TABLE events ADD COLUMN {col_name} {col_type}')
    # Indexes for common query patterns
    connection.execute('CREATE INDEX IF NOT EXISTS idx_events_goal_id ON events(goal_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_events_run_id ON events(run_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_events_plan_id ON events(plan_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_events_project_id ON events(project_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_events_correlation_id ON events(correlation_id)')


def _upgrade_to_v19(connection):
    # FIX-010: Add environment provenance, duration_ms, and directory to implementation_evaluations
    # The table may not exist yet (created lazily by _ensure_evaluation_history), so create it if needed.
    tables = {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if 'implementation_evaluations' not in tables:
        connection.execute("""CREATE TABLE IF NOT EXISTS implementation_evaluations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            evaluated_at TEXT NOT NULL,
            previous_state TEXT NOT NULL,
            resulting_state TEXT NOT NULL,
            baseline_json TEXT,
            candidate_json TEXT,
            environment_json TEXT,
            duration_ms INTEGER,
            directory TEXT,
            FOREIGN KEY (run_id) REFERENCES implementation_runs(id)
        )""")
    else:
        columns = {r[1] for r in connection.execute('PRAGMA table_info(implementation_evaluations)').fetchall()}
        new_columns = [
            ('environment_json', 'TEXT'),
            ('duration_ms', 'INTEGER'),
            ('directory', 'TEXT'),
        ]
        for col_name, col_type in new_columns:
            if col_name not in columns:
                connection.execute(f'ALTER TABLE implementation_evaluations ADD COLUMN {col_name} {col_type}')


def _upgrade_to_v20(connection):
    # FIX-013: implementation_reviews table (from implementation_review.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_reviews (
        run_id TEXT PRIMARY KEY,
        decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected','revision_requested')),
        evidence_sha256 TEXT NOT NULL,
        criteria_json TEXT NOT NULL,
        feedback TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        FOREIGN KEY(run_id) REFERENCES implementation_runs(id)
    )""")


def _upgrade_to_v21(connection):
    # FIX-013: implementation_revisions and implementation_review_history tables (from implementation_revision.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_revisions (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, attempt INTEGER NOT NULL,
        state TEXT NOT NULL, feedback TEXT NOT NULL, snapshot_sha256 TEXT NOT NULL,
        staging_path TEXT, response TEXT, test_json TEXT, error TEXT, original_run_json TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(run_id,attempt), FOREIGN KEY(run_id) REFERENCES implementation_runs(id)
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_review_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL,
        decision TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
        criteria_json TEXT NOT NULL, feedback TEXT NOT NULL,
        decided_at TEXT NOT NULL, archived_at TEXT NOT NULL
    )""")


def _upgrade_to_v22(connection):
    # FIX-013: hl_projects table (from project_workspaces.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_projects (
        name TEXT PRIMARY KEY, host_path TEXT NOT NULL, spec_path TEXT,
        remote_path TEXT, commit_hash TEXT, synced_at TEXT
    )""")


def _upgrade_to_v23(connection):
    # FIX-013: Conversation memory tables (from conversation_memory.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_conversations (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT 'New conversation'
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL,
        task_id TEXT, role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL, created_at TEXT NOT NULL,
        FOREIGN KEY(conversation_id) REFERENCES hl_conversations(id)
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_hl_turns_conversation ON hl_conversation_turns(conversation_id,id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_hl_turns_task ON hl_conversation_turns(task_id)')


def _upgrade_to_v24(connection):
    # FIX-013: Vault memory tables (from conversation_recall.py and vault_memory.py)
    # hl_memories and hl_turn_revisions from conversation_recall.py
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memories (
        id TEXT PRIMARY KEY, content TEXT NOT NULL, kind TEXT NOT NULL,
        source_conversation_id TEXT, source_turn_id INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded')),
        superseded_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        evidence_excerpt TEXT, origin TEXT, confidence REAL, expires_at TEXT,
        rationale TEXT, decided_by TEXT
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_hl_memories_status ON hl_memories(status)')
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_turn_revisions (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
        original_turn_id INTEGER NOT NULL, revised_content TEXT NOT NULL,
        task_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
        FOREIGN KEY(original_turn_id) REFERENCES hl_conversation_turns(id)
    )""")
    # hl_memory_extraction_runs and hl_memory_reviews from vault_memory.py
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_extraction_runs (
        task_id TEXT PRIMARY KEY, state TEXT NOT NULL, note TEXT, completed_at TEXT DEFAULT CURRENT_TIMESTAMP
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
        candidate TEXT NOT NULL, existing_memory_id TEXT, reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        evidence_excerpt TEXT, origin TEXT, resolution_rationale TEXT, resolved_by TEXT
    )""")


def _upgrade_to_v25(connection):
    # FIX-013: Knowledge library tables (from knowledge_library.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS library_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'document', sha256 TEXT,
        revision TEXT, status TEXT NOT NULL DEFAULT 'registered',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    connection.execute("""CREATE TABLE IF NOT EXISTS library_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id INTEGER NOT NULL REFERENCES library_sources(id),
        page INTEGER NOT NULL CHECK(page>0), ordinal INTEGER NOT NULL,
        content TEXT NOT NULL, sha256 TEXT NOT NULL,
        UNIQUE(source_id,page,ordinal)
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_library_chunks_source ON library_chunks(source_id,page)')


def _upgrade_to_v26(connection):
    # FIX-013: implementation_environments table (from implementation.py:_ensure_environment_history)
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_environments (
        run_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        python_version TEXT,
        interpreter TEXT,
        manifest_json TEXT NOT NULL,
        packages_json TEXT,
        install_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES implementation_runs(id)
    )""")


def _upgrade_to_v27(connection):
    # FIX-013: implementation_reviews table (from implementation_review.py)
    connection.execute("""CREATE TABLE IF NOT EXISTS implementation_reviews (
        run_id TEXT PRIMARY KEY,
        decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected','revision_requested')),
        evidence_sha256 TEXT NOT NULL,
        criteria_json TEXT NOT NULL,
        feedback TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        FOREIGN KEY(run_id) REFERENCES implementation_runs(id)
    )""")


def _upgrade_to_v28(connection):
    # HL-VERIFY-001: independent acceptance verification. verification_plans carries the
    # plan-level deliverable class; verification_criteria holds each criterion verbatim plus
    # its compiled checks; verification_runs/verification_checks record what was executed.
    connection.execute("""CREATE TABLE IF NOT EXISTS verification_plans (
        plan_id TEXT PRIMARY KEY, deliverable_class TEXT NOT NULL, compiled_at TEXT NOT NULL,
        compiler_note TEXT)""")
    connection.execute("""CREATE TABLE IF NOT EXISTS verification_criteria (
        plan_id TEXT NOT NULL, ordinal INTEGER NOT NULL, criterion_text TEXT NOT NULL,
        method TEXT, expected TEXT, evidence_required TEXT, auto_verifiable INTEGER NOT NULL,
        check_json TEXT, created_at TEXT NOT NULL, PRIMARY KEY(plan_id, ordinal))""")
    connection.execute("""CREATE TABLE IF NOT EXISTS verification_runs (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, attempt INTEGER NOT NULL, state TEXT NOT NULL,
        disposition TEXT, deliverable_class TEXT, blocker TEXT, criteria_json TEXT,
        evidence_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(run_id, attempt))""")
    connection.execute("""CREATE TABLE IF NOT EXISTS verification_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, verification_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        kind TEXT NOT NULL, status TEXT NOT NULL, command TEXT, cwd TEXT, exit_code INTEGER,
        output TEXT, output_sha256 TEXT, detail TEXT, duration_ms INTEGER, created_at TEXT NOT NULL)""")


def _upgrade_to_v29(connection):
    # HL-VERIFY-001 part D: who requested a revision, and whether verification may request
    # one unattended. NULL decided_by means a human (every row written before this version).
    reviews = {r[1] for r in connection.execute('PRAGMA table_info(implementation_reviews)')}
    if 'decided_by' not in reviews:
        connection.execute('ALTER TABLE implementation_reviews ADD COLUMN decided_by TEXT')
    history = {r[1] for r in connection.execute('PRAGMA table_info(implementation_review_history)')}
    if 'decided_by' not in history:
        connection.execute('ALTER TABLE implementation_review_history ADD COLUMN decided_by TEXT')
    runs = {r[1] for r in connection.execute('PRAGMA table_info(verification_runs)')}
    if runs and 'auto_revision_json' not in runs:
        connection.execute('ALTER TABLE verification_runs ADD COLUMN auto_revision_json TEXT')
    connection.execute('''CREATE TABLE IF NOT EXISTS verification_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), auto_revision INTEGER NOT NULL DEFAULT 1)''')
    connection.execute('INSERT OR IGNORE INTO verification_settings(id,auto_revision) VALUES(1,1)')


def _upgrade_to_v30(connection):
    # HL-PERS-001 §5B/§5D/§5E: a learned attribute must retain its supporting evidence, its origin
    # (explicit user statement vs model inference) and its validity, and a correction must record who
    # decided it and why. Legacy rows keep NULL origin: unknown is not the same as explicitly stated,
    # and NULL sorts as "not explicit" in the profile ordering.
    columns = {r[1] for r in connection.execute('PRAGMA table_info(hl_memories)')}
    for name, ddl in (('evidence_excerpt', 'TEXT'), ('origin', 'TEXT'), ('confidence', 'REAL'),
                      ('expires_at', 'TEXT'), ('rationale', 'TEXT'), ('decided_by', 'TEXT')):
        if columns and name not in columns:
            connection.execute(f'ALTER TABLE hl_memories ADD COLUMN {name} {ddl}')


def _upgrade_to_v31(connection):
    # HL-PERS-001 §5F / §3 Consolidation: a correction to a learned memory must record who made it,
    # why, and when — otherwise "corrected" is indistinguishable from "silently dropped". A reviewed
    # candidate must also be mergeable, because a duplicate that adds nothing needs no replacement.
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('supersede','delete','merge')),
        actor TEXT, rationale TEXT, new_memory_id TEXT, created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_hl_memory_corrections_memory'
                       ' ON hl_memory_corrections(memory_id, id)')
    columns = {r[1] for r in connection.execute('PRAGMA table_info(hl_memory_reviews)')}
    for name, ddl in (('evidence_excerpt', 'TEXT'), ('origin', 'TEXT'),
                      ('resolution_rationale', 'TEXT'), ('resolved_by', 'TEXT')):
        if columns and name not in columns:
            connection.execute(f'ALTER TABLE hl_memory_reviews ADD COLUMN {name} {ddl}')


def _upgrade_to_v32(connection):
    # HL-PERS-001 §7 #5 / PA-04: a run must record which personality context it received, or
    # "the profile adapted future behaviour" is unfalsifiable. Implementation evaluations already
    # record their environment; tasks recording nothing was the inconsistency.
    columns = {r[1] for r in connection.execute('PRAGMA table_info(tasks)')}
    for name in ('applied_persona_sha256', 'applied_memory_ids', 'applied_lesson_ids'):
        if columns and name not in columns:
            connection.execute(f'ALTER TABLE tasks ADD COLUMN {name} TEXT')


def _upgrade_to_v33(connection):
    # HL-PERS-001 §2 layer 2 / §3 Experience: "experience" is a terminal, user-facing task outcome, not
    # an internal adapter call. persona_experiences — the store the spec built for this layer — gains the
    # task/goal it belongs to, and a unique task_id so one task contributes exactly one experience.
    columns = {r[1] for r in connection.execute('PRAGMA table_info(persona_experiences)')}
    if columns:
        for name in ('task_id', 'goal_id'):
            if name not in columns:
                connection.execute(f'ALTER TABLE persona_experiences ADD COLUMN {name} TEXT')
    else:
        connection.execute("""CREATE TABLE IF NOT EXISTS persona_experiences (
            id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, goal_id TEXT,
            state TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL)""")
    connection.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_persona_experiences_task'
                       ' ON persona_experiences(task_id)')


def _upgrade_to_v34(connection):
    # HL-AUTO-001 Phase 1 (§26.10): shared persistence + policy for autonomous initiative.
    # Versioned opportunity/decision/portfolio records, audit grants and budget accounting.
    # SQLite remains authoritative; dedupe fingerprints and idempotency keys are unique.
    connection.execute("""CREATE TABLE IF NOT EXISTS autonomy_policy_settings (
        id INTEGER PRIMARY KEY CHECK(id=1),
        mode TEXT NOT NULL DEFAULT 'observe'
            CHECK(mode IN ('observe','suggest','guided','independent')),
        allowlist TEXT NOT NULL DEFAULT '[]',
        policy_version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL)""")
    connection.execute("""CREATE TABLE IF NOT EXISTS autonomy_opportunities (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL CHECK(source_type IN
            ('task_outcome','user_correction','repeated_workflow','skill_gap',
             'project_signal','explicit_interest')),
        title TEXT NOT NULL,
        problem TEXT NOT NULL,
        benefit_hypothesis TEXT,
        evidence_refs TEXT NOT NULL DEFAULT '[]',
        confidence REAL NOT NULL DEFAULT 0.5 CHECK(confidence>=0 AND confidence<=1),
        dedupe_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'candidate'
            CHECK(status IN ('candidate','dismissed','proposed','ineligible')),
        project_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_autonomy_opportunities_status'
                       ' ON autonomy_opportunities(status, created_at)')
    connection.execute("""CREATE TABLE IF NOT EXISTS project_proposals (
        id TEXT PRIMARY KEY,
        opportunity_id TEXT NOT NULL REFERENCES autonomy_opportunities(id),
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        specification TEXT NOT NULL,
        feasibility TEXT, estimated_cost TEXT, acceptance_criteria TEXT,
        policy_snapshot TEXT,
        status TEXT NOT NULL DEFAULT 'draft'
            CHECK(status IN ('draft','awaiting_approval','approved','rejected','superseded')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(opportunity_id, version))""")
    connection.execute("""CREATE TABLE IF NOT EXISTS autonomy_grants (
        id TEXT PRIMARY KEY,
        action_type TEXT NOT NULL,
        project_id TEXT,
        scope TEXT NOT NULL DEFAULT '{}',
        decision TEXT NOT NULL CHECK(decision IN ('granted','denied','expired','revoked')),
        actor TEXT NOT NULL DEFAULT 'system',
        rationale TEXT,
        policy_version INTEGER NOT NULL,
        expires_at TEXT,
        created_at TEXT NOT NULL)""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_autonomy_grants_action'
                       ' ON autonomy_grants(action_type, decision, created_at)')
    connection.execute("""CREATE TABLE IF NOT EXISTS budget_ledger (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        resource TEXT NOT NULL CHECK(resource IN ('time_seconds','tokens','storage_bytes','concurrency')),
        limit_amount REAL NOT NULL,
        used REAL NOT NULL DEFAULT 0,
        window_start TEXT NOT NULL, window_end TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(project_id, resource, window_start))""")
    connection.execute("""CREATE TABLE IF NOT EXISTS autonomy_decisions (
        id TEXT PRIMARY KEY,
        opportunity_id TEXT REFERENCES autonomy_opportunities(id),
        action TEXT NOT NULL CHECK(action IN
            ('learn','propose_project','resume_existing','no_action','blocked')),
        scores TEXT, policy_version INTEGER NOT NULL,
        rationale TEXT NOT NULL,
        disposition TEXT NOT NULL DEFAULT 'recorded',
        created_at TEXT NOT NULL)""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_autonomy_decisions_created'
                       ' ON autonomy_decisions(created_at)')
    # Single-row policy settings: seed the default (Observe mode = no background execution).
    connection.execute("""INSERT INTO autonomy_policy_settings (id, updated_at)
        SELECT 1, ? WHERE NOT EXISTS (SELECT 1 FROM autonomy_policy_settings WHERE id=1)""",
        (now(),))


def _upgrade_to_v35(connection):
    # HL-AUTO-001 Phase 2 (§26.10): opportunity + learning. Skill evidence must come from a
    # real exercise run (task_id), never a claimed expertise; ingestion is fingerprint-keyed
    # so unchanged sources cannot spin an infinite loop.
    connection.execute("""CREATE TABLE IF NOT EXISTS initiative_settings (
        id INTEGER PRIMARY KEY CHECK(id=1),
        last_scan TEXT, last_error TEXT,
        weights TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL)""")
    connection.execute("""INSERT INTO initiative_settings (id, updated_at)
        SELECT 1, ? WHERE NOT EXISTS (SELECT 1 FROM initiative_settings WHERE id=1)""", (now(),))
    connection.execute("""CREATE TABLE IF NOT EXISTS learning_objectives (
        id TEXT PRIMARY KEY,
        skill TEXT NOT NULL,
        gap_source TEXT NOT NULL CHECK(gap_source IN ('failed_task','proposal_requirement','explicit_request')),
        evidence_refs TEXT NOT NULL DEFAULT '[]',
        dedupe_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'open'
            CHECK(status IN ('open','queued','exercised','verified','blocked','dismissed')),
        study_resource TEXT,
        confidence REAL NOT NULL DEFAULT 0.5 CHECK(confidence>=0 AND confidence<=1),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_learning_objectives_status'
                       ' ON learning_objectives(status, updated_at)')
    connection.execute("""CREATE TABLE IF NOT EXISTS skill_evidence (
        id TEXT PRIMARY KEY,
        objective_id TEXT NOT NULL REFERENCES learning_objectives(id),
        task_id TEXT NOT NULL,
        exercise_ref TEXT,
        result TEXT NOT NULL CHECK(result IN ('passed','failed')),
        evidence TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(objective_id, task_id))""")


def _upgrade_to_v36(connection):
    # HL-AUTO-001 Phase 3 (§26.10): proposals -> project bootstrap. Autonomous projects are
    # work-machine identities; host registration/apply stays a separate authorization (§26.7).
    connection.execute("""CREATE TABLE IF NOT EXISTS autonomy_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        origin TEXT NOT NULL CHECK(origin IN ('user','autonomous')),
        proposal_id TEXT REFERENCES project_proposals(id),
        remote_path TEXT NOT NULL,
        spec_sha256 TEXT,
        status TEXT NOT NULL DEFAULT 'initializing'
            CHECK(status IN ('initializing','active','paused','blocked','failed',
                             'cancelled','archived')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    connection.execute("""CREATE TABLE IF NOT EXISTS project_bootstraps (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL REFERENCES project_proposals(id),
        project_name TEXT NOT NULL,
        remote_path TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN
            ('initializing','active','rolled_back','failed','recovery_required')),
        steps_done TEXT NOT NULL DEFAULT '[]',
        spec_sha256 TEXT, base_commit TEXT, error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(proposal_id))""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_project_bootstraps_status'
                       ' ON project_bootstraps(status)')


def _upgrade_to_v37(connection):
    # HL-AUTO-001 Phase 4 (§26.10): portfolio orchestration. Milestones are durable, ordered,
    # dependency-resolvable work items; a milestone's goal is its lease, so one milestone has
    # at most one live goal and restarts reconcile instead of duplicating.
    connection.execute("""CREATE TABLE IF NOT EXISTS project_milestones (
        id TEXT PRIMARY KEY,
        project_name TEXT NOT NULL REFERENCES autonomy_projects(name),
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        dependency_ids TEXT NOT NULL DEFAULT '[]',
        acceptance_criteria TEXT,
        estimated_seconds REAL,
        state TEXT NOT NULL DEFAULT 'pending'
            CHECK(state IN ('pending','ready','in_progress','completed','blocked','failed','cancelled')),
        goal_id TEXT,
        blocker TEXT,
        checkpoint TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_project_milestones_project'
                       ' ON project_milestones(project_name, state, order_index)')


def _upgrade_to_v39(connection):
    # HL-LIB-001 M2: embedding retrieval metadata on library_chunks. BLOB holds raw
    # float32 little-endian vector bytes; embed_model stamps the producing model so
    # backfill() can re-embed mismatched rows. Purely additive — chunk identity
    # (sha256, ordinal, page) is untouched.
    has_chunks = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_chunks'").fetchone()
    if has_chunks:
        connection.execute('ALTER TABLE library_chunks ADD COLUMN embedding BLOB')
        connection.execute('ALTER TABLE library_chunks ADD COLUMN embed_model TEXT')
    else:
        # Minimal legacy installs (e.g. a v33 DB that never received the v25 gate)
        # have no library tables at all — create them complete, with the new columns.
        connection.execute("""CREATE TABLE IF NOT EXISTS library_sources (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'document', sha256 TEXT,
            revision TEXT, status TEXT NOT NULL DEFAULT 'registered',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )""")
        connection.execute("""CREATE TABLE IF NOT EXISTS library_chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER NOT NULL REFERENCES library_sources(id),
            page INTEGER NOT NULL CHECK(page>0), ordinal INTEGER NOT NULL,
            content TEXT NOT NULL, sha256 TEXT NOT NULL,
            embedding BLOB, embed_model TEXT,
            UNIQUE(source_id,page,ordinal)
        )""")
        connection.execute('CREATE INDEX IF NOT EXISTS idx_library_chunks_source ON library_chunks(source_id,page)')


def _upgrade_to_v38(connection):
    # HL-AUTO-001 Phase 5 (§26.10): execution + experience. Every milestone outcome is
    # scored against its recorded expectation with links to the real task/run artifacts;
    # lessons require outcome evidence. UNIQUE(project, milestone, task) keeps scoring
    # idempotent across restarts.
    connection.execute("""CREATE TABLE IF NOT EXISTS experience_records (
        id TEXT PRIMARY KEY,
        project_name TEXT,
        milestone_id TEXT REFERENCES project_milestones(id),
        goal_id TEXT, task_id TEXT, run_id TEXT,
        expected_result TEXT NOT NULL,
        measured_result TEXT NOT NULL,
        classification TEXT NOT NULL CHECK(classification IN ('success','failure','partial')),
        evidence_refs TEXT NOT NULL DEFAULT '[]',
        lesson TEXT,
        confidence REAL NOT NULL DEFAULT 0.5 CHECK(confidence>=0 AND confidence<=1),
        created_at TEXT NOT NULL,
        UNIQUE(project_name, milestone_id, task_id))""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_experience_records_project'
                       ' ON experience_records(project_name, created_at)')


def _upgrade_to_v40(connection):
    # VM -> work machine terminology: the "VM" is a real laptop (the work
    # machine), not a virtual machine. Rename the column everywhere it
    # recorded a remote workspace path. Guarded so fresh installs (whose
    # v22/v36 already created remote_path) are a no-op.
    for table in ('hl_projects', 'autonomy_projects', 'project_bootstraps'):
        cols = {r[1] for r in connection.execute(f'PRAGMA table_info({table})').fetchall()}
        if 'vm_path' in cols:
            connection.execute(f'ALTER TABLE {table} RENAME COLUMN vm_path TO remote_path')


def _upgrade_to_v41(connection):
    # Episodic and relational memory tables (memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation))
    connection.executescript("""
    CREATE TABLE IF NOT EXISTS hl_episodic_memories (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        context TEXT,
        significance TEXT,
        kind TEXT NOT NULL,
        retrieval_triggers TEXT NOT NULL DEFAULT '[]',
        emotional_context TEXT,
        source_turn_id INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','archived')),
        superseded_by TEXT,
        created_at TEXT NOT NULL,
        significant_at TEXT,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hl_episodic_status ON hl_episodic_memories(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_hl_episodic_kind ON hl_episodic_memories(kind);
    CREATE INDEX IF NOT EXISTS idx_hl_episodic_conversation ON hl_episodic_memories(conversation_id);

    CREATE TABLE IF NOT EXISTS hl_relational_memories (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        context TEXT,
        significance TEXT,
        retrieval_triggers TEXT NOT NULL DEFAULT '[]',
        related_memory_ids TEXT NOT NULL DEFAULT '[]',
        origin_conversation_id TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','archived')),
        superseded_by TEXT,
        created_at TEXT NOT NULL,
        reinforced_count INTEGER NOT NULL DEFAULT 1,
        last_reinforced_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hl_relational_status ON hl_relational_memories(status, last_reinforced_at);
    CREATE INDEX IF NOT EXISTS idx_hl_relational_category ON hl_relational_memories(category);
    """)
    connection.commit()


def _upgrade_to_v42(connection):
    """Consolidation settings table (memory-and-identity.md §5.2 (consolidation))."""
    connection.executescript("""
    CREATE TABLE IF NOT EXISTS consolidation_settings (
        id INTEGER PRIMARY KEY CHECK(id=1),
        enabled INTEGER NOT NULL DEFAULT 0,
        interval_seconds INTEGER NOT NULL DEFAULT 21600,
        last_run TEXT,
        next_run TEXT,
        last_error TEXT,
        total_consolidated INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO consolidation_settings(id,enabled,interval_seconds)
        VALUES (1,0,21600);
    """)
    connection.commit()


def _upgrade_to_v43(connection):
    """HA-023: index events.task_id — store.events filters on it and /api/events?task_id=
    full-scanned the 131k-row table without it.

    No (type, timestamp) index: store.events never filters or scans by those columns
    (its filters are link-column equality, its scans order by the sequence primary key),
    so the index would only tax every event insert.
    """
    # Synthetic legacy/fixture databases can predate the events table entirely;
    # the index only applies where the table exists (real databases always have
    # it — events is part of the v1 DDL).
    if connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'").fetchone():
        connection.execute('CREATE INDEX IF NOT EXISTS idx_events_task_id ON events(task_id)')
    connection.commit()


def _upgrade_to_v44(connection):
    """MEM-AUD-01 (memory-and-identity.md §3.1): identity becomes a versioned,
    approved configuration instead of a hardcoded constant.

    - tasks gain applied_identity_revision so a run records WHICH approved
      identity revision it received, not only a content hash.
    - hl_identity_revisions itself is created (and seeded) by
      Personality.__init__, following the same self-contained pattern as the
      episodic/relational tables in extended_memory.py — the upgrade only
      adds the tasks column so existing databases keep their history intact.
    """
    columns = {r[1] for r in connection.execute('PRAGMA table_info(tasks)')}
    if columns and 'applied_identity_revision' not in columns:
        connection.execute('ALTER TABLE tasks ADD COLUMN applied_identity_revision TEXT')
    connection.commit()


def _upgrade_to_v45(connection):
    """MEM-AUD-03 (memory-and-identity.md §9): user-facing suppression and deletion.

    The status CHECK constraints ('active','superseded','archived') cannot carry
    a new value without rebuilding three tables, so suppression is a separate
    column: a suppressed row stays in place (auditable, reversible) but is
    excluded from every retrieval path, index and projection.

    hl_memory_suppressions is the control ledger: one row per control action
    with the actor, the reason and the scope it applies to.
    """
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in connection.execute(f'PRAGMA table_info({table})')}
        if not columns:
            continue
        for name, ddl in (('suppressed_at', 'TEXT'), ('suppressed_by', 'TEXT'),
                          ('suppression_reason', 'TEXT')):
            if name not in columns:
                connection.execute(f'ALTER TABLE {table} ADD COLUMN {name} {ddl}')
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_suppressions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        target_id TEXT,
        scope_kind TEXT NOT NULL DEFAULT 'memory',
        scope_id TEXT,
        action TEXT NOT NULL CHECK(action IN ('suppress','delete')),
        reason TEXT,
        actor TEXT,
        created_at TEXT NOT NULL,
        restored_at TEXT,
        restored_by TEXT
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_suppressions_scope'
                       ' ON hl_memory_suppressions(scope_kind, scope_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_suppressions_target'
                       ' ON hl_memory_suppressions(kind, target_id)')
    connection.commit()


def _upgrade_to_v46(connection):
    """MEM-AUD-04 (memory-and-identity.md §2/§5.3.5/§7): every memory record
    carries a user scope and an optional project scope.

    The status/suppression work (v45) added lifecycle columns; this adds
    PERMISSION columns. Existing rows are backfilled with the default user
    scope and no project scope (they were created before scoping existed and
    are user-global by construction).
    """
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in connection.execute(f'PRAGMA table_info({table})')}
        if not columns:
            continue
        if 'user_scope' not in columns:
            connection.execute(
                f"ALTER TABLE {table} ADD COLUMN user_scope TEXT NOT NULL DEFAULT 'default'")
        if 'project_scope' not in columns:
            connection.execute(f'ALTER TABLE {table} ADD COLUMN project_scope TEXT')
        connection.execute(
            f"UPDATE {table} SET user_scope='default' WHERE user_scope IS NULL OR user_scope=''")
    # Index only tables that exist — a legacy database may predate some of them.
    for table, index in (('hl_memories', 'idx_hl_memories_scope'),
                         ('hl_episodic_memories', 'idx_hl_episodic_scope'),
                         ('hl_relational_memories', 'idx_hl_relational_scope')):
        if connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                (table,)).fetchone():
            connection.execute(
                f'CREATE INDEX IF NOT EXISTS {index} ON {table}(user_scope, project_scope)')
    connection.commit()


def _upgrade_to_v47(connection):
    """MEM-AUD-04: the scope vocabulary is recorded so the active scopes are
    inspectable (and a later migration can extend it without guessing).
    The per-row scope columns land in v46."""
    connection.execute('CREATE TABLE IF NOT EXISTS hl_memory_scopes ('
                       ' scope TEXT PRIMARY KEY, kind TEXT NOT NULL,'
                       " created_at TEXT NOT NULL)")
    connection.execute("INSERT OR IGNORE INTO hl_memory_scopes (scope,kind,created_at)"
                       " VALUES ('default','user',CURRENT_TIMESTAMP)")
    connection.commit()


def _upgrade_to_v48(connection):
    """MEM-AUD-05 (memory-and-identity.md §5.1/§5.2/§7): evidence classes,
    unresolved contradictions, memory relations and source anchors.

    - evidence_class classifies HOW a memory is known (user-stated, observed,
      verified execution, external, inference). Default 'unknown' for rows
      that predate the classification.
    - dispute_state carries 'disputed' for unresolved contradictions. It is a
      column rather than a status value because the status CHECK constraints
      on these tables cannot take a new value without rebuilding them.
    - hl_memory_relations records supports / supersedes / contradicts /
      related / recurring-reference links between memories.
    - hl_memory_sources records the message / event / note anchors and
      excerpts a memory was derived from.
    """
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in connection.execute(f'PRAGMA table_info({table})')}
        if not columns:
            continue
        for name, ddl in (('evidence_class', "TEXT NOT NULL DEFAULT 'unknown'"),
                          ('dispute_state', "TEXT NOT NULL DEFAULT 'none'"),
                          ('dispute_reason', 'TEXT')):
            if name not in columns:
                connection.execute(f'ALTER TABLE {table} ADD COLUMN {name} {ddl}')
        connection.execute(
            f"UPDATE {table} SET evidence_class='unknown'"
            " WHERE evidence_class IS NULL OR evidence_class=''")
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_relations (
        id TEXT PRIMARY KEY,
        from_id TEXT NOT NULL,
        to_id TEXT,
        relation TEXT NOT NULL CHECK(relation IN
            ('supports','supersedes','contradicts','related','recurring_reference')),
        note TEXT,
        created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_relations_from'
                       ' ON hl_memory_relations(from_id, relation)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_relations_to'
                       ' ON hl_memory_relations(to_id, relation)')
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_sources (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_id TEXT,
        excerpt TEXT,
        created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_sources_memory'
                       ' ON hl_memory_sources(memory_id)')
    connection.commit()


def _upgrade_to_v49(connection):
    """MEM-AUD-04/MEM-AUD-11: record how many context tokens a run actually
    received, so the budget is observable after the fact (not just asserted)."""
    columns = {r[1] for r in connection.execute('PRAGMA table_info(tasks)')}
    if columns and 'context_tokens' not in columns:
        connection.execute('ALTER TABLE tasks ADD COLUMN context_tokens INTEGER')
    connection.commit()


def _upgrade_to_v50(connection):
    """MEM-AUD-07: request-level retrieval audit.

    The spec wants a record per retrieval REQUEST: request id, identity
    revision, the memory ids/revisions that were actually selected, status,
    timing and budget usage. Without it, "the model was told X" is
    unfalsifiable — you only learn which memories reached the prompt by
    reading the prompt builder.
    """
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_retrieval_audit (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        task_id TEXT,
        audience TEXT,
        identity_revision TEXT,
        prompt_digest TEXT,
        selected_ids TEXT NOT NULL DEFAULT '[]',
        selected_revisions TEXT NOT NULL DEFAULT '{}',
        layers TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'ok',
        duration_ms INTEGER,
        context_tokens INTEGER,
        budget_total_tokens INTEGER,
        created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_retrieval_audit_created'
                       ' ON hl_retrieval_audit(created_at DESC)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_retrieval_audit_request'
                       ' ON hl_retrieval_audit(request_id)')
    connection.commit()


def _upgrade_to_v51(connection):
    """MEM-AUD-08: FTS5 index over the memory corpus.

    The index itself is maintained by `hermes_life.memory_fts.ensure_index`
    (it syncs per source table by fingerprint), but the tables are created
    here so the schema is explicit and the migration does not depend on a
    retrieval request having happened first.
    """
    try:
        connection.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS hl_memory_fts USING fts5(
            body, memory_id UNINDEXED, source UNINDEXED,
            user_scope UNINDEXED, project_scope UNINDEXED,
            tokenize='porter unicode61')""")
    except sqlite3.OperationalError:
        # SQLite built without FTS5: retrieval falls back to keyword ranking.
        pass
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_fts_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL)""")
    connection.commit()


def _upgrade_to_v52(connection):
    """MEM-AUD-06/MEM-AUD-09.

    * `hl_memory_projections` links a structured memory to the vault note
      that projects it (single vault writer + revision bookkeeping). The
      `hermes_memory_id` frontmatter alone was not enough: the system could
      not tell a note it wrote from a note a human edited.
    * `hl_memory_projection_edits` records an EXTERNAL edit to a projection
      as a correction CANDIDATE — never an automatic overwrite.
    * `consolidation_settings` gains the thresholds that were hardcoded and
      the `MIN_AGE_DAYS` that was declared but never used.
    """
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_projections (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        family TEXT NOT NULL,
        path TEXT NOT NULL,
        revision TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        updated_at TEXT NOT NULL
    )""")
    connection.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_projections_memory'
                       ' ON hl_memory_projections(memory_id)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_projections_path'
                       ' ON hl_memory_projections(path)')
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_projection_edits (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        path TEXT NOT NULL,
        previous_revision TEXT,
        observed_revision TEXT,
        actor TEXT NOT NULL DEFAULT 'external',
        status TEXT NOT NULL DEFAULT 'candidate',
        created_at TEXT NOT NULL
    )""")
    connection.execute('CREATE INDEX IF NOT EXISTS idx_projection_edits_memory'
                       ' ON hl_memory_projection_edits(memory_id, created_at DESC)')
    for name, ddl in (
        ('episodic_similarity_threshold', 'REAL NOT NULL DEFAULT 0.80'),
        ('relational_trigger_threshold', 'REAL NOT NULL DEFAULT 0.70'),
        ('min_age_days', 'INTEGER NOT NULL DEFAULT 1'),
        ('time_proximity_days', 'INTEGER NOT NULL DEFAULT 30'),
        ('require_corroboration', 'INTEGER NOT NULL DEFAULT 1'),
    ):
        columns = {r[1] for r in connection.execute('PRAGMA table_info(consolidation_settings)')}
        if name not in columns:
            connection.execute(f'ALTER TABLE consolidation_settings ADD COLUMN {name} {ddl}')
    connection.commit()


def _upgrade_to_v53(connection):
    """MEM-AUD-10: recurring themes become durable, inspectable records.

    Before this, a theme was a transient event payload: it was never
    persisted, never linked back to the memories that produced it, and the
    event fired once per kind while the observation list kept accumulating —
    so the payload mixed kinds after the first iteration.
    """
    connection.execute("""CREATE TABLE IF NOT EXISTS hl_memory_themes (
        id TEXT PRIMARY KEY,
        theme TEXT NOT NULL,
        kinds TEXT NOT NULL DEFAULT '[]',
        summary TEXT NOT NULL,
        memory_ids TEXT NOT NULL DEFAULT '[]',
        occurrences INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""")
    connection.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_themes_theme'
                       ' ON hl_memory_themes(theme)')
    connection.execute('CREATE INDEX IF NOT EXISTS idx_memory_themes_status'
                       ' ON hl_memory_themes(status, updated_at DESC)')
    connection.commit()


def _upgrade_to_v54(connection):
    """MEM-AUD-13: verification status replaces arbitrary confidence.

    The spec says "avoid arbitrary model-generated confidence scores; use
    evidence classes and verification status". `hl_memories.confidence` was
    a numeric score written by a heuristic; new records carry an explicit
    verification status instead. The old column stays (schema compatibility
    for existing rows) but is no longer written.
    """
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in connection.execute(f'PRAGMA table_info({table})')}
        if columns and 'verification_status' not in columns:
            connection.execute(
                "ALTER TABLE " + table +
                " ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified'")
    connection.commit()


def _upgrade_to_v55(connection):
    """MEM-AUD-15 batch A / MEM-AT-09: origin on episodic + relational rows.

    The spec says assistant-generated suggestions and unverified claims are
    not user preferences or confirmed events. `hl_memories` carried an
    `origin` column; the episodic and relational families did not, so an
    assistant-claimed fact mirrored into episodic context stayed `observed`
    instead of being marked as an assistant claim.

    Values: user_stated | observed | assistant_generated | unknown.
    """
    for table in ('hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in connection.execute(f'PRAGMA table_info({table})')}
        if columns and 'origin' not in columns:
            connection.execute(
                "ALTER TABLE " + table +
                " ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown'")
    connection.commit()


def _upgrade_to_v56(connection):
    """MEM-AT-04: the retrieval audit records WHICH provider/model ran.

    The acceptance check is "same approved identity revision and eligible
    context are used; limitations are reported" across a provider change.
    Without the provider on the audit row, that cannot be checked at all.
    """
    columns = {r[1] for r in connection.execute(
        "PRAGMA table_info(hl_retrieval_audit)")}
    if columns:
        for name, kind in (('provider', 'TEXT'), ('model', 'TEXT'),
                           ('limitations', 'TEXT')):
            if name not in columns:
                connection.execute(
                    f"ALTER TABLE hl_retrieval_audit ADD COLUMN {name} {kind}")
    connection.commit()


def _build_registry():
    """Map target version -> upgrade function, failing loudly on drift.

    The ladder used to be 38 hand-maintained `if version < N` gates: adding
    _upgrade_to_vN without its gate left the upgrade as dead code and every
    real database silently behind. This registry is built once at import, so
    the failure surfaces in the first test run instead of on a user database:
      - SCHEMA_VERSION mentions a version with no _upgrade_to_vN -> RuntimeError
      - an _upgrade_to_vN exists beyond SCHEMA_VERSION           -> RuntimeError
    """
    registry = {}
    for target in range(2, SCHEMA_VERSION + 1):
        upgrade = globals().get(f'_upgrade_to_v{target}')
        if upgrade is None:
            raise RuntimeError(
                f'schema migration function _upgrade_to_v{target} is missing '
                f'but SCHEMA_VERSION={SCHEMA_VERSION}')
        registry[target] = upgrade
    stray = sorted(
        int(name[len('_upgrade_to_v'):]) for name in globals()
        if name.startswith('_upgrade_to_v') and name[len('_upgrade_to_v'):].isdigit()
        and int(name[len('_upgrade_to_v'):]) not in registry)
    if stray:
        raise RuntimeError(
            f'schema migration function(s) _upgrade_to_v{stray[0] if len(stray)==1 else stray} '
            f'defined beyond SCHEMA_VERSION={SCHEMA_VERSION}')
    return registry


_MIGRATIONS = _build_registry()
