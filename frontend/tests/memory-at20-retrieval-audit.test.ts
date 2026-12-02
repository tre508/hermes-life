/**
 * MEM-AT-20 — user inspection of what the model was told.
 *
 * Acceptance check: "A retained memory can be traced, corrected and
 * suppressed through supported controls without editing unrelated history."
 *
 * The Knowledge workspace is the user-facing surface for that: a retrieval
 * audit panel lists each retrieval and traces it to the memory ids,
 * revisions, evidence class, origin and source anchor; the memory controls
 * panel can CORRECT a memory (supersede with a rationale), suppress it and
 * delete it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, '..');
const read = (...parts: string[]) => readFileSync(join(frontend, ...parts), 'utf8');

const knowledge = read('src', 'knowledge-workspace.ts');
const html = read('index.html');

test('the retrieval audit panel exists in the Knowledge workspace', () => {
  assert.match(html, /id="retrieval-audit-block"/);
  assert.match(html, /id="retrieval-audit-list"/);
  assert.match(html, /id="retrieval-audit-detail"/);
  assert.match(html, /id="retrieval-audit-refresh"/);
});

test('the panel reads the real retrieval-audit endpoint', () => {
  assert.match(knowledge, /\/api\/memory\/retrieval-audit\?limit=25/);
});

test('a retrieval can be TRACED to its memory ids, revisions, evidence and origin', () => {
  assert.match(knowledge, /async function loadRetrievalAudit/);
  assert.match(knowledge, /async function showRetrievalTrace/);
  assert.match(knowledge, /rev\.origin/);
  assert.match(knowledge, /rev\.evidence_class/);
  assert.match(knowledge, /rev\.source_anchor/);
  assert.match(knowledge, /rev\.revision/);
});

test('the trace names the identity revision that was in force', () => {
  assert.match(knowledge, /Identity revision: \$\{audit\.identity_revision\}/);
});

test('a memory can be CORRECTED from the same surface, by superseding it', () => {
  assert.match(knowledge, /controlButton\('Correct'/);
  assert.match(knowledge, /\/api\/memories'/);
  assert.match(knowledge, /supersedes: mem\.id/);
  assert.match(knowledge, /rationale/);
});

test('suppression and deletion remain available on the same surface', () => {
  assert.match(knowledge, /controlButton\('Suppress'/);
  assert.match(knowledge, /controlButton\('Delete'/);
  assert.match(knowledge, /\/api\/memory\/suppress'/);
  assert.match(knowledge, /\/api\/memory\/delete'/);
});

test('the audit panel loads when Knowledge is opened', () => {
  assert.match(knowledge, /void loadRetrievalAudit\(\)/);
});
