import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostHarness, until } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData, scriptedLlm } from './assistant-fixtures.mjs';

const route = { provider: 'fixture', model: 'model-a' };

test('default assistant limits have null step/time/token caps and complete 25 tool steps without pause', async t => {
  const steps = Array.from({ length: 25 }, (_, i) => ({ calls: [{ id: `c${i}`, name: 'wb_overview', args: {} }] })).concat([{ text: '二十五步工具全部跑完并总结。' }]);
  const llm = scriptedLlm(steps);
  const h = await createHostHarness(t, { definition: novelDef(), data: seedData(), assistant: { llm, authorizeModel: async () => {}, limits: { maxStepsPerTurn: null, maxSessionTokens: null } } });
  const peer = new AbortController().signal;
  const open = await h.host.run({ action: 'assistantOpen', boardId: h.board.id, ...route }, undefined, peer, () => true);
  assert.equal(open.limits.maxStepsPerTurn, null);
  assert.equal(open.limits.maxStepsPerHour, null);
  assert.equal(open.limits.maxTokensPerHour, null);
  assert.equal(open.limits.maxSessionTokens, null);

  const sid = open.sessionId;
  await h.host.run({ action: 'assistantSend', sessionId: sid, text: '连续多步读取' }, undefined, peer, () => true);
  const done = await until(async () => h.host.run({ action: 'assistantGet', sessionId: sid }, undefined, peer, () => true), s => s.status === 'idle', { timeout: 8000, message: 'idle after unlimited steps' });
  assert.equal(llm.calls.length, 26, '25 tool model steps + 1 final text model call');
  assert.equal(done.usage.calls, 26);
  assert.equal(done.error, null);
  const last = [...done.items].reverse().find(i => i.role === 'assistant');
  assert.equal(last.text, '二十五步工具全部跑完并总结。');
  assert.equal(last.pause, undefined);
});

test('explicit numeric assistant limit overrides still enforce caps when configured', async t => {
  const llm = scriptedLlm(Array.from({ length: 10 }, (_, i) => ({ calls: [{ id: `c${i}`, name: 'wb_overview', args: {} }], usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } })));
  const h = await createHostHarness(t, { definition: novelDef(), data: seedData(), assistant: { llm, authorizeModel: async () => {}, limits: { maxStepsPerTurn: 3, maxSessionTokens: 250 } } });
  const peer = new AbortController().signal;
  const open = await h.host.run({ action: 'assistantOpen', boardId: h.board.id, ...route }, undefined, peer, () => true);
  assert.equal(open.limits.maxStepsPerTurn, 3);
  assert.equal(open.limits.maxSessionTokens, 250);
  await h.host.run({ action: 'assistantSend', sessionId: open.sessionId, text: '触发显式限额' }, undefined, peer, () => true);
  const done = await until(async () => h.host.run({ action: 'assistantGet', sessionId: open.sessionId }, undefined, peer, () => true), s => s.status === 'idle', { timeout: 5000, message: 'idle after numeric cap' });
  assert.ok(done.usage.calls <= 3, 'explicit maxStepsPerTurn 3 respected');
  assert.ok(done.error || done.items.some(i => i.pause || i.error), 'cap surfaced as error or pause');
});
