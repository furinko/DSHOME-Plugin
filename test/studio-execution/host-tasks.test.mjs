import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  sampleDefinition, boardA, boardB, taskMemory, createHostHarness, seedBoard, until, waitTask,
  scriptRunner, waitingRunner, startRequest, restockRequest, waitAbort,
} from './task-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createTaskStorage } from '../../src/dshome/platform/studio/execution/storage.mjs';
import { makeDraftBlob } from '../../src/dshome/platform/studio/execution/drafts.mjs';

const clone = value => structuredClone(value);
const hostRun = (host, request, peer, owner) => host.run(request, undefined, peer ?? undefined, owner ?? (() => true));

async function readLedger(facility, boardId) {
  const storage = createTaskStorage(facility);
  try { return await storage.readLedger(boardId); } finally { await storage.close(); }
}

function scenarioBRunner() {
  return scriptRunner(async ({ call, begin, usage, options }) => {
    const reserveTaskStep = () => {
      const reservation = options.budget.reserve('task');
      reservation.start();
      reservation.settle({ inputTokens: 12, outputTokens: 3 });
    };
    reserveTaskStep();
    usage({ available: true, inputTokens: 12, outputTokens: 3 });
    const described = await call('board_describe', {});
    assert.equal(described.ok, true);
    const queried = await call('board_query', { table: 'items', fields: ['sku', 'shortage'] });
    assert.deepEqual(queried.rows.map(row => row.shortage), [4, 2, 0]);
    begin(2);
    reserveTaskStep();
    usage({ available: true, inputTokens: 8, outputTokens: 2 });
    const draft = await call('draft_write', {
      action: 'create', kind: 'markdown', title: '补货计划', text: '计划正文：A 补 4 件，B 补 2 件。',
    });
    assert.equal(draft.ok, true);
    begin(3);
    reserveTaskStep();
    usage({ available: true, inputTokens: 10, outputTokens: 4 });
    const staged = await call('proposal_stage', {
      summary: '补货采购单与状态提案',
      drafts: [draft.draftId],
      operations: [
        { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-H1', sku: 'A', qty: 4 } },
        { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-H2', sku: 'B', qty: 2 } },
        { op: 'update', table: 'items', id: 'i1', field: 'restock_status', value: '已下单' },
        { op: 'update', table: 'items', id: 'i2', field: 'restock_status', value: '已下单' },
        { op: 'create', table: 'reports', fields: {
          report_code: 'PLAN-H1', summary: '补货计划', content: { draftId: draft.draftId, revision: 1 },
        } },
      ],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    return '已生成补货提案，等待人工批准。';
  });
}

test('Host RPC end-to-end: taskStart -> taskList/taskGet/taskDraft -> taskDecide approve -> one store.edit revision; replay stays idempotent after Host restart', async t => {
  let invocations = 0;
  const runner = scenarioBRunner();
  const counting = async (ctx, options) => { invocations++; return runner(ctx, options); };
  const harness = await createHostHarness(t, { data: boardB(), runTask: counting });
  const { host, board } = harness;
  const started = await hostRun(host, restockRequest(board.id, 1, { requestId: 'host-start' }));
  assert.equal(started.ok, true);
  assert.equal(started.task.status, 'queued');
  assert.equal(started.task.boardId, board.id);
  const done = await until(
    () => hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id }),
    result => result.task.status === 'awaiting_review', { message: 'host task awaiting_review' });
  assert.equal(done.task.runs[0].status, 'completed');
  assert.equal(invocations, 1);
  assert.equal(done.halted, false);
  assert.equal(done.budget.limits.maxTaskStepsPerHour, null, 'default maxTaskStepsPerHour is null (unlimited)');
  const list = await hostRun(host, { action: 'taskList', id: board.id });
  assert.equal(list.tasks.length, 1);
  assert.equal(list.tasks[0].id, started.task.id);
  assert.equal(list.tasks[0].status, 'awaiting_review');
  assert.equal(list.tasks[0].lastRun.status, 'completed');
  assert.equal(list.tasks[0].lastRun.stepCount, 3, 'task summary reports the latest run step count');
  assert.equal(list.tasks[0].pendingProposals, 1);
  assert.equal(list.tasks[0].draftCount, 1);
  assert.equal(list.budget.used.taskSteps, 3);
  const proposal = done.task.proposals[0];
  const draft = done.task.drafts[0];
  assert.equal(proposal.status, 'pending');
  const page1 = await hostRun(host, { action: 'taskDraft', id: board.id, taskId: started.task.id, draftId: draft.draftId, offset: 0, limit: 5 });
  assert.equal(page1.ok, true);
  assert.equal(page1.label, 'AI 草稿');
  assert.equal(page1.title, '补货计划');
  assert.equal(page1.text, '计划正文：');
  assert.equal(page1.nextOffset, 5);
  assert.equal(page1.revision, 1);
  assert.equal(page1.chars, 21);
  const page2 = await hostRun(host, { action: 'taskDraft', id: board.id, taskId: started.task.id, draftId: draft.draftId, offset: 5, limit: 100 });
  assert.equal(page2.text, 'A 补 4 件，B 补 2 件。');
  assert.equal(page2.nextOffset, undefined);
  const boardBefore = await hostRun(host, { action: 'get', id: board.id });
  assert.equal(boardBefore.revision, 1);
  assert.deepEqual(boardBefore.data, board.data);

  const approved = await hostRun(host, {
    action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'host-approve',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(approved.outcome, 'committed');
  assert.equal(approved.resultRevision, 2);
  assert.equal(approved.task.status, 'completed');
  const committed = await hostRun(host, { action: 'get', id: board.id });
  assert.equal(committed.revision, 2);
  assert.equal(committed.data.purchase_orders.length, 2);
  assert.equal(committed.data.reports[0].content, '计划正文：A 补 4 件，B 补 2 件。');
  assert.equal(committed.data.items[0].restock_status, '已下单');
  assert.equal(committed.data.items[2].restock_status, '待补货');
  assert.equal(invocations, 1);

  // Host restart/reload: state and receipts survive, no model call, no second write.
  await host.dispose();
  const ctx2 = { storageDomain: harness.facility, get() { return null; } };
  let reloadInvocations = 0;
  const host2 = createStudioHost(ctx2, {
    execution: {
      runTask: async (ctx, options) => { reloadInvocations++; return counting(ctx, options); },
      authorizeModel: async () => {}, openSources: async () => { throw Error('unused'); },
    },
  });
  t.after(() => host2.dispose());
  const afterRestart = await hostRun(host2, { action: 'taskGet', id: board.id, taskId: started.task.id });
  assert.equal(afterRestart.task.status, 'completed');
  assert.equal(afterRestart.task.usageTotals.available, true);
  assert.equal(afterRestart.task.usageTotals.calls, 3);
  assert.equal(afterRestart.task.proposals[0].status, 'committed');
  assert.equal(afterRestart.task.proposals[0].resultRevision, 2);
  assert.equal((await hostRun(host2, { action: 'get', id: board.id })).revision, 2);
  const replay = await hostRun(host2, {
    action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'host-approve',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.outcome, 'committed');
  const again = await hostRun(host2, {
    action: 'taskDecide', id: board.id, expectedRevision: 2, requestId: 'host-approve-2',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(again.outcome, 'committed');
  assert.equal((await hostRun(host2, { action: 'get', id: board.id })).revision, 2);
  assert.equal(reloadInvocations, 0);
  const journal = await readLedger(harness.facility, board.id);
  assert.equal(Object.keys(journal.receipts).length, 2, 'start and approve receipts survive');
  assert.equal(journal.receipts['host-approve'].kind, 'taskdecide');
});

test('Host wire rejects task request shape violations and enforces owner authorization before the kernel', async t => {
  const invocations = [];
  const runTask = async () => { invocations.push(1); return 'DONE'; };
  const harness = await createHostHarness(t, { runTask });
  const { host, board } = harness;
  const base = restockRequest(board.id, 1, { requestId: 'wire-1' });
  const bad = [
    { ...base, actions: [] },
    { ...base, stage: { key: 'stock', definition: 'forged', chainId: 'forged' } },
    { ...base, launchDigest: 'forged' },
    { ...base, allowMissingInputs: [] },
    { action: 'taskList', id: board.id, board },
    { action: 'taskList', id: board.id, launch: { id: 'forged', digest: 'forged' } },
    { action: 'taskCancel', id: board.id, taskId: 't', requestId: 'stop', expectedRunId: 'forged' },
    { action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'review', proposalId: 'p', decision: 'approve', review: {} },
    { ...base, consent: false },
    { ...base, extra: true },
    { action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'wire-2', templateKey: 'plan_restock', provider: 'fixture', model: 'model-a' },
    { ...base, limits: { maxSteps: 0 } },
    { ...base, limits: { unknown: 1 } },
    { ...base, inputs: [{ key: 'contract', rowIds: ['c1'] }] },
    { action: 'taskStart', id: board.id, expectedRevision: 0, requestId: 'wire-3', templateKey: 'plan_restock', provider: 'fixture', model: 'model-a', consent: true },
    { action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'wire-4', proposalId: 'p', decision: 'auto' },
    { action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'wire-5', proposalId: 'p', decision: 'approve', feedback: 'no' },
    { action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'wire-6', proposalId: 'p', decision: 'reject', feedback: 'x'.repeat(2001) },
    { action: 'taskDraft', id: board.id, taskId: 't', draftId: 'd', limit: 16001 },
    { action: 'taskDraft', id: board.id, taskId: 't', draftId: 'd', offset: -1 },
    { action: 'taskDraft', id: board.id, taskId: 't', draftId: 'd', limit: 0 },
    { action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'wire-7', templateKey: 'plan_restock', provider: 'fixture', model: 'model-a', consent: true, root: 'x'.repeat(5000) },
  ];
  for (const request of bad) {
    await assert.rejects(hostRun(host, request), error => ['INVALID', 'DENIED'].includes(error.code), JSON.stringify(request).slice(0, 120));
  }
  await assert.rejects(hostRun(host, base, undefined, () => false), { code: 'DENIED' });
  await assert.rejects(hostRun(host, { action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'wire-8', proposalId: 'p', decision: 'approve', feedback: 'why' }), { code: 'INVALID' });
  assert.equal(invocations.length, 0);
  assert.equal((await readLedger(harness.facility, board.id)), null, 'invalid wire requests never created a task ledger');
  await assert.rejects(hostRun(host, { action: 'taskGet', id: board.id, taskId: 'missing' }), { code: 'NOT_FOUND' });
  await assert.rejects(hostRun(host, { action: 'taskGet', id: 'missing-board', taskId: 't' }), { code: 'NOT_FOUND' });

  // allowRoot:false template rejects an explicitly supplied root with DENIED.
  await assert.rejects(hostRun(host, { ...base, root: '/synthetic/root' }), { code: 'DENIED' });
  const started = await hostRun(host, base);
  assert.equal(started.ok, true);
  await waitTask({ run: request => hostRun(host, request) }, board.id, started.task.id, task => task.status === 'completed');
});

test('Host archive stops active task runs before archiving, blocks approval, and unarchive keeps the task paused/stale without auto-run', async t => {
  let invocations = 0;
  const signals = [];
  const runTask = async (_ctx, options) => {
    invocations++;
    signals.push(options.signal);
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    const draft = options.tools.find(tool => tool.name === 'draft_write');
    options.onProgress?.({ type: 'tool', name: 'draft_write', step: 1 });
    const written = await draft.execute({ action: 'create', title: '归档前草稿', text: '归档前的任务草稿' });
    assert.equal(written.ok, true);
    options.onProgress?.({ type: 'result', name: 'draft_write', ok: true, step: 1 });
    const stage = options.tools.find(tool => tool.name === 'proposal_stage');
    options.onProgress?.({ type: 'tool', name: 'proposal_stage', step: 1 });
    const staged = await stage.execute({
      summary: '归档前待审提案', operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    options.onProgress?.({ type: 'result', name: 'proposal_stage', ok: true, step: 1 });
    return waitAbort(options.signal);
  };
  const harness = await createHostHarness(t, { runTask });
  const { host, board } = harness;
  const started = await hostRun(host, startRequest(board.id, 1, { requestId: 'arch-start' }));
  const waiting = await until(
    () => hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id }),
    result => result.task.proposals.length === 1 && result.task.proposals[0].status === 'pending', { message: 'pending proposal before archive' });
  const proposalId = waiting.task.proposals[0].id;
  assert.equal(invocations, 1);
  const archived = await hostRun(host, { action: 'archive', id: board.id, expectedRevision: 1, requestId: 'arch-1', value: true });
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, 2);
  assert.equal(signals[0].aborted, true, 'archive aborts the active run signal');
  const afterArchive = await hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id });
  assert.equal(afterArchive.task.runs[0].status, 'cancelled');
  assert.equal(afterArchive.task.runs[0].error.code, 'ARCHIVED');
  assert.equal(afterArchive.task.status, 'awaiting_review');
  assert.equal(afterArchive.task.pauseReason, 'archive');
  assert.equal(afterArchive.task.drafts.length, 1);
  assert.equal(afterArchive.task.proposals[0].status, 'pending');
  assert.equal(invocations, 1);
  await assert.rejects(hostRun(host, restockRequest(board.id, 2, { requestId: 'arch-start-blocked' })), { code: 'INVALID' });
  await assert.rejects(hostRun(host, {
    action: 'taskDecide', id: board.id, expectedRevision: 2, requestId: 'arch-approve-blocked',
    proposalId, decision: 'approve',
  }), { code: 'INVALID' });
  assert.equal((await hostRun(host, { action: 'get', id: board.id })).data.contracts[0].risk_level, '低');

  const unarchived = await hostRun(host, { action: 'archive', id: board.id, expectedRevision: 2, requestId: 'arch-2', value: false });
  assert.equal(unarchived.archived, false);
  assert.equal(unarchived.revision, 3);
  await delay(20);
  assert.equal(invocations, 1, 'unarchive never auto-runs a task');
  const afterUnarchive = await hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id });
  assert.equal(afterUnarchive.task.status, 'awaiting_review');
  assert.equal(afterUnarchive.task.runs[0].status, 'cancelled');
  await assert.rejects(hostRun(host, {
    action: 'taskDecide', id: board.id, expectedRevision: 3, requestId: 'arch-approve-stale',
    proposalId, decision: 'approve',
  }), { code: 'STALE' });
  const final = await hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id });
  assert.equal(final.task.proposals[0].status, 'stale');
  assert.equal(final.task.status, 'paused');
  assert.equal((await hostRun(host, { action: 'get', id: board.id })).data.contracts[0].risk_level, '低');
});

function draftOnlyRunner() {
  return scriptRunner(async ({ call, options }) => {
    const shared = await call('draft_write', { action: 'create', title: '共享草稿', text: '共享草稿正文' });
    assert.equal(shared.ok, true);
    if (options.prompt.includes('审阅报告')) {
      const unique = await call('draft_write', { action: 'create', title: '独有草稿', text: '只属于工作台一的正文' });
      assert.equal(unique.ok, true);
    }
    return '草稿已写好';
  });
}

test('archive revokes pending and overlapping approval grants without tying valid grants to the RPC',
  { timeout: 5000 }, async t => {
    const started = Promise.withResolvers(), stopping = Promise.withResolvers(), resume = Promise.withResolvers();
    const { host, board, run } = await createHostHarness(t, {
      playbook: { timer: false },
      async runTask(_ctx, { signal }) {
        started.resolve();
        try { await waitAbort(signal); }
        finally { stopping.resolve(); await resume.promise; }
      },
    });
    const { id } = board;
    const rpc = new AbortController(), peer = new AbortController();
    const enable = { action: 'playbookAutoApprove', id, enabled: true, requestId: 'enable' };
    const status = () => run({ action: 'playbookStatus', id }, peer.signal);
    await host.run(enable, rpc.signal, peer.signal);
    rpc.abort();
    await host.playbookTick(id);
    assert.equal((await status()).autoApprove, true);
    const archive = { action: 'archive', id, value: true, expectedRevision: 1, requestId: 'archive' };
    await run(startRequest(id, 1));
    await started.promise;
    const archiving = run(archive);
    const crossed = run({ ...enable, requestId: 'crossed' }).then(() => 'accepted', err => err.code);
    try {
      await stopping.promise;
      await assert.rejects(run({ ...enable, requestId: 'during-stop' }), { code: 'INVALID' });
      assert.equal((await status()).autoApprove, false);
    } finally { resume.resolve(); }
    assert.equal((await archiving).revision, 2);
    assert.ok(['DENIED', 'CANCELLED'].includes(await crossed));
    assert.equal((await status()).autoApprove, false);
    await run({ ...archive, value: false, expectedRevision: 2, requestId: 'restore' });
    assert.equal((await status()).autoApprove, false);
    assert.equal((await run({ ...enable, requestId: 'explicit' })).autoApprove, true);
  });

test('stale or conflicting purge requests leave live work alone and a failed publish releases the board', async t => {
  let signal;
  const { run, board, facility } = await createHostHarness(t, { runTask: waitingRunner(options => { signal = options.signal; }) });
  const { task } = await run(startRequest(board.id, 1));
  await waitTask({ run }, board.id, task.id, item => item.status === 'running' && !!signal);
  const command = { action: 'purge', id: board.id, expectedRevision: 1, requestId: 'purge', confirm: true };
  const original = facility.domains.get('dshome_studio').get('owner').entries[0];
  await assert.rejects(run({ ...command, expectedRevision: 2 }), { code: 'STALE' });
  await assert.rejects(run({ ...command, requestId: original.requestId }), { code: 'STALE' });
  assert.equal(signal.aborted, false);
  facility.hooks.beforePut = name => { if (name === 'dshome_studio') throw Error('manifest write failed'); };
  await assert.rejects(run(command), { code: 'UNCERTAIN' });
  delete facility.hooks.beforePut;
  assert.equal(signal.aborted, true);
  assert.equal((await run({ action: 'get', id: board.id })).revision, 1);
  const restarted = await run(startRequest(board.id, 1, { requestId: 'after-failed-purge' }));
  assert.notEqual(restarted.task.id, task.id);
});

test('settled purges preserve the strict v1 receipt shape and replay without writes', async t => {
  const { run, board, facility } = await createHostHarness(t);
  const command = { action: 'purge', id: board.id, expectedRevision: 1, requestId: 'v1', confirm: true };
  const result = await run(command);
  const tomb = () => facility.domains.get('dshome_studio').get('owner').purges[0];
  const expected = ['digest', 'id', 'requestId', 'revision', 'updatedAt'];
  assert.deepEqual(Object.keys(tomb()).sort(), expected);
  const settled = facility.log.length;
  assert.deepEqual(await run(command), result);
  assert.equal(facility.log.length, settled);

  // A preview build kept a false marker. Only replay of the matching
  // command may normalize this receipt, never a read or a conflicting ID.
  tomb().tasksPending = false;
  assert.equal((await run({ action: 'receipt', requestId: 'v1' })).cleanup, 'done');
  await assert.rejects(run({ ...command, expectedRevision: 2 }), { code: 'STALE' });
  assert.equal(facility.log.length, settled);
  assert.deepEqual(await run(command), result);
  assert.deepEqual(Object.keys(tomb()).sort(), expected);
  assert.equal(facility.log.length, settled + 1);
});

for (const fault of ['open', 'delete']) test(`legacy purge replay journals task cleanup on ${fault} failure`, async t => {
  const { run, board, facility } = await createHostHarness(t, { runTask: draftOnlyRunner() });
  const { task } = await run(startRequest(board.id, 1));
  await waitTask({ run }, board.id, task.id, item => item.status === 'completed');
  const command = { action: 'purge', id: board.id, expectedRevision: 1, requestId: 'legacy', confirm: true };
  const receipt = { action: 'receipt', requestId: command.requestId };
  const legacy = createStore(facility);
  await legacy.run(command);
  await legacy.close();
  await run({ action: 'list' });
  assert.ok(await readLedger(facility, board.id), 'legacy tombstones are not scanned for tasks');
  const open = facility.open;
  if (fault === 'open') {
    facility.open = spec => {
      if (spec.name === 'dshome_tasks') throw Error('offline');
      return open(spec);
    };
  } else facility.hooks.beforeDelete = name => { if (name === 'dshome_tasks') throw Error('offline'); };
  await assert.rejects(run(command), { code: 'UNCERTAIN' });
  assert.equal((await run(receipt)).cleanup, 'pending');
  facility.open = open;
  delete facility.hooks.beforeDelete;
  await run({ action: 'list' });
  assert.equal((await run(receipt)).cleanup, 'done');
  assert.equal(await readLedger(facility, board.id), null);
  assert.equal(facility.domains.get('dshome_task_drafts').size, 0);
});

for (const domain of ['dshome_tasks', 'dshome_task_drafts']) {
  test(`a silently ignored delete in ${domain} keeps the purge pending until verified`, async t => {
    const { run, board, facility } = await createHostHarness(t, { runTask: draftOnlyRunner() });
    const { task } = await run(startRequest(board.id, 1));
    await waitTask({ run }, board.id, task.id, item => item.status === 'completed');
    const target = facility.domains.get(domain);
    const receipt = { action: 'receipt', requestId: 'silent' };
    target.delete = () => false;
    await assert.rejects(run({ action: 'purge', requestId: receipt.requestId, id: board.id, expectedRevision: 1, confirm: true }),
      { code: 'UNCERTAIN' });
    assert.ok(target.size);
    assert.equal((await run(receipt)).cleanup, 'pending');
    delete target.delete;
    await run({ action: 'list' });
    assert.equal(target.size, 0);
    assert.equal((await run(receipt)).cleanup, 'done');
  });
}

for (const [step, hook, hit] of [
  ['logical commit', 'afterPut', (name, head) => name === 'dshome_studio' && head.garbage],
  ['chunks', 'beforeDelete', name => name === 'dshome_studio_pages'],
  ['page acknowledgement', 'beforePut', (name, head) => name === 'dshome_studio' && !head.garbage && head.purges[0].tasksPending],
  ['ledger', 'beforeDelete', name => name === 'dshome_tasks'],
  ['draft', 'beforeDelete', name => name === 'dshome_task_drafts'],
  ['task acknowledgement', 'beforePut', (name, head) => name === 'dshome_studio' && !Object.hasOwn(head.purges[0], 'tasksPending')],
  ['lost final reply', 'afterPut', (name, head) => name === 'dshome_studio' && !Object.hasOwn(head.purges[0], 'tasksPending')],
]) test(`purge recovery after interruption at ${step} retains cross-board drafts after restart`, async t => {
  const { host, board, facility, run } = await createHostHarness(t, { runTask: draftOnlyRunner() });
  const seed = createStore(facility);
  const other = await seedBoard(seed, sampleDefinition(), boardB());
  await seed.close();
  for (const request of [startRequest(board.id, 1), restockRequest(other.id, 1)]) {
    const { task } = await run(request);
    await waitTask({ run }, request.id, task.id, item => item.status === 'completed');
  }
  const blobs = facility.domains.get('dshome_task_drafts');
  const shared = (await readLedger(facility, other.id)).tasks[0].drafts[0].revisions[0].sha256;
  assert.equal(blobs.size, 2);
  const command = { action: 'purge', id: board.id, expectedRevision: 1, requestId: 'purge', confirm: true };
  const receipt = { action: 'receipt', requestId: command.requestId };
  facility.hooks[hook] = (name, _table, _id, head) => { if (hit(name, head)) throw Error(step); };
  await assert.rejects(run(command), { code: 'UNCERTAIN' });
  await host.dispose();
  delete facility.hooks[hook];

  const reopened = createStudioHost({ storageDomain: facility });
  t.after(() => reopened.dispose());
  const before = facility.log.length;
  const proof = await reopened.run(receipt);
  assert.equal(proof.cleanup, step === 'lost final reply' ? 'done' : 'pending');
  assert.equal(facility.log.length, before, 'receipt reads do not write');
  if (step === 'ledger') {
    await reopened.run({ action: 'archive', id: other.id, value: true, expectedRevision: 1, requestId: 'next-write' });
  } else assert.deepEqual((await reopened.run({ action: 'list' })).boards.map(item => item.id), [other.id]);
  assert.deepEqual(await reopened.run(receipt), { ...proof, cleanup: 'done' });
  assert.equal(await readLedger(facility, board.id), null);
  assert.ok(await readLedger(facility, other.id));
  assert.deepEqual([...blobs.keys()], [shared]);
  const settled = facility.log.length;
  assert.deepEqual(await reopened.run(command), { purged: proof.purged });
  assert.equal(facility.log.length, settled, 'fully acknowledged replays perform no extra writes');
});

test('Host purge stops/removes the board task ledger and garbage-collects only its unreferenced draft blobs; other boards stay intact', async t => {
  const harness = await createHostHarness(t, { data: boardA(), runTask: draftOnlyRunner() });
  const { host, board: board1, facility } = harness;
  // Second and third boards share the same Host/facility.
  const extraStore = createStore(facility);
  const board2 = await seedBoard(extraStore, sampleDefinition(), boardA());
  const board3 = await seedBoard(extraStore, sampleDefinition(), boardB());
  await extraStore.close();

  const start1 = await hostRun(host, startRequest(board1.id, 1, { requestId: 'gc-1' }));
  const task1 = (await waitTask({ run: request => hostRun(host, request) }, board1.id, start1.task.id, task => task.status === 'completed')).task;
  const start2 = await hostRun(host, restockRequest(board2.id, 1, { requestId: 'gc-2' }));
  const task2 = (await waitTask({ run: request => hostRun(host, request) }, board2.id, start2.task.id, task => task.status === 'completed')).task;
  const start3 = await hostRun(host, restockRequest(board3.id, 1, { requestId: 'gc-3' }));
  const task3 = (await waitTask({ run: request => hostRun(host, request) }, board3.id, start3.task.id, task => task.status === 'completed')).task;
  assert.equal(task1.drafts.length, 2);
  assert.equal(task2.drafts.length, 1);
  assert.equal(task3.drafts.length, 1);
  const shaShared = task1.drafts[0].revisions[0].sha256;
  const shaUnique = task1.drafts[1].revisions[0].sha256;
  assert.equal(task2.drafts[0].revisions[0].sha256, shaShared, 'content-addressed blob is shared across boards');
  assert.equal(task3.drafts[0].revisions[0].sha256, shaShared);
  // An orphan blob (written before any ledger reference, as after a crash).
  const storage = createTaskStorage(facility);
  const orphan = makeDraftBlob('孤儿草稿正文', { kind: 'text', title: '孤儿', createdAt: 7 });
  await storage.putBlob(orphan.sha256, orphan);
  assert.deepEqual(new Set(await storage.listBlobKeys()), new Set([shaShared, shaUnique, orphan.sha256]));
  await storage.close();

  const purged = await hostRun(host, {
    action: 'purge', id: board1.id, expectedRevision: 1, requestId: 'purge-board-1', confirm: true,
  });
  assert.equal(purged.purged.id, board1.id);
  await assert.rejects(hostRun(host, { action: 'taskList', id: board1.id }), { code: 'NOT_FOUND' });
  assert.equal(await readLedger(facility, board1.id), null);
  const check = createTaskStorage(facility);
  const remaining = new Set(await check.listBlobKeys());
  await check.close();
  assert.equal(remaining.has(shaUnique), false, 'unique draft blob of purged board is deleted');
  assert.equal(remaining.has(orphan.sha256), false, 'orphan blob is garbage-collected');
  assert.equal(remaining.has(shaShared), true, 'shared blob referenced by other boards is retained');
  assert.ok(await readLedger(facility, board2.id));
  assert.ok(await readLedger(facility, board3.id));
  const survived2 = await hostRun(host, { action: 'taskGet', id: board2.id, taskId: task2.id });
  assert.equal(survived2.task.status, 'completed');
  const draft2 = survived2.task.drafts[0];
  const slice = await hostRun(host, { action: 'taskDraft', id: board2.id, taskId: task2.id, draftId: draft2.draftId });
  assert.equal(slice.text, '共享草稿正文');
  const survived3 = await hostRun(host, { action: 'taskGet', id: board3.id, taskId: task3.id });
  assert.equal(survived3.task.drafts.length, 1);
});

test('Host purge with an active task first aborts its run, then deletes ledger and draft blobs', async t => {
  let signal;
  const runTask = async (_ctx, options) => {
    signal = options.signal;
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    const draft = options.tools.find(tool => tool.name === 'draft_write');
    options.onProgress?.({ type: 'tool', name: 'draft_write', step: 1 });
    const written = await draft.execute({ action: 'create', title: '清理前草稿', text: '清理前已经落盘的草稿' });
    assert.equal(written.ok, true);
    options.onProgress?.({ type: 'result', name: 'draft_write', ok: true, step: 1 });
    return waitAbort(options.signal);
  };
  const harness = await createHostHarness(t, { runTask });
  const { host, board, facility } = harness;
  const started = await hostRun(host, restockRequest(board.id, 1, { requestId: 'purge-active-start' }));
  const withDraft = await until(
    () => hostRun(host, { action: 'taskGet', id: board.id, taskId: started.task.id }),
    result => result.task.drafts.length === 1, { message: 'draft before active purge' });
  const sha = withDraft.task.drafts[0].revisions[0].sha256;
  const purged = await hostRun(host, {
    action: 'purge', id: board.id, expectedRevision: 1, requestId: 'purge-active', confirm: true,
  });
  assert.equal(purged.purged.id, board.id);
  assert.equal(signal.aborted, true);
  assert.equal(await readLedger(facility, board.id), null);
  const storage = createTaskStorage(facility);
  assert.equal((await storage.listBlobKeys()).includes(sha), false);
  await storage.close();
});

test('Host dispose interrupts active task work and persists it; a reloaded Host does not auto-resume but accepts explicit taskResume', async t => {
  const facility = taskMemory();
  let firstInvocations = 0;
  const signalBox = {};
  const firstHost = await createHostHarness(t, {
    facility,
    runTask: async (_ctx, options) => {
      firstInvocations++;
      signalBox.signal = options.signal;
      options.onProgress?.({ type: 'started' });
      return waitAbort(options.signal);
    },
  });
  const { host: host1, board } = firstHost;
  const started = await hostRun(host1, restockRequest(board.id, 1, { requestId: 'dispose-start' }));
  await until(() => firstInvocations, n => n === 1);
  await host1.dispose();
  assert.equal(signalBox.signal.aborted, true);
  const journal = await readLedger(facility, board.id);
  assert.equal(journal.tasks[0].status, 'paused');
  assert.equal(journal.tasks[0].pauseReason, 'reload');
  assert.equal(journal.tasks[0].runs[0].status, 'interrupted');
  assert.equal(journal.tasks[0].runs[0].error.code, 'INTERRUPTED');

  let secondInvocations = 0;
  const host2 = createStudioHost({ storageDomain: facility, get() { return null; } }, {
    execution: {
      runTask: async () => {
        secondInvocations++;
        return 'reloaded-result';
      },
      authorizeModel: async () => {}, openSources: async () => { throw Error('unused'); },
    },
  });
  t.after(() => host2.dispose());
  await delay(25);
  assert.equal(secondInvocations, 0, 'reloading the Host does not run models');
  const got = await hostRun(host2, { action: 'taskGet', id: board.id, taskId: started.task.id });
  assert.equal(got.task.status, 'paused');
  assert.equal(got.task.runs.length, 1);
  const resumed = await hostRun(host2, {
    action: 'taskResume', id: board.id, taskId: started.task.id, expectedRevision: 1, requestId: 'dispose-resume',
  });
  assert.equal(resumed.task.runs.length, 2);
  const done = await waitTask({ run: request => hostRun(host2, request) }, board.id, started.task.id, task => task.status === 'completed');
  assert.equal(done.task.runs[1].finalText, 'reloaded-result');
  assert.equal(secondInvocations, 1);
});

test('卸载期间的草稿清理不会越过新 Host 的写入，重开后仍能读取新草稿', { timeout: 5000 }, async t => {
  const old = await createHostHarness(t);
  const { facility } = old;
  const fresh = await createHostHarness(t, { facility, data: boardB(), runTask: draftOnlyRunner() });
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  const open = facility.open;
  const overlap = [];
  facility.open = async spec => {
    if (spec.name !== 'dshome_task_drafts') return open(spec);
    facility.open = next => {
      if (next.name === 'dshome_tasks') overlap.push(next.name);
      return open(next);
    };
    paused.resolve();
    await resume.promise;
    return open(spec);
  };
  const removing = old.run({ action: 'purge', id: old.board.id, expectedRevision: 1, requestId: 'overlap', confirm: true })
    .catch(error => error.code);
  await paused.promise;
  const closing = old.host.dispose();
  const { id } = fresh.board;
  const starting = fresh.run(restockRequest(id, 1));
  // Let all unblocked storage calls drain while the old collector holds its snapshot.
  await new Promise(resolve => setImmediate(resolve));
  facility.open = open;
  resume.resolve();
  const [{ task }] = await Promise.all([starting, closing, removing]);
  assert.deepEqual(overlap, []);
  const done = await waitTask(fresh, id, task.id);
  const draftId = done.task.drafts[0].draftId;
  assert.equal((await fresh.run({ action: 'taskDraft', id, taskId: task.id, draftId })).text, '共享草稿正文');
  assert.equal((await fresh.run({ action: 'receipt', requestId: 'overlap' })).cleanup, 'done');
});

test('共享台账的宿主按同一队列调度，卸载仅中断自己执行的任务', async t => {
  const calls = [];
  const old = await createHostHarness(t, { runTask: waitingRunner(() => calls.push('old')) });
  const { id } = old.board;
  const next = await createHostHarness(t, {
    facility: old.facility, execution: { noBoard: true }, runTask: waitingRunner(() => calls.push('new')),
  });
  const { task } = await old.run(startRequest(id, 1));
  await waitTask(old, id, task.id, t => t.status === 'running');
  const queued = await next.run(startRequest(id, 1, { requestId: 'second' }));
  assert.equal((await next.run({ action: 'taskGet', id, taskId: queued.task.id })).task.status, 'queued');
  assert.deepEqual(calls, ['old']);
  const abandoned = await old.run(startRequest(id, 1, { requestId: 'third' }));
  const cancelled = await next.run({ action: 'taskCancel', id, taskId: abandoned.task.id, requestId: 'skip' });
  assert.equal(cancelled.task.status, 'cancelled');
  await old.host.dispose();
  await waitTask(next, id, queued.task.id, t => t.status === 'running');
  assert.deepEqual(calls, ['old', 'new']);
  assert.equal((await next.run({ action: 'taskGet', id, taskId: task.id })).task.status, 'paused');
});
