/**
 * UUX-004F — Layout and scrolling after isolation (structural gate).
 *
 * Static checks over the shipped CSS/HTML that encode the acceptance
 * criteria: one canonical .work-grid, per-panel scroll scoping, no
 * superseded .work-management stack, context stays accessible at
 * narrow widths (not display:none), composer pinned, and the five
 * exclusive workview panels in the document.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '../src/unified-layout.css'), 'utf8');
const html = readFileSync(join(here, '../index.html'), 'utf8');

test('exactly one canonical .work-grid rule remains (no superseded duplicates)', () => {
    // Strip @media blocks: responsive overrides may legitimately restate
    // the selector; the base definition must exist exactly once.
    const base = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, '');
    const definitions = base.match(/\.work-grid\s*\{/g) ?? [];
    assert.equal(definitions.length, 1, `expected one base .work-grid definition, found ${definitions.length}`);
    // And it is scoped to the Tasks panel — never a bare #app-wide rule.
    assert.doesNotMatch(base, /#app \.work-grid \{/);
    assert.match(css, /#workview-tasks \.work-grid \{/);
});

test('tasks grid stretches columns so inner panels can own their scroll', () => {
    const block = css.slice(css.indexOf('#workview-tasks .work-grid {'));
    const rule = block.slice(0, block.indexOf('}'));
    assert.match(rule, /align-items:\s*stretch/);
    assert.match(rule, /min-height:\s*0/);
});

test('task list scrolls independently; page does not scroll under Work', () => {
    assert.match(css, /#workview-tasks \.work-list \{[^}]*overflow-y:\s*auto/);
    assert.match(css, /#workspace-work \{[^}]*overflow:\s*hidden/);
    assert.match(css, /#workview-tasks:not\(\[hidden\]\) \{[^}]*overflow:\s*hidden/);
});

test('context column keeps its own scroll and never crushes task content', () => {
    assert.match(css, /#workview-tasks \.work-context \{[^}]*overflow-y:\s*auto/);
});

test('composer stays pinned: shell fills, thread scrolls, composer does not shrink away', () => {
    assert.match(css, /#task-detail-container:not\(\[hidden\]\) \{[^}]*flex:\s*1 1 auto/);
    assert.match(css, /\.task-composer-host \{[^}]*flex:\s*0 0 auto/);
    assert.match(css, /\.task-thread-host \{[^}]*overflow-y:\s*auto/);
});

test('narrow viewport keeps approval controls accessible (context moves below, not hidden)', () => {
    const mq = css.slice(css.indexOf('@media (max-width: 1500px)'));
    const narrow = mq.slice(0, mq.indexOf('@media (max-width: 1100px)'));
    assert.ok(narrow.length > 0, '1500px breakpoint exists');
    assert.doesNotMatch(narrow, /\.work-context \{[^}]*display:\s*none/, 'context must not be display:none at ≤1500px');
    assert.match(narrow, /\.work-context \{[^}]*max-height:\s*240px/);
});

test('mobile breakpoint stacks columns and caps the thread so the composer stays reachable', () => {
    const mq = css.slice(css.indexOf('@media (max-width: 1100px)'));
    assert.ok(mq.length > 0, '1100px breakpoint exists');
    assert.match(mq, /\.task-thread-host \{[^}]*max-height:\s*50vh/);
    assert.match(mq, /\.work-list \{[^}]*max-height:\s*40vh/);
});

test('superseded .work-management stack is gone from CSS and HTML', () => {
    assert.doesNotMatch(css, /\.work-management/);
    assert.doesNotMatch(html, /work-management/);
});

test('nine exclusive workview panels + outlet exist in the document', () => {
    for (const id of ['workview-outlet', 'workview-overview', 'workview-portfolio', 'workview-discoveries', 'workview-goals', 'workview-plans', 'workview-tasks', 'workview-builds', 'workview-reviews', 'workview-results']) {
        assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
    }
    // Only the Tasks panel ships visible by default; the rest are hidden.
    const panels = html.match(/<section id="workview-[a-z]+" class="workview-panel"[^>]*>/g) ?? [];
    assert.equal(panels.length, 9);
    const hiddenCount = panels.filter(p => p.includes('hidden')).length;
    assert.equal(hiddenCount, 8, 'exactly eight panels start hidden');
});

test('Work shell: vertical grouped sidebar + one main column (redesign §2/§3)', () => {
    // Sidebar nav is INSIDE the aside; the main column wraps header + outlet.
    const asideAt = html.indexOf('<aside id="work-sidebar"');
    const navAt = html.indexOf('<nav id="work-subnav"');
    const mainAt = html.indexOf('<div id="work-main"');
    const outletAt = html.indexOf('<div id="workview-outlet"');
    assert.ok(asideAt !== -1, 'sidebar aside exists');
    assert.ok(mainAt !== -1, 'main column exists');
    assert.ok(navAt > asideAt && navAt < mainAt, 'nav lives inside the sidebar, before the main column');
    assert.ok(outletAt > mainAt, 'the outlet lives inside the main column');
    // §2 groups present in the sidebar, in order.
    const sidebar = html.slice(asideAt, mainAt);
    const groups = ['Intelligence', 'Planning', 'Execution', 'Outcomes'].map(g => sidebar.indexOf(`>${g}</div>`));
    assert.ok(groups.every(g => g !== -1), 'all four group labels exist');
    assert.ok(groups.every((g, i) => i === 0 || g > groups[i - 1]), 'groups appear in Intelligence→Planning→Execution→Outcomes order');
    // Every §2 destination is a data-workview button in the sidebar.
    for (const view of ['overview', 'portfolio', 'discoveries', 'goals', 'plans', 'tasks', 'builds', 'reviews', 'results']) {
        assert.match(sidebar, new RegExp(`data-workview="${view}"`), `sidebar missing ${view}`);
    }
    // §3 shared toolbar row exists and starts hidden (populated in phase 4).
    assert.match(html, /<div id="work-toolbar" class="work-toolbar" hidden>/);
});

test('global Work panels (Overview/Portfolio/Discoveries/Goals/Plans/Builds/Reviews/Results) own their scroll', () => {
    assert.match(css, /#workview-overview:not\(\[hidden\]\),/);
    assert.match(css, /#workview-discoveries:not\(\[hidden\]\),[^}]*overflow-y:\s*auto/);
    assert.match(css, /#workview-goals:not\(\[hidden\]\),/);
    assert.match(css, /#workview-plans:not\(\[hidden\]\),/);
    assert.match(css, /#workview-builds:not\(\[hidden\]\),/);
    assert.match(css, /#workview-reviews:not\(\[hidden\]\),/);
    assert.match(css, /#workview-results:not\(\[hidden\]\)\s*\{[^}]*overflow-y:\s*auto/);
});

test('single Command Centre identity: one #primary-nav, one #game, seven roles/eight rooms untouched', () => {
    assert.equal((html.match(/id="primary-nav"/g) ?? []).length, 1);
    assert.equal((html.match(/id="game"/g) ?? []).length, 1);
    const roomLinks = html.match(/data-hc-room="/g) ?? [];
    assert.equal(roomLinks.length, 8, 'eight physical room shortcuts');
});
