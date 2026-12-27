import assert from 'node:assert/strict';
import test from 'node:test';
import { source } from '../support/source.mjs';
import { createApi } from '../../src/dshome/platform/bridge.mjs';
import { applyPlatform, PlatformService } from '../../src/dshome/platform/host.mjs';
import { createSession, navigationState, findStudioBoards } from '../../src/dshome/platform/center/session.mjs';
import { createNavigation } from '../../src/dshome/platform/navigation/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { persistScenario } from '../../src/dshome/platform/studio/scenarios/session.mjs';
import { applyCommand, emptyState } from '../../src/dshome/platform/core/index.mjs';
import { requestSchema, resultSchema } from '../../src/dshome/platform/wire.mjs';

const list = { action: 'studio', request: { action: 'list' } };
const classic = { type: 'create', app: { name: 'A', modules: [{ key: 'memo', kind: 'notes', title: 'Notes' }] } };
function fixture(run) {
  const connection = new AbortController(), old = applyCommand(emptyState(), classic);
  const peer = { principal: { kind: 'owner' }, signal: connection.signal };
  const f = { connection, peer, old, disposed: 0, logs: [], opens: 0 };
  const ctx = {
    invocation: { peer }, typert: { register() {} }, provide(_, service) { f.service = service; },
    inject(_, init) { init(ctx); }, effect(start) { f.dispose = start(); },
    storageDomain: { open() {
      f.opens++;
      return { table: () => ({ get: () => old, put: assert.fail }), close() {} };
    } },
  };
  applyPlatform(ctx, (child, options) => {
    assert.equal(child, ctx);
    return { run(...args) { f.logs.push(args); return run(options, ...args); }, dispose() { f.disposed++; } };
  });
  const generation = f.generation = source({ id: 1 });
  const bridge = f.bridge = createApi({ connection: { generation } });
  bridge.bind({ async run(...args) { return { ok: true, value: await f.service.run(...args) }; } });
  return f;
}

test('Studio payloads are distinct, lossless JSON with an independent byte budget', () => {
  const request = { action: 'manual', text: '新'.repeat(360000) };
  assert.ok(requestSchema.safeParse({ action: 'studio', request }).success);
  assert.ok(resultSchema.safeParse({ ok: true, studio: request }).success);
  assert.ok(!requestSchema.safeParse({ action: 'ai', request }).success);
  assert.ok(!resultSchema.safeParse({ ok: true, result: request }).success);
  assert.ok(!requestSchema.safeParse({ ...list, owner: true }).success);
  for (const request of [[], {}, { action: 'list', a: undefined }, { action: 'list', nested: { constructor: 1 } },
    { action: 'manual', text: '鲸'.repeat(2800000) }]) assert.ok(!requestSchema.safeParse({ action: 'studio', request }).success);
});

test('preflight carries only route and source mode, without a job, catalog access or ambiguous write', async t => {
  const gate = Promise.withResolvers();
  const f = fixture(() => gate.promise);
  t.after(async () => { await f.dispose(); f.bridge.dispose(); });
  const probe = { action: 'preflight', provider: 'offline', model: 'test', withSource: true };
  const rpc = new AbortController();
  const aborted = f.bridge.api.studio(probe, rpc.signal);
  assert.deepEqual(f.logs[0][0], probe);
  assert.equal(f.bridge.hasUnsaved(), false);
  rpc.abort(); gate.resolve({ ok: true });
  await assert.rejects(aborted, { code: 'CANCELLED' });
  assert.deepEqual(await f.bridge.api.studio({ ...probe, withSource: false }), { ok: true });
  assert.equal(f.logs.length, 2); assert.equal(f.opens, 0);
});

test('only the authenticated connection can run; RPC and connection lifetimes are not interchangeable', async () => {
  const pending = Promise.withResolvers();
  const f = fixture(() => pending.promise);
  f.peer.principal.kind = 'guest';
  await assert.rejects(f.bridge.api.studio(list.request), { code: 'DENIED' });
  f.peer.principal.kind = 'owner';
  assert.equal(f.logs.length, 0);
  const rpc = new AbortController();
  const call = f.bridge.api.studio(list.request, rpc.signal);
  const [request, signal, peerSignal, owner] = f.logs[0];
  assert.deepEqual(request, list.request);
  assert.equal(f.opens, 0);
  assert.equal(peerSignal, f.connection.signal);
  rpc.abort();
  assert.equal(signal.aborted, true); assert.equal(owner(), true);
  f.peer.principal.kind = 'guest'; assert.equal(owner(), false);
  f.peer.principal.kind = 'owner'; f.connection.abort(); assert.equal(owner(), false);
  pending.resolve({ boards: [] });
  await assert.rejects(call, { code: 'CANCELLED' });
  await assert.rejects(f.bridge.api.studio(list.request), { code: 'DENIED' });
  assert.equal(f.logs.length, 1);
  await f.dispose(); f.bridge.dispose();
});

test('upgrade reads a copy on demand; unloading revokes both old reads and outstanding Studio calls', async () => {
  const gate = Promise.withResolvers();
  const f = fixture(async ({ loadLegacy }, request, signal) => {
    if (request.action === 'upgrade') return loadLegacy(signal);
    return gate.promise;
  });
  const copy = await f.bridge.api.studio({ action: 'upgrade', boardId: f.old.active });
  assert.deepEqual(copy, f.old); copy.boards[0].name = 'changed';
  assert.equal(f.old.boards[0].name, 'A');
  assert.equal(f.opens, 1);
  const call = f.bridge.api.studio(list.request);
  await f.dispose();
  assert.equal(f.logs[1][1].aborted, true); assert.equal(f.logs[1][3](), false);
  gate.resolve({ boards: ['late'] });
  await assert.rejects(call, { code: 'DENIED' });
  assert.equal(f.disposed, 1);
  await assert.rejects(f.bridge.api.studio(list.request), { code: 'UNAVAILABLE' });
  f.bridge.dispose();
});

test('only public failures cross the boundary; an ambiguous Studio save cannot poison the classic catalog', async () => {
  const f = fixture((_, request) => {
    if (request.action === 'confirm') return { illegal: undefined };
    if (request.action === 'edit') throw Object.assign(Error('private path'), { code: 'STALE', publicMessage: 'Check revision' });
    throw Error('private path');
  });
  const { api } = f.bridge;
  await api.load();
  await assert.rejects(api.studio(list.request), e => e.code === 'FAILED' && !e.message.includes('private'));
  await assert.rejects(api.studio({ action: 'edit' }), { code: 'STALE', message: 'Check revision' });
  await assert.rejects(api.studio({ action: 'confirm' }), { code: 'UNCERTAIN' });
  await assert.rejects(api.dispatch(classic, 0), { code: 'conflict' });
  assert.equal(f.logs.length, 3);
  await f.dispose(); f.bridge.dispose();
});

test('a generation change fences late Studio saves without replay and rejects cross-routed receipts', async () => {
  const generation = source({ id: 1 });
  const bridge = createApi({ connection: { generation } });
  const pending = Promise.withResolvers(); let calls = 0;
  bridge.bind({ run() { calls++; return pending.promise; } });
  const write = bridge.api.studio({ action: 'restore' });
  assert.equal(bridge.hasUnsaved(), true);
  generation.set({ id: 2 });
  pending.resolve({ ok: true, value: { ok: true, studio: { revision: 2 } } });
  await assert.rejects(write, { code: 'UNCERTAIN' });
  assert.equal(bridge.hasUnsaved(), false); assert.equal(calls, 1);
  bridge.bind({ run() { return { ok: true, value: { ok: true, result: { boards: [] } } }; } });
  await assert.rejects(bridge.api.studio(list.request), { code: 'INVALID' });
  bridge.dispose();
});

test('default create, resume, upgrade and overlapping board ids keep separate catalog and navigation state', async () => {
  let state = applyCommand(emptyState(), classic);
  const session = createSession({ load: async () => state, dispatch: async cmd => state = applyCommand(state, cmd) });
  await session.reload();
  const id = state.active, nav = () => navigationState(session);
  session.onCatalog([{ id, name: 'B', data: 'never in sidebar' }], id);
  assert.equal(nav().onCreate(), true);
  assert.deepEqual(session.view().studioRoute, { initialMode: 'create', navigationKey: 1 });
  assert.equal(nav().studio, true);
  assert.deepEqual(nav().studioRows, [{ id: `studio:${id}`, name: 'B', open: true, current: true, space: false, favorite: false }]);
  assert.ok(nav().onHome()); assert.equal(nav().studio, false);
  assert.ok(nav().resumeStudio()); assert.equal(session.view().studioRoute.initialMode, 'resume');
  assert.ok(await nav().onOpen(`studio:${id}`));
  assert.deepEqual(session.view().studioRoute, { initialMode: 'open', initialBoardId: id, navigationKey: 3 });
  assert.equal(state.revision, 1);
  assert.ok(await nav().onOpen(id)); assert.equal(state.revision, 2); assert.equal(nav().studio, false);
  session.update({ sheet: { kind: 'Manage', boardId: id } });
  const off = session.registerFlush(id, () => { throw Error('unsaved'); });
  assert.equal(await nav().upgrade(id), false); assert.equal(session.view().sheet.kind, 'Manage');
  off(); assert.ok(await nav().upgrade(id));
  assert.deepEqual(session.view().studioRoute, { initialMode: 'upgrade', legacyBoardId: id, navigationKey: 4 });
  assert.equal(state.boards.length, 1); assert.equal(state.revision, 2);
  session.onCatalog([{ id, name: 'B' }, { id: 'c', name: 'C' }], 'c', [id, 'c']);
  assert.deepEqual(nav().studioRows.map(row => [row.current, row.open]), [[false, true], [true, true]]);
});

test('same-name Studio boards remain searchable and operable through a legacy load failure, retry and late conflict', async t => {
  const boards = [{ id: 'a', name: '成本', project: '海岛', revision: 2 }, { id: 'b', name: '成本', project: 'Forest', revision: 3 }];
  const f = fixture((_, r) => r.action === 'list' ? { boards } : { board: boards.find(b => b.id === r.id) });
  const { api } = f.bridge;
  const session = createSession(api), catalog = f.service.scope.catalog;
  const run = catalog.run;
  const fail = () => { catalog.run = async request => { assert.equal(request.action, 'load'); return { ok: false, code: 'unavailable', error: 'classic unavailable' }; }; };
  const rail = createNavigation({ layout: { panelInfo: source({ activePanelId: 'center' }) }, slots: { inject: () => () => {} } }, {}, api, { panel: 'center' });
  t.after(async () => { rail.dispose(); await f.dispose(); f.bridge.dispose(); });
  const publish = () => rail.publish(navigationState(session));
  fail(); await session.reload();
  assert.equal(session.read().blocked, true); assert.equal(session.read().state, null);
  session.onCatalog((await api.studio({ action: 'list' })).boards);
  publish(); assert.equal(rail.getSnapshot().ready, true);
  assert.deepEqual(rail.getSnapshot().items.map(row => row.name), ['成本', '成本']);
  assert.deepEqual(rail.getSnapshot().items.map(row => row.subtitle), ['海岛 · v2', 'Forest · v3']);
  assert.deepEqual(findStudioBoards(session.view().studioBoards, 'forest 成本 V3').map(b => b.id), ['b']);
  assert.ok(rail.create()); publish(); assert.ok(rail.home()); publish();
  assert.ok(await rail.open('studio:b')); assert.equal(session.view().studioRoute.initialBoardId, 'b');
  assert.deepEqual(await api.studio({ action: 'get', id: 'b' }), { board: boards[1] });
  await assert.rejects(session.dispatch(classic), { code: 'conflict' });
  await assert.rejects(session.flush(['b1']), { code: 'conflict' });
  assert.equal(f.opens, 0);
  catalog.run = run; await session.reload(); publish();
  assert.equal(rail.getSnapshot().items.length, 3); assert.equal(navigationState(session).studio, true);
  fail(); await session.reload(); publish();
  assert.equal(rail.getSnapshot().items.length, 2); assert.equal(await rail.open('b1'), false);
  assert.ok(rail.home()); publish(); assert.ok(rail.create());
  assert.equal(f.opens, 1);
});

function runningStudio(t, store = { close() {} }) {
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const ctx = { provide() {}, invocation: { peer } };
  const service = new PlatformService(ctx), signals = [];
  const studio = createController({ store, authorizeModel() {},
    make({ signal }) {
      signals.push(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
  service.scope = { catalog: { signal: new AbortController().signal }, studio };
  t.after(() => studio.dispose());
  const call = request => service.run({ action: 'studio', request }, new AbortController().signal);
  const start = { action: 'start', provider: 'offline', model: 'test', prompt: 'test', consent: true };
  return { ctx, peer, call, start, signals };
}

test('PlatformService revokes a running job immediately on transient guest access, without killing other grants', async t => {
  const { ctx, peer, call, start, signals } = runningStudio(t);
  const begun = await call(start);
  assert.equal(begun.studio.status, 'running');
  const poll = { action: 'poll', jobId: begun.studio.jobId };
  ctx.invocation.peer = { principal: { kind: 'guest' }, signal: new AbortController().signal };
  assert.equal((await call(poll)).code, 'denied'); assert.equal(signals[0].aborted, false);
  ctx.invocation.peer = { principal: { kind: 'guest' }, signal: peer.signal };
  const denied = call(poll);
  ctx.invocation.peer = peer;
  assert.equal(signals[0].aborted, true); assert.equal((await denied).code, 'denied');
  assert.equal((await call(poll)).code, 'NOT_FOUND');
  assert.equal((await call(start)).studio.status, 'running'); assert.equal(signals[1].aborted, false);
});

test('a stale list must not revoke a fresh maker after a grant change on the same signal', async t => {
  const read = Promise.withResolvers(), entered = Promise.withResolvers();
  const { ctx, peer, call, start, signals } = runningStudio(t, {
    run(r) { assert.equal(r.action, 'list'); entered.resolve(); return read.promise; }, close() {},
  });
  const oldJob = await call(start);
  const oldRead = call({ action: 'list' });
  await entered.promise;
  ctx.invocation.peer = { principal: { kind: 'guest' }, signal: peer.signal };
  assert.equal((await call({ action: 'poll', jobId: oldJob.studio.jobId })).code, 'denied');
  assert.equal(signals[0].aborted, true);
  ctx.invocation.peer = peer;
  const fresh = await call(start);
  assert.equal(fresh.studio.status, 'running'); assert.equal(signals[1].aborted, false);
  read.resolve([{ id: 'from-old-grant' }]);
  assert.equal((await oldRead).code, 'denied');
  assert.equal(signals[1].aborted, false);
  assert.equal((await call({ action: 'poll', jobId: fresh.studio.jobId })).studio.status, 'running');
});

for (const action of ['saveScenario', 'deleteScenario']) {
  test(`${action} protects beforeunload, fences a lost grant, and reconciles by list, never receipt`, async t => {
    const gate = Promise.withResolvers();
    const f = fixture((_, r) => r.action === 'scenarios' ? { scenarios: [] } : gate.promise);
    t.after(async () => { await f.dispose(); f.bridge.dispose(); });
    const { api } = f.bridge;
    const write = api.studio({ action, id: 'sample' });
    assert.equal(f.bridge.hasUnsaved(), true);
    f.peer.principal.kind = 'guest';
    await assert.rejects(api.studio(list.request), { code: 'DENIED' });
    f.peer.principal.kind = 'owner';
    gate.resolve({ scenarios: [] });
    await assert.rejects(write, { code: 'UNCERTAIN' });
    assert.equal(f.bridge.hasUnsaved(), false);
    assert.deepEqual(await api.studio({ action: 'scenarios', id: 'sample' }), { scenarios: [] });
    assert.deepEqual(f.logs.map(([r]) => r.action), [action, 'scenarios']);
    const remove = action === 'deleteScenario', attempts = [];
    const board = { id: 'sample', revision: 1, data: { items: [{ _id: 'r', amount: 2 }] },
      definition: { tables: [{ key: 'items', fields: [{ key: 'amount', type: 'number' }] }] } };
    const item = { id: 'aae9d42e-166d-4ba1-9270-56ed50eff685', name: 'Trial', version: remove ? 1 : 0,
      baselineRevision: 1, deltas: [{ table: 'items', id: 'r', field: 'amount', value: 4 }] };
    const scenarios = remove ? [] : [{ ...item, version: 1 }];
    f.bridge.bind({ async run({ request }) {
      attempts.push(request.action);
      if (request.action === action) throw Error('lost');
      return { ok: true, value: { ok: true, studio: { scenarios } } };
    } });
    const reconciled = await persistScenario(api.studio, board, item, remove);
    assert.deepEqual(attempts, [action, 'scenarios']);
    assert.deepEqual(reconciled.list, scenarios);
  });
}
