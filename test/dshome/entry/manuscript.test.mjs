import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm, link, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { createManuscripts } from '../../../src/dshome/data/manuscript-host.mjs';
import { commandSchema } from '../../../src/dshome/data/wire.mjs';
import { createBridge } from '../../../src/dshome/entry/bridge.mjs';
import { createWorkspace } from '../../../src/dshome/ui/workspace.mjs';
import { paneVisibility, writingView } from '../../../src/dshome/ui/index.mjs';
import { stores, selection } from './support.mjs';

const empty = { ok: true, books: [], book: null, chapter: null };
const source = 'a'.repeat(64), next = 'b'.repeat(64), open = { action: 'open' };
const cmd = request => ({ action: 'manuscript', source, request });
const create = { action: 'create', title: 'Test' };
const flag = '{"enabled":true,"version":1}';

test('manuscript RPC schema rejects path, actor, approval, executable and scope smuggling', () => {
  assert.ok(commandSchema.safeParse(cmd(open)).success);
  for (const request of [{ action: 'finalize' }, { action: 'review' }, { ...open, book: '../other' },
    { ...create, by: 'editor' }, { ...create, path: '.' }, { ...create, executable: 'bad' }, { ...create, source }]) {
    assert.equal(commandSchema.safeParse(cmd(request)).success, false);
  }
  assert.equal(commandSchema.safeParse({ ...cmd(open), agentId: 'B' }).success, false);
});

test('live root/marker and effective policy are checked before and after launch; no write or handoff without source', async t => {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, 'whale-books-'));
  t.after(async () => {
    assert.equal(await realpath(dir), dir); assert.equal(dirname(dir), parent);
    assert.match(basename(dir), /^whale-books-\w{6}$/);
    await rm(dir, { recursive: true });
  });
  let root = dir, mode = 'danger-full-access', remote, count = 0, moved = false;
  const agent = { id: 'a', session: { id: 'a' } };
  const data = { workingDirectory: { get: () => root, host: () => remote },
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: root, sessionId: agent.id }) },
    sandbox: { confine: async argv => ({ enforcement: 'partial', argv }) } };
  const ctx = { sessions: new Map([[agent.id, agent.session]]), get: name => data[name] };
  const desk = createManuscripts(ctx, {
    runtime: async () => ({ dir, argv: [process.execPath] }),
    execute: async () => { count++; if (moved) root = join(dir, 'next'); return empty; },
  });
  const path = join(dir, '.novel-desk.json');
  assert.equal(await desk.source(agent), undefined);
  await writeFile(path, '{"enabled":true,"version":1,"root":"other"}');
  assert.equal(await desk.source(agent), undefined);
  await writeFile(path, flag);
  const id = await desk.source(agent);
  assert.ok(id);
  assert.equal((await desk.request(agent, create)).code, 'STALE');
  assert.equal((await desk.request(agent, { action: 'handoff', mode: 'review', book: 'x', chapter: 1,
    version: '0'.repeat(32), expectedRevision: source })).code, 'STALE');
  remote = {}; assert.equal((await desk.request(agent, open)).code, 'DENIED'); remote = undefined;
  mode = 'workspace-write'; assert.equal((await desk.request(agent, create, id)).code, 'DENIED');
  mode = 'read-only'; assert.equal((await desk.request(agent, create, id)).code, 'READ_ONLY');
  mode = 'danger-full-access';
  assert.equal(count, 0);
  await mkdir(join(dir, 'next'));
  await writeFile(join(dir, 'next', '.novel-desk.json'), flag);
  moved = true;
  assert.equal((await desk.request(agent, create, id)).code, 'UNCERTAIN');
  assert.equal((await desk.request(agent, open, id)).code, 'STALE');
  assert.equal(count, 1);
  root = dir;
  await link(path, join(dir, 'second'));
  assert.equal(await desk.source(agent), undefined);
  desk.close();
  assert.equal((await desk.request(agent, open)).code, 'STALE');
});

test('client refuses mismatched source and stale Session reply; ambiguity never repeats a save', async () => {
  const ctx = stores(), bridge = createBridge(ctx, key => key);
  let calls = 0;
  bridge.bind({ run: async () => {
    calls++;
    if (calls === 3) ctx.sessions.list.set(selection('B'));
    return { ok: true, value: { ok: true, source, manuscript: JSON.stringify({ ...empty, source: calls === 2 ? next : source }) } };
  } });
  assert.deepEqual(await bridge.run('A', cmd(open)), { ...empty, source });
  assert.equal((await bridge.run('A', cmd(create))).uncertain, true);
  assert.equal((await bridge.run('A', cmd(create))).uncertain, true);
  assert.equal(calls, 3);
  bridge.dispose();
});

test('empty scene catalog still opens Writing and pairs with documents; retained input never crosses a source or lease', async () => {
  let marker = source, count = 0;
  const store = createWorkspace({ sessionId: 'A', tr: key => key, alive: () => true,
    run: async (_, cmd) => {
      if (cmd.action === 'list') return { ok: true, scenes: [], novelSource: marker };
      assert.equal(cmd.action, 'manuscript'); count++; return empty;
    } });
  await store.start(1);
  assert.equal(writingView(store.snapshot()), true);
  assert.equal(paneVisibility(store.snapshot(), true, null, { mode: 'both' }).paired, true);
  const props = store.manuscript(source);
  props.retained.current = { sessionId: 'A' }; props.onDirtyChange(true);
  store.showManuscript(false);
  assert.equal(writingView(store.snapshot()), false);
  assert.ok(store.dirty());
  store.showManuscript(true);
  assert.deepEqual(await store.invoke(1, source, open), empty);
  store.stop(); marker = next; await store.start(2);
  assert.equal((await store.invoke(1, source, create)).ok, false);
  assert.equal(store.manuscript(next).retained.current, null);
  assert.equal(store.manuscript(source), props);
  marker = undefined; await store.refresh({ quiet: true });
  assert.equal(writingView(store.snapshot()), false);
  assert.equal(count, 1); store.stop();
});
