import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';

const def = { version: 3, name: '通用台', tables: [{ key: 't1', label: '表一', primary: 'k', fields: [{ key: 'k', label: '键', type: 'text' }] }], views: [{ key: 'v1', title: '表一', kind: 'table', table: 't1' }] };
const board = { definition: def, data: { t1: [] }, base: { t1: [] }, id: 'board-1', name: '通用台', revision: 1, bindings: {}, evidence: [], assumptions: [], warnings: [], checks: [] };
const draft = { definition: def, data: { t1: [] }, bindings: {}, evidence: [], assumptions: [], warnings: [], checks: [] };
const startBase = { action: 'start', prompt: '设计通用台', consent: true, provider: 'fake', model: 'test' };

async function untilTerminal(host, jobId, peer, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await host.run({ action: 'poll', jobId }, undefined, peer, () => true);
    if (['failed', 'stopped', 'ready'].includes(s.status)) return s;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error('timeout waiting for terminal job');
}

function harness(t, makeFn, options) {
  const store = {
    async run(r) {
      if (r.action === 'get') return board;
      if (r.action === 'receipt') return null;
      return { ...draft, id: 'new-id', revision: 1 };
    },
    close() {},
  };
  const host = createController({
    store, prepareRevision, evaluate, authorizeModel() {},
    async make(opts) { return makeFn(opts); },
  }, options);
  t.after(() => host.dispose());
  const peer = new AbortController();
  const call = (r, signal, identity = peer.signal) => host.run(r, signal, identity, () => true);
  return { host, peer, call };
}

test('failed job with saved work draft exposes hasWorkDraft and resumes by server-side retryOf with fresh auth, seed and timeout', async t => {
  const savedDef = { ...structuredClone(def), name: '中途保存草案名' };
  const makeOptsSeen = [];
  let round = 0;
  const h = harness(t, async opts => {
    round++;
    makeOptsSeen.push({ timeoutMs: opts.timeoutMs, maxSteps: opts.maxSteps, seedDefinition: opts.seedDefinition, resuming: opts.resuming, prompt: opts.prompt, draftName: opts.draft?.definition?.name });
    if (opts.prompt !== '无快照任务') opts.onDraft?.(structuredClone(opts.seedDefinition ?? savedDef));
    if (round === 1 || opts.prompt === '无快照任务') {
      throw Object.assign(new Error('模拟模型流中断'), { code: 'FAILED', publicMessage: '模拟中断' });
    }
    return { kind: 'draft', draft };
  });

  const req1 = { ...startBase, id: board.id, expectedRevision: board.revision };
  const j1 = await h.call(req1);
  assert.equal(j1.hasWorkDraft, undefined, 'running job does not advertise resumable snapshot');
  const t1 = await untilTerminal(h.host, j1.jobId, h.peer.signal);
  assert.equal(t1.status, 'failed');
  assert.equal(t1.hasWorkDraft, true, 'failed job with saved definition advertises hasWorkDraft');
  assert.ok(t1.error, 'failed job has readable reason');

  const jNoSnap = await h.call({ ...startBase, prompt: '无快照任务', id: board.id, expectedRevision: board.revision });
  const tNoSnap = await untilTerminal(h.host, jNoSnap.jobId, h.peer.signal);
  assert.equal(tNoSnap.status, 'failed');
  assert.equal(tNoSnap.hasWorkDraft, undefined, 'failed job without snapshot does not advertise hasWorkDraft');

  const r1 = await h.call({ ...startBase, prompt: '继续完成剩余修改', retryOf: j1.jobId, id: board.id, expectedRevision: board.revision });
  const t2 = await untilTerminal(h.host, r1.jobId, h.peer.signal);
  assert.equal(t2.status, 'ready');

  assert.equal(makeOptsSeen[0].timeoutMs, null, 'default taskTimeout null (no wall-clock limit) passed as timeoutMs to maker');
  assert.equal(makeOptsSeen[0].maxSteps, null, 'jobs passes explicit maxSteps:null to disable per-turn step cap');
  assert.equal(makeOptsSeen[2].timeoutMs, null);
  assert.equal(makeOptsSeen[2].maxSteps, null);
  assert.deepEqual(makeOptsSeen[2].seedDefinition, savedDef, 'server saved snapshot passed as seedDefinition');
  assert.equal(makeOptsSeen[2].resuming, true);
  assert.equal(makeOptsSeen[2].prompt, '继续完成剩余修改');
  assert.equal(makeOptsSeen[2].draftName, def.name, 'base prior draft still uses original board definition for preserves');

  // Cross-peer retryOf denied with NOT_FOUND (peer isolation).
  await assert.rejects(
    h.call({ ...startBase, retryOf: j1.jobId, id: board.id, expectedRevision: board.revision }, undefined, new AbortController().signal),
    err => err.code === 'NOT_FOUND',
  );
  // Unknown retryOf rejected.
  await assert.rejects(
    h.call({ ...startBase, retryOf: 'nonexistent-job-id', id: board.id, expectedRevision: board.revision }),
    err => err.code === 'NOT_FOUND',
  );
  // RetryOf pointing to non-failed/stopped (ready) job rejected with exact status/snapshot guard message (even though snapshot exists on it).
  await assert.rejects(
    h.call({ ...startBase, retryOf: r1.jobId, id: board.id, expectedRevision: board.revision }),
    err => err.code === 'STALE' && err.message.includes('可续改的工作草案快照'),
  );
  // RetryOf on failed job WITHOUT savedDefinition snapshot rejected with same snapshot guard message.
  await assert.rejects(
    h.call({ ...startBase, retryOf: jNoSnap.jobId, id: board.id, expectedRevision: board.revision }),
    err => err.code === 'STALE' && err.message.includes('可续改的工作草案快照'),
  );
  // Baseline revision mismatch rejected with exact revision CAS guard message.
  await assert.rejects(
    h.call({ ...startBase, retryOf: j1.jobId, id: board.id, expectedRevision: board.revision + 1 }),
    err => err.code === 'STALE' && err.message.includes('基线版本已变化'),
  );
  // Target board id mismatch rejected with exact target guard message.
  await assert.rejects(
    h.call({ ...startBase, retryOf: j1.jobId, id: 'other-board-id', expectedRevision: board.revision }),
    err => err.code === 'STALE' && err.message.includes('目标工作台与原任务不一致'),
  );
  // Wire rejects client-supplied definition on start (never trust uploaded definition for resume).
  await assert.rejects(
    h.call({ ...startBase, retryOf: j1.jobId, id: board.id, expectedRevision: board.revision, definition: savedDef }),
    { code: 'INVALID' },
  );
  // Wire rejects non-string retryOf.
  await assert.rejects(h.call({ ...startBase, retryOf: 123 }), { code: 'INVALID' });
});

test('custom taskTimeout override is passed uniformly to maker timeoutMs', async t => {
  const seen = [];
  const h = harness(t, async opts => { seen.push(opts.timeoutMs); return { kind: 'draft', draft }; }, { taskTimeout: 45_000 });
  await h.call(startBase);
  assert.equal(seen[0], 45_000);
});

test('AGENT_TIMEOUT mapped by host yields consistent timeout message even when agent timer wins', async t => {
  const h = harness(t, async opts => {
    opts.onDraft?.(structuredClone({ ...def, name: '超时前快照' }));
    throw Object.assign(new Error('agent timed out'), { code: 'AGENT_TIMEOUT' });
  });
  const j = await h.call(startBase);
  const end = await untilTerminal(h.host, j.jobId, h.peer.signal);
  assert.equal(end.status, 'failed');
  assert.equal(end.error, '制作超时，任务已取消。');
  assert.equal(end.hasWorkDraft, true, 'timeout job also retains saved working draft snapshot for resume');
});
