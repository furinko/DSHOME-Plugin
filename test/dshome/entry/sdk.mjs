// Called by package.mjs using the installation's Node/ASAR reader.
// No DOM, renderer, live profile, model, user store or network is involved.
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { test } from 'node:test';
import { stores } from './support.mjs';
import { createBridge, mountRemote } from '../../../src/dshome/entry/bridge.mjs';
import { REMOTE_WHALE } from '../../../src/dshome/data/wire.mjs';
import { demo } from '../../../src/dshome/ui/forms.mjs';

const trial = process.argv[2], bundle = join(trial, 'A');
const sdk = createRequire(join(process.env.DSH_SDK_ROOT, 'package.json'));
const { Context } = sdk('@deepseek-ai/cordis');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const gateway = sdk('@deepseek-ai/dsh-api-gateway/client');
const { fixture } = await import(pathToFileURL(join(trial, 'test/dshome/data/sdk.mjs')));
const host = await import(pathToFileURL(join(bundle, 'index.js')));
assert.equal(host.name, 'dshome-plugin'); assert.deepEqual(host.inject, ['sessions', 'typert']);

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
const browser = new EventTarget();
const registration = load(join(bundle, 'client.js'), browser);
assert.equal(registration.id, host.name);
const client = registration.factory(id => { assert.equal(id, 'react'); return React; });
assert.equal(client.name, host.name);
const list = { action: 'list' };

async function context(t, f) {
  const ctx = new Context(), model = stores(), calls = [];
  t.after(() => ctx.fiber.dispose());
  const core = new SlotCore();
  const frame = 'conversation.hero.frame';
  const names = [frame, 'conversation.input.dock', 'conversation.session.header.utilities', 'conversation.hero.options', 'settings.section'];
  const children = Object.fromEntries(names.map(name => [name, { kind: name === frame ? 'hoc' : 'list',
    scope: name === 'settings.section' ? 'root' : 'session' }]));
  core.register({ name: 'root', children }, () => null);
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
  ctx.provide('sessions', model.sessions); ctx.provide('layout', model.layout);
  ctx.provide('uiSession', model.uiSession);
  ctx.provide('uiSession.sessionStatus', model.uiSession.sessionStatus);
  ctx.provide('connection', { ...model.connection, interactions: 'none', rpc: {
    open() { throw Error('unexpected stream'); },
    async call(prefix, endpoint, payload, signal) {
      assert.equal(prefix, '/api'); assert.equal(endpoint, 'dshomeWhale/run');
      const { agentId, cmd } = payload.args;
      calls.push({ agentId, cmd });
      return f.raw(cmd, agentId, 'owner', signal);
    },
  } });
  new TypertRegistry(ctx);
  await ctx.plugin({ name: 'sdk.client', inject: gateway.inject, apply: gateway.apply });
  return { ctx, model, core, names, dictionaries, calls };
}

test('isolated package: shared React, SlotCore, SDK Host/Client Gateway, Tools, JSON, unload and reload', async t => {
  const f = await fixture(t, host.apply);
  const { ctx, model, core, names, dictionaries, calls } = await context(t, f);
  const launch = () => ctx.plugin({ name: client.name, inject: client.inject, apply: client.apply });
  const plugin = launch(); await plugin;
  const counts = () => names.map(name => core.entriesOfSlot(name).length);
  assert.deepEqual(counts(), [2, 1, 2, 2, 1]);
  assert.equal(dictionaries.size, 2); assert.equal(dictionaries.get('zh').whaleWhale, '鲸鱼');
  assert.equal(dictionaries.get('en').whaleWhale, 'Whale');
  assert.equal(getEventListeners(browser, 'beforeunload').length, 1);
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
  assert.deepEqual(counts(), [1, 0, 0, 0, 0]);
  assert.equal(dictionaries.size, 0);
  for (const src of [model.layout.panelInfo, model.uiSession.sessionStatus, model.connection.generation, model.sessions.list]) assert.equal(src.size(), 0);
  assert.equal(getEventListeners(browser, 'beforeunload').length, 0);
  assert.equal(ctx.get('remote.dshomeWhale'), undefined);
  await f.fiber.dispose();
  assert.equal(f.ctx.tools.get('dshome_whale'), undefined); assert.equal(f.ctx.get('dshomeWhale'), undefined);
  await f.mount(host.apply);
  const again = launch(); await again;
  assert.equal((await ctx.get('remote').dshomeWhale.run('A', list)).value.scenes[0].id, id);
  assert.deepEqual(counts(), [2, 1, 2, 2, 1]);
  await again.dispose();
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
