// Run explicitly under the installed Electron in Node mode:
//   $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE test/studio-agent/sdk-messages.mjs
// Official rc.5 AgentLoop/SystemPrompt/Tools + offline scripted adapter. No profile,
// model credentials, network or private project is used. A root-scoped host listener
// emulates the dsh-mobile-plugin 0.5.215 process-narration hook: after next() it appends
// its own non-user-source user message to the proposed step. Not a real-model E2E run.
import assert from 'node:assert/strict';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { withKernel, route } from '../studio-hostproof/kernel.mjs';

const text = value => ({ type: 'text', text: value });
const call = { type: 'tool-call', id: 'define-1', name: 'workbench_define', arguments: '{}' };
const tool = { name: 'workbench_define', description: 'design a workbench (stand-in for the maker tool)',
  parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) };
const options = { ...route, prompt: '帮我做一个AI托管写小说的工作台', timeoutMs: 6000, tools: [tool] };
const reminder = Object.freeze({ role: 'user', id: 'host-reminder-1', source: { kind: 'mobile-narration' },
  content: [text('<system-reminder>\n这是一条进度提醒，**不是用户说的话**。\n请在这一轮继续之前说清进度。\n</system-reminder>')] });
const narrationText = '进度提醒';

// 1. The real production failure: a host reminder appended after next() at step 2
// used to reject the whole maker with AGENT_SCOPE / WH-A-MESSAGES after step 1.
await withKernel((_request, n) => (n === 1 ? call : text('DONE')), async ({ ctx, requests, events }) => {
  let injected = 0;
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (payload.step === 2) { injected++; return { ...decision, messages: [...decision.messages, reminder] }; }
    return decision;
  });
  const result = await runAgent(ctx, options);
  assert.equal(result, 'DONE');
  assert.equal(injected, 1);
  assert.equal(requests.length, 2);
  assert.ok(!JSON.stringify(requests).includes(narrationText), 'host reminder never reaches the model');
  assert.equal(events.filter(({ event }) => event.type === 'user/message').length, 1);
  assert.equal(events.filter(({ event }) => event.type === 'system/message').length, 1);
  assert.equal(events.filter(({ event }) => event.type === 'tool/result').length, 1);
  assert.equal(events.filter(({ event }) => event.type === 'assistant/message').length, 2);
  assert.deepEqual(events.filter(({ event }) => event.type === 'turn/end').map(({ event }) => event.data.reason.kind), ['completed']);
  assert.ok(!events.some(({ event }) => JSON.stringify(event.data).includes('mobile-narration')));
});
console.log('PASS: rc.5 host reminder after next() at step 2 is dropped; tool round + final reply complete');

// A correction is a single authorized message. Host additions are stripped,
// while a missing, modified, or repeated correction fails before dispatch.
for (const change of ['append', 'remove', 'replace', 'duplicate']) {
  await withKernel(() => text('incomplete'), async ({ctx, requests}) => {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      if (payload.step !== 2) return decision;
      const [repair] = decision.messages;
      const messages = {
        append: [repair, reminder],
        remove: [],
        replace: [{...repair, content:[text('other instructions')]}],
        duplicate: [repair, repair],
      };
      return {...decision, messages:messages[change]};
    });
    const response = runAgent(ctx, {...options, getFeedback:() => 'repair this draft'});
    if (change === 'append') {
      assert.equal(await response, 'incomplete');
      assert.equal(requests.length, 2);
      assert.equal(requests[1].messages.at(-1).content[0].text, 'repair this draft');
      assert.ok(!JSON.stringify(requests).includes(narrationText));
    } else {
      await assert.rejects(response, {code:'AGENT_SCOPE', stage:'WH-A-MESSAGES'});
      assert.equal(requests.length, 1);
    }
  });
}
console.log('PASS: rc.5 only the exact maker correction survives host middleware');

// Negative controls on the same official kernel: a rewritten, dropped or
// duplicated Studio input, or a Studio input re-injected at step 2, still fails.
for (const [label, shape, expected] of [
  ['rewritten input', ({ messages }) => ({ kind: 'enter', messages: [{ ...messages[0], content: [text('other instructions')] }] }), 0],
  ['dropped input', () => ({ kind: 'enter', messages: [] }), 0],
  ['duplicated input', ({ messages }) => ({ kind: 'enter', messages: [messages[0], messages[0]] }), 0],
  ['re-injected input at step 2', (_decision, payload, input) => ({ kind: 'enter', messages: [input] }), 1],
]) {
  await withKernel((_request, n) => (n === 1 ? call : text('unreachable')), async ({ ctx, requests }) => {
    let input;
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      if (payload.step === 1) input = payload.messages[0];
      return shape(decision, payload, input);
    });
    await assert.rejects(runAgent(ctx, options), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES');
    assert.equal(requests.length, expected, label);
  });
  console.log(`PASS: rc.5 negative control — ${label} still rejected with AGENT_SCOPE/WH-A-MESSAGES`);
}
