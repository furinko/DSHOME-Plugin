// Real installed Cordis, both Gateway halves, strict Typert codecs, sandbox
// policy, local filesystem and search. Synthetic sessions, identity lookup,
// mode projection, carrier and selection; no live profile or browser.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createGatewayCarrier } from '../../fixtures/gateway-carrier.mjs';
import { selection, source, stores } from '../entry/support.mjs';
import { applyWorkspace } from '../../../src/dshome/adapters/host.mjs';
import { createWorkspaceAdapter, mountWorkspace } from '../../../src/dshome/adapters/index.mjs';
import { createSessions } from '../../../src/dshome/workspace/model.mjs';

const sdk = createRequire(join(process.env.DSH_SDK_ROOT, 'package.json'));
assert.equal(sdk('./package.json').version, '0.3.0-rc.5');
const { Context } = sdk('@deepseek-ai/cordis');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { TypertGatewayService } = sdk('@deepseek-ai/dsh-api-gateway');
const gateway = sdk('@deepseek-ai/dsh-api-gateway/client');
const { SandboxPolicyService } = sdk('@deepseek-ai/dsh-sandbox-policy');
const { SandboxedFileSystem } = sdk('@deepseek-ai/dsh-fs-sandbox');
const { WorkspaceFiles } = sdk('@deepseek-ai/dsh-api-workspace-files');
const { LocalSubprocessRuntime } = sdk('@deepseek-ai/dsh-subprocess-local');
const parent = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const initial = '\ufeff你好\r\nsecond\nlast\r\n';
const name = 'lib/a.md';

async function fixture(t, { search = false, withFiles = true, intercept, onStat } = {}) {
  const host = new Context(), client = new Context(), model = stores();
  const dir = await mkdtemp(join(parent, '.sdk-files-'));
  t.after(async () => {
    await client.fiber.dispose();
    await host.fiber.dispose();
    const actual = await realpath(dir);
    assert.equal(actual, dir);
    assert.equal(dirname(actual), parent);
    assert.match(basename(actual), /^\.sdk-files-[a-zA-Z0-9]{6}$/);
    await rm(actual, { recursive: true });
  });
  const root = join(dir, 'project'), file = join(root, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, initial, { flag: 'wx' });
  await writeFile(join(root, 'copy.md'), initial, { flag: 'wx' });
  const sessions = new Map(['A', 'B'].map(id => [id, { id, header: { cwd: root }, mode: 'workspace-write' }]));
  const agents = new Map([...sessions].map(([id, session]) => [id, { id, session, ctx: host }]));
  const session = sessions.get('A');
  host.provide('sessions', sessions);
  new TypertRegistry(host);
  host.typert.lookups.register('agent', { parameter: 'agent', wire: 'agentId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId', resolve: id => agents.get(id) });
  // Deliberately let non-owners reach the plugin to test its own refusal.
  host.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  const carrier = createGatewayCarrier(host);
  new TypertGatewayService(host, { websocketHeartbeatIntervalMs: 30000, streamInboxBytes: 1048576 });
  if (withFiles) {
    host.provide('sessionProjections', { register({ key }) {
      assert.equal(key, 'sandboxMode'); return { stateOf: s => s.mode };
    } });
    await host.plugin(SandboxPolicyService, { workspaceRoot: root, mode: 'read-only' });
    class ObservedSandbox extends SandboxedFileSystem {
      async stat(target, signal) {
        const info = await super.stat(target, signal);
        if (info?.type === 'file') onStat?.(session);
        return info;
      }
    }
    new ObservedSandbox(host, { cwd: root, diffBasisMaxBytes: 2 * 1024 * 1024 });
    if (search) {
      await host.plugin(LocalSubprocessRuntime);
      await host.plugin(WorkspaceFiles, {});
    }
  }
  const plugin = await host.plugin({ name: 'adapter-host', inject: ['typert', 'sessions'], apply: applyWorkspace });
  const peer = { id: 'owner-fixture', principal: { kind: 'owner' }, signal: new AbortController().signal };
  const rpc = (cmd, agentId = 'A', caller = peer, signal = new AbortController().signal) =>
    carrier.call('/api', 'dshomeProjectFiles/run', { args: { agentId, cmd } }, signal, caller);
  const calls = [];
  const live = Object.assign(source({ sessionId: 'A', openState: 'open', removed: false }), { sessionId: 'A' });
  client.provide('sessions', { ...model.sessions, binding: id => id === 'A' ? { session: live } : undefined });
  client.provide('layout', model.layout);
  client.provide('uiSession', model.uiSession);
  client.provide('uiSession.sessionStatus', model.uiSession.sessionStatus);
  client.provide('connection', { ...model.connection, interactions: 'none', rpc: {
    open() { throw Error('Unexpected stream'); },
    call(prefix, endpoint, payload, signal) {
      assert.equal(prefix, '/api'); assert.equal(endpoint, 'dshomeProjectFiles/run');
      const { cmd, agentId } = payload.args;
      calls.push({ cmd, agentId, signal });
      const dispatch = () => rpc(cmd, agentId, peer, signal);
      return intercept ? intercept({ cmd, agentId, signal, dispatch }) : dispatch();
    },
  } });
  new TypertRegistry(client);
  await client.plugin({ name: 'adapter-gateway', inject: gateway.inject, apply: gateway.apply });
  let api, release;
  const mount = client.plugin({ name: 'adapter-client', inject: ['sessions', 'layout', 'connection', 'uiSession', 'uiSession.sessionStatus'], apply(ctx) {
    ctx.effect(() => (release = mountWorkspace(ctx)));
    api = createWorkspaceAdapter(ctx, 'A');
  } });
  await mount;
  await release.ready;
  assert.equal(typeof client.get('remote').dshomeProjectFiles?.run, 'function');
  return { host, client, api, calls, session, sessions, agents, peer, model, live, rpc, file, dir, root, mount, plugin };
}

test('installed SDK Client → Host → sandbox: project list, exact UTF-8, two CAS writes, unload', async t => {
  const { client, api, calls, root, file, mount } = await fixture(t);
  assert.deepEqual((await api.list()).entries.map(row => row.name), ['lib', 'copy.md']);
  assert.deepEqual(await api.list('lib'), { path: 'lib', root, truncated: false, entries: [{ name: 'a.md', kind: 'file', path: name }] });
  const before = await api.read(name);
  assert.equal(before.root, root); assert.equal(before.readOnly, false); assert.equal(before.text, initial);
  const changed = initial.replace('你好', '你好🐋');
  const saved = await api.save(name, changed, before.version);
  assert.notEqual(saved.version, before.version);
  assert.deepEqual(await readFile(file), Buffer.from(changed));
  const next = await api.save(name, '', saved.version);
  assert.equal((await api.read(name)).version, next.version);
  assert.equal((await readFile(file)).length, 0);
  assert.ok(calls.every(call => call.agentId === 'A' && !Object.hasOwn(call.cmd, 'absolutePath')));
  await mount.dispose();
  assert.equal(client.get('remote.dshomeProjectFiles'), undefined);
  await assert.rejects(api.read(name), { code: 'UNAVAILABLE' });
});

test('stale disk version and even same-content target/session substitutions cannot write', async t => {
  const { api, file, root, calls, rpc, session, sessions, agents } = await fixture(t);
  const base = await api.read(name);
  assert.equal((await api.read(name)).version, base.version);
  const projectId = calls.at(-1).cmd.projectId;
  const save = { action: 'save', projectId, path: name, text: 'wrong', version: base.version };
  await assert.rejects(api.save('copy.md', 'wrong', base.version), { code: 'CONFLICT' });
  assert.equal(await readFile(join(root, 'copy.md'), 'utf8'), initial);
  assert.deepEqual((await rpc(save, 'B')).value, { ok: false, code: 'CONFLICT' });
  await writeFile(file, 'external edit');
  await assert.rejects(api.save(name, 'wrong', base.version), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'external edit');
  const fresh = await api.read(name);
  sessions.set('A', { ...session });
  await assert.rejects(api.save(name, 'wrong', fresh.version), { code: 'STALE' });
  agents.get('A').session = sessions.get('A');
  await assert.rejects(api.save(name, 'wrong', fresh.version), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'external edit');
});

test('SDK authorization: strict wire, owner, peer, project, no outside symlink, no read-only save', async t => {
  const { api, file, peer, rpc, session, calls, dir, root } = await fixture(t);
  const base = await api.read(name);
  const cmd = { action: 'save', projectId: calls.at(-1).cmd.projectId, path: name, version: base.version, text: 'wrong' };
  for (const patch of [{ extra: true }, { absolutePath: file }, { path: file }, { path: '../copy.md' }, { version: '' }]) {
    const result = await rpc({ ...cmd, ...patch });
    assert.equal(result.ok, false, JSON.stringify(result));
  }
  const denied = await rpc(cmd, 'A', { ...peer, principal: { kind: 'grant', id: 'fixture-grant' } });
  assert.deepEqual(denied.value, { ok: false, code: 'DENIED' });
  assert.equal((await rpc(cmd, 'A', { ...peer, signal: AbortSignal.abort() })).ok, false);
  session.mode = 'read-only';
  assert.equal((await api.read(name)).readOnly, true);
  await assert.rejects(api.save(name, 'wrong', base.version), { code: 'READ_ONLY' });
  session.mode = 'danger-full-access';
  const outside = join(dir, 'outside');
  await mkdir(outside); await writeFile(join(outside, 'secret.txt'), 'denied', { flag: 'wx' });
  await symlink(outside, join(root, 'link'), 'junction');
  await assert.rejects(api.read('link/secret.txt'), { code: 'DENIED' });
  session.header.cwd = dir;
  await assert.rejects(api.save(name, 'wrong', base.version), { code: 'STALE' });
  assert.equal(await readFile(file, 'utf8'), initial);
});

test('SDK writes race on an identical baseline: only one wins; binary and oversize text fail closed', async t => {
  const { api, file, root } = await fixture(t);
  const base = await api.read(name);
  const attempts = await Promise.allSettled(['left', 'right'].map(s => api.save(name, s, base.version)));
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1, JSON.stringify(attempts));
  const winner = attempts.findIndex(x => x.status === 'fulfilled');
  assert.equal(attempts[1 - winner].reason.code, 'CONFLICT');
  assert.equal(await readFile(file, 'utf8'), ['left', 'right'][winner]);
  await writeFile(join(root, 'binary'), Buffer.from([0xff, 0xfe, 0x00]), { flag: 'wx' });
  await assert.rejects(api.read('binary'), { code: 'NOT_TEXT' });
  await assert.rejects(api.save(name, '\ud800', base.version), { code: 'NOT_TEXT' });
  await assert.rejects(api.save(name, '字'.repeat(700000), base.version), { code: 'TOO_LARGE' });
});

test('installed workspaceFiles searches project paths under the session root', async t => {
  const { api, root } = await fixture(t, { search: true });
  assert.deepEqual(await api.search('LIB/a'), { root, truncated: false, entries: [{ name: 'a.md', path: name, kind: 'file' }] });
});

test('no file provider is an explicit SDK refusal, not a successful empty directory', async t => {
  const { api, calls } = await fixture(t, { withFiles: false });
  await assert.rejects(api.list(), { code: 'UNAVAILABLE' });
  assert.deepEqual(calls.map(c => c.cmd.action), ['project']);
});

test('approval, session switch A → B → A and carrier change revoke outstanding work; no retry or subscriptions left', async t => {
  let gate;
  const { api, calls, model, live, file } = await fixture(t, { intercept: async ({ dispatch, signal }) => {
    if (gate) {
      gate.started.resolve(signal);
      await gate.resume.promise;
    }
    return dispatch();
  } });
  const base = await api.read(name);
  const { sessionStatus } = model.uiSession;
  const { generation } = model.connection;
  const sources = [sessionStatus, live, model.sessions.list, model.layout.panelInfo, generation];
  const before = sources.map(s => s.size());
  const stores = createSessions(() => api, () => ({ getItem: () => null }));
  const store = stores.session('A');
  store.start(); store.newNote(); store.edit(store.snapshot().selected, 'draft');
  gate = { started: Promise.withResolvers(), resume: Promise.withResolvers() };
  const opening = store.open(name);
  const readSignal = await gate.started.promise;
  const prior = sessionStatus.getSnapshot();
  sessionStatus.set(new Map([['A', { pendingInteraction: { kind: 'question' } }]]));
  sessionStatus.set(prior);
  gate.resume.resolve(); await opening;
  assert.equal(readSignal.aborted, true);
  assert.equal(store.snapshot().feedback.word, 'INTERRUPTED');
  assert.equal(store.snapshot().stale, false);
  assert.equal(store.snapshot().tabs[0].text, 'draft');
  assert.equal(store.snapshot().tabs.length, 1);
  gate = null; await store.open(name);
  assert.equal(store.snapshot().tabs[1].text, initial);
  assert.deepEqual(sources.map(s => s.size()), before);
  for (const invalidate of [
    () => { model.sessions.list.set(selection('B')); model.sessions.list.set(selection('A')); },
    () => { const prior = sessionStatus.getSnapshot(); sessionStatus.set(new Map([['A', { pendingInteraction: {} }]])); sessionStatus.set(prior); },
    () => { generation.set({ id: 2, host: { home: '/fixture' } }); },
    () => api.suspend(),
  ]) {
    gate = { started: Promise.withResolvers(), resume: Promise.withResolvers() };
    const pending = api.save(name, 'must not publish', base.version);
    const signal = await gate.started.promise;
    invalidate();
    gate.resume.resolve();
    await assert.rejects(pending, { code: 'UNCERTAIN' });
    assert.equal(signal.aborted, true);
    assert.deepEqual(sources.map(s => s.size()), before);
  }
  assert.equal(calls.filter(c => c.cmd.action === 'save').length, 4);
  assert.equal(await readFile(file, 'utf8'), initial);
});

test('real SDK: policy revoked at the final file stat stops a previously authorized write', async t => {
  let count = 0, armed = false;
  const { api, file } = await fixture(t, { onStat(session) {
    // Fresh read, first save lookup, final save lookup (after its policy snapshot).
    if (armed && ++count === 3) session.mode = 'read-only';
  } });
  const base = await api.read(name);
  armed = true;
  await assert.rejects(api.save(name, 'forbidden', base.version), { code: 'READ_ONLY' });
  assert.equal(count, 3);
  assert.equal(await readFile(file, 'utf8'), initial);
});

test('lost save receipt is uncertain, never replayed; read confirms the real file state', async t => {
  const { api, calls, file } = await fixture(t, { intercept: async ({ cmd, dispatch }) => {
    const result = await dispatch();
    if (cmd.action === 'save') throw Error('simulated transport outage after commit');
    return result;
  } });
  const base = await api.read(name);
  await assert.rejects(api.save(name, 'on disk', base.version), { code: 'UNCERTAIN' });
  assert.equal(await readFile(file, 'utf8'), 'on disk');
  assert.equal((await api.read(name)).text, 'on disk');
  assert.equal(calls.filter(c => c.cmd.action === 'save').length, 1);
});

test('suspend during the project check cannot open a terminal after leaving the view', async t => {
  let stop;
  const { api, client } = await fixture(t, { intercept: async ({ cmd, dispatch }) => {
    const result = await dispatch();
    if (cmd.action === 'project') stop?.();
    return result;
  } });
  await api.list();
  let opened = 0;
  client.provide('sidebarRight', { mounted: source('A'), openTab() { opened++; } });
  client.provide('sidebarRightTabs', { get: kind => ({ id: '@deepseek-ai/dsh-client-ui-sidebar-' + kind }) });
  stop = () => api.suspend();
  await assert.rejects(api.openTerminal(), { code: 'STALE' });
  assert.equal(opened, 0);
});
