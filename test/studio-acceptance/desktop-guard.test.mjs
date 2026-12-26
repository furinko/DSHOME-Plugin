import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { confirmSmokeBoard, createBundleSwitch, restoreDesktop } from '../../scripts/lib/desktop-rpc.mjs';

test('desktop PowerShell parses and rejects foreign processes, reused PIDs, unsafe ports and busy ledgers',
  { skip: process.platform !== 'win32' }, () => {
    const script = fileURLToPath(new URL('./desktop-guard.ps1', import.meta.url));
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr || run.error?.message);
  });

function desktop(blockAt) {
  const calls = [];
  const state = { desktopExe: 'synthetic', lastVerified: { pid: 10, debugPort: 1234 } };
  function enter(phase) {
    calls.push(phase);
    if (blockAt === phase) {
      state.blocked = { phase, reason: 'ACTIVE_TASKS', cycleFile: 'cycle.json' };
      throw Error('private ledger content');
    }
  }
  const desk = {
    state,
    assertIdle() { enter('precheck'); },
    restoreNormal() { enter('normal'); return { ok: true }; },
  };
  const restore = spec => { calls.push(spec); return blockAt !== 'plugin'; };
  return { calls, run: () => restoreDesktop(desk, 'original', restore) };
}

test('a refusal before the first cycle leaves the original desktop untouched', async () => {
  const blocked = { phase: 'identify', reason: 'AMBIGUOUS_TREE' };
  const result = await restoreDesktop({ state: { blocked } });
  assert.deepEqual(result.recovery, { ...blocked, status: 'untouched' });
});

test('an active task blocks plugin or desktop restoration without a retry or disclosure of task data', async () => {
  for (const phase of ['precheck', 'normal']) {
    const { calls, run } = desktop(phase);
    const { recovery } = await run();
    assert.deepEqual(calls, phase === 'precheck' ? ['precheck'] : ['precheck', 'original', 'normal']);
    assert.equal(recovery.status, 'manual');
    assert.equal(recovery.reason, 'ACTIVE_TASKS');
    assert.equal(recovery.cycleFile, 'cycle.json');
    assert.equal(recovery.originalSpec, 'original');
    assert.equal(recovery.lastVerified.debugPort, 1234);
    assert.ok(recovery.steps.length);
    assert.doesNotMatch(JSON.stringify(recovery), /private ledger content/);
  }
});

test('normal relaunch waits for a verified original plugin', async () => {
  const blocked = desktop('plugin');
  assert.equal((await blocked.run()).recovery.status, 'manual');
  assert.deepEqual(blocked.calls, ['precheck', 'original']);
  const restored = desktop();
  const result = await restored.run();
  assert.deepEqual(restored.calls, ['precheck', 'original', 'normal']);
  assert.equal(result.recovery.status, 'restored');
  assert.equal(result.originalPluginRestored, true);
  assert.equal(result.normalDesktop.ok, true);
});

// Execute only the generated RPC envelope with an in-memory gateway.
function syntheticPage(rpc) {
  return { eval: expression => runInNewContext(expression, {
    async fetch(_url, { body }) {
      const { method, payload } = JSON.parse(body);
      const value = await rpc(method, payload.args);
      return { status: 200, text: () => JSON.stringify({ result: { ok: true, value } }) };
    },
  }).then(structuredClone) };
}

test('lost confirmation replies recover the exact new board without a second create', async () => {
  const draft = { definition: { name: 'test' }, data: { rows: [] } };
  const job = { jobId: 'job', revision: 2, draft };
  const created = { id: 'new', revision: 1, ...draft };
  const baseline = new Set(['old']);
  for (const board of [created, null, { ...created, id: 'old' }, { ...created, revision: 2 },
    { ...created, data: {} }, { ...created, definition: {} }]) {
    const calls = [];
    const desk = { currentClient: () => syntheticPage((method, { request }) => {
      assert.equal(method, 'dshomePlatform/run');
      const command = request.request;
      calls.push([command.action, command.requestId]);
      if (command.action === 'confirm') throw Object.assign(Error('connection lost'), { code: 'ECONNRESET' });
      return { ok: true, studio: { board } };
    }) };
    const result = confirmSmokeBoard(desk, job, 'create-1', baseline);
    if (board === created) assert.deepEqual(await result, created);
    else await assert.rejects(result);
    assert.deepEqual(calls, [['confirm', 'create-1'], ['receipt', 'create-1']]);
  }
});

test('a conflicting confirmation cannot claim an unrelated receipt', async () => {
  const calls = [];
  const client = syntheticPage((_method, { request }) => {
    calls.push(request.request.action);
    return { ok: false, code: 'STALE' };
  });
  const desk = { currentClient: () => client };
  await assert.rejects(confirmSmokeBoard(desk, { jobId: 'job', revision: 1 }, 'collision', new Set()), { code: 'STALE' });
  assert.deepEqual(calls, ['confirm']);
});

test('restore refuses changed links and invalid destinations and only repairs its own uninstall', async t => {
  const [original, other] = await Promise.all(['../../', '../'].map(dir => realpath(new URL(dir, import.meta.url))));
  const target = await mkdtemp(join(await realpath(tmpdir()), 'dshome-switch-'));
  t.after(() => rm(target, { recursive: true }));
  let selected = original;
  const writes = [];
  const client = syntheticPage((method, args) => {
    if (method === 'pluginManager/listBundles') return selected ? [{ name: 'dshome-plugin', source: 'link:' + selected }] : [];
    writes.push(method);
    if (method === 'pluginManager/removeBundle') selected = null;
    else if (args.spec === original.replaceAll('\\', '/')) selected = original;
    else throw Error('installation interrupted');
  });
  const desk = { state: { lastVerified: { pid: 3 } }, assertIdle() {}, restoreNormal() { return { ok: true }; } };
  const bundle = createBundleSwitch(desk);
  const restore = () => restoreDesktop(desk, original, async spec => {
    await bundle.replace(client, target, spec, 'restore');
    return await bundle.current(client) === spec;
  });
  for (const link of [other, null]) {
    selected = link;
    const { recovery } = await restore();
    assert.equal(recovery.status, 'manual');
    assert.equal(recovery.reason, 'PLUGIN_CHANGED');
    await assert.rejects(bundle.replace(client, original, target, 'switch'), /PLUGIN_CHANGED/);
  }
  selected = original;
  const manifest = join(target, 'package.json');
  for (const body of [null, '{', '{"name":"unrelated"}']) {
    if (body) await writeFile(manifest, body);
    await assert.rejects(bundle.replace(client, original, target, 'switch'), /PLUGIN_CHANGED/);
  }
  assert.deepEqual(writes, []);
  await writeFile(manifest, '{"name":"dshome-plugin"}');
  await assert.rejects(bundle.replace(client, original, target, 'switch'), /installation interrupted/);
  assert.equal((await restore()).recovery.status, 'restored');
  assert.deepEqual(writes, ['pluginManager/removeBundle', 'pluginManager/installBundle', 'pluginManager/installBundle']);
});
