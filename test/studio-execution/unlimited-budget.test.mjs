import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { budgetText } from '../../src/dshome/platform/studio/client/operations.mjs';
import { studioZh, failureReason } from '../../src/dshome/platform/studio/client/locale.mjs';

test('default model budget is unlimited on hourly call/token/maker/task caps while accounting usage and enforcing concurrency', () => {
  const budget = createModelBudget();
  const t0 = budget.snapshot();
  assert.deepEqual(t0.limits, { maxCallsPerHour: null, maxMakerStepsPerHour: null, maxTaskStepsPerHour: null, maxTokensPerHour: null, maxTokensPerCall: 16_384, maxActiveCalls: 4 });
  assert.deepEqual(t0.remaining, { calls: null, makerSteps: null, taskSteps: null, tokens: null });

  // Reserve and settle far beyond old 120 calls / 1M tokens without OVER_BUDGET.
  for (let i = 0; i < 200; i++) {
    const r = budget.reserve(i % 2 === 0 ? 'maker' : 'task');
    r.start();
    const s = r.settle({ inputTokens: 50_000, cacheReadTokens: 50_000, totalTokens: 100_000, outputTokens: 1_000 });
    assert.equal(s.overBudget, false, 'settle never flags hourly overBudget when unlimited');
  }
  const snap = budget.snapshot();
  assert.equal(snap.used.calls, 200);
  assert.equal(snap.used.tokens, 20_000_000, '20M tokens settled and counted despite old 1M cap');
  assert.equal(snap.used.makerSteps, 100);
  assert.equal(snap.used.taskSteps, 100);

  const explicitNull = createModelBudget({ maxCallsPerHour: null, maxMakerStepsPerHour: null, maxTaskStepsPerHour: null, maxTokensPerHour: null });
  assert.equal(explicitNull.snapshot().limits.maxTokensPerHour, null, 'explicit null hourly limits accepted');
  const rHold = explicitNull.reserve('maker');
  assert.equal(explicitNull.snapshot().reserved.tokens, 0, 'active reservation reports 0 reserved tokens when hourly token cap is null');
  rHold.release();
  assert.throws(() => createModelBudget({ maxCallsPerHour: 0 }).reserve('operation'), err => err.code === 'OVER_BUDGET', 'maxCallsPerHour 0 disables pool');
  const text = budgetText(k => studioZh['studio' + k] ?? k, snap);
  assert.ok(text.includes('不限'), 'budget text shows unlimited label: ' + text);
  assert.ok(text.includes('含缓存读'), 'budget text labels cache-inclusive tokens');
  assert.ok(!text.includes('null') && !text.includes('NaN'), 'no null/NaN in budget text: ' + text);
  assert.equal(snap.reserved.tokens, 0, 'no phantom reserved tokens reported when token cap is null');
  const msg = '模型调用预算已耗尽（达到已配置的调用或 token 配额），未自动重试。';
  assert.equal(failureReason(k => studioZh['studio' + k] ?? k, msg + ' [WH-A-BUDGET]'), msg + ' [WH-A-BUDGET]', 'specific budget reason preserved with single tag');
});

test('concurrency cap and explicit numeric / zero-disable budgets still work', () => {
  const budget = createModelBudget({ maxActiveCalls: 2 });
  const a = budget.reserve('maker'); a.start();
  const b = budget.reserve('maker'); b.start();
  const c = budget.reserve('maker');
  assert.throws(() => c.start(), err => err.code === 'CAPACITY', 'concurrency cap still enforced');
  c.release();
  a.release(); b.release();
  budget.dispose();

  const numeric = createModelBudget({ maxTokensPerHour: 1000, maxTokensPerCall: 200 });
  const r1 = numeric.reserve('maker'); r1.start(); const s1 = r1.settle({ totalTokens: 900 });
  assert.equal(s1.overBudget, false);
  assert.equal(numeric.snapshot().remaining.tokens, 100);
  assert.throws(() => numeric.reserve('maker'), err => err.code === 'OVER_BUDGET');

  const zeroDisabled = createModelBudget({ maxTokensPerHour: 0 });
  assert.throws(() => zeroDisabled.reserve('operation'), err => err.code === 'OVER_BUDGET', '0 still means disabled pool, not unlimited');

  assert.throws(() => createModelBudget({ maxTokensPerCall: null }), err => err.code === 'INVALID');
  assert.throws(() => createModelBudget({ maxActiveCalls: null }), err => err.code === 'INVALID');
});
