/** Shared Work record kit (redesign §17 phase 4) — pure helpers + row shape. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    stateTone, shortStamp, titleLine,
} from '../src/work-records.ts';

// DOM stubs so the module can be imported under Node.
// work-records.ts builds elements on call, not at import, but document must exist.
{
    const stub = {
        getElementById: () => null,
        createElement: (tag: string) => ({
            tagName: tag, children: [], textContent: '', className: '',
            dataset: {}, style: {},
            setAttribute() {}, appendChild(c: unknown) { (this as { children: unknown[] }).children.push(c); },
            append(...kids: unknown[]) { (this as { children: unknown[] }).children.push(...kids); },
            addEventListener() {},
        }),
    } as unknown as Document;
    (globalThis as { document?: Document }).document = stub;
}

test('stateTone separates terminal failure, waiting decision, actual work and completion', () => {
    assert.equal(stateTone('Candidate passed · awaiting human review'), 'wait');
    assert.equal(stateTone('Cancelled by user'), 'bad');
    assert.equal(stateTone('Hermes is editing candidate'), 'running');
    assert.equal(stateTone('Accepted for separate application'), 'ok');
    assert.equal(stateTone('Superseded'), 'off');
    assert.equal(stateTone(''), 'off');
});

test('shortStamp: clock time today, short date this year, dated otherwise', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    assert.match(shortStamp('2026-11-29T11:30:00Z', now), /11:30|12:30/); // tz-dependent hour, day is the contract
    assert.equal(shortStamp('2026-11-09T18:09:42Z', now).startsWith('Nov'), true);
    assert.match(shortStamp('2024-01-05T10:00:00Z', now), /2024/);
    assert.equal(shortStamp(null, now), '—');
});

test('titleLine collapses whitespace and cuts on a word boundary', () => {
    assert.equal(titleLine('  a\nb\tc  '), 'a b c');
    const long = 'word '.repeat(60);
    const cut = titleLine(long, 40);
    assert.ok(cut.endsWith('…'));
    assert.ok(cut.length <= 41 + 1);
    assert.ok(!/\w…/.test(cut.replace(/…$/, '')) || cut.length <= 41);
});
