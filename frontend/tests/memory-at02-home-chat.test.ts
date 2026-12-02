/**
 * MEM-AT-02 — Home to Chat.
 *
 * Acceptance check: "Same thread, identity and memory pipeline; finishing
 * Home does not delete history or cancel authorized work."
 *
 * The Home panel is NOT a second chat: it hosts the ONE #hermes-chat-root
 * through hostChatRootIn, so the thread, the identity block and the memory
 * pipeline are literally the same objects. Finishing Home releases the slot
 * only — it must not cancel a running task and must not delete the
 * conversation from history.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const frontend = join(here, '..');
const read = (...parts: string[]) => readFileSync(join(frontend, ...parts), 'utf8');

const home = read('src', 'home-conversation.ts');
const chat = read('src', 'hermes-chat.ts');
const slot = read('src', 'home-slot.ts');
const html = read('index.html');

test('Home hosts the ONE chat root — not a second chat instance', () => {
  // The panel moves the connected node; it never clones or rebuilds it.
  assert.match(home, /import \{ hostChatRootIn \} from '\.\/hermes-chat\.ts';/);
  assert.match(home, /hostChatRootIn\(showPanel && body \? body : null\)/);
  // The chat root exists exactly once in the chat module.
  const roots = chat.match(/document\.createElement\('div'\);root\.id='hermes-chat-root'/g) || [];
  assert.equal(roots.length, 1, 'exactly one chat root is created');
});

test('Home carries the canonical thread id in the slot', () => {
  assert.match(slot, /hl-home-conversation/);
  assert.match(home, /setHomeThread\(''\)/);
});

test('finishing Home releases the slot WITHOUT cancelling or deleting', () => {
  const finish = home.slice(home.indexOf('function finish()'), home.indexOf('function sync()'));
  assert.ok(finish.length > 0, 'finish() exists');
  assert.ok(!/\/cancel\b/.test(finish), 'finishing Home must not cancel a task');
  assert.ok(!/method:\s*'DELETE'/.test(finish), 'finishing Home must not delete history');
  assert.ok(!/removeItem\(/.test(finish), 'finishing Home must not erase the stored conversation');
  // It releases the slot and re-homes the chat root — that is all.
  assert.match(finish, /setHomeThread\(''\)/);
  assert.match(finish, /sync\(\)/);
});

test('resuming from Home opens the SAME conversation in Chat', () => {
  assert.match(home, /hermes:open-in-chat', \{ detail: \{ conversation_id: slot \} \}/);
});

test('the identity and memory pipeline belong to the one chat module', () => {
  // The persona/memory assembly lives in hermes-chat.ts's single pipeline;
  // Home has no second copy of it.
  assert.ok(!/identity_revision|learned_profile|memory_context/.test(home),
    'Home must not assemble its own identity or memory context');
  assert.ok(!/createElement\('div'\);root\.id='hc-panel'/.test(home),
    'Home must not build a second chat panel');
  assert.match(html, /id="home-conversation-host"/);
});
