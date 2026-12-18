import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge, mainSession } from '../../../src/dshome/entry/bridge.mjs';
import { createDocuments } from '../../../src/dshome/entry/documents.mjs';
import { readFile } from 'node:fs/promises';
import { turnPreviews, turnResults } from '../../../src/dshome/entry/turns.mjs';
import { createReminders, notification, switches } from '../../../src/dshome/entry/reminders.mjs';
import { zh, en } from '../../../src/dshome/entry/locale.mjs';
import { applyTextareaEdit } from '../../../src/workbench/textarea.mjs';
import { documentMatches } from '../../../src/workbench/editor-tools.mjs';
import { checkTarget } from '../../../scripts/build-dshome.mjs';
import { selection, stores } from './support.mjs';

const t = value => value;
const list = { action: 'list' }, answer = { ok: true, scenes: [], toolAvailable: true };
const wrap = value => ({ ok: true, value });
const edit = { action: 'edit', id: 'doc', expectedRevision: 5, rowIndex: 0, row: { qty: 20 } };

test('preview bars stay bounded; filtering and paging use the same loaded turn identities, newest first', () => {
  const data = Object.freeze(Array.from({ length: 25 }, (_, i) => Object.freeze({
    turn: i + 1, anchorKey: String(i), prompt: `提问 ${i}`, response: i === 24 ? '' : 'Draft'.repeat(i + 1),
  })));
  const { rows, more } = turnPreviews(data, '', 24);
  assert.equal(more, true);
  assert.equal(rows.length, 24);
  assert.equal(rows[0].row, data[24]);
  assert.equal(rows[0].bars[1], 0);
  assert.equal(rows[1].bars[1], 100);
  assert.ok(rows[1].bars[0] > 0 && rows[1].bars[0] < rows[1].bars[1]);
  assert.equal(turnPreviews(data, ' dRAFt ', 24).more, false);
  assert.equal(turnPreviews(data, ' draft ', 24).rows[0].row, data[23]);
  assert.equal(turnPreviews(data, '提问 0', 24).rows[0].row, data[0]);
  assert.equal(turnPreviews(data, '', 48).rows.at(-1).row, data[0]);
  assert.deepEqual(turnPreviews(data, 'absent', 24), { rows: [], more: false });
});

test('toolkit contract: localized excerpt lookup stays inside the loaded navigation index', async () => {
  for (const [words, name, jump] of [[zh, '工具箱', '定位摘要'], [en, 'Toolkit', 'Go to excerpt']]) {
    assert.equal(words.toolkit, name);
    assert.equal(words.jump, jump);
    assert.match(words.current, /已加载的摘要|loaded excerpts/);
    assert.match(words.current, /聊天导航条|chat rail/);
  }
  const items = Array.from({ length: 25 }, (_, i) => ({ turn: i + 1, prompt: 'excerpt', response: '' }));
  const result = turnResults(items, 'excerpt', 24);
  assert.equal(result.rows.length, 24);
  assert.equal(result.rows[0].row, items[24]);
  assert.equal(result.more, true);
  const src = await readFile(new URL('../../../src/dshome/entry/companion.mjs', import.meta.url), 'utf8');
  assert.match(src, /className: 'dswh-companion-label' \}, t\('toolkit'\)/);
  const turns = src.slice(src.indexOf('function Turns('), src.indexOf('function Office('));
  assert.match(turns, /useChat\(chat => chat\.navigation\.items\(\)\)/);
  assert.match(turns, /turnResults\(items, filter, limit\)/);
  assert.match(turns, /editorShortcut\(e\) === 'next'[^\n]*jump\(\)/);
  assert.match(turns, /const node = first\.current;[^}]*node\.parentElement\.open = true;\s*node\.focus\(\);\s*node\.scrollIntoView/);
  assert.match(turns, /h\('summary', \{ ref: index === 0 \? first : undefined \}/);
  assert.deepEqual(turns.match(/chat\.\w+\.\w+/g), ['chat.navigation.items']);
});

test('ambiguous or unmounted main session is never a destination', async () => {
  const ctx = stores(), panel = { activePanelId: null };
  assert.equal(mainSession(selection('A'), panel), 'A');
  for (const ids of [[], ['A', 'B']]) assert.equal(mainSession(selection(...ids), panel), null);
  for (const layout of [null, {}, { activePanelId: 'settings' }]) assert.equal(mainSession(selection('A'), layout), null);
  const bridge = createBridge(ctx, t);
  assert.equal((await bridge.run('A', list)).disconnected, true);
  let sent = 0;
  const release = bridge.bind({ run: () => { sent++; return wrap(answer); } });
  assert.equal((await bridge.run('B', list)).aborted, true);
  assert.equal((await bridge.run('A', edit, AbortSignal.abort())).aborted, true);
  ctx.layout.panelInfo.set({ activePanelId: 'settings' });
  assert.equal((await bridge.run('A', edit)).aborted, true);
  assert.equal(sent, 0);
  ctx.layout.panelInfo.set(panel);
  assert.deepEqual(await bridge.run('A', list), answer);
  assert.equal(sent, 1);
  release(); assert.equal(bridge.run.available(), false);
  bridge.dispose();
  for (const src of [ctx.sessions.list, ctx.layout.panelInfo, ctx.connection.generation]) assert.equal(src.size(), 0);
});

test('lease invalidation quarantines a late write after A → B → A, carrier change and teardown', async () => {
  for (const reason of ['switch', 'carrier', 'unmount', 'caller', 'dispose']) {
    const ctx = stores(), deferred = Promise.withResolvers(), bridge = createBridge(ctx, t);
    const caller = new AbortController();
    let signal, count = 0;
    const release = bridge.bind({ run(id, cmd, life) { signal = life; count++; return deferred.promise; } });
    const pending = bridge.run('A', edit, caller.signal);
    if (reason === 'switch') { ctx.sessions.list.set(selection('B')); ctx.sessions.list.set(selection('A')); }
    if (reason === 'carrier') ctx.connection.generation.set({ id: 2, host: { home: '/fixture' } });
    if (reason === 'unmount') release();
    if (reason === 'caller') caller.abort();
    if (reason === 'dispose') bridge.dispose();
    assert.equal(signal.aborted, true, reason);
    deferred.resolve(wrap({ ok: false, error: 'stale' }));
    const result = await pending;
    assert.equal(result.ok, false); assert.notEqual(result.error, 'stale');
    assert.equal(result.uncertain, true); assert.equal(count, 1);
    bridge.dispose();
  }
});

test('exact Gateway envelope; no history, wrong id, old revision or raw carrier errors accepted', async () => {
  const bridge = createBridge(stores(), t);
  let response;
  bridge.bind({ run: () => response });
  const scene = { id: 'doc', revision: 6, schemaVersion: 2, title: 'Fixture', fields: [{ key: 'qty', type: 'number', label: 'Qty' }],
    layout: { id: 'table', type: 'table' }, interactions: [], custom: [], metrics: [], rows: [{ qty: 20 }], rowIds: ['r1'], rowCount: 1, canUndo: true };
  response = wrap({ ok: true, scene });
  assert.deepEqual((await bridge.run('A', edit)).scene, scene);
  for (const patch of [{ id: 'wrong' }, { revision: 5 }, { revision: 7 }, { rowCount: 4 }, { rowIds: [] },
    { history: [] }, { rows: [{ qty: Infinity }] }]) {
    response = wrap({ ok: true, scene: { ...scene, ...patch } });
    assert.deepEqual(await bridge.run('A', edit), { ok: false, error: 'entryInvalid', uncertain: true });
  }
  response = wrap({ ok: false, error: 'conflict' });
  assert.deepEqual(await bridge.run('A', edit), response.value);
  response = { ok: false, error: { message: 'private error' } };
  assert.deepEqual(await bridge.run('A', edit), { ok: false, disconnected: true, uncertain: true, error: 'entryOffline' });
  response = answer;
  assert.equal((await bridge.run('A', list)).ok, false);
  bridge.dispose();
});

test('original local document, literal search, line endings, close confirmation and scope separation', async () => {
  const docs = createDocuments(t), scope = new AbortController();
  const original = new File(['\ufeffa.\r\nb.\r\n'], 'sample.txt');
  const a = await docs.open('A', original, scope.signal);
  const b = await docs.open('A', new File([], 'note'), scope.signal);
  assert.equal(docs.shelf('B').tabs.length, 0);
  assert.equal(docs.shelf('A').selected, b);
  assert.equal(docs.shelf('A').tabs[0], a);
  const text = applyTextareaEdit(a.doc.getSnapshot().text, '\ufeffa.\nc.\n');
  assert.equal(text, '\ufeffa.\r\nc.\r\n');
  assert.equal(documentMatches(text, '.').length, 2);
  a.doc.edit(text); assert.equal(docs.hasUnsaved(), true);
  await assert.rejects(a.doc.save(), { code: 'FS_READ_ONLY' });
  assert.equal(await docs.remove('B', a, () => true), false);
  assert.equal(await docs.remove('A', a, () => false), false);
  assert.equal(await docs.remove('A', a, () => true), true);
  assert.equal(docs.hasUnsaved(), false);
  assert.equal(await original.text(), 'a.\r\nb.\r\n');
  const pending = docs.open('A', original, scope.signal);
  scope.abort(); await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(docs.shelf('A').tabs.length, 1);
  docs.dispose(); assert.throws(() => docs.shelf('A'));
});

test('a new local snapshot cannot replace an intervening selection or edit', async () => {
  const docs = createDocuments(t), signal = new AbortController().signal;
  const open = name => docs.open('A', new File(['sample'], name), signal);
  const a = await open('a.txt'), b = await open('b.txt');
  const shelf = docs.shelf('A');
  const reading = open('c.txt');
  b.doc.edit('retained');
  await reading;
  assert.equal(shelf.selected, b);
  assert.equal(b.doc.getSnapshot().text, 'retained');
  const another = open('d.txt');
  shelf.selected = a;
  await another;
  assert.equal(shelf.selected, a);
  assert.equal(shelf.tabs.length, 4);
  assert.equal(docs.hasUnsaved(), true);
  docs.dispose();
});

test('local previews are bounded, binary and oversized text fail closed', async () => {
  const docs = createDocuments(t), signal = new AbortController().signal;
  const preview = await docs.open('A', new File(['bytes'], 'photo.png'), signal);
  assert.equal(preview.preview.kind, 'image'); assert.equal(preview.preview.blob.type, 'image/png');
  await assert.rejects(docs.open('A', new File(['x\0'], 'binary.txt'), signal), { code: 'FS_BINARY' });
  await assert.rejects(docs.open('A', new File([new Uint8Array(2097153)], 'large.txt'), signal), { code: 'FS_TOO_LARGE' });
  await assert.rejects(docs.open('A', new File(['not a zip'], 'file.docx'), signal), /Office/);
  for (const ext of ['SVG', 'pdf', 'zip']) await assert.rejects(docs.open('A', new File([], `file.${ext}`), signal), /unsupported/);
  assert.equal(docs.shelf('A').tabs.length, 1);
  docs.dispose();
});

test('six independent reminder options, no status contents or old preference writes; disposal removes listeners', () => {
  const ctx = stores(), status = ctx.uiSession.sessionStatus;
  const saved = new Map([['dshome-plugin.notify.v1', '{"notifyOnBackground":false,"private":"not copied"}']]);
  const browser = { localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) } };
  const alerts = createReminders(ctx, browser);
  const { prefs } = alerts.getSnapshot();
  assert.equal(switches.length, 6); assert.equal(prefs.notifyOnBackground, false);
  const ready = new Map([['A', { running: false }]]);
  assert.equal(notification(status.getSnapshot(), ready, 'B', prefs), null);
  assert.equal(notification(status.getSnapshot(), new Map(), 'A', prefs), null);
  status.set(ready); assert.equal(alerts.getSnapshot().event, 'notifyOnTurnCompletion');
  status.set(new Map([['A', { pendingInteraction: { key: '1', kind: 'approval', text: 'secret' } }]]));
  assert.equal(alerts.getSnapshot().event, 'notifyOnApproval');
  alerts.change('enabled', false);
  status.set(new Map([['A', { pendingInteraction: { key: '2', kind: 'question' } }]]));
  assert.equal(alerts.getSnapshot().event, null);
  assert.match(saved.get('dshome-plugin.notify.v1'), /not copied/);
  assert.doesNotMatch(saved.get('dshome-plugin.notify.v2'), /private|secret/);
  assert.deepEqual(Object.keys(zh), Object.keys(en));
  alerts.dispose();
  assert.equal(status.size() + ctx.connection.generation.size(), 0);
});

test('unsafe build destinations rejected before writing', async () => {
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  for (const path of [undefined, 'relative', repo, join(repo, 'src/unsafe'), join(repo, 'bundle/alternate')]) {
    await assert.rejects(checkTarget(path), /绝对目录|禁止写入|拒绝覆盖/);
  }
});
