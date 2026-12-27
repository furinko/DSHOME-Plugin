import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { createStore, prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { evaluate, operationEnabled } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createModelBudget, MODEL_BUDGET_DEFAULTS } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { normalizeUsage, usageTokens, aggregateUsage } from '../../src/dshome/platform/ai/usage.mjs';
import { completeText, completeTextDetailed } from '../../src/dshome/platform/ai/llm.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { feedbackProbe, memory, fakeLlm, waitRun, createBoard, operationStart } from './probes.mjs';

function hostFor(t, { answer = '{}', options, llm, usage } = {}) {
  const fake = llm ? { llm, calls: [] } : fakeLlm(answer, { usage });
  const provider = fake.llm;
  const ctx = { storageDomain: memory(), get(name) { return name === 'llm' ? provider : null; } };
  const host = createStudioHost(ctx, options);
  t.after(() => host.dispose());
  return { fake, host, calls: fake.calls ?? [], ctx, provider };
}

test('provider usage is captured verbatim; missing or malformed usage is explicitly unavailable', async () => {
  const fake = fakeLlm('{}', { usage: { inputTokens: 12, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 1, totalTokens: 19, reasoningTokens: 1 } });
  const signal = new AbortController().signal;
  const detailed = await completeTextDetailed(fake.llm, { provider: 'fake', model: 'model-a' },
    { system: 's', prompt: 'p', signal, limit: 100 });
  assert.deepEqual(detailed, { text: '{}', usage: {
    available: true, inputTokens: 12, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 1, totalTokens: 19, reasoningTokens: 1,
  } });
  assert.equal(await completeText(fake.llm, { provider: 'fake', model: 'model-a' },
    { system: 's', prompt: 'p', signal, limit: 100 }), '{}');

  fake.setUsage(null);
  assert.deepEqual((await completeTextDetailed(fake.llm, { provider: 'fake', model: 'model-a' },
    { system: 's', prompt: 'p', signal, limit: 100 })).usage, { available: false });
  assert.deepEqual(normalizeUsage({ inputTokens: -1, outputTokens: 'x', totalTokens: null }), { available: false });
  assert.deepEqual(normalizeUsage({ inputTokens: 7, outputTokens: 0 }), { available: true, inputTokens: 7, outputTokens: 0 });
  assert.equal(usageTokens({ available: true, inputTokens: 7, outputTokens: 0 }), 7);
  assert.equal(usageTokens({ available: true, inputTokens: 7 }), 7, 'available partial usage counts every reported component');
  assert.equal(usageTokens({ available: true, reasoningTokens: 5 }), 5);
  assert.equal(usageTokens({ available: true, cacheReadTokens: 2, cacheWriteTokens: 3 }), 5);
  assert.equal(usageTokens({ available: true, totalTokens: 0, inputTokens: 4 }), 4);
  assert.equal(usageTokens({ available: true, inputTokens: 10, outputTokens: 20, reasoningTokens: 8 }), 30,
    'reasoningTokens is a subset of outputTokens and must not be double-counted');
  assert.equal(usageTokens({ available: true, inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 2, reasoningTokens: 8 }), 37,
    'prompt cache components add on top of the output side, reasoning stays inside output');
  assert.equal(usageTokens({ available: true, totalTokens: 0, inputTokens: 4, reasoningTokens: 3 }), 7,
    'without outputTokens, reasoningTokens is the known output lower bound');
  assert.equal(usageTokens({ available: true, reasoningTokens: 8, outputTokens: 5 }), 8,
    'inconsistent provider data still settles at the larger known output side');
  assert.equal(usageTokens({ available: true, totalTokens: 0, inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 2, reasoningTokens: 8 }), 37,
    'a zero total keeps the corrected component lower bound');
  assert.equal(usageTokens({ available: true, inputTokens: 10, outputTokens: 20, reasoningTokens: 8, totalTokens: 30 }), 30,
    'a positive provider total stays authoritative');
  assert.equal(usageTokens({ available: true, totalTokens: 19, inputTokens: 12, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1 }), 19,
    'a positive provider total stays authoritative');
  assert.equal(usageTokens({ available: false }), null);
  const aggregate = aggregateUsage([{ step: 1, usage: { inputTokens: 2, outputTokens: 1 } }, { step: 2, attempt: true, usage: null }]);
  assert.equal(aggregate.available, true);
  assert.equal(aggregate.unavailableCalls, 1);
  assert.deepEqual(aggregate.totals, { inputTokens: 2, outputTokens: 1 });
});

function rawErrorAfterUsageLlm({ usage, code = 'RAW', mode = 'throw' } = {}) {
  let calls = 0;
  const llm = {
    listProviders() { return [{ id: 'fake' }]; },
    async listModels(provider) { return [{ id: 'model-a', name: 'Model A', provider }]; },
    async *stream(options) {
      calls++;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'SECRET-PARTIAL-OUTPUT' };
      yield { type: 'usage', usage };
      if (mode === 'abort') throw Object.assign(Error('SECRET-RAW-ABORT'), { name: 'AbortError' });
      throw Object.assign(Error('SECRET-RAW-NETWORK-FAILURE'), { code });
    },
  };
  return { llm, calls: () => calls };
}

// Provider reports usage, then the stream ends with finish=stop but the
// assembled response is missing a block-end, has no blocks, or trims to empty.
function postLoopUsageLlm({ usage, mode = 'no-block-end' } = {}) {
  let calls = 0;
  const llm = {
    listProviders() { return [{ id: 'fake' }]; },
    async listModels(provider) { return [{ id: 'model-a', name: 'Model A', provider }]; },
    async *stream() {
      calls++;
      yield { type: 'usage', usage };
      if (mode === 'empty-body') {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: '   ' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '   ' } };
      } else if (mode === 'no-block-end') {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'SECRET-PARTIAL-OUTPUT' };
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  return { llm, calls: () => calls };
}

test('LLM keeps provider-reported usage when the stream later throws a raw error or aborts', async () => {
  const signal = new AbortController().signal;
  for (const mode of ['throw', 'abort']) {
    const raw = rawErrorAfterUsageLlm({ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, mode });
    await assert.rejects(completeTextDetailed(raw.llm, { provider: 'fake', model: 'model-a' },
      { system: 's', prompt: 'p', signal, limit: 100 }), error => {
      assert.equal(error.code, 'AI_MODEL', mode);
      assert.deepEqual(error.usage, { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 }, mode);
      assert.equal(JSON.stringify(error.message).includes('SECRET'), false, mode);
      assert.equal(JSON.stringify(error).includes('SECRET'), false, mode);
      return true;
    });
    assert.equal(raw.calls(), 1);
  }
  // Without a usage chunk the raw error still collapses to the fixed safe code.
  const silent = { async *stream() { throw Error('SECRET-NO-USAGE'); } };
  await assert.rejects(completeTextDetailed(silent, { provider: 'fake', model: 'model-a' },
    { system: 's', prompt: 'p', signal, limit: 100 }), error => {
    assert.equal(error.code, 'AI_MODEL');
    assert.equal(error.usage, undefined);
    assert.equal(JSON.stringify(error).includes('SECRET'), false);
    return true;
  });
});

test('Host settles actual tokens and call count when a provider reports usage then throws a raw error', async t => {
  const probe = feedbackProbe();
  const raw = rawErrorAfterUsageLlm({ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
  const { host } = hostFor(t, { llm: raw.llm, options: { budget: { maxCallsPerHour: 1, maxTokensPerHour: 100, maxTokensPerCall: 100 } } });
  const board = await createBoard(host, probe.definition, probe.data, 'raw-error-usage');
  const started = await host.run(operationStart(probe, board));
  const failed = await waitRun(host, started.runId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'FAILED');
  assert.deepEqual(failed.usage, { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  assert.ok(failed.events.some(item => item.status === 'usage' && item.usage.totalTokens === 15));
  assert.equal(JSON.stringify(failed).includes('SECRET'), false);
  assert.deepEqual(failed.diff, []);
  const list = await host.run({ action: 'operationList', id: board.id });
  assert.deepEqual(list.budget.used, { calls: 1, makerSteps: 0, taskSteps: 0, tokens: 15 });
  assert.deepEqual(list.budget.reserved, { tokens: 0 });
  // The failed call consumed both its call allowance and its tokens.
  await assert.rejects(host.run(operationStart(probe, board)), error => error.code === 'OVER_BUDGET');
  assert.equal(raw.calls(), 1, 'the over-budget retry never reached the provider');
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 1);
});

test('LLM keeps provider-reported usage when post-loop completeness, empty-body or abort checks fail', async () => {
  const signal = new AbortController().signal;
  const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
  for (const mode of ['no-block-end', 'empty-body', 'no-blocks']) {
    const raw = postLoopUsageLlm({ usage, mode });
    await assert.rejects(completeTextDetailed(raw.llm, { provider: 'fake', model: 'model-a' },
      { system: 's', prompt: 'p', signal, limit: 100 }), error => {
      assert.equal(error.code, 'AI_INCOMPLETE', mode);
      assert.deepEqual(error.usage, { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 }, mode);
      assert.equal(JSON.stringify(error).includes('SECRET'), false, mode);
      return true;
    });
    assert.equal(raw.calls(), 1, mode);
  }
  // The caller aborts right as the provider finishes. The post-loop abort must
  // still carry the usage already reported by the provider.
  const controller = new AbortController();
  const abortLlm = {
    async *stream() {
      yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } };
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      controller.abort();
    },
  };
  await assert.rejects(completeTextDetailed(abortLlm, { provider: 'fake', model: 'model-a' },
    { system: 's', prompt: 'p', signal: controller.signal, limit: 100 }), error => {
    assert.equal(error.code, 'AI_MODEL');
    assert.deepEqual(error.usage, { available: true, inputTokens: 4, outputTokens: 1, totalTokens: 5 });
    return true;
  });
});

test('Host charges the actual call and tokens when post-loop incomplete output follows provider usage', async t => {
  for (const mode of ['no-block-end', 'empty-body', 'no-blocks']) {
    const probe = feedbackProbe();
    const raw = postLoopUsageLlm({ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, mode });
    const { host } = hostFor(t, { llm: raw.llm, options: { budget: { maxCallsPerHour: 1, maxTokensPerHour: 100, maxTokensPerCall: 100 } } });
    const board = await createBoard(host, probe.definition, probe.data, `post-loop-${mode}`);
    const started = await host.run(operationStart(probe, board));
    const failed = await waitRun(host, started.runId);
    assert.equal(failed.status, 'failed', mode);
    assert.equal(failed.error.code, 'OUTPUT_INVALID', mode);
    assert.deepEqual(failed.usage, { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 }, mode);
    assert.ok(failed.events.some(item => item.status === 'usage' && item.usage.totalTokens === 15), mode);
    assert.deepEqual(failed.diff, [], mode);
    const list = await host.run({ action: 'operationList', id: board.id });
    assert.deepEqual(list.budget.used, { calls: 1, makerSteps: 0, taskSteps: 0, tokens: 15 }, mode);
    assert.deepEqual(list.budget.reserved, { tokens: 0 }, mode);
    // The failed call consumed both its call allowance and its tokens.
    await assert.rejects(host.run(operationStart(probe, board)), error => error.code === 'OVER_BUDGET', mode);
    assert.equal(raw.calls(), 1, `${mode}: the over-budget retry never reached the provider`);
    assert.equal((await host.run({ action: 'get', id: board.id })).revision, 1, mode);
  }
});

test('Host token budget settles reasoning as an output subset without double-counting', async t => {
  const probe = feedbackProbe();
  const { host, calls } = hostFor(t, { answer: probe.output, usage: { inputTokens: 10, outputTokens: 20, reasoningTokens: 8 },
    options: { budget: { maxCallsPerHour: 10, maxTokensPerHour: 100, maxTokensPerCall: 100 } } });
  const board = await createBoard(host, probe.definition, probe.data, 'reasoning-subset');
  const started = await host.run(operationStart(probe, board));
  const proposed = await waitRun(host, started.runId);
  assert.equal(proposed.status, 'proposed', JSON.stringify(proposed));
  assert.deepEqual(proposed.usage, { available: true, inputTokens: 10, outputTokens: 20, reasoningTokens: 8 });
  const list = await host.run({ action: 'operationList', id: board.id });
  assert.deepEqual(list.budget.used, { calls: 1, makerSteps: 0, taskSteps: 0, tokens: 30 });
  assert.equal(list.budget.reserved.tokens, 0);
  assert.equal(list.budget.remaining.tokens, 70);
  assert.equal(calls.length, 1);
});

test('available partial usage is never settled as zero tokens by the host budget', async t => {
  const probe = feedbackProbe();
  const { host, calls } = hostFor(t, { answer: probe.output, usage: { inputTokens: 1000 },
    options: { budget: { maxCallsPerHour: 10, maxTokensPerHour: 1500, maxTokensPerCall: 1000 } } });
  const board = await createBoard(host, probe.definition, probe.data, 'partial-usage');
  const first = await host.run(operationStart(probe, board));
  const proposed = await waitRun(host, first.runId);
  assert.equal(proposed.status, 'proposed');
  assert.deepEqual(proposed.usage, { available: true, inputTokens: 1000 });
  const list = await host.run({ action: 'operationList', id: board.id });
  assert.equal(list.budget.used.tokens, 1000);
  assert.equal(list.budget.remaining.tokens, 500);
  assert.equal(list.budget.reserved.tokens, 0);
  await assert.rejects(host.run(operationStart({ ...probe, inputRow: 'T2' }, board)), error => error.code === 'OVER_BUDGET');
  assert.equal(calls.length, 1);
});

test('operations record usage in the run snapshot, usage event, bounded list and budget snapshot', async t => {
  const probe = feedbackProbe();
  const { host, calls, fake } = hostFor(t, { answer: probe.output });
  const board = await createBoard(host, probe.definition, probe.data);
  fake.setUsage({ inputTokens: 15, outputTokens: 6, cacheReadTokens: 3, totalTokens: 24 });
  const first = await host.run(operationStart(probe, board));
  const proposed = await waitRun(host, first.runId);
  assert.equal(proposed.status, 'proposed');
  assert.deepEqual(proposed.usage, {
    available: true, inputTokens: 15, outputTokens: 6, cacheReadTokens: 3, totalTokens: 24,
  });
  assert.ok(proposed.events.some(item => item.status === 'usage' && item.usage.totalTokens === 24));
  let list = await host.run({ action: 'operationList', id: board.id });
  assert.equal(list.budget.used.calls, 1);
  assert.equal(list.budget.used.tokens, 24);
  assert.equal(list.budget.limits.maxCallsPerHour, MODEL_BUDGET_DEFAULTS.maxCallsPerHour);
  assert.equal(list.budget.remaining.calls, null, 'remaining.calls is null when maxCallsPerHour is unlimited');

  fake.setUsage(null);
  const second = await host.run(operationStart({ ...probe, inputRow: 'T2' }, board));
  const unavailable = await waitRun(host, second.runId);
  assert.equal(unavailable.status, 'proposed');
  assert.deepEqual(unavailable.usage, { available: false });
  assert.ok(unavailable.events.some(item => item.status === 'usage' && item.usage.available === false));
  assert.equal('inputTokens' in unavailable.usage, false);
  list = await host.run({ action: 'operationList', id: board.id });
  assert.equal(list.budget.used.calls, 2);
  assert.equal(list.budget.used.tokens, 24, 'unavailable provider usage adds no invented tokens');
  assert.equal(calls.length, 2);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 1);
  assert.equal(proposed.diff.length, 3);
});

test('host call budget rejects before model dispatch and converges under gated concurrency and batches', async t => {
  const probe = feedbackProbe();
  const one = hostFor(t, { answer: probe.output, options: { budget: { maxCallsPerHour: 1 } } });
  const board = await createBoard(one.host, probe.definition, probe.data);
  const first = await one.host.run(operationStart(probe, board));
  assert.equal((await waitRun(one.host, first.runId)).status, 'proposed');
  await assert.rejects(one.host.run(operationStart({ ...probe, inputRow: 'T2' }, board)), error => error.code === 'OVER_BUDGET');
  assert.equal(one.calls.length, 1);
  assert.equal((await one.host.run({ action: 'operationList', id: board.id })).runs.length, 1);

  const batchHost = hostFor(t, { answer: probe.output, options: {
    operations: { maxPendingPerBoard: 8 }, budget: { maxCallsPerHour: 1 },
  } });
  const batchBoard = await createBoard(batchHost.host, probe.definition, probe.data, 'budget-batch');
  await assert.rejects(batchHost.host.run({
    action: 'operationBatch', id: batchBoard.id, expectedRevision: 1, operation: 'triage',
    rowIds: ['T1', 'T2'], provider: 'fake', model: 'model-a', consent: true,
  }), error => error.code === 'OVER_BUDGET');
  assert.equal(batchHost.calls.length, 0);
  assert.equal((await batchHost.host.run({ action: 'operationList', id: batchBoard.id })).runs.length, 0);

  const gates = [];
  let holding = true;
  const fake = fakeLlm(probe.output);
  fake.llm.listModels = async provider => {
    if (holding) {
      const gate = Promise.withResolvers();
      gates.push(gate);
      await gate.promise;
    }
    return [{ id: 'model-a', name: 'A', provider }];
  };
  const gated = hostFor(t, { llm: fake.llm, options: { budget: { maxCallsPerHour: 3 } } });
  const gatedBoard = await createBoard(gated.host, probe.definition, probe.data, 'budget-gated');
  const pending = Array.from({ length: 8 }, () => gated.host.run(operationStart(probe, gatedBoard)));
  const deadline = Date.now() + 2000;
  while (gates.length < 8 && Date.now() < deadline) await delay(2);
  assert.equal(gates.length, 8);
  holding = false;
  for (const gate of gates) gate.resolve();
  const settled = await Promise.allSettled(pending);
  const accepted = settled.filter(item => item.status === 'fulfilled').map(item => item.value);
  const rejected = settled.filter(item => item.status === 'rejected').map(item => item.reason);
  assert.equal(accepted.length, 3);
  assert.deepEqual(rejected.map(error => error.code), Array(5).fill('OVER_BUDGET'));
  for (const run of accepted) assert.equal((await waitRun(gated.host, run.runId)).status, 'proposed');
  assert.equal(fake.calls.length, 3, 'rejected concurrent starts never reach the model');
});

test('token budget pre-deducts a per-call ceiling, settles actual usage, and refuses over-budget outputs', async t => {
  const probe = feedbackProbe();
  const tight = hostFor(t, { answer: probe.output, usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
    options: { budget: { maxCallsPerHour: 10, maxTokensPerHour: 100, maxTokensPerCall: 100 } } });
  const board = await createBoard(tight.host, probe.definition, probe.data, 'token-tight');
  const first = await tight.host.run(operationStart(probe, board));
  assert.equal((await waitRun(tight.host, first.runId)).status, 'proposed');
  const list = await tight.host.run({ action: 'operationList', id: board.id });
  assert.equal(list.budget.used.tokens, 20);
  assert.equal(list.budget.remaining.tokens, 80);
  await assert.rejects(tight.host.run(operationStart({ ...probe, inputRow: 'T2' }, board)), error => error.code === 'OVER_BUDGET');
  assert.equal(tight.calls.length, 1, 'second call was refused before provider dispatch');

  const over = hostFor(t, { answer: probe.output, usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
    options: { budget: { maxCallsPerHour: 10, maxTokensPerHour: 100, maxTokensPerCall: 100 } } });
  const overBoard = await createBoard(over.host, probe.definition, probe.data, 'token-over');
  const failed = await over.host.run(operationStart(probe, overBoard));
  const failedRun = await waitRun(over.host, failed.runId);
  assert.equal(failedRun.status, 'failed');
  assert.equal(failedRun.error.code, 'OVER_BUDGET');
  assert.deepEqual(failedRun.diff, []);
  assert.deepEqual(failedRun.usage, { available: true, inputTokens: 100, outputTokens: 100, totalTokens: 200 });
  assert.equal((await over.host.run({ action: 'get', id: overBoard.id })).revision, 1);
  await assert.rejects(over.host.run(operationStart(probe, overBoard)), error => error.code === 'OVER_BUDGET');
  assert.equal(over.calls.length, 1);
});

test('queued cancellation refunds reservations and model concurrency rejects with CAPACITY before stream start', async t => {
  const probe = feedbackProbe();
  const hanging = fakeLlm('hang');
  const queued = hostFor(t, { llm: hanging.llm, options: {
    operations: { maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 4, maxRunsPerHour: 10 },
    budget: { maxCallsPerHour: 3, maxActiveCalls: 4 },
  } });
  const board = await createBoard(queued.host, probe.definition, probe.data, 'cancel-refund');
  const r1 = await queued.host.run(operationStart(probe, board));
  const r2 = await queued.host.run(operationStart(probe, board));
  const r3 = await queued.host.run(operationStart(probe, board));
  await delay(10);
  assert.equal((await queued.host.run({ action: 'operationPoll', runId: r1.runId })).status, 'running');
  assert.equal((await queued.host.run({ action: 'operationPoll', runId: r2.runId })).status, 'running');
  assert.equal((await queued.host.run({ action: 'operationPoll', runId: r3.runId })).status, 'queued');
  await queued.host.run({ action: 'operationStop', runId: r3.runId });
  await queued.host.run({ action: 'operationStop', runId: r1.runId });
  await queued.host.run({ action: 'operationStop', runId: r2.runId });
  await delay(20);
  assert.equal(hanging.calls.length, 2, 'queued cancelled run never reached the provider');
  const r4 = await queued.host.run(operationStart(probe, board));
  assert.equal(r4.status, 'running');
  await delay(10);
  assert.equal(hanging.calls.length, 3, 'released queued call budget is reusable');
  await queued.host.run({ action: 'operationStop', runId: r4.runId });

  const activeHang = fakeLlm('hang');
  const limited = hostFor(t, { llm: activeHang.llm, options: {
    operations: { maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 4, maxRunsPerHour: 10 },
    budget: { maxCallsPerHour: 2, maxActiveCalls: 1 },
  } });
  const activeBoard = await createBoard(limited.host, probe.definition, probe.data, 'capacity-active');
  const a = await limited.host.run(operationStart(probe, activeBoard));
  await delay(10);
  assert.equal(activeHang.calls.length, 1);
  const b = await limited.host.run(operationStart(probe, activeBoard));
  const bDone = await waitRun(limited.host, b.runId);
  assert.equal(bDone.status, 'failed');
  assert.equal(bDone.error.code, 'CAPACITY');
  assert.equal(activeHang.calls.length, 1, 'CAPACITY rejection did not start another provider call');
  await limited.host.run({ action: 'operationStop', runId: a.runId });
  await delay(20);
  const c = await limited.host.run(operationStart(probe, activeBoard));
  assert.equal(c.status, 'running');
  await delay(10);
  assert.equal(activeHang.calls.length, 2, 'active slot and refunded call allowance are reusable');
  await limited.host.run({ action: 'operationStop', runId: c.runId });
});

// Minimal fault-injection host for the real isolated Agent loop. It emits the
// same session events as DSH, with controllable usage/retry/step behavior.
function agentHost({ usage, drive } = {}) {
  const route = { provider: 'offline', model: 'scripted' };
  const state = { calls: 0, hooks: {}, offered: [] };
  const text = value => ({ type: 'text', text: value });
  const scope = { tools: {
    restrict() {}, guard() {}, register(def) { state.offered.push(def); },
    setRoot(root) { root.include({ get: name => state.offered.find(item => item.name === name), getAll: () => state.offered }); },
    get(name) { return state.offered.find(item => item.name === name); }, getAll() { return state.offered; },
  }, on(name, fn) { state.hooks[name] = fn; }, systemPrompt: {
    section(entry) { state.section = entry; }, context() {}, suppressRuntimeContext() {},
    async assemble() { return { tools: state.offered, contexts: [], systemUpdates: () => [{ message: { content: [text(state.section.text)] } }] }; },
    refreshContext(value) { return value; },
  } };
  const ctx = { get(key) {
    if (key !== 'agents' && key !== 'sessionData') return undefined;
    return {
      getState() {}, getStates() {},
      async createFromData(data, request) {
        const session = { id: data.header.id, deriveMessages: () => [] };
        const emit = (type, payload) => state.hooks['session/event'](session, { type, data: payload });
        const agent = { session, model: { current: () => route }, inbox: { hasPending: false },
          followup(input) { state.input = input; }, cancel() {}, async whenIdle() {
            const pos = { turn: 1, step: 1 };
            emit('turn/start', { turn: 1 });
            const decision = await state.hooks['agent/pre-step']({ agent, messages: [state.input], ...pos, signal: request.signal,
              modelSelection: route, maxSteps: 24, remainingSteps: 23 }, async () => ({ kind: 'enter', messages: [state.input] }));
            if (decision.kind !== 'enter') return;
            emit('step/start', pos);
            emit('system/message', { ...pos, message: { content: [text(state.section.text)] } });
            emit('user/message', state.input);
            emit('request/header', { header: { config: route, tools: state.offered } });
            if (drive) return drive({ agent, emit, state, route, pos, text });
            state.calls++;
            emit('assistant/message', { ...pos, message: { role: 'assistant', source: { kind: 'model', ...route }, content: [text('ok')] },
              ...(usage ? { usage } : {}), stream: [] });
            emit('step/end', pos);
            emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
          } };
        state.agent = agent;
        state.scope = scope;
        const setup = request.setup(scope, agent);
        setup.commit();
        return { agent, async dispose() { await data.close(); } };
      },
    };
  } };
  return { ctx, state, route };
}

test('real isolated agent reserves each maker step, records usage, and refuses the next step before dispatch', async () => {
  const budget = createModelBudget({ maxCallsPerHour: 5, maxMakerStepsPerHour: 1 });
  const events = [];
  const first = agentHost({ usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } });
  assert.equal(await runAgent(first.ctx, { ...first.route, prompt: 'create', tools: [], budget, onUsage: event => events.push(event) }), 'ok');
  assert.equal(first.state.calls, 1);
  assert.deepEqual(events, [{ step: 1, usage: { available: true, inputTokens: 11, outputTokens: 7, totalTokens: 18 } }]);
  assert.equal(budget.snapshot().used.calls, 1);
  assert.equal(budget.snapshot().used.makerSteps, 1);
  assert.equal(budget.snapshot().used.tokens, 18);
  const second = agentHost();
  await assert.rejects(runAgent(second.ctx, { ...second.route, prompt: 'create', tools: [], budget }),
    error => error.code === 'AGENT_OVER_BUDGET' && error.stage === 'WH-A-BUDGET');
  assert.equal(second.state.calls, 0, 'denied maker step never dispatches a provider call');
});

test('maker capacity rejection releases its pre-reserved slot, tokens and call count', async () => {
  const budget = createModelBudget({ maxActiveCalls: 1, maxCallsPerHour: 5, maxMakerStepsPerHour: 5, maxTokensPerHour: 100000, maxTokensPerCall: 1000 });
  const held = budget.reserve('operation');
  held.start();
  const before = budget.snapshot();
  assert.deepEqual([before.used.calls, before.used.makerSteps, before.reserved.tokens, before.activeCalls], [1, 0, 1000, 1]);
  const host = agentHost();
  await assert.rejects(runAgent(host.ctx, { ...host.route, prompt: 'create', tools: [], budget }),
    error => error.code === 'AGENT_CAPACITY' && error.stage === 'WH-A-CAPACITY');
  assert.equal(host.state.calls, 0, 'the capacity-rejected maker step never reached the provider');
  const mid = budget.snapshot();
  assert.deepEqual([mid.used.calls, mid.used.makerSteps, mid.reserved.tokens, mid.activeCalls], [1, 0, 1000, 1],
    'the rejected attempt must not change budget state');
  held.release();
  const after = budget.snapshot();
  assert.deepEqual(after.used, { calls: 0, makerSteps: 0, taskSteps: 0, tokens: 0 });
  assert.deepEqual(after.reserved, { tokens: 0 });
  assert.equal(after.activeCalls, 0);
  assert.equal(after.remaining.calls, 5);
  // The released slot is usable again.
  const retry = agentHost({ usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 } });
  assert.equal(await runAgent(retry.ctx, { ...retry.route, prompt: 'create', tools: [], budget }), 'ok');
  assert.deepEqual([budget.snapshot().used.calls, budget.snapshot().used.makerSteps, budget.snapshot().used.tokens], [1, 1, 4]);
});

test('provider retry inside a maker step reserves another call and records attempt usage', async () => {
  const budget = createModelBudget({ maxCallsPerHour: 2, maxMakerStepsPerHour: 2 });
  const events = [];
  const host = agentHost({ drive: async ({ agent, emit, state, route, pos, text }) => {
    state.calls++;
    emit('assistant/attempt', { ...pos, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage: { inputTokens: 4, outputTokens: 1 } } }] });
    const action = await state.hooks['agent/request-finish']({ agent, turn: 1, step: 1, config: route, reason: { kind: 'error', failure: { message: 'x', code: 'RATE_LIMIT' } }, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }));
    assert.equal(action.kind, 'retry');
    state.calls++;
    emit('assistant/message', { ...pos, message: { role: 'assistant', source: { kind: 'model', ...route }, content: [text('ok')] },
      usage: { inputTokens: 5, outputTokens: 2 }, stream: [] });
    emit('step/end', pos);
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  } });
  assert.equal(await runAgent(host.ctx, { ...host.route, prompt: 'create', tools: [], budget, onUsage: event => events.push(event) }), 'ok');
  assert.equal(host.state.calls, 2);
  assert.equal(budget.snapshot().used.calls, 2);
  assert.equal(budget.snapshot().used.tokens, 12);
  assert.deepEqual(events.map(item => ({ ...item, usage: { ...item.usage } })), [
    { step: 1, attempt: true, usage: { available: true, inputTokens: 4, outputTokens: 1 } },
    { step: 1, usage: { available: true, inputTokens: 5, outputTokens: 2 } },
  ]);
});

test('maker step budget exhaustion on retry stops with fixed code and never dispatches the retry attempt', async () => {
  const budget = createModelBudget({ maxCallsPerHour: 1, maxMakerStepsPerHour: 1 });
  const host = agentHost({ drive: async ({ agent, emit, state, route, pos }) => {
    state.calls++;
    emit('assistant/attempt', { ...pos, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 0 } } }] });
    const action = await state.hooks['agent/request-finish']({ agent, turn: 1, step: 1, config: route, reason: { kind: 'error', failure: { message: 'x', code: 'RATE_LIMIT' } }, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }));
    assert.equal(action, undefined, 'budget denial must prevent the retry action');
    state.retryDispatched = true;
  } });
  await assert.rejects(runAgent(host.ctx, { ...host.route, prompt: 'create', tools: [], budget }),
    error => error.code === 'AGENT_OVER_BUDGET' && error.stage === 'WH-A-BUDGET');
  assert.equal(host.state.calls, 1);
  assert.equal(host.state.retryDispatched, true);
  assert.equal(budget.snapshot().used.calls, 1);
});

test('agent/request-finish reserves budget only on failed attempts and ignores healthy finish reasons', async () => {
  const reservations = [];
  const budget = {
    reserve(kind) {
      reservations.push(kind);
      return { start() {}, settle() { return { overBudget: false }; }, release() {} };
    },
  };
  const host = agentHost({ drive: async ({ agent, emit, state, route, pos, text }) => {
    const hook = state.hooks['agent/request-finish'];
    assert.equal(typeof hook, 'function');
    assert.equal(state.hooks['agent/request-error'], undefined);
    const baseReservations = reservations.length; // pre-step already reserved attempt 1
    const signal = new AbortController().signal;
    let nextCalls = 0;
    for (const kind of ['stop', 'tool-calls', 'max-tokens']) {
      const out = await hook({ agent, turn: 1, step: 1, config: route, reason: { kind }, signal },
        async () => { nextCalls++; return undefined; });
      assert.equal(out, undefined);
    }
    assert.equal(nextCalls, 3);
    assert.equal(reservations.length, baseReservations, 'healthy finishes reserve no extra model call budget');

    const noRetry = await hook({ agent, turn: 1, step: 1, config: route,
      reason: { kind: 'error', failure: { message: 'x', code: 'E' } }, signal }, async () => undefined);
    assert.equal(noRetry, undefined);
    assert.equal(reservations.length, baseReservations, 'no extra reservation without a retry action');

    // A failed attempt settles its reservation as assistant/attempt before the
    // waterfall decides on retry in real AgentLoop.
    emit('assistant/attempt', { ...pos, stream: [{ type: 'chunk', time: 1,
      chunk: { type: 'usage', usage: { inputTokens: 4, outputTokens: 1 } } }] });

    state.calls++;
    const yesRetry = await hook({ agent, turn: 1, step: 1, config: route,
      reason: { kind: 'error', failure: { message: 'x', code: 'RATE_LIMIT' } }, signal }, async () => ({ kind: 'retry' }));
    assert.equal(yesRetry.kind, 'retry');
    assert.deepEqual(reservations.slice(baseReservations), ['maker']);

    emit('assistant/message', { ...pos, message: { role: 'assistant', source: { kind: 'model', ...route }, content: [text('ok')] },
      stream: [] });
    emit('step/end', pos);
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  } });
  assert.equal(await runAgent(host.ctx, { ...host.route, prompt: 'create', tools: [], budget }), 'ok');
});

test('maker step budget counts each model step, not tool calls or downstream tasks, and blocks the next correction step', async () => {
  const budget = createModelBudget({ maxCallsPerHour: 5, maxMakerStepsPerHour: 1 });
  const events = [];
  const host = agentHost({ drive: async ({ agent, emit, state, route, pos, text }) => {
    state.calls++;
    emit('assistant/message', { ...pos, message: { role: 'assistant', source: { kind: 'model', ...route }, content: [text('ok')] },
      usage: { inputTokens: 6, outputTokens: 2, totalTokens: 8 }, stream: [] });
    emit('step/end', pos);
    const decision = await state.hooks['agent/pre-step']({ agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal,
      modelSelection: route, maxSteps: 24, remainingSteps: 22 }, async () => ({ kind: 'enter', messages: [] }));
    assert.equal(decision.kind, 'reject');
  } });
  await assert.rejects(runAgent(host.ctx, { ...host.route, prompt: 'create', tools: [], budget, onUsage: event => events.push(event) }),
    error => error.code === 'AGENT_OVER_BUDGET' && error.stage === 'WH-A-BUDGET');
  assert.equal(host.state.calls, 1, 'the denied second model step never reached the provider');
  assert.equal(budget.snapshot().used.calls, 1);
  assert.equal(budget.snapshot().used.makerSteps, 1);
  assert.equal(events.length, 1);
});

test('maker reports step usage to host jobs, aggregates unavailable attempts, and hides raw budget errors', async t => {
  const controller = createController({
    store: createStore(memory()), prepareRevision, evaluate, operationEnabled,
    authorizeModel: async () => {},
    make: async options => {
      assert.ok(options.budget && typeof options.budget.snapshot === 'function');
      assert.equal(typeof options.onUsage, 'function');
      options.onUsage({ step: 1, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
      options.onUsage({ step: 2, attempt: true, usage: null });
      return { kind: 'question', question: '继续吗？' };
    },
  }, { budget: { maxCallsPerHour: 5, maxMakerStepsPerHour: 3 } });
  t.after(() => controller.dispose());
  const started = await controller.run({ action: 'start', provider: 'offline', model: 'scripted', consent: true, prompt: '制作' });
  let job = started;
  for (let i = 0; i < 100 && job.status === 'running'; i++) {
    await new Promise(resolve => setImmediate(resolve));
    job = await controller.run({ action: 'poll', jobId: started.jobId });
  }
  assert.equal(job.status, 'question');
  assert.equal(job.usage.available, true);
  assert.equal(job.usage.calls.length, 2);
  assert.equal(job.usage.unavailableCalls, 1);
  assert.deepEqual(job.usage.totals, { inputTokens: 10, outputTokens: 2, totalTokens: 12 });
  assert.deepEqual(job.budget.limits.maxMakerStepsPerHour, 3);

  const failing = createController({
    store: createStore(memory()), prepareRevision, evaluate, operationEnabled,
    authorizeModel: async () => {},
    make: async () => { throw Object.assign(Error('SECRET-PROVIDER-DETAIL'), { code: 'AGENT_OVER_BUDGET' }); },
  });
  t.after(() => failing.dispose());
  const startedFail = await failing.run({ action: 'start', provider: 'offline', model: 'scripted', consent: true, prompt: '制作' });
  let failed = startedFail;
  for (let i = 0; i < 100 && failed.status === 'running'; i++) {
    await new Promise(resolve => setImmediate(resolve));
    failed = await failing.run({ action: 'poll', jobId: startedFail.jobId });
  }
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'OVER_BUDGET');
  assert.match(failed.error, /\[WH-A-BUDGET\]/);
  assert.equal(JSON.stringify(failed).includes('SECRET-PROVIDER-DETAIL'), false);
});

test('maker progress carries a fixed sanitized code for incomplete tool calls and forwards budget/usage', async () => {
  const budget = createModelBudget({ maxCallsPerHour: 3 });
  const messages = [], usageEvents = [];
  const result = await runMaker({}, {
    provider: 'offline', model: 'scripted', prompt: '制作', budget,
    onProgress: event => messages.push(event),
    onUsage: event => usageEvents.push(event),
    runAgent: async (_ctx, options) => {
      assert.equal(options.budget, budget);
      assert.equal(typeof options.onUsage, 'function');
      options.onProgress({ type: 'result', name: 'workbench_inspect', ok: false, code: 'INVALID' });
      options.onProgress({ type: 'result', name: 'workbench_define', ok: false });
      options.onUsage({ step: 1, usage: { inputTokens: 3, outputTokens: 1 } });
      const ask = options.tools.find(tool => tool.name === 'workbench_ask');
      await ask.execute({ question: '需要补充规则' });
      return 'done';
    },
  });
  assert.equal(result.kind, 'question');
  assert.ok(messages.some(item => /查看设计能力未完成 \[INVALID\]/.test(item.message)));
  assert.ok(messages.some(item => /设计工作台未完成 \[TOOL_FAILED\]/.test(item.message)));
  assert.equal(usageEvents.length, 1);
});
