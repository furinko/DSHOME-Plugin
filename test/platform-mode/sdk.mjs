// Run only through run.mjs. Actual Cordis SlotRegistry/SlotCore and LayoutController;
// no React renderer, DOM, user profile, running server or model. The shell declarations,
// selection store, locales, session snapshots and transport data are fixture inputs.
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import { source, stores } from '../dshome/entry/support.mjs';
import { withRuntime, panel } from '../platform-acceptance/runtime.mjs';
import { readModule } from '../../src/dshome/platform/core/index.mjs';

assert.equal(await realpath(tmpdir()), process.cwd());
assert.match(basename(process.cwd()), /^whale-mode-[A-Za-z0-9]{6}$/);
const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
function load(file, target = {}) {
  const registrations = [];
  target.__ModuleLoader__ = { load: entry => registrations.push(entry) };
  compileFunction(readFileSync(file, 'utf8'), ['window'], { filename: file })(target);
  assert.equal(registrations.length, 1);
  return registrations[0];
}
const face = sdk.resolve('@deepseek-ai/dsh-client-ui-react/client');
const chunk = id => load(resolve(dirname(face), id)).factory(chunk);
const react = load(face).provides;
const imports = new Map([['@deepseek-ai/cordis', sdk('@deepseek-ai/cordis')]]);
function dependency(id) {
  if (!imports.has(id)) {
    if (Object.hasOwn(react, id)) imports.set(id, react[id](chunk));
    else if (id === '@deepseek-ai/dsh-client-ui-slots/client') imports.set(id, load(sdk.resolve(id)).factory());
    else {
      // No UI store (nor its browser persistence) is exercised by these two SDK classes.
      assert.equal(id, '@deepseek-ai/dsh-client-store');
      imports.set(id, Object.freeze({}));
    }
  }
  return imports.get(id);
}
const React = dependency('react');
const { SlotRegistry } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-renderer/client')).factory(dependency);
const { LayoutController } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-layout/client')).factory(dependency);
const workspace = 'sidebar.workspaces', list = 'sidebar.panellist';
const noop = () => null;
function shell(client, standalone) {
  new SlotRegistry(client);
  const slots = client.slots;
  const children = {};
  const add = (name, kind, scope = 'root') => { children[name] = { kind, scope }; };
  add('main', 'keyed'); add('sidebar', 'single');
  add('conversation.hero.frame', 'hoc'); add('conversation.hero.brand.mark', 'single');
  add('settings.section', 'list');
  for (const key of ['conversation.input.dock', 'conversation.session.header.utilities', 'conversation.hero.options'])
    add(key, 'list', 'session');
  slots.register({ name: 'root', children }, noop);
  const conversation = () => null;
  slots.register({ name: 'main', key: 'conversation' }, conversation);
  slots.register({ name: 'main', key: 'other' }, noop);
  function sidebar() {
    const children = {};
    for (const [name, kind] of [['sidebar.session.action', 'hoc'], ['sidebar.footer.action', 'list'],
      ['sidebar.brand.mark', 'single'], ['sidebar.brand.name', 'single'], [workspace, 'single'], [list, 'list']]) {
      if (standalone && name === list) continue;
      children[name] = { kind, scope: 'root' };
    }
    const remove = slots.register({ name: 'sidebar', children }, noop);
    slots.register({ name: workspace, children: { 'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' } } }, noop);
    if (!standalone) slots.register({ name: list, id: 'other' }, noop);
    return remove;
  }
  let collapse = sidebar();
  const info = source({ activePanelId: null });
  const layout = new LayoutController({ selectPanel: activePanelId => info.set({ activePanelId }) },
    id => slots.entries('main').some(e => e.options.key === id), info);
  client.provide('layout', layout);
  const main = key => slots.entriesOfSlot('main').find(e => e.options.key === key);
  const rail = () => slots.entriesOfSlot(workspace)[0];
  return { slots, info, layout, main, rail, conversation, rebuild() { collapse(); collapse = sidebar(); } };
}

async function preflight() {
  const { Context } = sdk('@deepseek-ai/cordis');
  const client = new Context();
  try {
    const { slots, layout, info, rail } = shell(client, true);
    const original = rail();
    assert.throws(() => slots.register({ name: workspace }, noop), /already has a registration at priority 0/);
    const release = slots.inject(workspace, () => slots.register({ name: workspace, priority: -1 }, noop));
    assert.notEqual(rail(), original);
    release(); assert.equal(rail(), original);
    layout.selectPanel('other'); assert.throws(() => layout.selectPanel(panel), /not registered/);
    assert.equal(info.getSnapshot().activePanelId, 'other');
    layout.selectPanel(null); assert.equal(info.getSnapshot().activePanelId, null);
  } finally { await client.fiber.dispose(); }
  console.log('PASS rc.4 SDK preflight: SlotRegistry collision, inject/release, LayoutController selection + invalid key');
}

// Call the package's pure element factories only. Do not mount Mode, Center, or
// any hook-using component. Permission checks here are inputs, not host ACL tests.
function controls(slots, nav) {
  const entry = (key, id) => slots.entriesOfSlot(key).find(e => e.options.id === `dshome-plugin.whale-${id}`).component;
  const row = entry('sidebar.session.action', 'switch');
  const fallback = entry('sidebar.footer.action', 'fallback');
  const native = React.createElement('button');
  const view = nav.getSnapshot();
  const action = wide => row({ wide, children: native }).props.children(view.active, view);
  const [primary, toggle] = action(true).props.children;
  assert.equal(toggle.props.active, view.active);
  if (!view.active) {
    assert.equal(primary, native); assert.equal(action(false), native);
  } else {
    for (const button of [primary, action(false).props.children.at(-1)]) {
      assert.equal(button.type, 'button');
      assert.equal(button.props.disabled, !view.ready || view.disabled);
      assert.equal(typeof button.props.onClick, 'function');
    }
  }
  const buttons = [toggle];
  for (const wide of [true, false]) for (const allowed of [true, false]) {
    const result = fallback({ wide, useRemoteAccess: key => { assert.equal(key, 'session/create'); return allowed; } });
    if (wide && allowed) assert.equal(result, null);
    else {
      const compact = result.props.children(view.active);
      assert.equal(compact.props.active, view.active); assert.equal(compact.props.compact, true);
      buttons.push(compact);
    }
  }
  return { primary, toggle(index) {
    const control = buttons[index];
    const mode = control.type(control.props);
    const [seat, status] = mode.type(mode.props).props.children;
    const button = seat.props.children.find(child => child.type === 'button');
    assert.equal(button.props['aria-pressed'], view.active);
    assert.equal(button.props.disabled, false);
    assert.equal(React.Children.count(status.props.children), 0, 'no stale session warning');
    const prevented = new Event('click', { cancelable: true });
    prevented.preventDefault(); button.props.onClick(prevented);
    assert.equal(nav.getSnapshot().active, view.active);
    button.props.onClick(new CustomEvent('click', { detail: 0 }));
    assert.equal(nav.getSnapshot().active, !view.active);
  } };
}

const [, , bundle, phase] = process.argv;
const previous = ['seed', 'rollback'].includes(phase);
const first = ['seed', 'fresh'].includes(phase);
const standalone = ['write', 'fresh'].includes(phase);
const app = { name: 'Synthetic QA', modules: [{ key: 'memo', title: 'Memo', kind: 'notes' }] };

async function mount(client) {
  const frame = shell(client, standalone);
  const { slots, info, main, rail, layout, conversation } = frame;
  const model = stores();
  const initial = structuredClone(model.sessions.list.getSnapshot());
  client.provide('locale', { register: () => () => {}, bind: () => key => key });
  if (!standalone) {
    client.provide('theme', { overrideTokens: () => () => {} });
    client.provide('sessions', model.sessions);
    client.provide('uiSession', model.uiSession);
    client.provide('uiSession.sessionStatus', model.uiSession.sessionStatus);
  }
  const events = new EventTarget();
  const registration = load(join(bundle, 'client.js'), events);
  assert.equal(registration.id, 'dshome-plugin');
  const plugin = registration.factory(id => { assert.equal(id, 'react'); return React; });
  const fiber = client.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply });
  await fiber;
  const props = () => {
    // Production main is a hook-free element factory. Only read its service props.
    const element = main(panel).component({});
    assert.ok(React.isValidElement(element));
    return element.props;
  };
  const { api, navigation: nav } = props();
  let original = rail();
  const checkRegistrations = () => {
    assert.equal(main('conversation').component, conversation);
    assert.deepEqual(slots.entries(list).map(e => e.options.id).sort(),
      standalone ? [] : previous ? [panel, 'other'] : ['other'], 'global shortcuts');
    for (const [slot, suffix, wanted] of [
      ['sidebar.session.action', 'switch', !previous || !standalone],
      ['sidebar.footer.action', 'fallback', !previous],
      ['conversation.session.header.utilities', 'entry', !standalone],
      ['conversation.hero.options', 'hero', !standalone],
      ['conversation.hero.frame', 'frame', !standalone],
      ['conversation.input.dock', 'bridge', !standalone],
    ]) assert.equal(slots.entries(slot).filter(e => e.options.id === 'dshome-plugin.whale-' + suffix).length, Number(wanted), slot);
  };
  checkRegistrations();
  assert.equal(getEventListeners(events, 'beforeunload').length, 1);
  const guarded = () => !events.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  assert.equal(guarded(), false);
  const checkPanel = id => {
    assert.equal(info.getSnapshot().activePanelId, id);
    assert.deepEqual(model.sessions.list.getSnapshot(), initial);
    assert.equal(props().api, api);
    assert.equal(props().navigation, nav);
    checkRegistrations();
    if (!previous) assert.equal(nav.getSnapshot().active, id === panel);
    if (!previous && id === panel) {
      assert.equal(rail().options.priority, -1);
      assert.equal(slots.entries(workspace).length, 2);
    } else {
      assert.equal(rail(), original);
      assert.equal(slots.entries(workspace).length, 1);
    }
  };
  checkPanel(null);
  if (!previous) {
    // Wide new-session row, wide read-only peer, both collapsed peer states.
    for (let i = 0; i < 4; i++) {
      controls(slots, nav).toggle(i); checkPanel(panel);
      controls(slots, nav).toggle(i); checkPanel(null);
    }
    for (let i = 0; i < 3; i++) {
      nav.enter(); checkPanel(panel);
      layout.selectPanel('other'); checkPanel('other');
      assert.equal(nav.leave(), false); checkPanel('other');
      layout.selectPanel(panel); checkPanel(panel);
      nav.leave(); checkPanel(null);
    }
    nav.enter(); frame.rebuild(); checkPanel(panel);
    original = slots.entries(workspace).find(e => e.options.priority !== -1);
    nav.leave(); checkPanel(null);
    const foreign = () => null;
    const release = slots.register({ name: workspace, priority: -1 }, foreign);
    layout.selectPanel(panel);
    assert.equal(info.getSnapshot().activePanelId, panel);
    assert.equal(rail().component, foreign, 'conflict must not remove an earlier occupant');
    nav.leave(); assert.equal(rail().component, foreign);
    release(); checkPanel(null);
  }
  layout.selectPanel(panel); checkPanel(panel);
  return { api: { api, nav, layout, guarded, checkPanel, primary: () => controls(slots, nav).primary }, async unload() {
    // Dispose with the panel active, not just after an orderly return to chat.
    checkPanel(panel);
    await fiber.dispose();
    if (!previous) {
      assert.equal(info.getSnapshot().activePanelId, null);
      assert.equal(nav.enter(), false); assert.equal(nav.create(), false);
    }
    assert.equal(main(panel), undefined); assert.equal(main('conversation').component, conversation);
    assert.equal(rail(), original); assert.equal(slots.entries(workspace).length, 1);
    assert.equal(info.size(), 0);
    assert.equal(client.get('remote.dshomePlatform'), undefined);
    assert.equal(getEventListeners(events, 'beforeunload').length, 0);
    assert.throws(() => layout.selectPanel(panel), /not registered/);
    for (const key of [list, 'sidebar.session.action', 'sidebar.footer.action', 'conversation.session.header.utilities',
      'conversation.hero.frame', 'conversation.hero.options', 'conversation.input.dock'])
      assert.equal(slots.entries(key).length, Number(key === list && !standalone), key);
  } };
}

async function legacy({ raw, sessions }) {
  const agentId = 'A';
  sessions.set(agentId, { id: agentId });
  async function send(cmd) {
    const reply = await raw({ agentId, cmd: { id: 'Legacy', ...cmd } }, 'dshomeWhale/run');
    assert.ok(reply.ok && reply.value.ok, JSON.stringify(reply));
    return reply.value.scene;
  }
  const fields = [{ key: 'memo', label: 'Memo', type: 'text' }];
  const rows = [{ memo: 'SESSION_ONLY' }];
  if (phase === 'seed' || existsSync('fresh.ok')) await send({ action: 'create', title: 'Legacy', fields, rows });
  assert.deepEqual((await send({ action: 'get' })).rows, rows);
  sessions.clear();
}

async function verify(f) {
  const { api } = f.api;
  if (standalone) for (const ctx of [f.client, f.host]) assert.equal(ctx.get('sessions'), undefined);
  let state = await api.load();
  if (first) {
    assert.equal(state.revision, 0);
    state = await api.dispatch({ type: 'create', app, project: 'QA' }, state.revision);
  } else assert.deepEqual(state, JSON.parse(await readFile('expected.json', 'utf8')), 'cross-process persisted state');
  const boardId = state.active, key = 'memo';
  const memo = () => readModule(state, boardId, key);
  state = await api.dispatch({ type: 'write', boardId, key, ...memo(), data: { text: `saved-${phase}` } }, state.revision);
  assert.equal(memo().data.text, `saved-${phase}`);
  if (!previous) {
    const { exercise } = await import('./scenes.mjs');
    state = await exercise(f, state, app);
  }
  assert.deepEqual(await api.load(), state);
  assert.deepEqual(f.lookups, [], 'platform must not resolve any Session');
  if (!standalone) await legacy(f);
  assert.ok(!JSON.stringify(state).includes('SESSION_ONLY'));
  await writeFile('expected.json', JSON.stringify(state));
  return { rpc: f.calls.length, revision: state.revision };
}

if (phase === 'preflight' || first) await preflight();
if (phase !== 'preflight') {
  let result;
  await withRuntime(bundle, join(process.cwd(), 'data'), { candidate: true, standalone, mount }, async f => { result = await verify(f); });
  console.log(`PASS ${phase}: ${previous ? '31' : 'candidate'}, pid=${process.pid}, rpc=${result.rpc}, revision=${result.revision}`);
}
await writeFile(phase + '.ok', String(process.pid), { flag: 'wx' });
