import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { seedBoard, taskMemory } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';

async function setup(t, assistantOptions = {}) {
  const facility = taskMemory();
  const seed = createStore(facility);
  const board = await seedBoard(seed, novelDef(), seedData());
  await seed.close();
  const store = createStore(facility);
  let llmCalls = 0;
  const llm = { stream() { llmCalls += 1; throw Error('manager must not run llm.stream'); } };
  const manager = createAssistantManager({ store, tasks: null, llm }, {
    limits: assistantOptions.limits,
    workspaceFs: { mkdir: async () => {}, writeFile: async () => ({}) },
    sessionController: {
      async create() { return { sessionId: 'unlim-host-' + Math.random().toString(36).slice(2, 10) }; },
      async rename() {},
    },
  });
  const peer = new AbortController().signal;
  const access = { peer, owner: () => true, authorized: () => !peer.aborted };
  t.after(async () => { await manager.dispose(); await store.close(); });
  return { manager, board, access, llmCalls: () => llmCalls };
}

test('default assistant quota limits are null and explicit null overrides are accepted without self-loop caps', async t => {
  const { manager } = await setup(t, { limits: { maxStepsPerTurn: null, maxSessionTokens: null, maxStepsPerHour: null, maxTokensPerHour: null } });
  assert.equal(manager.limits.maxStepsPerTurn, null);
  assert.equal(manager.limits.maxStepsPerHour, null);
  assert.equal(manager.limits.maxTokensPerHour, null);
  assert.equal(manager.limits.maxSessionTokens, null);
  const def = await setup(t, { limits: undefined });
  assert.equal(def.manager.limits.maxStepsPerTurn, null);
  assert.equal(def.manager.limits.maxStepsPerHour, null);
  assert.equal(def.manager.limits.maxTokensPerHour, null);
  assert.equal(def.manager.limits.maxSessionTokens, null);
});

test('host session tool execution runs 60+ wb_* calls without any assistant-side hourly/session quota rejection and never invokes self-loop LLM', async t => {
  const { manager, board, access, llmCalls } = await setup(t);
  const opened = await manager.run({ action: 'assistantOpen', boardId: board.id }, access);
  const sid = opened.sessionId;
  const overviewTool = manager.hostToolDefinitions.find(d => d.name === 'wb_overview');

  for (let i = 0; i < 65; i++) {
    const raw = await overviewTool.execute({ boardId: board.id }, { agent: { session: { id: sid } }, signal: undefined });
    assert.equal(typeof raw, 'string', 'wb_overview must return serialized JSON');
    const res = JSON.parse(raw);
    assert.equal(res.ok, true, `call ${i} beyond old 120-step/hour or session token budgets succeeds: ${JSON.stringify(res).slice(0, 120)}`);
  }

  // Numeric limit overrides are still accepted for compatibility, and do not gate host-session wb_* tool calls.
  const numeric = await setup(t, { limits: { maxStepsPerHour: 3, maxTokensPerHour: 1000, maxSessionTokens: 500, maxStepsPerTurn: 3 } });
  const bound = await numeric.manager.run({ action: 'assistantOpen', boardId: numeric.board.id }, numeric.access);
  const tool = numeric.manager.hostToolDefinitions.find(d => d.name === 'wb_overview');
  for (let i = 0; i < 10; i++) {
    const res = JSON.parse(await tool.execute({}, { agent: { session: { id: bound.sessionId } } }));
    assert.equal(res.ok, true, 'wb_* execution never blocked by retired assistant self-loop quota gates');
  }
  assert.equal(llmCalls(), 0);
});
