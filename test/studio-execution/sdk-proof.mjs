// $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE test/studio-execution/sdk-proof.mjs
// Offline rc.5 task-adapter probe: scripted local LlmAdapter, temp kernel, no profile/model/network.
import assert from 'node:assert/strict';
import { runTaskAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { withKernel, route } from '../studio-hostproof/kernel.mjs';

const text = value => ({ type: 'text', text: value });
const call = (id, name = 'task_lookup', args = {}) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const lookup = execute => ({ name: 'task_lookup', description: 'Read controlled task data', parameters: {
  type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false }, execute });

async function twoSteps() {
  await withKernel((_, n) => n === 1 ? [call('c1')] : [text('TASK_OK')], async ({ ctx, requests, events }) => {
    const budget = createModelBudget({ maxCallsPerHour: 10, maxMakerStepsPerHour: 10, maxTaskStepsPerHour: 10 });
    const progress = [], usage = [];
    const result = await runTaskAgent(ctx, {
      ...route, prompt: 'TASK_INPUT_ONLY', role: 'TASK_ROLE_SENTINEL', title: '合成任务',
      timeoutMs: 4000, maxSteps: 16, maxCalls: 32, budget,
      tools: [lookup(async () => ({ ok: true, value: 'tool-result' }))],
      hasOutput: () => false, onProgress: e => progress.push(e), onUsage: e => usage.push(e),
    });
    assert.equal(result, 'TASK_OK');
    assert.equal(requests.length, 2);
    for (const request of requests) {
      const messages = JSON.stringify(request.messages);
      assert.match(messages, /TASK_ROLE_SENTINEL/);
      assert.doesNotMatch(messages, /鲸鱼工作台制作助手/);
    }
    assert.ok(events.some(({ event }) => event.type === 'user/message' && event.data?.source?.kind === 'whale-task'));
    assert.deepEqual(progress.map(e => e.type), ['started', 'step', 'tool', 'result', 'step', 'completed']);
    assert.deepEqual(progress.filter(e => e.type === 'step').map(e => [e.step, e.maxSteps]),
      [[1, 16], [2, 16]]);
    assert.equal(progress.find(e => e.type === 'tool').step, 1);
    assert.equal(usage.length, 2);
    assert.ok(usage.every(e => e.step === 1 || e.step === 2));
    const snap = budget.snapshot();
    assert.deepEqual([snap.used.calls, snap.used.makerSteps, snap.used.taskSteps], [2, 0, 2]);
    assert.equal(ctx.agents.list().length, 0);
  });
  console.log('PASS rc.5 task adapter: role/source/route isolation + real two-step progress/usage/task budget');
}

async function emptyFinal() {
  await withKernel((_, n) => n === 1 ? [call('c1')] : [text('')], async ({ ctx, requests }) => {
    const value = await runTaskAgent(ctx, {
      ...route, prompt: 'TASK_EMPTY_FINAL', role: 'TASK_ROLE_EMPTY', timeoutMs: 4000,
      tools: [lookup(async () => ({ ok: true }))], hasOutput: () => true,
    });
    assert.equal(value, '');
    assert.equal(requests.length, 2);
    const second = await runTaskAgent(ctx, {
      ...route, prompt: 'TASK_EMPTY_NO_OUTPUT', role: 'TASK_ROLE_EMPTY', timeoutMs: 4000,
      tools: [lookup(async () => ({ ok: true }))], hasOutput: () => false,
    }).then(() => ({ ok: true }), error => error);
    assert.equal(second.code, 'AGENT_FAILED');
  });
  console.log('PASS rc.5 task adapter: empty final text allowed only when a draft/proposal output exists');
}

async function callLimit() {
  await withKernel(() => [call('a'), call('b')], async ({ ctx, requests, events }) => {
    let invoked = 0;
    await assert.rejects(runTaskAgent(ctx, {
      ...route, prompt: 'TASK_CALL_LIMIT', role: 'TASK_ROLE_LIMIT', timeoutMs: 4000, maxCalls: 1,
      tools: [lookup(async () => { invoked++; return { ok: true }; })],
      hasOutput: () => true,
    }), { code: 'AGENT_LIMIT', stage: 'WH-A-LIMIT' });
    assert.equal(requests.length, 1);
    assert.equal(invoked, 0, 'the over-limit batch must not execute any tool');
    assert.equal(events.some(({ event }) => event.type === 'tool/result' && !event.data.message.isError), false);
    assert.equal([...ctx.agents.list()].length, 0);
  });
  console.log('PASS rc.5 task adapter: maxCalls stops over-limit batch before tool admission and disposes session');
}

const watchdog = setTimeout(() => { console.error('Task adapter probe timed out'); process.exit(1); }, 30000);
try {
  await twoSteps();
  await emptyFinal();
  await callLimit();
} finally { clearTimeout(watchdog); }
