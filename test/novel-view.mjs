import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { manuscriptRequest } from '../src/dshome/data/manuscript.mjs';
import { editorCommand } from '../src/dshome/workspace/editor.mjs';
import { novelText } from '../src/whale/novel-copy.mjs';
import { novelCss } from '../src/whale/novel-css.mjs';
import { chapterLabel, createNovelModel, groupChapters, handoffCommand, makeDraft, materialCommand, modes, notesToDate, paragraphs } from '../src/whale/novel-model.mjs';

const t = novelText('zh');
const revision = 'a'.repeat(64), version = 'b'.repeat(32);
function response(kind = 'practice') {
  const summary = { id: kind === 'sample' ? '@sample' : 'plain', title: '桥', kind, readOnly: kind === 'sample' };
  const row = { chapter: 1, title: '雨', volume: '河岸', version, editable: !summary.readOnly, stage: '草稿', words: 4 };
  return { ok: true, books: [summary], book: { ...summary, revision, items: [], nextChapter: 2, chapters: [row] },
    chapter: { ...row, body: '小雨未歇', versions: [{ version, title: row.title }], reviews: [] } };
}
const idle = () => new Promise(resolve => setImmediate(resolve));
async function desk(initial = response(), retained = { current: null }, session = 'A') {
  const calls = [], drafts = [], dirty = [];
  const driver = { t, reply: () => initial, call(cmd) { calls.push(manuscriptRequest.parse(cmd)); return driver.reply(cmd); },
    fillDraft(prompt) { drafts.push(prompt); return true; }, onDirtyChange(flag) { dirty.push(flag); } };
  const model = createNovelModel(session, retained, () => driver);
  const stop = model.attach(); await idle();
  return { model, read: model.snapshot, driver, calls, drafts, dirty, stop, retained };
}
function editing(d) {
  const edit = { ...makeDraft(d.read(), false), body: '手稿\n\n原样' };
  d.model.update({ edit });
  return { action: 'draft', book: d.read().book.id, expectedRevision: d.read().book.revision, ...edit };
}

test('Chinese ordinal tens, volume grouping and heading suppression preserve source', () => {
  assert.deepEqual([1, 10, 11, 20, 21, 100].map(n => chapterLabel(n, 'zh')),
    ['第一章', '第十章', '第十一章', '第二十章', '第二十一章', '第100章']);
  assert.equal(chapterLabel(10, 'en'), 'Chapter 10');
  assert.deepEqual(groupChapters([{ volume: '甲' }, { volume: '乙' }, { volume: '甲' }]).map(([v, a]) => [v, a.length]), [['甲', 2], ['乙', 1]]);
  const body = '# 第一章　雨\r\n\r\n<雨>\r\n\r\n尾注';
  const raw = { body, title: '雨' };
  assert.deepEqual(paragraphs(raw), ['<雨>', '尾注']);
  assert.equal(paragraphs({ body, title: '另一章' })[0], '# 第一章　雨');
  assert.equal(raw.body, body);
});

test('read-only sample opens directly, isolation warnings survive, fork is not a new original', async () => {
  const initial = { ...response('sample'), warnings: ['书目已隔离'] };
  const d = await desk(initial);
  assert.deepEqual(d.calls, [{ action: 'open' }]);
  assert.deepEqual(d.read().warnings, initial.warnings);
  assert.equal(makeDraft(d.read(), false), null);
  assert.equal(handoffCommand(d.read(), 'continue'), null);
  d.model.update({ modal: 'fork', form: { title: '' } });
  d.driver.reply = () => response();
  assert.ok(await d.model.run({ action: 'fork', book: '@sample', expectedRevision: revision, chapter: 1 }));
  assert.equal(d.read().book.kind, 'practice');
  assert.deepEqual(makeDraft(d.read(), true), { chapter: 2, title: '', volume: '河岸', body: '' });
  assert.deepEqual(d.dirty, [true, false]);
});

test('do not expose future cast or linked characters; saving a note preserves all unseen rows', () => {
  const source = response();
  const characters = [{ id: 'a', kind: 'character', title: '桥', text: '', chapter: 1 }, { id: 'b', kind: 'character', title: '河', text: '', chapter: 3 }];
  const link = { id: 'ab', kind: 'relation', from: 'a', to: 'b', title: '同门', text: '' };
  source.book.items = [...characters, link, { id: 'q', kind: 'thread', title: '来信', text: '', chapter: 2 }];
  assert.deepEqual(notesToDate(source, false), [characters[0]]);
  assert.equal(notesToDate(source, true).length, 4);
  assert.equal(notesToDate({ ...source, chapter: { chapter: 2 } }, false).length, 2);
  assert.equal(materialCommand({ ...source, form: { ...link, from: 'b' } }), null);
  const cmd = materialCommand({ ...source, form: { kind: 'timeline', title: '初见', range: '1', text: '昨日' } });
  assert.deepEqual(manuscriptRequest.parse(cmd).items.slice(0, 4), source.book.items);
  assert.equal(cmd.expectedRevision, revision); assert.equal(cmd.items.at(-1).chapter, 1);
  const changed = materialCommand({ ...source, form: { ...link, title: '重逢' } });
  assert.equal(changed.items[2].title, '重逢'); assert.equal(link.title, '同门');
});

test('save uses the pinned revision, blocks races, and only clears input after a new receipt', async () => {
  const d = await desk(), cmd = editing(d), pending = Promise.withResolvers();
  assert.equal(await d.model.open('other'), false);
  d.driver.reply = () => pending.promise;
  const saving = d.model.run(cmd);
  assert.equal(await d.model.run(cmd), false);
  assert.equal(d.model.update({ edit: null }), false);
  assert.equal(d.calls.length, 2);
  const result = response(); result.book.revision = 'e'.repeat(64);
  result.chapter.body = cmd.body; result.chapter.version = result.chapter.versions[0].version = result.book.chapters[0].version = 'd'.repeat(32);
  pending.resolve(result); assert.ok(await saving);
  assert.equal(d.read().edit, null); assert.equal(d.read().chapter.body, cmd.body);
  assert.equal(d.retained.current, null); assert.deepEqual(d.dirty, [true, false]);
});

test('conflict, malformed response, uncertainty flags and failed transport retain the text and block replay', async () => {
  for (const reply of [() => ({ ok: false, code: 'CONFLICT' }), () => ({ ok: false, code: 'UNCERTAIN' }),
    () => ({ ok: false, uncertain: true }), () => response(), () => {
      const stale = response(); stale.book.revision = 'c'.repeat(64); return stale;
    }, () => { throw Error('offline'); }]) {
    const d = await desk(), cmd = editing(d);
    d.driver.reply = reply;
    assert.equal(await d.model.run(cmd), false); assert.equal(d.read().verify, true);
    assert.equal(await d.model.run(cmd), false); assert.equal(d.calls.length, 2);
    const changed = response(); changed.book.revision = 'd'.repeat(64);
    d.driver.reply = () => changed;
    assert.equal(await d.model.check(), false);
    assert.equal(d.read().edit.body, cmd.body); assert.equal(d.read().book.revision, revision);
    assert.equal(d.retained.current.snapshot.edit.body, cmd.body);
  }
});

test('uncertain create and fork cannot be repeated even if the original revision still matches', async () => {
  for (const action of ['create', 'fork']) {
    const d = await desk(response('sample'));
    d.model.update({ modal: action, form: { title: '桥' } });
    const command = action === 'create' ? { action, title: '桥' } : { action, book: '@sample', expectedRevision: revision };
    d.driver.reply = () => ({ ok: false, code: 'UNCERTAIN' });
    assert.equal(await d.model.run(command), false);
    const after = response('sample'); after.books.push({ ...response().book, title: '新册' });
    d.driver.reply = () => after;
    assert.equal(await d.model.check(), false); assert.match(d.read().error, /新册/);
    assert.equal(await d.model.run(command), false); assert.equal(d.calls.length, 3);
  }
});

test('remount during a save ignores late completion and needs a manual check; another session never reads the form', async () => {
  const d = await desk(), cmd = editing(d), pending = Promise.withResolvers();
  d.driver.reply = () => pending.promise;
  const saving = d.model.run(cmd); d.stop();
  const other = await desk(response(), { current: d.retained.current }, 'B');
  assert.equal(other.read().edit, null);
  const again = await desk(response(), d.retained);
  assert.equal(again.read().edit.body, cmd.body); assert.equal(again.calls.length, 0);
  pending.resolve(response()); assert.equal(await saving, false);
  assert.equal(await again.model.run(cmd), false); assert.equal(again.calls.length, 0);
  assert.ok(await again.model.check()); assert.equal(again.read().verify, false);
  assert.equal(again.calls.length, 1); assert.equal(again.calls[0].action, 'open');
});

test('reading position is scoped by session and source, reloads latest, and falls back safely if missing', async () => {
  const first = await desk();
  first.stop(); assert.equal(first.retained.current, null);
  const latest = response(); latest.chapter.body = '新版本';
  const again = await desk(latest, first.retained);
  assert.deepEqual(again.calls, [{ action: 'open', book: 'plain', chapter: 1 }]);
  assert.equal(again.read().chapter.body, '新版本'); assert.deepEqual(again.dirty, []);
  again.stop();
  const otherSource = await desk(response('sample'));
  assert.deepEqual(otherSource.calls, [{ action: 'open' }]);
  const calls = [];
  const model = createNovelModel('A', first.retained, () => ({ t, call(cmd) {
    calls.push(cmd); return cmd.book ? { ok: false, code: 'NOT_FOUND' } : response('sample');
  } }));
  const stop = model.attach(); await idle();
  assert.deepEqual(calls, [...again.calls, { action: 'open' }]);
  assert.equal(model.snapshot().book.id, '@sample'); assert.equal(model.snapshot().notice, t('lostPlace'));
  stop();
  const otherSession = await desk(response(), first.retained, 'B');
  assert.deepEqual(otherSession.calls, [{ action: 'open' }]);
});

test('handoff: only a verified latest revision may stage a message; populated chat falls back to selectable text', async () => {
  for (const mode of modes) {
    const d = await desk(), state = d.read();
    assert.equal(handoffCommand({ ...state, edit: {} }, mode), null);
    assert.equal(handoffCommand({ ...state, chapter: { ...state.chapter, version: 'old' } }, mode), null);
    const cmd = handoffCommand(state, mode);
    assert.deepEqual(cmd, { action: 'handoff', book: 'plain', chapter: 1, version, expectedRevision: revision, mode });
    d.driver.reply = () => ({ ok: true, prompt: '仅草稿', seatId: 'writer' });
    d.model.update({ modal: mode }); assert.deepEqual(d.drafts, []);
    assert.ok(await d.model.run(cmd)); assert.deepEqual(d.drafts, ['仅草稿']);
    d.driver.fillDraft = () => false;
    assert.equal(await d.model.run(cmd), false); assert.equal(d.read().modal, 'blocked'); assert.equal(d.read().prompt, '仅草稿');
    const pending = Promise.withResolvers(); d.driver.reply = () => pending.promise;
    let late = false; d.driver.fillDraft = () => { late = true; };
    const result = d.model.run(cmd); d.stop(); pending.resolve({ ok: true, prompt: '过期', seatId: 'writer' });
    assert.equal(await result, false); assert.equal(late, false);
  }
});

test('Ctrl/Cmd+S is scoped to the editor, outside composition, and excludes repeats and other modifiers', () => {
  const target = {}, key = { target, key: 's', ctrlKey: true };
  assert.equal(editorCommand(key, target), 'save');
  assert.equal(editorCommand({ ...key, ctrlKey: false, metaKey: true }, target), 'save');
  for (const extra of [{ target: {} }, { nativeEvent: { isComposing: true } }, { altKey: true }, { shiftKey: true }, { repeat: true }]) {
    assert.notEqual(editorCommand({ ...key, ...extra }, target), 'save');
  }
});

test('static accessibility and native integration contracts (does not emulate a browser or React)', async () => {
  const url = new URL('../src/whale/novel-view.mjs', import.meta.url);
  const source = await readFile(url, 'utf8');
  const result = await build({ stdin: { contents: source, resolveDir: import.meta.dirname + '/../src/whale' },
    write: false, bundle: true, platform: 'browser', external: ['react'] });
  assert.equal(result.warnings.length, 0);
  for (const marker of ["h('nav'", "h('aside'", "h('article'", "h('label'", "h('dialog'", '.showModal()', 'onCancel:',
    "role: 'alert'", "role: 'status'", "'aria-label': label", "'aria-current'", "'aria-expanded'", "'aria-pressed'", "'aria-hidden': true", 'hidden: !page']) assert.ok(source.includes(marker), marker);
  for (const marker of [':focus-visible', 'forced-colors:active', '@container novel', '--dsw-alias-bg-base', '.nv-center[hidden] {display:none}', 'overflow-wrap:anywhere', 'max-height:none']) assert.ok(novelCss.includes(marker), marker);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|localStorage|sessionStorage|\.sendMessage\(|\.innerHTML/);
  for (const [, key] of source.matchAll(/\bt\('([A-Za-z]+)'\)/gu)) {
    assert.notEqual(t(key), key); assert.notEqual(novelText('en')(key), key);
  }
});
