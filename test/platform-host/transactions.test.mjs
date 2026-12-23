import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../src/dshome/platform/bridge.mjs';
import { createCatalog } from '../../src/dshome/platform/host.mjs';
import { requestSchema, REMOTE_PLATFORM } from '../../src/dshome/platform/wire.mjs';
import { applyCommand, emptyState } from '../../src/dshome/platform/core/index.mjs';
import { source } from '../dshome/entry/support.mjs';
import { zh, en } from '../../src/dshome/entry/locale.mjs';
import { uiZh, uiEn } from '../../src/dshome/ui/locale.mjs';
import { workspaceZh, workspaceEn } from '../../src/dshome/workspace/locale.mjs';
import { progressZh, progressEn } from '../../src/dshome/progress/index.mjs';
import { platformZh, platformEn } from '../../src/dshome/platform/client.mjs';
import { moduleZh, moduleEn } from '../../src/dshome/platform/modules/index.mjs';
import { centerZh, centerEn } from '../../src/dshome/platform/center/locale.mjs';
import { aiZh, aiEn } from '../../src/dshome/platform/ai/client.mjs';

const create = { type: 'create', app: { name: 'Trial', modules: [{ key: 'memo', kind: 'notes', title: 'Memo' }] } };
const write = { action: 'dispatch', command: create, expectedRevision: 0 };
const owner = () => true;

test('center, modules and assistant labels never shadow another page or override a legacy key', () => {
  const check = (current, legacy, ...domains) => {
    const contributed = domains.flatMap(dict => Object.keys(dict));
    assert.equal(new Set(contributed).size, contributed.length);
    assert.deepEqual(Object.keys(current).filter(key => key in legacy), []);
    for (const dict of domains) for (const [key, value] of Object.entries(dict)) assert.equal(current[key], value);
  };
  check(platformZh, { ...zh, ...uiZh, ...workspaceZh, ...progressZh }, moduleZh, centerZh, aiZh);
  check(platformEn, { ...en, ...uiEn, ...workspaceEn, ...progressEn }, moduleEn, centerEn, aiEn);
  assert.deepEqual(Object.keys(platformZh).sort(), Object.keys(platformEn).sort());
});

test('an oversized UTF-8 command is rejected before delivery with the size limit', async () => {
  const generation = source({ id: 1 }), bridge = createApi({ connection: { generation } });
  let calls = 0;
  bridge.bind({ run() { calls++; return { ok: true, value: { ok: true, state: emptyState() } }; } });
  await bridge.api.load();
  await assert.rejects(bridge.api.dispatch({ type: 'write', data: '字'.repeat(350000) }, 0), /1 MiB.*整本.*16 MiB.*另存.*拆分/);
  assert.equal(calls, 1);
  bridge.dispose();
});

test('one direct Remote parameter, no user selector, hidden keys or lossy payloads', () => {
  const [descriptor] = REMOTE_PLATFORM.descriptors;
  assert.equal(descriptor.scope, undefined);
  assert.deepEqual(descriptor.parameters.map(p => p.source), ['json']);
  assert.equal(requestSchema.safeParse(write).success, true);
  const forged = JSON.parse('{"type":"home","__proto__":{"role":"owner"}}');
  for (const payload of [
    { ...write, userId: 'other' }, { action: 'load', agentId: 'A' }, { action: 'load', path: '../legacy' },
    { ...write, expectedRevision: -1 }, { ...write, expectedRevision: 2 ** 53 }, { ...write, command: forged },
    { action: 'ai', request: { prompt: '占'.repeat(350000) } }, { ...write, command: { key: Infinity } },
  ]) assert.equal(requestSchema.safeParse(payload).success, false);
});

test('aggregate storage limit refuses publication, permits a subsequent smaller change', async () => {
  const state = emptyState();
  state.prefs.content = 'x'.repeat(16 * 1024 * 1024 - 4000);
  let writes = 0;
  const catalog = createCatalog({ open: () => ({
    table: () => ({ get: () => state, put: () => { writes++; } }), close() {},
  }) });
  const bridge = createApi({ connection: { generation: source({ id: 1 }) } });
  bridge.bind({ run: async request => ({ ok: true, value: await catalog.run(request, owner) }) });
  const { api } = bridge;
  await api.load();
  await assert.rejects(api.dispatch({ type: 'prefs', prefs: { other: '大'.repeat(3000) } }, 0),
    e => e.code === 'invalid' && /16 MiB.*另存/.test(e.message));
  assert.equal(writes, 0);
  assert.equal((await api.dispatch({ type: 'prefs', prefs: { content: 'shorter' } }, 0)).revision, 1);
  assert.equal(writes, 1);
  bridge.dispose(); await catalog.close();
});

test('a failed receipt after persistence reopens exactly once on explicit read; stale CAS never overwrites', async () => {
  let durable, opens = 0, puts = 0, closes = 0;
  const catalog = createCatalog({ async open(spec) {
    assert.equal(spec.name, 'dshome_platform');
    assert.equal(opens++, closes);
    return { close() { closes++; }, table(name) {
      assert.equal(name, 'catalogs');
      return { get(key) { assert.equal(key, 'owner'); return durable; }, async put(key, value) {
        assert.equal(key, 'owner'); puts++; durable = structuredClone(value);
        throw Error('unknown-state');
      } };
    } };
  } });
  assert.equal((await catalog.run(write, owner)).code, 'uncertain');
  assert.deepEqual([opens, puts, closes], [1, 1, 1]);
  const [read, conflict] = await Promise.all([catalog.run({ action: 'load' }, owner), catalog.run(write, owner)]);
  assert.equal(read.state.revision, 1); assert.equal(conflict.code, 'conflict');
  read.state.boards[0].name = 'changed';
  assert.equal(durable.boards[0].name, 'Trial');
  assert.deepEqual([opens, puts, closes], [3, 1, 3]);
  await catalog.close();
  assert.equal((await catalog.run(write, owner)).code, 'denied');
  assert.equal(opens, 3);
});

test('dispose during domain acquisition fences queued and in-flight work before publication', async () => {
  const opened = Promise.withResolvers(), ready = Promise.withResolvers();
  let closed = 0;
  const catalog = createCatalog({ async open() { opened.resolve(); await ready.promise;
    return { table: assert.fail, close() { closed++; } };
  } });
  const calls = [catalog.run(write, owner), catalog.run(write, owner)];
  await opened.promise;
  const drain = catalog.close(); ready.resolve(); await drain;
  assert.deepEqual((await Promise.all(calls)).map(reply => reply.code), ['denied', 'denied']);
  assert.equal(closed, 1);
});

test('generation replacement without generation.signal aborts stale replies and fences blind writes', async () => {
  const generation = source({ id: 1 }), bridge = createApi({ connection: { generation } });
  const { api } = bridge, reply = Promise.withResolvers();
  const saved = applyCommand(emptyState(), create);
  let state = emptyState(), writes = 0, signal, updates = 0;
  bridge.bind({ run(request, life) {
    if (request.action === 'load') return { ok: true, value: { ok: true, state } };
    signal = life; writes++; return reply.promise;
  } });
  api.subscribe(() => updates++);
  await api.load();
  const pending = api.dispatch(create, 0);
  assert.equal(bridge.hasUnsaved(), true);
  generation.set(undefined); generation.set({ id: 2 });
  assert.equal(signal.aborted, true); assert.equal(updates, 2);
  state = saved; reply.resolve({ ok: true, value: { ok: true, state } });
  await assert.rejects(pending, { code: 'uncertain' });
  await assert.rejects(api.dispatch(create, 0), { code: 'uncertain' });
  assert.equal(writes, 1);
  assert.deepEqual(await api.load(), saved);
  assert.equal(bridge.hasUnsaved(), false);
  api.setDirty('draft', true); assert.equal(bridge.hasUnsaved(), true);
  api.setDirty('draft', false); assert.equal(bridge.hasUnsaved(), false);
  bridge.dispose(); assert.equal(generation.size(), 0);
});

test('a stale read racing a malformed write response cannot unlock the next write', async () => {
  const generation = source({ id: 1 }), bridge = createApi({ connection: { generation } });
  const { api } = bridge, pending = Promise.withResolvers();
  let first = true;
  bridge.bind({ run(request) {
    if (request.action === 'dispatch') return { ok: true, value: { ok: true, state: emptyState() } };
    if (!first) return pending.promise;
    first = false;
    return { ok: true, value: { ok: true, state: emptyState() } };
  } });
  await api.load();
  const stale = api.load();
  await assert.rejects(api.dispatch(create, 0), { code: 'uncertain' });
  pending.resolve({ ok: true, value: { ok: true, state: emptyState() } });
  await assert.rejects(stale, { code: 'uncertain' });
  await assert.rejects(api.dispatch(create, 0), { code: 'uncertain' });
  bridge.dispose();
});
