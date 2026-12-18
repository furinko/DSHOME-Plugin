import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessions, canSave, unsaved } from '../../../src/dshome/workspace/model.mjs';
import { decodeLayout, encodeLayout, presets } from '../../../src/dshome/workspace/layout.mjs';
import { workspaceEn, workspaceZh } from '../../../src/dshome/workspace/locale.mjs';
import { createWorkspaceAdapter } from '../../../src/dshome/adapters/index.mjs';
import { shouldFocus } from '../../../src/dshome/workspace/editor.mjs';

const fail = code => { throw Object.assign(Error('provider detail'), { code }); };
const read = (path, text = 'base', version = 'v1', root = '/project') => ({ path, text, version, root });
const folder = (path = '', entries = [], root = '/project') => ({ path, root, entries });
const entry = (path, kind = 'file') => ({ name: path.split('/').at(-1), path, kind });
const active = store => store.snapshot().tabs.find(doc => doc.id === store.snapshot().selected);
const setup = (overrides = {}) => {
  const data = new Map(), calls = [];
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const manager = createSessions(id => {
    calls.push(['create', id]);
    return {
      async read(path) { calls.push(['read', id, path]); return read(path); },
      async list(path) { calls.push(['list', id, path]); return folder(path); },
      async save(path, text, version) { calls.push(['save', id, path, text, version]); return read(path, text, 'v2'); },
      async openTerminal() { calls.push(['terminal', id]); },
      async openWeb(url) { calls.push(['web', id, url]); },
      suspend() { calls.push(['pause', id]); }, dispose() { calls.push(['dispose', id]); },
      ...overrides,
    };
  }, () => storage);
  const store = manager.session('A');
  const leave = store.start();
  return { manager, store, leave, data, calls };
};

test('direct reveal switches panes without replaying discovery, duplicate opens or losing notes', async () => {
  const pending = Promise.withResolvers(), reads = [];
  const { store, calls } = setup({ read(path) { reads.push(path); return pending.promise; } });
  store.newNote();
  const note = active(store);
  store.edit(note.id, 'unfinished');
  assert.equal(store.snapshot().pane, 'editor');
  store.drawer('layout');
  const first = store.revealFiles();
  store.revealFiles();
  await first;
  assert.equal(store.snapshot().pane, 'files');
  assert.equal(store.snapshot().drawer, '');
  const job = store.open('readme');
  await store.open('readme');
  assert.deepEqual(reads, ['readme']);
  pending.resolve(read('readme'));
  await job;
  assert.equal(store.snapshot().pane, 'editor');
  store.revealFiles();
  assert.equal(store.snapshot().pane, 'files');
  assert.deepEqual(calls, [['create', 'A'], ['list', 'A', '']]);
  store.select(note.id);
  assert.equal(store.snapshot().pane, 'editor');
  store.resumeFiles();
  assert.equal(store.snapshot().pane, 'files');
  store.resumeDocument(note.id);
  assert.equal(store.snapshot().pane, 'editor');
  assert.equal(active(store).text, 'unfinished');
});

test('resuming path input cancels a late open without replacing search text or the current pane', async () => {
  const pending = Promise.withResolvers();
  const { store } = setup({ read: () => pending.promise });
  store.newNote();
  const note = active(store);
  await store.revealFiles();
  const job = store.open('late');
  store.cancelOpen();
  store.query('新');
  pending.resolve(read('late'));
  await job;
  assert.equal(store.snapshot().pane, 'files');
  assert.equal(store.snapshot().query, '新');
  assert.equal(store.snapshot().opening, '');
  assert.equal(active(store), note);
});

test('a rejected listing is not replayed on reveal and an explicit retry can recover', async () => {
  let count = 0;
  const { store } = setup({ list: () => ++count === 1 ? fail('DENIED') : folder() });
  await store.revealFiles();
  await store.revealFiles();
  assert.equal(store.snapshot().feedback.word, 'DENIED');
  assert.equal(count, 1);
  await store.browse();
  assert.equal(store.snapshot().feedback, null);
  assert.equal(count, 2);
});

test('canvas allocates only actual file modules; layout settings and idle tools never reserve a pane', async () => {
  const { store, calls } = setup();
  assert.equal(store.isOpen(), false);
  store.layout('set', presets.review);
  store.layout('save');
  store.layout('restore');
  assert.equal(store.isOpen(), false);
  assert.deepEqual(calls, []);
  await store.toggleTree();
  assert.equal(store.isOpen(), true);
  assert.equal(store.snapshot().tree, true);
  assert.equal(store.snapshot().tabs.length, 0);
  assert.deepEqual(calls, [['create', 'A'], ['list', 'A', '']]);
  store.toggleTree();
  assert.equal(store.isOpen(), false);
  store.newNote();
  assert.equal(store.snapshot().tree, false);
  assert.equal(store.isOpen(), true);
  const note = active(store);
  store.edit(note.id, 'scene annotations');
  await store.toggleTree();
  assert.equal(calls.length, 2, 'reopening a cached tree does not replay its request');
  await store.open('report.md');
  assert.equal(store.snapshot().tabs.length, 2);
  store.toggleTree();
  assert.equal(store.isOpen(), true);
  store.close(active(store).id);
  assert.equal(active(store).text, 'scene annotations');
  store.close(note.id);
  assert.equal(store.isOpen(), true, 'cancelled close must keep the draft on screen');
  store.close(note.id, store.snapshot().discard);
  assert.equal(store.isOpen(), false);
});

test('utility trays never allocate an editor, replay a URL, or apply a dismissed import', async () => {
  const { store, calls, leave } = setup();
  for (const drawer of ['more', 'web', 'layout']) {
    store.drawer(drawer);
    assert.equal(store.snapshot().drawer, drawer);
    assert.equal(store.isOpen(), false);
  }
  const pending = Promise.withResolvers();
  const job = store.importLayout({ size: 100, text: () => pending.promise });
  store.drawer('');
  pending.resolve(encodeLayout(presets.review));
  await job;
  assert.equal(store.snapshot().drawer, '');
  assert.deepEqual(store.snapshot().layout, presets.split);
  assert.equal(store.snapshot().importing, false);
  store.drawer('web');
  leave(); store.start();
  assert.equal(store.snapshot().drawer, '');
  assert.equal(store.isOpen(), false);
  assert.deepEqual(calls, []);
});

test('delayed file receipts never steal scene/chat focus; explicit note and tab actions can focus', async () => {
  const pending = Promise.withResolvers();
  const { store, leave } = setup({ read: () => pending.promise });
  const source = Symbol('file click'), trigger = Symbol('file button');
  const origin = { source, trigger };
  const opening = store.open('file', source);
  const scene = Symbol('scene field'), chat = Symbol('composer');
  assert.equal(store.snapshot().focus, null);
  pending.resolve(read('file'));
  await opening;
  const request = store.snapshot().focus;
  assert.equal(shouldFocus(request, origin, scene), false);
  assert.equal(shouldFocus(request, origin, chat), false);
  assert.equal(shouldFocus(request, null, trigger), false);
  assert.equal(shouldFocus(request, { trigger, source: Symbol() }, trigger), false);
  assert.equal(shouldFocus(request, origin, trigger), true);
  const file = active(store);
  store.newNote();
  assert.equal(shouldFocus(store.snapshot().focus, null, null), true);
  store.select(file.id);
  assert.equal(shouldFocus(store.snapshot().focus, null, null), true);
  store.close(file.id);
  assert.equal(shouldFocus(store.snapshot().focus, null, null), false);
  leave(); store.start();
  assert.equal(shouldFocus(store.snapshot().focus, origin, trigger), false);
});

test('resuming an edit in A prevents a late open of B from replacing the active editor', async () => {
  const delayed = Promise.withResolvers();
  const { store } = setup({ read: path => path === 'B' ? delayed.promise : read(path) });
  await store.open('A');
  const { id } = active(store);
  const job = store.open('B', Symbol('open B'));
  assert.equal(store.snapshot().opening, 'B');
  store.edit(id, 'more typing in A');
  assert.equal(store.snapshot().opening, '', 'pending status clears before the receipt');
  delayed.resolve(read('B'));
  await job;
  assert.equal(store.snapshot().selected, id);
  assert.equal(active(store).text, 'more typing in A');
  assert.equal(store.snapshot().opening, '');
  assert.equal(store.snapshot().tabs.length, 1);
  await store.open('B');
  assert.equal(active(store).path, 'B', 'a subsequent explicit open still works');
});

test('focus or selection alone keeps A mounted; a late B failure cannot replace its status', async () => {
  const delayed = Promise.withResolvers();
  const { store } = setup({ read: () => delayed.promise });
  store.newNote();
  const a = active(store);
  const job = store.open('B', Symbol());
  store.resumeDocument(a.id + 1);
  assert.equal(store.snapshot().opening, 'B', 'stale handlers cannot cancel a current request');
  store.resumeDocument(a.id);
  assert.equal(store.snapshot().opening, '');
  const retained = store.snapshot();
  delayed.reject({ code: 'DENIED' });
  await job;
  assert.equal(store.snapshot(), retained);
  assert.equal(active(store), a);
});

test('closing the project tree revokes pending discovery and opens, not writes on another tab', async () => {
  const listing = Promise.withResolvers(), loading = Promise.withResolvers(), saving = Promise.withResolvers();
  const { store } = setup({ list: () => listing.promise,
    read: path => path === 'later' ? loading.promise : read(path), save: () => saving.promise });
  await store.open('current');
  const { id } = active(store);
  store.edit(id, 'commit this');
  const jobs = [store.save(id), store.toggleTree(), store.open('later')];
  store.toggleTree();
  assert.equal(store.snapshot().tree, false);
  assert.equal(store.snapshot().opening, '');
  assert.equal(store.snapshot().listing, '');
  listing.resolve(folder('', [entry('late')]));
  loading.resolve(read('later'));
  saving.resolve(read('current', 'commit this', 'v2'));
  await Promise.all(jobs);
  assert.equal(store.snapshot().folder, null);
  assert.equal(store.snapshot().tabs.length, 1);
  assert.equal(active(store).saved, true);
  assert.equal(store.dirty(), false);
});

test('reopening a Session restores visible modules without requesting a tree or crossing Session boundaries', async () => {
  const { manager, store, leave, calls } = setup();
  await store.toggleTree();
  store.newNote();
  store.edit(active(store).id, 'A only');
  leave();
  const b = manager.session('B');
  const release = b.start();
  assert.equal(b.isOpen(), false);
  assert.equal(b.snapshot().tree, false);
  release();
  const before = calls.length;
  store.start();
  assert.equal(store.snapshot().tree, true);
  assert.equal(active(store).text, 'A only');
  store.layout('set', presets.focus);
  assert.equal(store.snapshot().tree, false);
  assert.equal(store.isOpen(), true);
  await store.toggleTree();
  assert.equal(store.snapshot().tree, true);
  assert.notEqual(store.snapshot().layout.side, 'hidden');
  assert.equal(calls.length, before);
});

test('activation, typing and layout restore perform no Host work; explicit commands route by Session', async () => {
  const { store, manager, calls, leave, data } = setup();
  store.query('needle');
  store.newNote();
  const note = active(store);
  store.edit(note.id, 'local secret');
  store.layout('set', presets.review);
  store.layout('save');
  assert.deepEqual(calls, []);
  await store.external('web', 'https://external.invalid/?secret=abc');
  await store.external('terminal', 'ignored command');
  assert.deepEqual(calls, [['create', 'A'], ['web', 'A', 'https://external.invalid/?secret=abc'], ['terminal', 'A']]);
  leave();
  await store.external('terminal');
  const b = manager.session('B');
  b.start();
  assert.equal(b.snapshot().tabs.length, 0);
  assert.equal(manager.hasUnsaved('B'), false);
  assert.equal(manager.hasUnsaved(), true);
  assert.deepEqual(b.snapshot().layout, presets.split);
  b.stop();
  store.start();
  assert.equal(active(store).text, 'local secret');
  assert.equal(calls.length, 4);
  assert.deepEqual([...data.values()], [encodeLayout(presets.review)]);
  manager.dispose();
  assert.equal(manager.session('A'), null);
  assert.equal(calls.filter(x => x[0] === 'dispose').length, 1);
});

test('multi-tab drafts survive reselect; editing invalidates a previous discard confirmation', async () => {
  const { store, calls } = setup();
  await store.open('a.txt');
  const { id } = active(store);
  store.edit(id, 'draft');
  await store.open('b.txt');
  await store.open('a.txt');
  assert.equal(active(store).text, 'draft');
  assert.equal(calls.filter(call => call[0] === 'read').length, 2);
  store.close(id);
  const confirmation = store.snapshot().discard;
  store.edit(id, 'later');
  store.close(id, confirmation);
  assert.equal(active(store).text, 'later');
  store.close(id, store.snapshot().discard);
  assert.equal(active(store).path, 'b.txt');
  assert.equal(store.dirty(), false);
});

test('save snapshots exact bytes and version while keeping subsequent edits dirty', async () => {
  const saved = Promise.withResolvers();
  const seen = [];
  const { store } = setup({ read: path => read(path, '\uFEFFone\r\ntwo\nthree'),
    save: (...args) => { seen.push(args); return saved.promise; } });
  await store.open('a');
  const { id } = active(store);
  store.edit(id, 'one\ntwo!\nthree');
  const pending = store.save(id);
  await store.save(id);
  store.edit(id, 'one\ntwo!!\nthree');
  store.close(id);
  assert.equal(store.dirty(), true);
  saved.resolve(read('a', '', 'v2'));
  await pending;
  assert.deepEqual(seen, [['a', '\uFEFFone\r\ntwo!\nthree', 'v1']]);
  assert.equal(active(store).version, 'v2');
  assert.equal(active(store).base, seen[0][1]);
  assert.equal(active(store).text, '\uFEFFone\r\ntwo!!\nthree');
  assert.equal(canSave(active(store)), true);
});

for (const bom of ['', '\uFEFF']) test(`conflict → compare → keep draft → save, initial BOM ${!!bom}`, async () => {
  let disk = read('file', bom + 'initial');
  const seen = [];
  const { store } = setup({ read: () => disk, save: (path, text, version) => {
    seen.push([text, version]);
    if (version !== disk.version) fail('CONFLICT');
    return read(path, text, 'v3');
  } });
  await store.open('file');
  const { id } = active(store);
  store.edit(id, 'local');
  disk = read('file', (bom ? '' : '\uFEFF') + 'remote', 'v2');
  await store.save(id);
  assert.equal(active(store).blocked, 'CONFLICT');
  await store.save(id);
  await store.compare(id);
  const comparison = active(store).disk;
  store.resolve(id, comparison, 'reload');
  assert.equal(active(store).text, bom + 'local');
  store.resolve(id, comparison, 'keep');
  assert.equal(seen.length, 1);
  store.edit(id, 'local!');
  assert.equal(active(store).text, bom + 'local!');
  await store.save(id);
  assert.deepEqual(seen[1], [bom + 'local!', 'v2']);
  assert.equal(store.dirty(), false);
});

test('a save failure follows the document, not the selected tab', async () => {
  const saving = Promise.withResolvers();
  const { store } = setup({ save: () => saving.promise });
  await store.open('first');
  const { id } = active(store);
  store.edit(id, 'unfinished');
  const pending = store.save(id);
  store.newNote();
  saving.reject({ code: 'DENIED', message: 'provider detail' });
  await pending;
  assert.equal(active(store).saveError, undefined);
  store.select(id);
  assert.equal(active(store).saveError, 'DENIED');
  assert.equal(active(store).text, 'unfinished');
});

test('stopped write is uncertain across A → B → A; late reads, saves and web receipts cannot change state', async () => {
  const pending = Promise.withResolvers(), loading = Promise.withResolvers(), web = Promise.withResolvers();
  const { store, leave, manager } = setup({ save: () => pending.promise,
    read: path => path === 'old' ? loading.promise : read(path), openWeb: () => web.promise });
  await store.open('edit');
  const { id } = active(store);
  store.edit(id, 'important');
  const jobs = [store.save(id), store.open('old'), store.external('web', 'https://external.invalid/')];
  leave();
  const b = manager.session('B'); b.start();
  await b.open('edit');
  assert.equal(active(b).id, id);
  assert.equal(active(b).text, 'base');
  b.edit(id, 'separate B draft');
  b.stop();
  store.start();
  pending.resolve(read('edit', 'important', 'v2'));
  loading.resolve(read('old'));
  web.resolve();
  await Promise.all(jobs);
  assert.equal(active(b).text, 'separate B draft');
  assert.equal(active(store).blocked, 'UNCERTAIN');
  assert.equal(active(store).text, 'important');
  assert.equal(active(store).version, 'v1');
  assert.equal(store.snapshot().tabs.length, 1);
  assert.equal(store.snapshot().feedback, null);
  assert.equal(canSave(active(store)), false);
});

test('missing version cannot mark a draft saved; disabled services never claim success', async () => {
  const { store } = setup({ save: () => ({}), openTerminal: () => fail('UNAVAILABLE') });
  await store.open('doc');
  const { id } = active(store);
  store.edit(id, 'data');
  await store.save(id);
  assert.equal(active(store).blocked, 'UNCERTAIN');
  assert.equal(unsaved(active(store)), true);
  await store.external('terminal');
  assert.deepEqual(store.snapshot().feedback, { word: 'UNAVAILABLE', error: true });
});

test('a stale project cannot migrate drafts; explicit reconnect starts a fresh adapter and retains notes', async () => {
  let root = '/project';
  const { store, calls, leave } = setup({ list: path => folder(path, [], root), save: () => fail('STALE') });
  await store.browse();
  store.newNote();
  store.edit(active(store).id, 'local note');
  await store.open('a');
  const { id } = active(store);
  store.edit(id, 'old draft');
  root = '/new';
  await store.save(id);
  assert.equal(store.snapshot().stale, true);
  await store.reconnect();
  assert.equal(active(store).text, 'old draft');
  assert.equal(store.snapshot().folder.root, '/project');
  store.close(id);
  store.close(id, store.snapshot().discard);
  await store.reconnect();
  assert.equal(store.snapshot().folder.root, '/new');
  assert.equal(active(store).text, 'local note');
  assert.equal(calls.filter(call => call[0] === 'create').length, 2);
  assert.equal(calls.filter(call => call[0] === 'dispose').length, 1);
  leave();
  assert.equal(calls.at(-1)[0], 'pause');
});

test('clean inactive sessions are bounded, dirty sessions retain their drafts', async () => {
  const { manager, store, leave, calls } = setup();
  store.newNote();
  store.edit(active(store).id, 'keep me');
  leave();
  for (let i = 0; i < 20; i++) {
    const item = manager.session(`clean-${i}`);
    item.start(); await item.browse(); item.stop();
  }
  assert.ok(calls.filter(([method]) => method === 'dispose').length >= 12);
  assert.equal(active(manager.session('A')).text, 'keep me');
});

test('native path search supersedes stale results and falls back only after another click', async () => {
  const pending = Promise.withResolvers(), listed = [];
  const { store } = setup({ search: term => term === 'other' ? fail('UNAVAILABLE') : pending.promise,
    list: path => {
      listed.push(path);
      return folder(path, path ? [entry('src/Other.txt')] : [entry('src', 'directory'), entry('.git', 'directory')]);
    } });
  store.query('old'); const old = store.browse('', true);
  store.query('other'); await store.browse('', true);
  pending.resolve(folder('', [entry('old')])); await old;
  assert.equal(store.snapshot().results, null);
  assert.equal(store.snapshot().canScan, true);
  assert.deepEqual(listed, []);
  await store.browse('', 'scan');
  assert.deepEqual(listed, ['', 'src']);
  assert.deepEqual(store.snapshot().results.entries, [entry('src/Other.txt')]);
});

test('superseded file and directory results cannot steal a selection', async () => {
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const { store } = setup({ read: path => path === 'a' ? a.promise : read(path),
    list: path => path === 'old' ? b.promise : folder(path) });
  const loading = [store.open('a'), store.browse('old')];
  await store.open('b'); await store.browse('recent');
  a.resolve(read('a')); b.resolve(folder('old')); await Promise.all(loading);
  assert.equal(active(store).path, 'b');
  assert.equal(store.snapshot().folder.path, 'recent');
});

test('import accepts only the inert four-field schema; malformed data and limits supersede older imports', async () => {
  const { store, data, calls } = setup();
  for (const value of [{ command: 'run' }, { url: 'https://example.invalid' }, { width: 1 }, { wrap: 1 }, { version: 2 }])
    assert.throws(() => decodeLayout(JSON.stringify({ ...presets.review, ...value })));
  const pending = Promise.withResolvers();
  const importing = store.importLayout({ size: 50, text: () => pending.promise });
  await store.importLayout({ size: 5000 });
  pending.resolve(encodeLayout(presets.focus)); await importing;
  assert.deepEqual(store.snapshot().layout, presets.split);
  assert.equal(store.snapshot().feedback.word, 'badLayout');
  await store.importLayout(new Blob([encodeLayout(presets.review)]));
  assert.deepEqual(store.snapshot().layout, presets.review);
  assert.equal(data.size, 0);
  store.layout('save'); store.layout('reset');
  assert.deepEqual(store.snapshot().layout, presets.split);
  store.layout('restore');
  assert.deepEqual(store.snapshot().layout, presets.review);
  assert.deepEqual(calls, []);
});

test('Chinese and English locale dictionaries are paired and namespaced', () => {
  assert.deepEqual(Object.keys(workspaceEn), Object.keys(workspaceZh));
  for (const key of Object.keys(workspaceEn)) assert.ok(key.startsWith('ws') && workspaceEn[key] && workspaceZh[key]);
});

test('real adapter without services: local notes still work; no false terminal, web or file success', async () => {
  const manager = createSessions(id => createWorkspaceAdapter({}, id), () => ({ getItem: () => null }));
  const store = manager.session('offline');
  store.start();
  store.newNote();
  store.edit(active(store).id, 'local');
  for (const request of [() => store.external('terminal'), () => store.external('web', 'https://external.invalid/'),
    () => store.browse(), () => store.open('file.txt')]) {
    await request();
    assert.deepEqual(store.snapshot().feedback, { word: 'UNAVAILABLE', error: true });
    assert.equal(active(store).text, 'local');
  }
  await store.external('web', 'file:///example');
  assert.equal(store.snapshot().feedback.word, 'INVALID_URL');
  manager.dispose();
});

test('native project search uses trimmed literal input, and opening results reuses the same root', async () => {
  const seen = [];
  const { store } = setup({ search: term => {
    seen.push(term);
    return { root: '/project', entries: [entry('src/[v1].md')], truncated: true };
  }, read: path => read(path, 'different file', 'v1', '/elsewhere') });
  store.query('  src/[v1] ');
  assert.deepEqual(seen, []);
  await store.browse('', true);
  assert.deepEqual(seen, ['src/[v1]']);
  const result = store.snapshot().results;
  assert.equal(result.truncated, true);
  await store.open(result.entries[0].path);
  assert.equal(store.snapshot().stale, true);
  assert.equal(store.snapshot().tabs.length, 0);
});

test('explicit scan is bounded, cancellable, and cannot trigger a follow-up read after stop', async () => {
  const dirs = Array.from({ length: 100 }, (_, i) => entry(`dir${i}`, 'directory'));
  const calls = [], pending = Promise.withResolvers();
  let pause = false;
  const { store, leave } = setup({ list: path => {
    calls.push(path);
    return pause ? pending.promise : folder(path, path ? [] : dirs);
  } });
  store.query('anything');
  await store.browse('', 'scan');
  assert.equal(calls.length, 64);
  assert.equal(store.snapshot().results.truncated, true);
  pause = true;
  const listing = store.browse('', 'scan');
  leave(); store.start();
  pending.resolve(folder('', dirs));
  await listing;
  assert.equal(calls.length, 65);
});

test('read-only and oversized edits never issue a save or discard a prior valid draft', async () => {
  const { store, calls } = setup({ read: path => ({ ...read(path), readOnly: true }) });
  await store.open('locked.txt');
  const { id } = active(store);
  store.edit(id, 'copy');
  store.edit(id, '字'.repeat(700000));
  assert.equal(store.snapshot().feedback.word, 'draftLimit');
  assert.equal(active(store).text, 'copy');
  await store.save(id);
  assert.equal(store.dirty(), true);
  assert.equal(calls.some(([method]) => method === 'save'), false);
});

test('disabled layout storage and late file imports leave current view and notes intact', async () => {
  const manager = createSessions(() => assert.fail('unexpected Host action'), () => { throw Error('storage disabled'); });
  const store = manager.session('isolated');
  store.start(); store.newNote(); store.edit(active(store).id, 'unchanged');
  store.layout('set', presets.review); store.layout('save');
  assert.equal(store.snapshot().feedback.word, 'layoutUnavailable');
  const pending = Promise.withResolvers();
  const job = store.importLayout({ size: 50, text: () => pending.promise });
  store.stop(); store.start();
  pending.resolve(encodeLayout(presets.focus)); await job;
  assert.deepEqual(store.snapshot().layout, presets.review);
  assert.equal(active(store).text, 'unchanged');
  manager.dispose();
});
