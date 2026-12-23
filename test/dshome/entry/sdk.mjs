// Called by package.mjs using the installation's Node/ASAR reader.
// No DOM, renderer, live profile, model, user store or network is involved.
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { test } from 'node:test';
import { selection, stores } from './support.mjs';
import { createBridge, mountRemote } from '../../../src/dshome/entry/bridge.mjs';
import { REMOTE_WHALE } from '../../../src/dshome/data/wire.mjs';
import { begin, command, demo } from '../../../src/dshome/ui/forms.mjs';
import { createSurface, frameStyles } from '../../../src/dshome/ui/index.mjs';
import { tokens } from '../../../src/dshome/theme/palette.mjs';
import { conversationCss } from '../../../src/dshome/theme/styles.mjs';
import { focusCss } from '../../../src/dshome/side/index.mjs';
import { progressZh, progressEn } from '../../../src/dshome/progress/index.mjs';
import { createWorkspace as createScenes } from '../../../src/dshome/ui/workspace.mjs';
import { translator, uiZh, uiEn } from '../../../src/dshome/ui/locale.mjs';
import { createModeSwitch } from '../../../src/dshome/switch/index.mjs';
import { createWorkspace } from '../../../src/dshome/workspace/index.mjs';
import { createVisual } from '../../../src/dshome/visual/index.mjs';

const trial = process.argv[2], bundle = join(trial, 'A');
const sdk = createRequire(join(process.env.DSH_SDK_ROOT, 'package.json'));
const { Context } = sdk('@deepseek-ai/cordis');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const gateway = sdk('@deepseek-ai/dsh-api-gateway/client');
const { fixture } = await import(pathToFileURL(join(trial, 'test/dshome/data/sdk.mjs')));
const host = await import(pathToFileURL(join(bundle, 'index.js')));
assert.equal(host.name, 'dshome-plugin'); assert.deepEqual(host.inject, ['typert']);

function load(path, target = {}) {
  const rows = [];
  target.__ModuleLoader__ = { load: record => rows.push(record) };
  compileFunction(readFileSync(path, 'utf8'), ['window'], { filename: path })(target);
  assert.equal(rows.length, 1);
  return rows[0];
}
const reactFace = sdk.resolve('@deepseek-ai/dsh-client-ui-react/client');
const chunk = id => load(resolve(dirname(reactFace), id)).factory(chunk);
const React = load(reactFace).provides.react(chunk);
assert.equal(React.version, '19.3.1');
const { SlotCore } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-slots/client')).factory();
// Load the installed ThemeRuntime class, not a reimplementation. The settings
// page, its icon components and its backing UI store are never rendered here.
const { ThemeRuntime } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-theme/client')).factory(id => {
  if (id === 'react') return React;
  if (id === 'react/jsx-runtime') return load(reactFace).provides[id](chunk);
  assert.ok(['@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives/client'].includes(id), id);
  return Object.freeze({});
});
const branding = ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.hero.brand.mark'];
const browser = new EventTarget();
const registration = load(join(bundle, 'client.js'), browser);
assert.equal(registration.id, host.name);
const client = registration.factory(id => { assert.equal(id, 'react'); return React; });
assert.equal(client.name, host.name);
const list = { action: 'list' };

async function context(t, f, withChat = true) {
  const ctx = new Context(), model = stores(), calls = [];
  const peer = new AbortController();
  t.after(() => peer.abort());
  t.after(() => ctx.fiber.dispose());
  const core = new SlotCore();
  const frame = 'conversation.hero.frame';
  const names = [frame, 'conversation.input.dock', 'conversation.session.header.utilities', 'conversation.hero.options', 'settings.section'];
  // The root-scoped HOC gets hero + children, not a Session. Identity comes
  // only from the session-scoped dock and entry after matching the main frame.
  const children = Object.fromEntries(names.map(name => [name, { kind: name === frame ? 'hoc' : 'list',
    scope: name === frame || name === 'settings.section' ? 'root' : 'session' }]));
  names.push('sidebar.session.action');
  children['sidebar.session.action'] = { kind: 'hoc', scope: 'root' };
  children['sidebar.footer.action'] = { kind: 'list', scope: 'root' };
  children['sidebar.workspaces'] = { kind: 'single', scope: 'root' };
  children.main = { kind: 'keyed', scope: 'root' };
  children['sidebar.panellist'] = { kind: 'list', scope: 'root' };
  for (const key of branding) children[key] = { kind: 'single', scope: 'root' };
  core.register({ name: 'root', children }, () => null);
  const original = () => null;
  for (const name of branding.slice(0, 2)) core.register({ name }, original);
  let update, value;
  const theme = new ThemeRuntime(ctx, {
    getSnapshot: () => ({ value }), subscribe(fn) { update = fn; return () => { update = null; }; },
    set: () => assert.fail('must not write theme preferences'),
  });
  const adopt = preference => {
    const { text, code, terminal } = theme.getTheme().fontSizes;
    value = { preference, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '',
      textFontSize: text, codeFontSize: code, terminalFontSize: terminal };
    update();
  };
  ctx.provide('theme', theme);
  core.register({ name: frame, id: 'pixel-whale', order: 0 }, ({ children }) => children);
  const dictionaries = new Map();
  // A controlled slot-injection/translation adapter. SlotCore registration,
  // Cordis fiber ownership, public Remote, Host Gateway and JSON are real SDK.
  ctx.provide('slots', { register: core.register.bind(core), inject(name, fn) { assert.ok(children[name]); return fn(); } });
  ctx.provide('locale', {
    register(ns, lang, dict) { assert.equal(ns, 'dshome-plugin.workbench'); assert.ok(!dictionaries.has(lang));
      dictionaries.set(lang, dict); return () => dictionaries.delete(lang); },
    bind: () => key => dictionaries.get('zh')?.[key] ?? key,
  });
  ctx.provide('layout', { ...model.layout, selectPanel: activePanelId => model.layout.panelInfo.set({ activePanelId }) });
  if (withChat) {
    ctx.provide('sessions', model.sessions);
    ctx.provide('uiSession', model.uiSession);
    ctx.provide('uiSession.sessionStatus', model.uiSession.sessionStatus);
  }
  ctx.provide('connection', { ...model.connection, interactions: 'none', rpc: {
    open() { throw Error('unexpected stream'); },
    async call(prefix, endpoint, payload, signal) {
      assert.equal(prefix, '/api');
      if (endpoint === 'dshomePlatform/run') {
        assert.deepEqual(Object.keys(payload.args), ['request']);
        calls.push(payload.args.request.action);
        return f.carrier.call(prefix, endpoint, payload, signal, { id: 'local', principal: { kind: 'owner' }, signal: peer.signal });
      }
      if (endpoint === 'dshomeProjectFiles/run') {
        assert.equal(Object.getPrototypeOf(payload.args), null);
        assert.deepEqual({ ...payload.args }, { agentId: 'A', cmd: { action: 'project' } });
        return f.carrier.call(prefix, endpoint, payload, signal, { id: 'local', principal: { kind: 'owner' }, signal });
      }
      assert.equal(endpoint, 'dshomeWhale/run');
      const { agentId, cmd } = payload.args;
      calls.push({ agentId, cmd });
      return f.raw(cmd, agentId, 'owner', signal);
    },
  } });
  new TypertRegistry(ctx);
  await ctx.plugin({ name: 'sdk.client', inject: gateway.inject, apply: gateway.apply });
  return { ctx, model, core, names, dictionaries, calls, theme, adopt, original };
}

test('source switch: SDK React renders one native pressed button with decorative thumb/labels/badge and a sibling live status', () => {
  for (const [locale, left, right, name] of [[uiZh, '聊天', '工作台', '模式：聊天／工作台'], [uiEn, 'Chat', 'Desk', 'Mode: Chat / Desk']]) {
    const Switch = createModeSwitch(React, translator(key => locale[key]));
    for (const selected of [false, true, false, true]) for (const ready of [true, false]) for (const inserted of [true, false]) {
      for (const inline of [false, true]) {
        const tree = Switch({ selected, ready, inserted, lost: !ready, inline });
        assert.equal(tree.type, React.Fragment);
        const [seat, status] = React.Children.toArray(tree.props.children);
        assert.equal(seat.type, 'span'); assert.equal(seat.props.className, 'dh-mode-seat');
        assert.equal(seat.props['data-inline'], inline ? 'true' : undefined);
        assert.equal(seat.props.role, undefined); assert.equal(seat.props['aria-label'], undefined);
        const [style, btn] = React.Children.toArray(seat.props.children);
        assert.equal(style.type, 'style');
        assert.equal(btn.type, 'button'); assert.equal(btn.props.type, 'button'); assert.equal(btn.props.className, 'dh-mode-button');
        const mode = ready && selected ? 'desk' : 'chat';
        assert.equal(btn.props['data-mode'], mode);
        assert.equal(btn.props['aria-pressed'], mode === 'desk');
        assert.equal(btn.props['aria-label'], name); assert.equal(btn.props['aria-label'], locale.whaleModeLabel);
        assert.equal(btn.props.disabled, !ready);
        assert.equal(btn.props.role, undefined); assert.equal(btn.props['aria-checked'], undefined);
        const chunks = [];
        if (!ready) chunks.push(locale.whaleLost);
        if (inserted) chunks.push(locale.whaleInserted);
        const statusText = chunks.join(' ');
        const suffix = [inserted ? locale.whaleInsertedShort : '', statusText].filter(Boolean).join(' ');
        const expectedDesc = (mode === 'desk' ? locale.whaleModeDeskNext : locale.whaleModeChatNext) + (suffix ? ' ' + suffix : '');
        assert.equal(btn.props['aria-description'], expectedDesc); assert.equal(btn.props.title, expectedDesc);
        assert.equal(typeof btn.props.onClick, 'function'); assert.equal(typeof btn.props.onKeyDown, 'function');
        const btnKids = React.Children.toArray(btn.props.children);
        assert.ok(btnKids.length === 2 || btnKids.length === 3);
        const thumb = btnKids[0], labels = btnKids[1], badge = btnKids[2];
        assert.equal(thumb.type, 'span'); assert.equal(thumb.props.className, 'dh-mode-thumb'); assert.equal(thumb.props['aria-hidden'], true);
        assert.equal(React.Children.count(thumb.props.children), 0);
        assert.equal(labels.type, 'span'); assert.equal(labels.props.className, 'dh-mode-labels');
        const labelSpans = React.Children.toArray(labels.props.children);
        assert.equal(labelSpans.length, 2);
        assert.deepEqual(labelSpans.map(span => [span.type, span.props.className, span.props['data-mode'], span.props.children]), [
          ['span', 'dh-mode-label', 'chat', left], ['span', 'dh-mode-label', 'desk', right],
        ]);
        const expectedBadge = !ready ? '!' : inserted ? '✓' : '';
        if (expectedBadge) {
          assert.equal(badge.type, 'span'); assert.equal(badge.props.className, 'dh-mode-badge');
          assert.equal(badge.props['aria-hidden'], true); assert.equal(badge.props.children, expectedBadge);
        } else {
          assert.equal(badge, undefined);
        }
        assert.equal(status.type, 'span'); assert.equal(status.props.className, 'dh-mode-status');
        assert.equal(status.props.role, 'status'); assert.equal(status.props['aria-live'], 'polite'); assert.equal(status.props['aria-atomic'], 'true');
        assert.equal(status.props['data-inline'], inline ? 'true' : undefined);
        if (statusText) {
          const [glyph, text] = React.Children.toArray(status.props.children);
          assert.equal(glyph.props.className, 'dh-mode-status-glyph'); assert.equal(glyph.props['aria-hidden'], true);
          assert.equal(glyph.props.children, !ready ? '!' : '✓');
          assert.equal(text.props.className, 'dh-mode-status-text');
          assert.equal(text.props.children, statusText);
        } else {
          assert.equal(React.Children.count(status.props.children), 0);
        }
      }
    }
  }
});

test('packed client: rc.4 ThemeRuntime composes 22 light/dark pairs over a prior layer and restores it on unload', async t => {
  const f = await fixture(t, host.apply);
  const { ctx, core, theme, adopt, original } = await context(t, f);
  assert.deepEqual(client.inject, ['slots', 'connection', 'locale', 'layout']);
  const key = '--dsw-alias-brand-primary';
  const previous = { light: 'gray', dark: 'silver' };
  const release = theme.overrideTokens('prior', { [key]: previous });
  const plugin = ctx.plugin({ name: client.name, inject: client.inject, apply: client.apply }); await plugin;
  assert.equal(theme.getTheme().preference, 'system');
  const active = name => core.entriesOfSlot(name)[0]?.component;
  for (const name of branding) assert.equal(core.entriesOfSlot(name)[0].options.priority, -1);
  const signature = active(branding[1])({}).props.children;
  const [, word, badge] = signature(false).props.children;
  assert.equal(word.key, null);
  assert.equal(badge.props.children, 'v0.5.0');
  const [, studio, sameBadge] = signature(true).props.children;
  assert.equal(studio.key, word.key);
  for (const [slot, desk] of [[word, false], [studio, true]]) {
    assert.deepEqual(slot.props.children.map(face => [face.key, face.props.children, face.props['aria-hidden']]),
      [[null, 'DSHOME', desk], [null, '鲸鱼工作台', !desk]]);
  }
  assert.deepEqual(sameBadge.props, badge.props);
  const layer = active('sidebar.session.action');
  const children = React.createElement('button', { type: 'button', onClick: assert.fail }, 'new');
  const row = (wide, desk) => layer({ children, wide }).props.children(desk, { ready: true, disabled: false });
  assert.equal(row(false, false), children);
  const wrap = row(true, false);
  assert.equal(wrap.type, 'div'); assert.equal(wrap.props.className, 'dh-mode-session');
  const peers = wrap.props.children;
  assert.equal(peers.length, 2); assert.equal(peers[0], children);
  assert.equal(typeof peers[1].type, 'function');
  const make = row(true, true).props.children[0];
  assert.equal(make.type, 'button'); assert.equal(make.props['aria-label'], '制作工作台');
  assert.equal(row(false, true).props.children[1].props['aria-label'], '制作工作台');
  const fallback = active('sidebar.footer.action');
  for (const wide of [false, true]) for (const hasRow of [true, false]) {
    const entry = fallback({ wide, useRemoteAccess: key => { assert.equal(key, 'session/create'); return hasRow; } });
    assert.equal(!!entry, !(wide && hasRow));
    if (entry) assert.equal(entry.props.children(false).props.compact, true);
  }
  assert.equal(badge.props.title, `v${JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8')).version}`);
  assert.equal(Object.keys(tokens).length, 39);
  for (const mode of ['light', 'dark']) {
    adopt(mode);
    const { active } = theme.getTheme();
    assert.equal(active.colorScheme, mode);
    assert.deepEqual(active.tokens, Object.fromEntries(Object.entries(tokens).map(([name, modes]) => [name, modes[mode]])));
    const visual = createVisual(React);
    for (const show of [false, true, false]) {
      const sheet = frameStyles(visual, show);
      assert.ok(sheet.includes(conversationCss));
      assert.equal(sheet.includes(focusCss), show);
    }
  }
  await plugin.dispose();
  assert.equal(theme.getTheme().preference, 'dark');
  assert.deepEqual(theme.getTheme().active.tokens, { [key]: previous.dark });
  for (const name of branding.slice(0, 2)) assert.equal(active(name), original);
  assert.equal(active(branding[2]), undefined);
  adopt('light'); assert.deepEqual(theme.getTheme().active.tokens, { [key]: previous.light });
  release(); assert.deepEqual(theme.getTheme().active.tokens, {});
});

test('isolated package: optional writing view uses one SDK Gateway and Tool, fixed adapter, CAS and live scope', async t => {
  const f = await fixture(t, host.apply);
  const name = 'dshome_manuscript';
  if (!process.env.DSHOME_STUDIO_SOURCE) {
    assert.equal(f.ctx.tools.get(name), undefined);
    assert.equal((await f.ui({ action: 'list' })).novelSource, undefined);
    return;
  }
  assert.ok(f.ctx.tools.get(name));
  const root = join(f.dir, 'project');
  await mkdir(root);
  let mode = 'danger-full-access', remote = false;
  f.ctx.provide('workingDirectory', { get: () => root, host: () => remote ? { id: 'elsewhere' } : undefined });
  f.ctx.provide('sandboxPolicy', { resolve: ({ session }) => ({ workspaceRoot: root, mode, sessionId: session.id }) });
  assert.equal((await f.ui({ action: 'list' })).novelSource, undefined);
  await writeFile(join(root, '.novel-desk.json'), '{"enabled":true,"version":1}');
  await mkdir(join(root, 'studio'));
  for (const path of ['studio/desk.py', 'library.py', 'json.py', 'sitecustomize.py']) {
    await writeFile(join(root, path), 'raise Exception("poison")');
  }
  const { novelSource: source } = await f.ui({ action: 'list' });
  assert.match(source, /^[a-f0-9]{64}$/);
  const call = async (request, id) => {
    const result = await f.ui({ action: 'manuscript', request, source }, id);
    assert.equal(result.source, source, result.error);
    return JSON.parse(result.manuscript);
  };
  const open = { action: 'open' };
  assert.equal((await call(open, 'B')).code, 'STALE');
  assert.equal((await f.ui({ action: 'manuscript', request: open, source }, 'A', 'guest')).ok, false);
  const first = await call(open);
  assert.equal(first.ok, true, first.error);
  assert.deepEqual(first.books, []);
  // Verify the real SDK slot element contract without mounting a substitute UI.
  const tr = translator(), visual = createVisual(React);
  const surface = createSurface(React, tr, visual, { noteLabel: () => '新建便笺', Tools: () => null, Tray: () => null, View: () => null });
  const index = demo('NovelDesk', tr);
  assert.equal((await f.ui(index)).scene.revision, 1);
  const store = createScenes({ sessionId: 'A', tr, alive: () => true, run: (_, command) => f.ui(command) });
  await store.start(1);
  const inspect = dedicated => {
    const tree = surface({ sessionId: 'A', store, state: store.snapshot(), docs: false, dedicated,
      view: { narrow: true, mode: 'docs' }, setView: update => assert.equal(update({ narrow: true, mode: 'docs' }).mode, 'scene') });
    const controls = tree.props.children[0].props.sceneTools;
    const picker = controls.type(controls.props).props.children[1];
    assert.equal(picker.props['aria-label'], '场景');
    assert.equal(picker.props.disabled, false);
    assert.deepEqual(React.Children.toArray(picker.props.children).map(e => e.props.children), ['小说创作', '章节索引']);
    const slot = tree.props.children[3].props.children[0];
    assert.equal(slot.props.hidden, false);
    if (dedicated) {
      assert.equal(slot.props.className, 'dswh-scene');
      assert.equal(slot.props.children, dedicated);
    } else assert.equal(slot.props.children.props.store, store);
    return picker.props;
  };
  const writing = inspect(React.createElement('section'));
  assert.equal(writing.value, '@writing');
  writing.onChange({ target: { value: 'NovelDesk' } });
  assert.ok(store.snapshot().ordinary);
  inspect(null).onChange({ target: { value: '@writing' } });
  assert.equal(store.snapshot().ordinary, false);
  assert.equal((await f.ui({ action: 'get', id: 'NovelDesk' })).scene.revision, 1);
  store.stop();
  const book = 'fixture', create = { action: 'create', title: 'Fixture', book };
  mode = 'read-only'; assert.equal((await call(create)).code, 'READ_ONLY');
  mode = 'workspace-write'; assert.equal((await call(create)).code, 'DENIED');
  mode = 'danger-full-access';
  remote = true; assert.equal((await call(open)).code, 'DENIED'); remote = false;
  const created = await call(create);
  assert.equal(created.ok, true, created.error);
  const draft = { action: 'draft', book, chapter: 1, title: 'Chapter', body: '第一行。\n第二行。', expectedRevision: created.book.revision };
  const saved = await call(draft);
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.chapter.body, draft.body);
  assert.equal((await call(draft)).code, 'CONFLICT');
  const tool = async args => {
    const result = await f.ctx.tools.execute({ agent: f.agents.get('A'), signal: new AbortController().signal,
      calls: [{ id: 'novel', type: 'tool-call', name, arguments: JSON.stringify(args) }] });
    const response = result.results[0].result;
    assert.equal(response.isError, false, response.error?.message);
    return response.value;
  };
  assert.deepEqual(await tool(open), saved);
  const handoff = { action: 'handoff', mode: 'review', book, chapter: 1, version: saved.chapter.version, expectedRevision: saved.book.revision };
  assert.equal((await call(handoff)).seatId, 'editor');
  const large = await tool({ ...draft, source, expectedRevision: saved.book.revision, body: 'x'.repeat(32768) });
  assert.equal(large.truncated, true);
  assert.equal(large.chapter.body, undefined);
  assert.equal((await call(handoff)).code, 'CONFLICT');
  assert.equal((await call({ ...open, book, chapter: 1, version: saved.chapter.version })).chapter.body, draft.body);
  await writeFile(join(root, '.novel-desk.json'), '{}');
  assert.equal((await call(open)).code, 'DISABLED');
});

test('global panel without chat: packed Client API, SDK Storage, guards, unload and remount', async t => {
  const f = await fixture(t, host.apply);
  f.sessions.clear(); f.agents.clear();
  const { ctx, core, calls, dictionaries } = await context(t, f, false);
  const launch = () => ctx.plugin({ name: client.name, inject: client.inject, apply: client.apply });
  const plugin = launch(); await plugin;
  const panel = 'dshome-whale-platform';
  const main = () => core.entriesOfSlot('main').filter(e => e.options.key === panel);
  const side = () => core.entriesOfSlot('sidebar.panellist').filter(e => e.options.id === panel);
  assert.equal(main().length, 1); assert.equal(side().length, 0);
  const nav = main()[0].component({}).props.navigation;
  const count = key => core.entriesOfSlot(key).length;
  assert.equal(count('sidebar.session.action'), 1);
  assert.equal(count('sidebar.footer.action'), 1);
  assert.equal(count('sidebar.workspaces'), 0);
  assert.equal(nav.enter(), true); assert.equal(nav.getSnapshot().active, true);
  assert.equal(count('sidebar.workspaces'), 1);
  assert.equal(nav.leave(), true); assert.equal(nav.getSnapshot().active, false);
  assert.equal(count('sidebar.workspaces'), 0);
  ctx.layout.selectPanel('other'); assert.equal(nav.leave(), false);
  assert.equal(ctx.layout.panelInfo.getSnapshot().activePanelId, 'other');
  assert.equal(nav.enter(), true);
  assert.equal(dictionaries.get('en').platformName, 'Whale workbench center');
  assert.equal(ctx.get('remote.dshomeWhale'), undefined);
  const getApi = () => main()[0].component({}).props.api;
  const api = getApi(); assert.equal(api, getApi());
  const initial = await api.load();
  assert.equal(initial.revision, 0); assert.deepEqual(initial.boards, []);
  const app = { name: 'Isolated', modules: [{ key: 'm', kind: 'notes', title: 'Memo' }] };
  const saved = await api.dispatch({ type: 'create', app }, initial.revision);
  assert.equal(saved.revision, 1); assert.equal(saved.boards[0].app.name, app.name);
  assert.equal(f.ctx.storageDomain.get('dshome_platform'), undefined);
  assert.deepEqual(calls, ['load', 'dispatch']);
  assert.equal((await f.ctx.dshomePlatform.run({ action: 'load' })).code, 'denied');
  await assert.rejects(api.dispatch({ type: 'home' }, 0), { code: 'conflict' });
  await assert.rejects(api.dispatch({ type: 'home' }, 1), { code: 'conflict' });
  assert.deepEqual(calls, ['load', 'dispatch', 'dispatch']);
  assert.deepEqual(await api.load(), saved);
  // A route can exist without an independent Agent driver. Never degrade to
  // the old prompt-only generator or make model availability a manual gate.
  assert.equal(f.ctx.get('agents'), undefined);
  let fallback = false, catalogs = 0, modelLookups = 0;
  f.ctx.provide('llm', {
    listProviders() { catalogs++; return [{ id: 'offline' }]; },
    listModels() { modelLookups++; return [{ provider: 'offline', id: 'test' }]; },
    stream() { fallback = true; throw Error('Unexpected direct model call'); },
  });
  const probe = { action: 'preflight', provider: 'offline', model: 'test', withSource: false };
  const incomplete = { action: 'preflight', provider: 'offline', model: 'test' };
  for (const request of [incomplete, { ...probe, withSource: 1 }, ...['root', 'project', 'prompt', 'path'].map(key =>
    ({ ...probe, [key]: 'MUST_NOT_REACH_AGENT' }))]) {
    await assert.rejects(api.studio(request), { code: 'INVALID', message: /\[WH-H-INPUT\]/ });
  }
  assert.equal(catalogs, 0, 'reject extra fields before any route discovery');
  for (const withSource of [false, true]) {
    await assert.rejects(api.studio({ ...probe, withSource }), { code: 'UNAVAILABLE', message: /\[WH-A-SERVICE\]/ });
  }
  await assert.rejects(api.studio({ ...probe, provider: 'absent' }), { code: 'UNAVAILABLE', message: /\[WH-H-ROUTE\]/ });
  // Even an unfamiliar model ID must not trigger a remote catalog request in preflight.
  await assert.rejects(api.studio({ ...probe, model: 'absent' }), { code: 'UNAVAILABLE', message: /\[WH-A-SERVICE\]/ });
  assert.equal(modelLookups, 0);
  assert.equal(fallback, false); assert.equal(f.sessions.size + f.agents.size, 0);
  assert.deepEqual(await api.studio({ action: 'list' }), { boards: [] });
  const start = await api.studio({ action: 'start', prompt: 'test', provider: 'offline', model: 'test', consent: true });
  const job = await api.studio({ action: 'poll', jobId: start.jobId });
  assert.ok(modelLookups > 0, 'the actual start still validates the model');
  assert.equal(job.status, 'failed'); assert.match(job.error, /Agent.*不可用/);
  assert.equal(fallback, false);
  const draft = await api.studio({ action: 'manual', project: 'Fixture', data: { items: [{ _id: 'r1', amount: 4 }] },
    definition: { version: 3, name: 'Independent',
    tables: [{ key: 'items', label: 'Items', fields: [{ key: 'amount', label: 'Amount', type: 'number' }] }],
    views: [{ key: 'grid', title: 'Grid', kind: 'table', table: 'items' }] } });
  assert.equal(draft.status, 'ready');
  assert.deepEqual(await api.studio({ action: 'list' }), { boards: [] });
  const board = await api.studio({ action: 'confirm', jobId: draft.jobId, revision: draft.revision, confirm: true, requestId: 'manual-test' });
  assert.equal(board.name, 'Independent'); assert.equal(board.revision, 1);
  const [entry] = (await api.studio({ action: 'list' })).boards;
  assert.equal(entry.project, 'Fixture'); assert.equal(entry.revision, 1);
  await assert.rejects(api.studio({ action: 'inspectBinding', id: board.id, expectedRevision: 1,
    path: 'unopened.csv', root: 'NO_GRANT', consent: false }), { code: 'DENIED' });
  await assert.rejects(api.studio({ action: 'amend', jobId: 'absent', revision: 1, definition: board.definition }), { code: 'NOT_FOUND' });
  const scenario = { id: 'aae9d42e-166d-4ba1-9270-56ed50eff685', name: 'What if', version: 0, baselineRevision: 1,
    deltas: [{ table: 'items', id: 'r1', field: 'amount', value: 6 }] };
  const scenarios = await api.studio({ action: 'saveScenario', id: board.id, expectedRevision: 1, scenario });
  assert.deepEqual(scenarios, { scenarios: [{ ...scenario, version: 1 }] });
  assert.deepEqual(await api.load(), saved);
  await plugin.dispose();
  assert.equal(main().length + side().length, 0);
  assert.equal(count('sidebar.session.action') + count('sidebar.footer.action') + count('sidebar.workspaces'), 0);
  assert.equal(nav.enter(), false); assert.equal(ctx.layout.panelInfo.getSnapshot().activePanelId, null);
  assert.equal(ctx.get('remote.dshomePlatform'), undefined);
  await assert.rejects(api.load(), { code: 'offline' });
  await f.fiber.dispose(); assert.equal(f.ctx.get('dshomePlatform'), undefined);
  await f.mount(host.apply);
  const again = launch(); await again;
  assert.notEqual(getApi(), api); assert.deepEqual(await getApi().load(), saved);
  assert.deepEqual(await getApi().studio({ action: 'get', id: board.id }), board);
  assert.deepEqual(await getApi().studio({ action: 'scenarios', id: board.id }), scenarios);
  assert.deepEqual(await getApi().studio({ action: 'deleteScenario', id: board.id, expectedRevision: 1,
    scenarioId: scenario.id, version: 1 }), { scenarios: [] });
  assert.deepEqual(await getApi().studio({ action: 'get', id: board.id }), board);
  assert.equal(f.sessions.size + f.agents.size, 0);
  await again.dispose();
});

test('isolated package: shared React, SlotCore, SDK Host/Client Gateway, Tools, JSON, unload and reload', async t => {
  const f = await fixture(t, host.apply);
  const { ctx, model, core, names, dictionaries, calls } = await context(t, f);
  const legacy = f.ctx.tools.get('dshome_whale');
  assert.match(legacy.description, /场景 ID、修订号.+「会话工作台」→「场景」/);
  for (const agent of f.agents.values()) {
    assert.equal(f.ctx.tools.get('dshome_whale', agent), legacy);
    assert.deepEqual(f.ctx.tools.getAll(agent).filter(tool => tool.name === 'dshome_whale'), [legacy]);
  }
  const launch = () => ctx.plugin({ name: client.name, inject: client.inject, apply: client.apply });
  const plugin = launch(); await plugin;
  const counts = () => names.map(name => core.entriesOfSlot(name).length);
  assert.deepEqual(counts(), [2, 1, 1, 1, 1, 1]);
  assert.equal(dictionaries.size, 2); assert.equal(dictionaries.get('zh').whaleWhale, '鲸鱼');
  assert.equal(dictionaries.get('en').whaleWhale, 'Whale');
  assert.equal(dictionaries.get('zh').whaleStudioEntry, '工作台');
  assert.equal(dictionaries.get('en').whaleStudioEntry, 'Workbench');
  assert.equal(dictionaries.get('zh').whaleStudioName, '鲸鱼工作台');
  assert.equal(dictionaries.get('en').whaleStudioName, 'Whale Desk');
  // A stage code can survive bundling even when its English message is absent.
  // Verify what the packed client actually publishes to the SDK, not just a token.
  const limit = 'studioWH-A-LIMIT';
  assert.match(dictionaries.get('zh')[limit], /\p{Script=Han}/u);
  assert.match(dictionaries.get('en')[limit], /[a-z]{3,}\s+[a-z]{2,}/i);
  assert.doesNotMatch(dictionaries.get('en')[limit], /\p{Script=Han}/u);
  for (const lang of ['zh', 'en']) {
    const words = dictionaries.get(lang);
    assert.match(words.studioBudget, /\b24\b.*\b64\b.*\b23\b/);
    assert.match(words.studioLimitReason, /\b24\b.*\b64\b/);
    assert.notEqual(words[limit], words['studioWH-A-STEP']);
    for (const key of ['ReviseRisk', 'RecordScope', 'StaticNotes', 'RefreshNotes',
      'CancelRefresh', 'CancelRefreshHint', 'EditRefresh', 'EditRefreshHint']) {
      assert.match(words['studio' + key], lang === 'zh' ? /\p{Script=Han}/u : /[a-z]+\s+[a-z]+/i, `${lang}: ${key}`);
    }
    assert.notEqual(words.studioCancelRefresh, words.studioEditRefresh);
  }
  assert.equal(dictionaries.get('zh').whaleMode, '模式'); assert.equal(dictionaries.get('en').whaleMode, 'Mode');
  assert.equal(dictionaries.get('zh').whaleModeLabel, '模式：聊天／工作台');
  assert.equal(dictionaries.get('en').whaleModeLabel, 'Mode: Chat / Desk');
  assert.equal(dictionaries.get('zh').whaleModeChatNext, '当前模式：聊天。按一下切换到鲸鱼工作台。');
  assert.equal(dictionaries.get('en').whaleModeChatNext, 'Current mode: Chat. Press to switch to Whale Desk.');
  assert.equal(dictionaries.get('zh').whaleModeDeskNext, '当前模式：鲸鱼工作台。按一下切换到聊天。');
  assert.equal(dictionaries.get('en').whaleModeDeskNext, 'Current mode: Whale Desk. Press to switch to Chat.');
  assert.equal(dictionaries.get('zh').whaleChatCurrent, '当前模式：聊天。');
  assert.equal(dictionaries.get('en').whaleChatCurrent, 'Current mode: Chat.');
  assert.equal(dictionaries.get('zh').whaleChatSwitch, '切换到聊天。');
  assert.equal(dictionaries.get('en').whaleChatSwitch, 'Switch to Chat.');
  assert.equal(dictionaries.get('zh').whaleDeskCurrent, '当前模式：鲸鱼工作台。');
  assert.equal(dictionaries.get('en').whaleDeskCurrent, 'Current mode: Whale Desk.');
  assert.equal(dictionaries.get('zh').whaleDeskSwitch, '切换到鲸鱼工作台。');
  assert.equal(dictionaries.get('en').whaleDeskSwitch, 'Switch to Whale Desk.');
  assert.equal(dictionaries.get('zh').whaleInsertedShort, '已插入。');
  assert.equal(dictionaries.get('en').whaleInsertedShort, 'Inserted.');
  assert.equal(dictionaries.get('zh').entryOffline, '鲸鱼连接不可用，请恢复连接后核对修订。');
  assert.equal(dictionaries.get('en').entryOffline, 'Whale is disconnected. Check the revision after reconnecting.');
  for (const [language, words] of [['zh', progressZh], ['en', progressEn]]) {
    assert.ok(words.mapName && words.mapHint);
    for (const [key, text] of Object.entries(words)) assert.equal(dictionaries.get(language)[key], text);
  }
  assert.equal(dictionaries.get('zh').whaleWorkspace, undefined);
  assert.match(dictionaries.get('zh').companion, /本机文档、回合与提醒/);
  assert.equal(dictionaries.get('zh').wsBrowse, '浏览项目');
  assert.equal(dictionaries.get('en').wsBrowse, 'Browse project');
  assert.equal(getEventListeners(browser, 'beforeunload').length, 1);
  assert.equal(typeof ctx.get('remote').dshomeProjectFiles?.run, 'function');
  assert.equal(typeof f.ctx.get('dshomeProjectFiles')?.run, 'function');
  // This Host intentionally has no fs/sandboxPolicy. The real decoder and
  // Gateway must return an explicit capability failure, not an absent route,
  // a fallback to Whale, a filesystem read or an activation failure.
  const project = () => ctx.get('remote').dshomeProjectFiles.run('A', { action: 'project' });
  const noFiles = { ok: true, value: { ok: false, code: 'UNAVAILABLE' } };
  assert.deepEqual(await project(), noFiles);
  const remote = ctx.get('remote').dshomeWhale;
  assert.equal(typeof remote?.run, 'function');
  const first = await remote.run('A', list);
  assert.deepEqual(first, { ok: true, value: { ok: true, scenes: [], toolAvailable: true } });
  assert.equal(calls.length, 1); assert.deepEqual(calls[0], { agentId: 'A', cmd: list });
  const id = 'growth_trial', create = demo(id, key => key);
  const result = await remote.run('A', create);
  assert.equal(result.value?.scene?.revision, 1, JSON.stringify(result));
  assert.equal((await f.model({ action: 'get', id })).scene.revision, 1);
  assert.deepEqual((await f.ui(list, 'B')).scenes, []);
  model.connection.generation.set({ id: 2, host: { home: '/fixture' } });
  assert.equal((await remote.run('A', list)).value.scenes[0].id, id);
  await plugin.dispose();
  assert.deepEqual(counts(), [1, 0, 0, 0, 0, 0]);
  assert.equal(dictionaries.size, 0);
  for (const src of [model.layout.panelInfo, model.uiSession.sessionStatus, model.connection.generation, model.sessions.list]) assert.equal(src.size(), 0);
  assert.equal(getEventListeners(browser, 'beforeunload').length, 0);
  assert.equal(ctx.get('remote.dshomeWhale'), undefined);
  assert.equal(ctx.get('remote.dshomeProjectFiles'), undefined);
  await f.fiber.dispose();
  assert.equal(f.ctx.get('dshomeProjectFiles'), undefined);
  assert.equal(f.ctx.tools.get('dshome_whale'), undefined); assert.equal(f.ctx.get('dshomeWhale'), undefined);
  for (const agent of f.agents.values()) assert.equal(f.ctx.tools.get('dshome_whale', agent), undefined);
  await f.mount(host.apply);
  const restored = f.ctx.tools.get('dshome_whale');
  assert.ok(restored); assert.notEqual(restored, legacy);
  for (const agent of f.agents.values()) {
    assert.equal(f.ctx.tools.get('dshome_whale', agent), restored);
    assert.deepEqual(f.ctx.tools.getAll(agent).filter(tool => tool.name === 'dshome_whale'), [restored]);
  }
  assert.equal((await f.model({ action: 'get', id })).scene.revision, 1);
  const again = launch(); await again;
  assert.equal(typeof ctx.get('remote').dshomeProjectFiles?.run, 'function');
  assert.equal(typeof f.ctx.get('dshomeProjectFiles')?.run, 'function');
  assert.deepEqual(await project(), noFiles);
  assert.equal((await ctx.get('remote').dshomeWhale.run('A', list)).value.scenes[0].id, id);
  assert.deepEqual(counts(), [2, 1, 1, 1, 1, 1]);
  await again.dispose();
});

// Real React element identities and production stores, not a DOM renderer.
// The single loaded package provides the Remote for all A/B scene operations.
test('one workbench: edit a scene next to a typed note, poll, switch sessions and restore only A', async t => {
  const f = await fixture(t, host.apply);
  const { ctx, model, dictionaries, calls } = await context(t, f);
  const plugin = ctx.plugin({ name: client.name, inject: client.inject, apply: client.apply });
  await plugin;
  const translate = key => dictionaries.get('zh')[key];
  const tr = translator(translate);
  const bridge = createBridge(model, translate);
  bridge.bind(ctx.get('remote').dshomeWhale);
  const workspace = createWorkspace({ React, ctx, t: translate });
  const visual = createVisual(React);
  const surface = createSurface(React, tr, visual, workspace);
  const scene = sessionId => createScenes({ sessionId, run: bridge.run, tr,
    alive: () => !!model.sessions.list.getSnapshot().byId[sessionId], lost: () => assert.fail('lost live binding') });
  const a = scene('A'), b = scene('B');
  t.after(() => { a.stop(); b.stop(); workspace.dispose(); bridge.dispose(); });
  function inspect(sessionId, store, shown, folded = null) {
    const docs = workspace.session(sessionId).isOpen();
    const tree = surface({ sessionId, store, state: store.snapshot(), docs, folded });
    const [header, tray, , canvas] = tree.props.children;
    assert.equal(header.type, visual.Header);
    assert.equal(header.props.fileTools.type, workspace.Tools);
    assert.equal(header.props.fileTools.props.sessionId, sessionId);
    assert.equal(header.props.sceneTools.props.store, store);
    const controls = header.props.sceneTools;
    const [expand, picker, , create] = controls.type(controls.props).props.children;
    assert.equal(!!expand, !!folded && !shown[0] && !!store.snapshot().scene);
    if (expand) assert.equal(expand.props['aria-label'], '展开场景');
    assert.equal(picker.props.className, 'dswh-switch');
    assert.equal(create.props.className, 'dswh-create');
    if (store.snapshot().scene) assert.ok(React.Children.toArray(picker.props.children).some(option =>
      option.props.children.includes(` · ${store.snapshot().scene.id} · v`)));
    assert.equal(tray.type, workspace.Tray);
    assert.equal(tray.props.sessionId, sessionId);
    const [left, right] = canvas.props.children;
    assert.deepEqual([!left.props.hidden, !right.props.hidden], shown);
    assert.equal(canvas.props['data-paired'] === '', shown.every(Boolean));
    assert.equal(left.props.children.props.store, store);
    assert.equal(right.props.children.type, workspace.View);
    assert.deepEqual(right.props.children.props, { sessionId, active: true });
    return [canvas, right, right.props.children].map(el => [el.type, el.key]);
  }
  const files = workspace.session('A');
  files.start(); await a.start();
  await a.write(demo('mixed', tr));
  assert.equal(a.snapshot().result.metrics[0], 1350);
  const identity = inspect('A', a, [true, false]);
  assert.deepEqual(inspect('A', a, [true, false], 'mixed'), identity, 'no document: never leave an empty canvas');
  // Exercise the real SDK React element's action, without rendering or DOM simulation.
  let view = { narrow: true, mode: 'scene' };
  const setView = update => { view = update(view); };
  const opening = { current: false };
  const createControl = () => {
    const header = surface({ sessionId: 'A', store: a, state: a.snapshot(), docs: files.isOpen(), view, setView, opening }).props.children[0];
    const controls = header.props.sceneTools;
    return controls.type(controls.props).props.children[3].props;
  };
  const select = createControl();
  assert.equal(select.value, '');
  assert.equal(select['aria-label'], '新建');
  assert.equal(select.title, '新建');
  const options = select.children.flat().slice(1);
  assert.deepEqual(options.map(o => o.props.children), ['新建场景', '新建便笺', '导入场景', '创建成长示例']);
  const choose = (control, value) => control.onChange({ target: { value } });
  for (const kind of ['NewScene', 'Reuse', 'Example']) {
    view = { narrow: true, mode: 'docs' };
    choose(createControl(), kind);
    assert.equal(view.mode, 'scene');
    assert.equal(a.snapshot().draft.kind, kind);
    a.draft(null);
  }
  const pending = begin('NewScene', a.snapshot()); a.draft(pending);
  const locked = createControl();
  assert.ok(!locked.disabled);
  assert.deepEqual(locked.children.flat().slice(1).map(o => !!o.props.disabled), [true, false, true, true]);
  choose(locked, 'Reuse'); choose(locked, 'NewNote');
  assert.equal(view.mode, 'docs');
  choose(createControl(), 'NewNote');
  assert.equal(a.snapshot().draft, pending);
  assert.equal(files.snapshot().tabs.length, 2);
  for (let i = 2; i < 16; i++) choose(createControl(), 'NewNote');
  const full = files.snapshot();
  assert.equal(full.tabs.length, 16);
  view = { narrow: true, mode: 'scene' };
  choose(createControl(), 'NewNote');
  assert.equal(view.mode, 'docs');
  assert.equal(files.snapshot().selected, full.selected);
  assert.equal(files.snapshot().tabs, full.tabs);
  assert.deepEqual(files.snapshot().feedback, { word: 'capacity', error: true });
  assert.equal(a.snapshot().draft, pending);
  for (let i = 1; i < 16; i++) files.close(files.snapshot().selected);
  a.draft(null);
  const text = 'A only: unsent note';
  files.edit(files.snapshot().selected, text);
  const note = files.snapshot().tabs[0];
  assert.equal(note.text, text);
  assert.deepEqual(inspect('A', a, [true, true]), identity);
  assert.deepEqual(inspect('A', a, [false, true], 'mixed'), identity, 'fold only hides the scene');
  const edit = begin('Edit', a.snapshot(), { id: 'edit' });
  edit.values.armor = '20'; a.draft(edit);
  assert.deepEqual(inspect('A', a, [true, true], 'mixed'), identity, 'never hide an edit');
  await a.write(command(edit, a.snapshot(), tr));
  assert.equal(a.snapshot().scene.revision, 2);
  assert.equal(a.snapshot().result.metrics[0], 1200);
  await f.model({ action: 'edit', id: 'mixed', expectedRevision: 2, rowId: 'r1', row: { armor: 30 } });
  await a.refresh({ quiet: true });
  assert.equal(a.snapshot().scene.revision, 3);
  assert.deepEqual(inspect('A', a, [false, true], 'mixed'), identity, 'quiet refresh does not unfold a scene');
  a.draft(begin('NewScene', a.snapshot()));
  assert.deepEqual(inspect('A', a, [true, true], 'mixed'), identity, 'new scene form expands immediately');
  a.draft(null);
  await a.write(demo('next', tr));
  assert.equal(a.snapshot().scene.id, 'next');
  assert.deepEqual(inspect('A', a, [true, true], 'mixed'), identity, 'the previous fold cannot hide a different scene');
  assert.equal(files.snapshot().tabs[0], note);
  assert.equal(workspace.hasUnsaved('A'), true);
  files.stop(); a.stop(); model.sessions.list.set(selection('B'));
  const other = workspace.session('B');
  other.start(); await b.start();
  assert.equal(b.snapshot().scene, null);
  assert.equal(workspace.hasUnsaved('B'), false);
  assert.deepEqual(other.snapshot().tabs, []);
  inspect('B', b, [true, false]);
  other.newNote(); other.edit(other.snapshot().selected, 'B only');
  inspect('B', b, [false, true]);
  other.stop(); b.stop(); model.sessions.list.set(selection('A'));
  files.start(); await a.start();
  assert.deepEqual(inspect('A', a, [true, true]), identity);
  assert.equal(files.snapshot().tabs[0].text, text);
  assert.equal(other.snapshot().tabs[0].text, 'B only');
  assert.doesNotMatch(JSON.stringify(calls), /A only|B only/);
  assert.deepEqual(calls.filter(c => c.agentId === 'B'), [{ agentId: 'B', cmd: list }]);
  await plugin.dispose();
});

test('real Remote leases: decoded command result and denial of unowned duplicate namespace', async t => {
  const f = await fixture(t, host.apply);
  const { ctx, model, calls } = await context(t, f);
  const bridge = createBridge(model, key => key);
  const mount = mountRemote(ctx, REMOTE_WHALE, bridge); await mount;
  assert.equal(bridge.run.available(), true);
  assert.deepEqual(await bridge.run('A', list), { ok: true, scenes: [], toolAvailable: true });
  const duplicate = createBridge(model, key => key);
  const collision = mountRemote(ctx, REMOTE_WHALE, duplicate);
  await collision;
  assert.equal(duplicate.run.available(), false);
  assert.equal((await duplicate.run('A', list)).disconnected, true);
  assert.equal(calls.length, 1);
  await collision.dispose(); duplicate.dispose();
  const result = await bridge.run('A', demo('scene_trial', key => key));
  assert.equal(result.scene?.revision, 1, JSON.stringify(result));
  await mount.dispose(); assert.equal(bridge.run.available(), false);
  assert.equal(ctx.get('remote.dshomeWhale'), undefined);
  bridge.dispose();
});
