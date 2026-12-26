import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRunLimits, resolveTaskBudget } from '../../src/dshome/platform/studio/execution/contract.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createHostHarness, scriptRunner, waitAbort, until, boardA } from '../studio-execution/task-fixtures.mjs';
import { sampleDefinition } from './fixtures.mjs';

function defWithRoleLimits(limits) {
  const d = sampleDefinition();
  d.execution.roles.find(r => r.key === 'contract_reviewer').limits = limits;
  return d;
}

function stageReport(reportCode) {
  return {
    summary: '预算测试提案 ' + reportCode,
    operations: [{ op: 'create', table: 'reports', fields: { report_code: reportCode, contract_code: 'C-1', summary: 's', content: 'c' } }],
  };
}

test('run limits null 语义纯校验: 默认 null 不限、role 数值上限不能被请求 null 放宽、HARD 边界严格', () => {
  assert.deepEqual(resolveRunLimits(), { maxSteps: 16, maxCalls: 32, timeoutMs: null, maxTokensPerRun: null });
  assert.deepEqual(resolveRunLimits({ timeoutMs: 240_000, maxTokensPerRun: 200_000 }), {
    maxSteps: 16, maxCalls: 32, timeoutMs: 240_000, maxTokensPerRun: 200_000,
  });
  assert.throws(() => resolveRunLimits({ timeoutMs: 60_000 }, { timeoutMs: null }), err => err.code === 'OVER_BUDGET');
  assert.throws(() => resolveRunLimits({ maxTokensPerRun: 20_000 }, { maxTokensPerRun: 20_001 }), err => err.code === 'OVER_BUDGET');
  assert.throws(() => resolveRunLimits({ timeoutMs: 600_001 }), err => err.code === 'INVALID');
  assert.throws(() => resolveRunLimits({ maxTokensPerRun: 1_000_001 }), err => err.code === 'INVALID');
  assert.deepEqual(resolveRunLimits({ timeoutMs: null, maxTokensPerRun: null }, {}), {
    maxSteps: 16, maxCalls: 32, timeoutMs: null, maxTokensPerRun: null,
  });

  assert.doesNotThrow(() => validateDefinition(defWithRoleLimits({ maxSteps: 10, maxCalls: 12, timeoutMs: null, maxTokensPerRun: null })));
  assert.doesNotThrow(() => validateDefinition(defWithRoleLimits({ timeoutMs: 240_000, maxTokensPerRun: 300_000 })));
  assert.throws(() => validateDefinition(defWithRoleLimits({ timeoutMs: 600_001 })));
  assert.equal(resolveTaskBudget({ maxTokens: null }).maxTokens, null);
  assert.equal(resolveTaskBudget({ maxTokens: 500_000 }).maxTokens, 500_000);
});

test('真实内核: 默认 maxTokens=null/timeoutMs=null 时大量重复缓存读取 token 不会触发预算中止且台账 null 可持久化读回', async t => {
  const usage = () => ({ inputTokens: 100, cacheReadTokens: 95_000, outputTokens: 60, totalTokens: 95_160 });
  const runner = scriptRunner(async ({ call, options }) => {
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onUsage?.({ step: 1, usage: usage() });
    const st = await call('proposal_stage', stageReport('NULL-CAP-1'));
    assert.equal(st.ok, true, JSON.stringify(st));
    return '已提交提案';
  });
  const h = await createHostHarness(t, {
    definition: defWithRoleLimits({ maxSteps: 8, maxCalls: 16 }),
    data: boardA(), runTask: runner,
  });
  const started = await h.run({ action: 'taskStart', id: h.board.id, expectedRevision: 1, requestId: 'null-cap-start', templateKey: 'review_contract', provider: 'fixture', model: 'model-a', consent: true, inputs: [{ key: 'contract', rowIds: ['c1'] }] });
  assert.equal(started.task.runs[0].maxTokens, null);
  assert.equal(started.task.runs[0].timeoutMs, null);

  const done = await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId: started.task.id }),
    r => ['awaiting_review', 'completed', 'failed'].includes(r.task.status), { timeout: 5000 });
  assert.equal(done.task.runs[0].status, 'completed', JSON.stringify(done.task.runs[0].error));
  assert.ok(done.task.runs[0].usage.totals.totalTokens >= 95_000, 'display usage still records provider totalTokens including cache');
});

test('真实内核: 显式数值 maxTokensPerRun 只按不含 cacheReadTokens 的新增 token 计量，超限仍预算中止', async t => {
  // Case A: huge cacheReadTokens per step + explicit cap 5000 -> completes because fresh tokens are tiny.
  const cacheRunner = scriptRunner(async ({ call, options }) => {
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onUsage?.({ step: 1, usage: { inputTokens: 200, cacheReadTokens: 90_000, outputTokens: 200, totalTokens: 90_400 } });
    const st = await call('proposal_stage', stageReport('CACHE-OK-1'));
    assert.equal(st.ok, true, JSON.stringify(st));
    return '完成';
  });
  const hA = await createHostHarness(t, {
    definition: defWithRoleLimits({ maxSteps: 8, maxCalls: 16, timeoutMs: null, maxTokensPerRun: 5000 }),
    data: boardA(), runTask: cacheRunner,
  });
  const sA = await hA.run({ action: 'taskStart', id: hA.board.id, expectedRevision: 1, requestId: 'cache-ok-start', templateKey: 'review_contract', provider: 'fixture', model: 'model-a', consent: true, inputs: [{ key: 'contract', rowIds: ['c1'] }] });
  assert.equal(sA.task.runs[0].maxTokens, 5000);
  const dA = await until(() => hA.run({ action: 'taskGet', id: hA.board.id, taskId: sA.task.id }),
    r => ['awaiting_review', 'completed', 'failed'].includes(r.task.status), { timeout: 5000 });
  assert.equal(dA.task.runs[0].status, 'completed', 'cacheReadTokens excluded from numeric budget consumption');

  // Case B: fresh tokens (1600) exceed numeric cap (1000) despite totalTokens mostly being cache -> budget_exhausted.
  const freshOverRunner = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onUsage?.({ step: 1, usage: { inputTokens: 800, cacheReadTokens: 50_000, outputTokens: 800, totalTokens: 51_600 } });
    return waitAbort(options.signal);
  };
  const hB = await createHostHarness(t, {
    definition: defWithRoleLimits({ maxSteps: 8, maxCalls: 16, timeoutMs: null, maxTokensPerRun: 1000 }),
    data: boardA(), runTask: freshOverRunner,
  });
  const sB = await hB.run({ action: 'taskStart', id: hB.board.id, expectedRevision: 1, requestId: 'fresh-over-start', templateKey: 'review_contract', provider: 'fixture', model: 'model-a', consent: true, inputs: [{ key: 'contract', rowIds: ['c1'] }] });
  const dB = await until(() => hB.run({ action: 'taskGet', id: hB.board.id, taskId: sB.task.id }),
    r => r.task.status === 'failed' || r.task.status === 'completed', { timeout: 5000 });
  assert.equal(dB.task.status, 'failed');
  assert.equal(dB.task.runs[0].status, 'budget_exhausted');
  assert.equal(dB.task.runs[0].error.code, 'OVER_BUDGET');
  assert.equal(dB.task.runs[0].usage.totals.totalTokens, 51_600, 'usage ledger records exact provider totalTokens on abort');
});
