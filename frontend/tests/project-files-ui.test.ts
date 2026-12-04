// Tests the project files UI: project listing and selection, registration, creation, uploads, open/edit/save with a staleness guard, and attach moved to the context menu.


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const src = join(import.meta.dirname, '..', 'src');
const ui = readFileSync(join(src, 'project-tab.ts'), 'utf8');
const css = readFileSync(join(src, 'workspace-panels.css'), 'utf8');

test('the workspace drawer lists registered projects and can select one', () => {
    assert.match(ui, /projectList\.id='hc415-project-list'/);
    assert.match(ui, /renderProjectList\(\)/);
    assert.match(ui, /hc415-project-select/);
    assert.match(css, /#hc415-project-list/);
});

test('registration: candidate directories from /api/projects/roots, one click to register', () => {
    assert.match(ui, /'\/api\/projects\/roots'/);
    assert.match(ui, /regList\.id='hc415-register-list'/);
    assert.match(ui, /regName\.id='hc415-register-name'/);


    assert.match(ui, /const root=pasted\|\|chosenRoot/);
    assert.match(ui, /await post\('\/api\/projects',\{name,host_path:root\}\)/);

    assert.match(ui, /slugify/);
    assert.match(css, /#hc415-register-list/);


    assert.match(ui, /hc415-register-path/);
    assert.match(css, /#hc415-register-path/);
});

test('create: a brand-new project is one name away (directory + README; git optional)', () => {
    assert.match(ui, /'＋ Create'/);


    assert.match(ui, /hc415-create-git/);
    assert.match(ui, /await post\('\/api\/projects\/create',\{name,git:createGit\.checked\}\)/);
    assert.match(ui, /Created '\+name\+' — directory and README are ready/);
});

test('upload: local files land IN the project workspace via the write endpoint', () => {
    assert.match(ui, /sbInput\.type='file';sbInput\.multiple=true/);
    assert.match(ui, /sbInput\.click\(\)/);
    assert.match(ui, /await putFile\(f\.name,new TextDecoder\(\)\.decode\(buf\)\)/);
    assert.match(ui, /MAX_UPLOAD_BYTES=1_000_000/, 'mirrors the server cap');
    assert.match(ui, /looks binary/, 'binary uploads are refused client-side');
    assert.match(ui, /window\.confirm\(f\.name\+' already exists/, 'overwrite is confirmed');
});

test('open/edit/save: the preview has an editor and saves via PUT with a staleness guard', () => {
    assert.match(ui, /sbEditor\.id='hc415-file-editor'/);
    assert.match(ui, /sbEditBtn\.onclick=/);
    assert.match(ui, /sbSaveBtn\.onclick=/);
    assert.match(ui, /method:'PUT'/);
    assert.match(ui, /expected_mtime/);
    assert.match(ui, /Saved '\+state\.path\+' — uncommitted/);
    assert.match(css, /#hc415-file-editor/);
    assert.match(css, /\.hc415-preview-head/);
});

test('clicking a file OPENS it; attach moves to the context menu (no permanent row button)', () => {
    assert.match(ui, /row\.onclick=\(\)=>\{void openFile\(node\.path\)\}/);


    assert.match(ui, /items\.push\(item\(attached\.has\(path\)\?'Detach':'Attach',\(\)=>\{void toggleFile\(path\)\}\)\)/);
    assert.doesNotMatch(ui, /const attach=button\(attached\.has\(node\.path\)\?'✓':'⊕'/);

    assert.doesNotMatch(ui, /const row=document\.createElement\('button'\);row\.type='button';/);
    assert.match(ui, /row\.setAttribute\('role','button'\)/);

    assert.doesNotMatch(ui, /sbPreview\.textContent=f\.content;sbPreview\.setAttribute\('aria-label'/);
});
