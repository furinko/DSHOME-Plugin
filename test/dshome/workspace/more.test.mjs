import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSessions } from '../../../src/dshome/workspace/model.mjs';
import { workspaceEn, workspaceZh } from '../../../src/dshome/workspace/locale.mjs';
import { css } from '../../../src/dshome/workspace/styles.mjs';

const source = file => readFile(new URL(`../../../src/dshome/${file}.mjs`, import.meta.url), 'utf8');

test('all widths use a single visible More trigger; docs, errors, stale feedback and progress stay outside the drawer', async () => {
  const ui = await source('workspace/index');
  const launch = ui.slice(ui.indexOf('function Launchers'), ui.indexOf('function Tools'));
  const drawer = ui.slice(ui.indexOf("drawer === 'more' &&"), ui.indexOf("drawer === 'layout' &&"));
  assert.deepEqual([...launch.matchAll(/\bbutton\('([^']+)'/g)].map(m => m[1]), ['moreTools']);
  assert.doesNotMatch(css, /ws-(wide|compact)/);
  assert.match(launch, /'aria-expanded': !!drawer/);
  for (const key of ['store.toggleTree', 'store.newNote', "'terminal'", "store.drawer('web')", "store.drawer('layout')"]) {
    assert.ok(drawer.includes(key), key);
  }
  assert.match(ui, /if \(!drawer && !feedback && !stale && !busy\) return null/);
  assert.match(ui, /'Escape'.*drawer/);
  assert.match(ui, /onExternal/);
  const frame = await source('ui/index');
  assert.match(frame, /workspace\.Tray, \{ sessionId, onExternal \}/);
  assert.match(frame, /workspace\.View, \{ sessionId, active: true \}/);
  for (const key of ['wsTerminalHint', 'wsWebHint']) {
    assert.match(workspaceZh[key], /返回聊天并打开/);
    assert.match(workspaceEn[key], /back to chat.*open/i);
  }
});

test('handoff only follows a confirmed native right pane, not a duplicate, rejected or stale request', async () => {
  const request = Promise.withResolvers();
  const manager = createSessions(() => ({
    openWeb: async url => { if (!url) throw { code: 'INVALID_URL' }; },
    openTerminal: () => request.promise, suspend() {}, dispose() {},
  }), () => ({ getItem: () => null }));
  const store = manager.session('A');
  store.start(); store.drawer('more'); store.newNote();
  const note = store.snapshot().selected;
  store.edit(note, 'draft');
  store.drawer('more');
  assert.equal(store.snapshot().drawer, 'more');
  assert.equal(store.isOpen(), true);
  assert.equal(manager.hasUnsaved('A'), true);
  const calls = [];
  const back = () => calls.push('chat');
  await store.external('web', '', back);
  assert.deepEqual(calls, []);
  assert.deepEqual(store.snapshot().feedback, { word: 'INVALID_URL', error: true });
  store.drawer('');
  assert.equal(store.snapshot().feedback?.word, 'INVALID_URL', 'closing tools cannot dismiss an error');
  await store.external('web', 'https://example.test/', back);
  assert.deepEqual(calls, ['chat']);
  const late = store.external('terminal', undefined, back);
  await store.external('terminal', undefined, back);
  store.stop(); store.start(); request.resolve(); await late;
  assert.deepEqual(calls, ['chat']);
  await store.external('terminal', undefined, back);
  assert.deepEqual(calls, ['chat', 'chat']);
  assert.equal(store.snapshot().tabs.find(doc => doc.id === note).text, 'draft');
  assert.equal(manager.hasUnsaved('A'), true);
  manager.dispose();
});
