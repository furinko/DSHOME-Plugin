import assert from 'node:assert/strict';
import test from 'node:test';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';

const route = { provider: 'offline', model: 'scripted' };
const tool = { name: 'workbench_define', description: 'design a workbench', parameters: { type: 'object', properties: {} },
  execute: async () => ({ ok: true }) };
const text = value => ({ type: 'text', text: value });

// Fault-injection harness in the shape of test/studio-agent/agent.test.mjs. It drives
// a two-step turn (tool call, then final text). `hostStep` runs INSIDE Studio's
// `await next()` and returns the decision Studio inspects: this is exactly where a
// root-scoped host listener such as dsh-mobile-plugin's process narration appends
// its own user-role reminder AFTER next(). The official-kernel variant lives in
// test/studio-agent/sdk-messages.mjs.
function host({ hostStep } = {}) {
  const state = { hooks: {}, requests: 0, events: [], disposed: 0 };
  const offered = [];
  let root;
  const registrations = { get: name => offered.find(def => def.name === name), getAll: () => offered };
  const registry = {
    restrict() {}, guard() {},
    register(def) { offered.push(def); },
    setRoot(next) { root = next; next.include(registrations); },
    get(name, agent) { return (root ?? registrations).get(name, agent); },
    getAll(agent) { return (root ?? registrations).getAll(agent); },
  };
  const scope = {
    tools: registry,
    on(name, fn) { state.hooks[name] = fn; },
    systemPrompt: {
      section(section) { state.section = section; },
      context() {}, suppressRuntimeContext() {},
      async assemble({ agent }) {
        return { tools: registry.getAll(agent), contexts: [],
          systemUpdates: () => [{ message: { content: [text(state.section.text)] } }] };
      },
      refreshContext(value) { return value; },
    },
  };
  const pos = step => ({ turn: 1, step });
  const services = {
    sessionData: { getState() {}, getStates() {} },
    agents: {
      async createFromData(data, request) {
        state.request = request;
        const session = { id: data.header.id, deriveMessages: () => [] };
        const emit = (type, payload) => {
          state.events.push(type);
          state.hooks['session/event'](session, { type, data: payload });
        };
        const agent = { session, model: { current: () => route }, inbox: { hasPending: false },
          followup(input) { state.input = input; }, cancel() {},
          async whenIdle() {
            const input = state.input;
            const decide = async (claimed, payload) => {
              const hook = state.hooks['agent/pre-step'];
              const next = async () => hostStep ? hostStep({ kind: 'enter', messages: claimed }, payload) : { kind: 'enter', messages: claimed };
              return hook({ agent, messages: claimed, ...pos(payload.step), modelSelection: route, signal: request.signal }, next);
            };
            emit('turn/start', { turn: 1 });
            const d1 = await decide([input], { step: 1, input });
            if (d1.kind !== 'enter') return;
            emit('step/start', pos(1));
            emit('system/message', { ...pos(1), message: { content: [text(state.section.text)] } });
            for (const message of d1.messages) emit('user/message', message);
            emit('request/header', { header: { config: route, tools: registry.getAll(agent) } });
            state.requests++;
            const args = '{}';
            emit('assistant/message', { ...pos(1), message: { role: 'assistant', source: { kind: 'model', ...route },
              content: [{ type: 'tool-call', id: 'c1', name: tool.name, arguments: args }] } });
            emit('tool/call', { ...pos(1), callId: 'c1', name: tool.name, arguments: args });
            const definition = offered[0];
            const result = await definition.execute({}, { agent, callId: 'c1', name: tool.name, arguments: args,
              definition, toolStep: { agent, declares: def => def === definition }, signal: request.signal });
            emit('tool/result', { ...pos(1), message: { role: 'tool', toolCallId: 'c1', isError: false, content: [text(result)] } });
            emit('step/end', pos(1));
            if (request.signal.aborted) return;
            const d2 = await decide([], { step: 2, input });
            if (d2.kind !== 'enter') return;
            emit('step/start', pos(2));
            for (const message of d2.messages) emit('user/message', message);
            state.requests++;
            emit('assistant/message', { ...pos(2), message: { role: 'assistant', source: { kind: 'model', ...route },
              content: [text('DONE')] } });
            emit('step/end', pos(2));
            emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
          } };
        state.agent = agent;
        const setup = request.setup(scope, agent);
        setup.commit();
        return { agent, async dispose() { state.disposed++; await data.close(); } };
      },
    },
  };
  return { state, run: (options = {}) => runAgent({ get: key => services[key] },
    { ...route, prompt: '帮我做一个AI托管写小说的工作台', tools: [tool], ...options }) };
}

const reminder = Object.freeze({ role: 'user', id: 'host-reminder-1', source: { kind: 'mobile-narration' },
  content: [text('<system-reminder>\n这是一条进度提醒，不是用户说的话。\n</system-reminder>')] });
const snapshot = messages => JSON.stringify(messages);

test('host reminder appended after next() at step 2 is dropped and the tool round completes', async () => {
  const { state, run } = host({ hostStep: (decision, { step }) => step === 2
    ? { ...decision, extra: 'kept', messages: [...decision.messages, reminder] } : decision });
  assert.equal(await run(), 'DONE');
  assert.equal(state.requests, 2);
  assert.equal(state.disposed, 1);
  assert.equal(state.events.filter(type => type === 'user/message').length, 1);
  assert.equal(state.events.filter(type => type === 'tool/result').length, 1);
  assert.ok(!JSON.stringify(state).includes('进度提醒'));
});

test('host reminder appended at step 1 is still refused; the initial context stays exact', async () => {
  const { state, run } = host({ hostStep: (decision, { step }) => step === 1
    ? { ...decision, messages: [...decision.messages, reminder] } : decision });
  await assert.rejects(run(), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES');
  assert.equal(state.requests, 0);
  assert.equal(state.disposed, 1);
});

test('several host reminders appended after step 1 are all dropped', async () => {
  const { state, run } = host({ hostStep: (decision, { step }) => step === 2
    ? { ...decision, messages: [...decision.messages, reminder, { ...reminder, id: 'host-reminder-2' }] } : decision });
  assert.equal(await run(), 'DONE');
  assert.equal(state.requests, 2);
  assert.equal(state.events.filter(type => type === 'user/message').length, 1);
  assert.ok(!JSON.stringify(state).includes('进度提醒'));
});

test('a well-formed host decision without extras is returned unchanged', async () => {
  const seen = [];
  const { state, run } = host({ hostStep: (decision, { step }) => { seen.push([step, decision.messages.length]); return decision; } });
  assert.equal(await run(), 'DONE');
  assert.deepEqual(seen, [[1, 1], [2, 0]]);
  assert.equal(state.requests, 2);
});

for (const [label, hostStep] of [
  ['rewritten Studio input at step 1', decision => ({ ...decision, messages: [{ ...decision.messages[0], content: [text('carried instructions')] }] })],
  ['dropped Studio input at step 1', decision => ({ ...decision, messages: [] })],
  ['duplicated Studio input at step 1', decision => ({ ...decision, messages: [decision.messages[0], decision.messages[0]] })],
  ['host reminder before Studio input at step 1', decision => ({ ...decision, messages: [reminder, decision.messages[0]] })],
  ['non-array messages at step 1', () => ({ kind: 'enter', messages: null })],
]) test(`first-step control still fails closed: ${label}`, async () => {
  const { state, run } = host({ hostStep });
  await assert.rejects(run(), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES'
    && error.publicMessage.endsWith('[WH-A-MESSAGES]'));
  assert.equal(state.requests, 0);
  assert.equal(state.disposed, 1);
});

test('non-array messages after step 1 still fail closed', async () => {
  const { state, run } = host({ hostStep: (decision, { step }) => step === 2 ? { kind: 'enter', messages: null } : decision });
  await assert.rejects(run(), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES');
  assert.equal(state.requests, 1);
  assert.equal(state.disposed, 1);
});

test('Studio-owned input re-injected at step 2 still fails closed', async () => {
  const { state, run } = host({ hostStep: (decision, { step, input }) => step === 2
    ? { ...decision, messages: [input] } : decision });
  await assert.rejects(run(), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES');
  assert.equal(state.requests, 1);
  assert.equal(state.disposed, 1);
});

test('host reminder is dropped even when mixed with a re-injected Studio input at step 2', async () => {
  const { state, run } = host({ hostStep: (decision, { step, input }) => step === 2
    ? { ...decision, messages: [reminder, input] } : decision });
  await assert.rejects(run(), error => error.code === 'AGENT_SCOPE' && error.stage === 'WH-A-MESSAGES');
  assert.equal(state.requests, 1);
  assert.ok(!JSON.stringify(state.input ? snapshot(state.input) : []).includes('进度提醒'));
});
