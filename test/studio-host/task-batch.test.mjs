import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernelHarness, scriptRunner, startRequest, waitTask } from '../studio-execution/task-fixtures.mjs';
import {
  isCrudTaskProposal, pickBatchProposals,
  executeTaskBatch, batchOutcomeFor, formatBatchMessage,
} from '../../src/dshome/platform/studio/host/task-batch.mjs';

let seq = 0;
const requestIdFor = tag => `tb_${tag}_${++seq}`;

const createReportRunner = count => scriptRunner(async ({ call }) => {
  for (let i = 0; i < count; i++) {
    const s = await call('proposal_stage', {
      summary: `提案 ${++seq}`,
      operations: [{ op: 'create', table: 'reports', fields: { report_code: `R-TB-${seq}`, contract_code: 'C-1', summary: 's', content: 'c' } }],
    });
    assert.equal(s.ok, true, JSON.stringify(s));
  }
  return 'ok';
});

test('executeTaskBatch 真实内核批量批准：同基线多提案保留原样，不替用户猜测哪份有效', async t => {
  const h = await createKernelHarness(t, { runTask: createReportRunner(3) });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'tb-start-multi' }));
  const done = await waitTask(h, h.board.id, started.task.id);
  assert.equal(done.task.proposals.filter(p => p.status === 'pending').length, 3);

  const summary = await executeTaskBatch({
    tasks: h.kernel, boardId: h.board.id, taskId: started.task.id, access: h.access,
    requestIdFor, decision: 'approve', requireCrud: true,
  });
  assert.equal(summary.stoppedReason, 'CHOICE_REQUIRED');
  assert.equal(summary.remainingPending, 3);
  assert.equal(summary.approvedCount, 0);
  assert.equal(summary.rejectedCount, 0);
  assert.equal(summary.failedCount, 1);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  const confirmed = await executeTaskBatch({
    tasks: h.kernel, boardId: h.board.id, taskId: started.task.id, access: h.access,
    requestIdFor, decision: 'approve', proposalId: done.task.proposals[0].id,
  });
  assert.equal(confirmed.approvedCount, 1);
  assert.deepEqual(confirmed.task.proposals.map(p => p.status), ['committed', 'pending', 'pending']);
});

test('executeTaskBatch 真实内核旧版本 pending：单条批准与批量批准统一经内核 CAS 标 stale、绝不写正式数据且不再阻塞', async t => {
  const h = await createKernelHarness(t, { runTask: createReportRunner(2) });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'tb-start-stale' }));
  const done = await waitTask(h, h.board.id, started.task.id);
  const twoIds = done.task.proposals.filter(p => p.status === 'pending').map(p => p.id);

  await h.store.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'tb-ext-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '外部推进版本' }],
  }, () => true);

  const one = await executeTaskBatch({
    tasks: h.kernel, boardId: h.board.id, taskId: started.task.id, access: h.access,
    requestIdFor, decision: 'approve', proposalId: twoIds[0],
  });
  assert.equal(one.approvedCount, 0);
  assert.equal(one.staleClosedCount, 1);
  assert.equal(batchOutcomeFor('approve', one), 'stale_closed');
  assert.equal(one.remainingPending, 1);
  assert.ok(one.task.proposals.find(p => p.id === twoIds[0]).status === 'stale');

  const batch = await executeTaskBatch({
    tasks: h.kernel, boardId: h.board.id, taskId: started.task.id, access: h.access,
    requestIdFor, decision: 'approve',
  });
  assert.equal(batch.approvedCount, 0);
  assert.equal(batch.staleClosedCount, 1);
  assert.equal(batch.remainingPending, 0);
  assert.equal(batchOutcomeFor('approve', batch), 'stale_closed');
  assert.ok(batch.task.proposals.every(p => p.status === 'stale'));
  const board = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(board.revision, 2, 'stale close never writes board');
  assert.equal(board.data.reports.length, 0);
  assert.ok(formatBatchMessage('approve', batch).includes('已关闭') && formatBatchMessage('approve', batch).includes('已解锁'));

  const notPend = await executeTaskBatch({
    tasks: h.kernel, boardId: h.board.id, taskId: started.task.id, access: h.access,
    requestIdFor, decision: 'approve', proposalId: twoIds[1],
  });
  assert.equal(batchOutcomeFor('approve', notPend), 'not_pending');
});

test('executeTaskBatch 非 CRUD 保护与拒绝路径：requireCrud 下非标准提案不批不清且停因明确；reject 整批不改版本', async t => {
  let curRev = 7;
  const task = {
    id: 't-mock', status: 'awaiting_review',
    proposals: [{ id: 'p_noncrud', status: 'pending', baseRevision: 7, operations: [], createdAt: 1 }],
  };
  const calls = [];
  const tasks = {
    async run(req) {
      calls.push(req);
      if (req.action === 'taskGet') return { task, boardRevision: curRev };
      if (req.action === 'taskDecide' && req.decision === 'reject') {
        const p = task.proposals.find(x => x.id === req.proposalId);
        p.status = 'rejected';
        return { outcome: 'rejected', proposal: p, task };
      }
      throw new Error('unexpected call');
    },
  };
  const blocked = await executeTaskBatch({
    tasks, boardId: 'b1', taskId: 't-mock', access: {}, requestIdFor, decision: 'approve', requireCrud: true,
  });
  assert.equal(blocked.stoppedReason, 'NON_CRUD');
  assert.equal(blocked.approvedCount, 0);
  assert.equal(blocked.remainingPending, 1);
  assert.equal(calls.filter(c => c.action === 'taskDecide').length, 0, 'non-CRUD auto proposal triggers zero taskDecide calls');

  task.proposals = [
    { id: 'p1', status: 'pending', baseRevision: 7, operations: [{ op: 'create', table: 't' }], createdAt: 1 },
    { id: 'p2', status: 'pending', baseRevision: 7, operations: [{ op: 'create', table: 't' }], createdAt: 2 },
  ];
  const rej = await executeTaskBatch({
    tasks, boardId: 'b1', taskId: 't-mock', access: {}, requestIdFor, decision: 'reject', feedback: '重做',
  });
  assert.equal(rej.rejectedCount, 2);
  assert.equal(rej.remainingPending, 0);
  assert.equal(curRev, 7);
  assert.ok(isCrudTaskProposal({ operations: [{ op: 'update' }] }));
  assert.ok(!isCrudTaskProposal({ operations: [] }));
  assert.equal(pickBatchProposals(task.proposals, 7).chosen, null);
});

test('整批审批限定于首次读取的提案，不处理落表后新到的提案', async () => {
  const proposal = (id, baseRevision) => ({ id, baseRevision, status: 'pending', createdAt: 1 });
  const task = { proposals: [proposal('b', 1)] };
  let boardRevision = 1;
  const decisions = [];
  const tasks = {
    async run(req) {
      if (req.action === 'taskGet') return { task: structuredClone(task), boardRevision };
      const p = task.proposals.find(p => p.id === req.proposalId);
      decisions.push([req.decision, p.id]);
      p.status = req.decision === 'approve' ? 'committed' : 'rejected';
      if (p.status === 'committed' && boardRevision === 1) task.proposals.push(proposal('later', ++boardRevision));
      return { task: structuredClone(task), outcome: p.status, proposal: p };
    },
  };
  const summary = await executeTaskBatch({ tasks, boardId: 'b', taskId: 't', requestIdFor, decision: 'approve' });
  assert.deepEqual(decisions, [['approve', 'b']]);
  assert.equal(summary.remainingPending, 1);
});

test('批量驳回遇到失败即停，不把未处理的提案报成已驳回', async () => {
  const task = { proposals: ['a', 'b'].map(id => ({ id, status: 'pending', baseRevision: 1 })) };
  let calls = 0;
  const tasks = { async run(req) {
    if (req.action === 'taskGet') return { task, boardRevision: 1 };
    calls++;
    throw Object.assign(new Error('denied'), { code: 'DENIED' });
  } };
  const summary = await executeTaskBatch({ tasks, boardId: 'b', taskId: 't', requestIdFor, decision: 'reject' });
  assert.equal(calls, 1);
  assert.equal(batchOutcomeFor('reject', summary), 'failed');
  assert.match(formatBatchMessage('reject', summary), /DENIED/);
});

test('请求 ID 冲突返回 STALE 时，仍在待审的提案不能报成已经关闭', async () => {
  const task = { proposals: [{ id: 'p', status: 'pending', baseRevision: 1 }] };
  const tasks = { async run(req) {
    if (req.action === 'taskGet') return { task, boardRevision: 1 };
    throw Object.assign(new Error('conflict'), { code: 'STALE' });
  } };
  const summary = await executeTaskBatch({ tasks, boardId: 'b', taskId: 't', requestIdFor, decision: 'approve' });
  assert.equal(summary.staleClosedCount, 0);
  assert.equal(summary.remainingPending, 1);
  assert.equal(batchOutcomeFor('approve', summary), 'failed');
});

test('executeTaskBatch 确定性落表失败：当批立即停下不重试、提案按内核语义保持 pending、结果可重入', async t => {
  let decideCalls = 0;
  const p = { id: 'p_fail', status: 'pending', baseRevision: 3, operations: [{ op: 'create', table: 'x', fields: {} }], createdAt: 1 };
  const tasks = {
    async run(req) {
      if (req.action === 'taskGet') return { task: { id: 't1', status: 'awaiting_review', proposals: [p] }, boardRevision: 3 };
      if (req.action === 'taskDecide') {
        decideCalls += 1;
        throw Object.assign(new Error('invalid'), { code: 'INVALID' });
      }
      return {};
    },
  };
  const summary = await executeTaskBatch({
    tasks, boardId: 'b1', taskId: 't1', access: {}, requestIdFor, decision: 'approve', requireCrud: true,
  });
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.approvedCount, 0);
  assert.equal(summary.remainingPending, 1);
  assert.equal(decideCalls, 1, 'failed proposal attempted once per call, never looped');
});

test('批审预检后、内核受理前发生外部写入，待审集合保留到重新预览', async t => {
  const h = await createKernelHarness(t, { runTask: createReportRunner(1) });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  const { task: pending } = await waitTask(h, id, task.id);
  const tasks = {
    async run(request) {
      if (request.action === 'taskDecide') {
        await h.store.run({
          action: 'edit', id, expectedRevision: 1, requestId: 'outside',
          actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '已修改' }],
        });
      }
      return h.run(request);
    },
  };
  const result = await executeTaskBatch({
    tasks, boardId: id, taskId: task.id, access: h.access, decision: 'approve', requestIdFor,
    expectedRevision: 1, expectedProposalIds: pending.proposals.map(p => p.id),
  });
  assert.equal(result.stoppedReason, 'STALE');
  assert.equal(result.remainingPending, 1);
  assert.equal(result.task.approvals.length, 0);
  assert.equal((await h.store.run({ action: 'get', id })).revision, 2);
});
