import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSessions } from '../../../src/dshome/workspace/model.mjs';
import { encodeLayout, presets } from '../../../src/dshome/workspace/layout.mjs';
import { workspaceEn, workspaceZh } from '../../../src/dshome/workspace/locale.mjs';
import { css } from '../../../src/dshome/workspace/styles.mjs';

const source = file => readFile(new URL(`../../../src/dshome/${file}.mjs`, import.meta.url), 'utf8');

test('only project files launch directly; narrow label and independent recovery survive', async () => {
  const ui = await source('workspace/index');
  const launch = ui.slice(ui.indexOf('function Launchers'), ui.indexOf('function Tools'));
  assert.deepEqual([...launch.matchAll(/\bbutton\('([^']+)'/g)].map(m => m[1]), ['project']);
  assert.match(launch, /onReveal\?\.\(\); void store.revealFiles\(/);
  assert.doesNotMatch(ui, /moreTools|backTools|closeTools|store.external\(|function Web|ws-tray-body|onExternal/);
  const compact = css.slice(css.indexOf('@container dswh-work (max-width:649px)'), css.indexOf('.dshome-ws {'));
  assert.match(compact, /button \.ws-short \{ display:inline/);
  assert.match(compact, /button > svg \{ display:none/);
  assert.doesNotMatch(compact, /last-of-type|small[^{}]*\{[^}]*(?:clip-path|position:absolute)/);
  assert.match(launch, /dirty && h\('small', \{ role: 'status'/);
  for (const [dict, labels] of [[workspaceZh, ['文件', '便笺', '未保存']], [workspaceEn, ['Files', 'Note', 'Unsaved']]]) {
    assert.deepEqual([dict.wsFiles, dict.wsNote, dict.wsDirty], labels);
  }
  assert.match(css, /data-pane=files/);
  assert.match(css, /data-pane=editor/);
  assert.match(css, /forced-colors:active/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(css, /490px/);
  assert.match(ui, /if \(!feedback && !receipt && !stale && !busy\) return null/);
  assert.match(ui, /button\('reconnect', 'refresh', store.reconnect/);
  assert.match(ui, /store.dismissReceipt/);
  assert.match(ui, /!!busy && h\('progress'/);
  assert.match(ui, /!!selected && h\(Editor/);
  assert.match(await source('workspace/editor'), /if \(!doc\) return null;[^]*?h\(FileLayout, \{ store, state \},[^]*?className: 'ws-tabs'/);
  assert.match(ui, /className: 'ws-layout-tools' \}, children,\s*button\('layout', 'layout'/);
  assert.match(css, /\.ws-layout-tools \{ display:flex;[^}]*align-items:center/);
  assert.match(css, /\.ws-tabs \{[^}]*flex:1; overflow:auto/);
  assert.match(ui, /'Escape'.*expanded.*composing/);
  assert.match(ui, /trigger.current.focus\(\)/);
  assert.match(ui, /createRef.current/);
  assert.match(ui, /onFocus: store.cancelOpen/);
  assert.match(ui, /className: 'ws-layout', onFocusCapture: \(\) => store.resumeDocument\(state.selected\)/);
  assert.match(await source('workspace/editor'), /className: 'ws-tabs',[^}]*onKeyDown: moveButton/);
  const frame = await source('ui/index');
  assert.match(frame, /workspace\.Tray, \{ sessionId \}/);
  assert.match(frame, /workspace\.View, \{ sessionId, active: true \}/);
  assert.match(frame, /reveal\('docs'\)/);
  for (const dict of [workspaceZh, workspaceEn]) for (const key of ['wsMoreTools','wsBackTools','wsToolsHint','wsTerminalHint','wsWebHint']) {
    assert.equal(dict[key], undefined);
  }
});

test('closing the last document retires layout and cancels late imports without hiding the tree', async () => {
  const manager = createSessions(() => ({ suspend() {}, dispose() {} }), () => ({ getItem: () => null }));
  const store = manager.session('A');
  store.start(); await store.revealFiles(); store.newNote();
  const note = store.snapshot().selected;
  store.drawer('layout'); store.select(note);
  assert.equal(store.snapshot().drawer, '');
  store.drawer('layout');
  const pending = Promise.withResolvers();
  const hidden = encodeLayout(presets.focus);
  const reading = store.importLayout({ size: hidden.length, text: () => pending.promise });
  assert.equal(store.snapshot().importing, true);
  store.close(store.snapshot().selected);
  assert.equal(store.snapshot().drawer, '');
  assert.equal(store.snapshot().importing, false);
  pending.resolve(hidden); await reading;
  assert.deepEqual(store.snapshot().layout, presets.split);
  assert.equal(store.snapshot().feedback, null);
  assert.equal(store.snapshot().tree, true);
  manager.dispose();
});

test('visible file tools and shortcuts reference paired translations', async () => {
  for (const file of ['workspace/index', 'workspace/editor']) {
    const ui = await source(file);
    for (const [, word] of ui.matchAll(/\b(?:button|tr)\('([^']+)'/g)) {
      const key = `ws${word[0].toUpperCase()}${word.slice(1)}`;
      assert.ok(workspaceEn[key] && workspaceZh[key], `${file}: ${word}`);
    }
  }
  assert.match(workspaceZh.wsLayoutHint, /不含聊天或草稿/);
  assert.match(workspaceEn.wsLayoutHint, /No chats or drafts/);
  for (const key of ['wsTerminalDelivered', 'wsWebDelivered', 'wsCheckFirst', 'wsFinishCompare', 'wsUnchanged']) {
    assert.ok(workspaceZh[key] && workspaceEn[key], key);
  }
  assert.match(workspaceZh.wsMatchLimit, /前 10000/);
  assert.match(workspaceEn.wsMatchLimit, /First 10000/);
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

test('only new studio input revokes an in-flight auto-return; launch capture and other sessions do not', async () => {
  const frame = await source('ui/index');
  assert.match(frame, /const stay = workspace\.session\(id\)\?\.cancelAutoLeave/);
  const section = frame.slice(frame.indexOf("h('section', { className: 'dswh-work dh-studio'"), frame.indexOf('surface({ sessionId: id,'));
  assert.match(section, /onPointerDownCapture: stay, onKeyDownCapture: stay/);
  assert.doesNotMatch(section, /on(?:Focus|Blur)|preventDefault|stopPropagation/);
  for (const action of ['terminal', 'web']) {
    for (const changed of [false, true]) {
      const request = Promise.withResolvers();
      const send = () => request.promise;
      const manager = createSessions(() => ({ openTerminal: send, openWeb: send, suspend() {}, dispose() {} }), () => ({ getItem: () => null }));
      const store = manager.session('A');
      store.start();
      let exits = 0;
      const stay = store.cancelAutoLeave;
      stay(); // capture on the initiating button precedes its click
      const pending = store.external(action, action === 'web' ? 'https://example.test/' : undefined, () => exits++);
      manager.session('B').cancelAutoLeave();
      const before = store.snapshot();
      if (changed) stay(); // e.g. switch to the scene or open the toolkit
      assert.equal(store.snapshot(), before);
      request.resolve(); await pending;
      assert.equal(exits, changed ? 0 : 1);
      assert.equal(store.snapshot().receipt, changed ? `${action}Delivered` : '');
      manager.dispose();
    }
  }
});

for (const action of ['terminal', 'web']) {
  test(`${action}: only the still-wanted handoff returns to chat, even if the same drawer is reopened`, async () => {
    const drawer = action === 'web' ? 'web' : 'more';
    for (const change of ['none', 'dismiss', 'switchBack', 'note', 'focus', 'edit', 'files', 'error']) {
      const request = Promise.withResolvers();
      let calls = 0, closes = 0;
      const send = () => { calls++; return request.promise; };
      const manager = createSessions(() => ({ openTerminal: send, openWeb: send,
        list: async () => ({ root: '/root', path: '', entries: [] }), suspend() {}, dispose() {} }), () => ({ getItem: () => null }));
      const store = manager.session('A');
      store.start(); store.newNote();
      const id = store.snapshot().selected;
      store.edit(id, 'first'); store.drawer(drawer);
      const launch = () => store.external(action, action === 'web' ? 'https://example.test' : undefined, () => closes++);
      const job = launch();
      if (change === 'dismiss') store.drawer('');
      if (change === 'switchBack') { store.drawer('layout'); store.drawer(drawer); }
      if (change === 'note') { store.drawer(''); store.newNote(); store.edit(store.snapshot().selected, 'new'); }
      if (change === 'focus') store.resumeDocument(id);
      if (change === 'edit') store.edit(id, 'later');
      if (change === 'files') await store.revealFiles();
      if (change === 'error') store.report('DENIED', true);
      await launch();
      assert.equal(calls, 1, change);
      const before = store.snapshot();
      request.resolve(); await job;
      const after = store.snapshot();
      assert.equal(closes, change === 'none' ? 1 : 0, change);
      assert.equal(after.external, '');
      assert.equal(after.drawer, before.drawer);
      assert.equal(after.tabs, before.tabs);
      if (change !== 'none') {
        assert.equal(after.receipt, `${action}Delivered`);
        assert.equal(after.feedback, before.feedback);
        store.dismissReceipt();
        assert.equal(store.snapshot().receipt, '');
        assert.equal(store.snapshot().feedback, before.feedback);
      }
      manager.dispose();
    }
  });
}

test('late rejection does not dismiss the workspace or replace a newer failure', async () => {
  const request = Promise.withResolvers();
  const manager = createSessions(() => ({ openTerminal: () => request.promise, suspend() {}, dispose() {} }), () => ({ getItem: () => null }));
  const store = manager.session('A');
  store.start(); store.drawer('more');
  const job = store.external('terminal', undefined, () => assert.fail('rejected handoff'));
  store.drawer(''); store.report('draftLimit', true);
  request.reject({ code: 'DENIED' }); await job;
  assert.equal(store.snapshot().external, '');
  assert.equal(store.snapshot().feedback.word, 'draftLimit');
  assert.equal(store.snapshot().receipt, '');
  manager.dispose();
});
