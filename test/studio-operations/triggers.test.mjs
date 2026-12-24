import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { exportPackage, importPackage, composeDefinitions } from '../../src/dshome/platform/studio/portable/index.mjs';
import { feedbackProbe, novelProbe, stockProbe, PROBES, memory, fakeLlm, waitRun, createBoard, operationStart, triggerArm } from './probes.mjs';

const clone = value => structuredClone(value);

function withTriggers(probe, triggers, data = probe.data) {
  const definition = clone(probe.definition);
  definition.triggers = clone(triggers);
  return { ...probe, definition, data };
}

function triggersFor(probe, to = '需要分诊') {
  return [
    { key: 'after_subject', label: '主题命中', operation: probe.operation, on: { type: 'edit', field: 'subject', to } },
    { key: 'periodic', label: '周期检查', operation: probe.operation, on: { type: 'interval', seconds: 60 } },
  ];
}

function hostFor(t, { answer = '{}', options, usage, llm } = {}) {
  const fake = llm ? { llm, calls: [] } : fakeLlm(answer, { usage });
  const storageDomain = memory();
  const ctx = { storageDomain, get(name) { return name === 'llm' ? fake.llm : null; } };
  const host = createStudioHost(ctx, options);
  t.after(() => host.dispose());
  return { fake, host, calls: fake.calls ?? [], ctx, storageDomain };
}

async function armedStatus(host, id, peer, owner = () => true) {
  return host.run({ action: 'triggerStatus', id }, undefined, peer, owner);
}

async function waitTriggerRun(host, boardId, predicate = () => true, timeout = 3000, peer = undefined) {
  const deadline = Date.now() + timeout;
  let run;
  while (Date.now() < deadline) {
    const list = await host.run({ action: 'operationList', id: boardId }, undefined, peer);
    run = list.runs.find(item => item.source === 'trigger' && predicate(item));
    if (run && run.status !== 'queued' && run.status !== 'running') return run;
    await delay(5);
  }
  return run;
}

test('triggers schema: edit/interval positives, strict whitelist, bounds, uniqueness and operations@1 gate', () => {
  const probe = feedbackProbe();
  const def = withTriggers(probe, triggersFor(probe)).definition;
  const snapshot = JSON.stringify(def);
  assert.deepEqual(validateDefinition(def), JSON.parse(snapshot));
  assert.equal(JSON.stringify(def), snapshot);

  const noEditValue = clone(def);
  delete noEditValue.triggers[0].on.to;
  assert.doesNotThrow(() => validateDefinition(noEditValue));
  const maxInterval = clone(def);
  maxInterval.triggers[1].on.seconds = 3600;
  assert.doesNotThrow(() => validateDefinition(maxInterval));
  const minInterval = clone(def);
  minInterval.triggers[1].on.seconds = 60;
  assert.doesNotThrow(() => validateDefinition(minInterval));

  const bad = (mutate, code = 'INVALID') => {
    const value = clone(def);
    mutate(value);
    assert.throws(() => validateDefinition(value), error => error.code === code, JSON.stringify(value.triggers));
  };
  bad(value => { delete value.extensions; }, 'EXTENSION');
  bad(value => { value.triggers[0].provider = 'fake'; });
  bad(value => { value.triggers[0].on = { type: 'manual' }; });
  bad(value => { value.triggers[0].on = { type: 'edit', field: 'subject', to: '需要分诊', value: 'x' }; });
  bad(value => { value.triggers[0].on = { type: 'edit', field: 'subject', to: '需要分诊', seconds: 60 }; });
  bad(value => { value.triggers[0].on = { type: 'edit', field: 'missing', to: 'x' }; }, 'REFERENCE');
  bad(value => { value.triggers[0].on = { type: 'edit', field: 'formula', to: 'x' }; }, 'REFERENCE');
  bad(value => { value.triggers[0].on = { type: 'edit', field: 'subject', to: 42 }; });
  bad(value => { value.triggers[0].on = { type: 'interval', seconds: 59 }; });
  bad(value => { value.triggers[0].on = { type: 'interval', seconds: 3601 }; });
  bad(value => { value.triggers[0].on = { type: 'interval', seconds: 60.5 }; });
  bad(value => { value.triggers[0].on = { type: 'interval', seconds: '60' }; });
  bad(value => { value.triggers[0].on = { type: 'interval', seconds: 60, field: 'subject' }; });
  bad(value => { value.triggers[0].on = { type: 'interval' }; });
  bad(value => { value.triggers[0].operation = 'missing'; }, 'REFERENCE');
  bad(value => { value.triggers[1].key = value.triggers[0].key; }, 'DUPLICATE');
  bad(value => { value.triggers = Array.from({ length: 17 }, (_, index) => ({ key: `t${index}`, operation: 'triage', on: { type: 'interval', seconds: 60 } })); });
  bad(value => { value.triggers[0].on.apiKey = 'secret'; });
  bad(value => { value.triggers[0].model = 'model-a'; });
  bad(value => { value.triggers[0].script = 'alert(1)'; });
  // A formula field is not writable for an edit trigger.
  const formulaProbe = {
    definition: {
      version: 3, name: '触发字段约束', extensions: [{ key: 'operations', version: 1 }],
      tables: [{ key: 'items', label: '项目', fields: [
        { key: 'name', label: '名称', type: 'text' },
        { key: 'calc', label: '计算', type: 'text', formula: 'name' },
        { key: 'locked', label: '只读', type: 'text', readonly: true },
        { key: 'note', label: '备注', type: 'text' },
      ] }],
      views: [{ key: 'list', title: '列表', kind: 'table', table: 'items', operations: ['fill'] }],
      operations: [{ key: 'fill', label: '填写', table: 'items', input: { fields: ['name'] }, instruction: '填写备注。', output: { fields: [{ field: 'note' }] } }],
      triggers: [],
    },
  };
  for (const field of ['calc', 'locked', '_id']) {
    formulaProbe.definition.triggers = [{ key: 'bad', operation: 'fill', on: { type: 'edit', field, to: 'x' } }];
    assert.throws(() => validateDefinition(formulaProbe.definition), error => ['INVALID', 'REFERENCE'].includes(error.code), field);
  }
});

test('portable preserves triggers, rejects armed/runtime payloads, and compose still refuses explicitly', () => {
  const probe = feedbackProbe();
  const def = withTriggers(probe, triggersFor(probe)).definition;
  const exported = exportPackage(def);
  const pkg = JSON.parse(exported);
  assert.deepEqual(pkg.definition.triggers, def.triggers);
  assert.equal(exported.includes('armed'), false);
  assert.equal(exported.includes('runId'), false);
  assert.equal(exported.includes('provider'), false);
  assert.equal(exported.includes('model-a'), false);
  assert.deepEqual(importPackage(exported), validateDefinition(def));
  for (const extra of [{ armed: true }, { runs: [] }, { triggerArm: { provider: 'fake', model: 'model-a' } }]) {
    const tampered = clone(pkg);
    Object.assign(tampered.definition, extra);
    assert.throws(() => importPackage(JSON.stringify(tampered)), error => error.code === 'INVALID');
  }
  const unknown = clone(pkg);
  unknown.definition.triggers[0].on.type = 'manual';
  assert.throws(() => importPackage(JSON.stringify(unknown)), error => error.code === 'INVALID');
  const future = clone(pkg);
  future.definition.extensions = [{ key: 'operations', version: 2 }];
  assert.throws(() => importPackage(JSON.stringify(future)), error => error.code === 'EXTENSION');
  assert.throws(() => composeDefinitions('组合', [{ definition: def }]), /AI 作业|triggers|operations/);
});

test('trigger arm is owner-only, explicit route/consent/budget, peer-bound and live only until disarm/revoke', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, triggersFor(probe)).definition;
  const { host, calls, fake } = hostFor(t, { answer: probe.output,
    options: { budget: { maxCallsPerHour: 4, maxTokensPerHour: 4000 } } });
  const board = await createBoard(host, definition, probe.data);
  const arm = triggerArm(board, 'after_subject', { maxCalls: 2, maxTokens: 1000 });
  await assert.rejects(host.run({ ...arm, consent: false }), error => error.code === 'DENIED');
  const { consent, ...noConsent } = arm;
  await assert.rejects(host.run(noConsent), error => error.code === 'INVALID');
  await assert.rejects(host.run(arm, undefined, undefined, () => false), error => error.code === 'DENIED');
  await assert.rejects(host.run({ ...arm, model: 'absent' }), error => error.code === 'ROUTE');
  await assert.rejects(host.run({ ...arm, budget: { maxCalls: 5, maxTokens: 1000 } }), error => error.code === 'OVER_BUDGET');
  await assert.rejects(host.run({ ...arm, budget: { maxCalls: 2, maxTokens: 5000 } }), error => error.code === 'OVER_BUDGET');
  await assert.rejects(host.run({ ...arm, expectedRevision: 2 }), error => error.code === 'STALE');
  const peer1 = new AbortController(), peer2 = new AbortController();
  const armed = await host.run(arm, undefined, peer1.signal, () => true);
  assert.equal(armed.trigger.trigger, 'after_subject');
  assert.equal(armed.trigger.provider, 'fake');
  assert.equal(armed.trigger.model, 'model-a');
  assert.deepEqual(armed.trigger.condition, { type: 'edit', field: 'subject', to: '需要分诊' });
  assert.equal(armed.trigger.budget.maxCalls, 2);
  assert.equal(armed.budget.limits.maxCallsPerHour, 4);
  assert.equal(calls.length, 0, 'arming never invokes a provider stream');
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 1);
  assert.equal((await armedStatus(host, board.id, peer1.signal)).armed.length, 1);
  assert.equal((await armedStatus(host, board.id, peer2.signal)).armed.length, 0);
  await assert.rejects(host.run(arm, undefined, peer1.signal, () => true), error => error.code === 'INVALID');
  await assert.rejects(host.run({ action: 'triggerDisarm', triggerId: armed.trigger.triggerId }, undefined, peer2.signal, () => true),
    error => error.code === 'NOT_FOUND');
  const disarmed = await host.run({ action: 'triggerDisarm', triggerId: armed.trigger.triggerId }, undefined, peer1.signal, () => true);
  assert.deepEqual(disarmed.armed, []);
  assert.equal((await armedStatus(host, board.id, peer1.signal)).armed.length, 0);
  // Arming again then explicitly disarming all for this board works.
  const rearmed = await host.run(arm, undefined, peer1.signal, () => true);
  await host.run(triggerArm(board, 'periodic', { maxCalls: 2, maxTokens: 1000 }), undefined, peer1.signal, () => true);
  assert.equal((await armedStatus(host, board.id, peer1.signal)).armed.length, 2);
  const all = await host.run({ action: 'triggerDisarm', id: board.id, all: true }, undefined, peer1.signal, () => true);
  assert.equal(all.armed.length, 0);
  assert.ok(rearmed.trigger.triggerId);
  assert.equal(fake.calls.length, 0);
});

test('edit trigger fires only after a successful matching commit, dedupes that commit, and only proposes until human confirm/discard/stale', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, triggersFor(probe)).definition;
  const { host, calls } = hostFor(t, { answer: probe.output });
  const board = await createBoard(host, definition, probe.data);
  const unarmedEdit = { action: 'edit', id: board.id, expectedRevision: 1, requestId: 'unarmed-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] };
  let current = await host.run(unarmedEdit);
  assert.equal(current.revision, 2);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 0);
  assert.equal(calls.length, 0);
  await host.run(triggerArm(current, 'after_subject', { maxCalls: 5, maxTokens: 10000 }));
  // Non-matching edit does not fire.
  current = await host.run({ action: 'edit', id: board.id, expectedRevision: 2, requestId: 'nonmatch-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '其他主题' }] });
  assert.equal(current.revision, 3);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 0);
  assert.equal(calls.length, 0);
  // One successful commit with two matching field writes fires the trigger once.
  const hit = { action: 'edit', id: board.id, expectedRevision: 3, requestId: 'hit-edit',
    actions: [
      { type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' },
      { type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' },
    ] };
  current = await host.run(hit);
  assert.equal(current.revision, 4);
  let run = await waitTriggerRun(host, board.id);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  assert.equal(run.trigger, 'after_subject');
  assert.equal(run.source, 'trigger');
  assert.equal(run.rowId, 'T2');
  assert.equal(run.baseRevision, 4);
  assert.equal(run.operation, 'triage');
  assert.deepEqual(run.usage, { available: false });
  assert.equal(calls.length, 1);
  // Replaying the same successful request returns the same board/revision and must not fire again.
  const replay = await host.run(hit);
  assert.equal(replay.revision, 4);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 1);
  assert.equal(calls.length, 1);
  // The trigger run itself has not changed data or revision.
  const beforeConfirm = await host.run({ action: 'get', id: board.id });
  assert.deepEqual(beforeConfirm, current);
  assert.equal(beforeConfirm.data.tickets[1].subject, '需要分诊');
  assert.equal(beforeConfirm.data.tickets[1].category, 'other');
  const confirmed = await host.run({ action: 'operationConfirm', runId: run.runId, expectedRevision: 4, requestId: 'trigger-confirm' });
  assert.equal(confirmed.revision, 5);
  assert.equal(confirmed.data.tickets[1].category, 'account');
  // Second matching edit triggers a fresh proposal; discarding it never writes.
  current = await host.run({ action: 'edit', id: board.id, expectedRevision: 5, requestId: 'hit-edit-2',
    actions: [{ type: 'edit', table: 'tickets', id: 'T1', field: 'subject', value: '需要分诊' }] });
  run = await waitTriggerRun(host, board.id, item => item.rowId === 'T1');
  assert.equal(run.status, 'proposed');
  const discarded = await host.run({ action: 'operationDiscard', runId: run.runId });
  assert.equal(discarded.status, 'discarded');
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 6);
  // A third proposal becomes STALE after another write and never overwrites it.
  current = await host.run({ action: 'edit', id: board.id, expectedRevision: 6, requestId: 'hit-edit-3',
    actions: [{ type: 'edit', table: 'tickets', id: 'T1', field: 'subject', value: '需要分诊' }] });
  run = await waitTriggerRun(host, board.id, item => item.rowId === 'T1' && item.status === 'proposed');
  assert.ok(run);
  const later = await host.run({ action: 'edit', id: board.id, expectedRevision: 7, requestId: 'later-write',
    actions: [{ type: 'edit', table: 'tickets', id: 'T1', field: 'priority', value: 'normal' }] });
  await assert.rejects(host.run({ action: 'operationConfirm', runId: run.runId, expectedRevision: 7, requestId: 'stale-trigger-confirm' }),
    error => error.code === 'STALE');
  assert.deepEqual(await host.run({ action: 'get', id: board.id }), later);
});

test('trigger budget caps calls/tokens, interval tick uses fake clock with min 60s and skips when capacity/budget is not allowed', async t => {
  const probe = feedbackProbe();
  const single = { ...probe.data, tickets: [probe.data.tickets[0]] };
  const definition = withTriggers(probe, [triggersFor(probe)[1]], single).definition;
  let clock = 1_000_000;
  const { host, calls } = hostFor(t, { answer: probe.output,
    options: {
      operations: { now: () => clock, maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 4, maxRunsPerHour: 20 },
      budget: { maxCallsPerHour: 5, maxTokensPerHour: 100000 },
    } });
  const board = await createBoard(host, definition, single);
  await host.run(triggerArm(board, 'periodic', { maxCalls: 1, maxTokens: 100000 }));
  await host.triggerTick();
  clock += 59_999;
  await host.triggerTick();
  await delay(10);
  assert.equal(calls.length, 0, 'interval does not fire before 60 seconds');
  clock += 1;
  await host.triggerTick();
  let run = await waitTriggerRun(host, board.id);
  assert.equal(run.status, 'proposed');
  assert.equal(run.trigger, 'periodic');
  assert.equal(calls.length, 1);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 1, 'interval proposal never writes Board');
  // Same tick time cannot fire twice; active proposal also prevents duplicate work on next tick.
  await host.triggerTick();
  clock += 60_000;
  await host.triggerTick();
  await delay(10);
  assert.equal(calls.length, 1);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 1);
  // After the proposal is discarded, the per-arm call budget (1) blocks the next due tick.
  await host.run({ action: 'operationDiscard', runId: run.runId });
  clock += 60_000;
  await host.triggerTick();
  const status = await armedStatus(host, board.id, undefined);
  assert.equal(status.armed.length, 1);
  assert.equal(status.armed[0].lastSkip.code, 'OVER_BUDGET');
  assert.equal(calls.length, 1);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 1);

  // Capacity is checked synchronously before an interval enqueue.
  let clock2 = 2_000_000;
  const capped = hostFor(t, { answer: probe.output,
    options: {
      operations: { now: () => clock2, maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 1, maxRunsPerHour: 20 },
      budget: { maxCallsPerHour: 5, maxTokensPerHour: 100000 },
    } });
  const capBoard = await createBoard(capped.host, definition, single, 'capacity-interval');
  await capped.host.run(triggerArm(capBoard, 'periodic', { maxCalls: 2, maxTokens: 100000 }));
  const manual = await capped.host.run(operationStart(probe, capBoard));
  assert.equal((await waitRun(capped.host, manual.runId)).status, 'proposed');
  clock2 += 60_000;
  await capped.host.triggerTick();
  const capStatus = await armedStatus(capped.host, capBoard.id, undefined);
  assert.equal(capStatus.armed[0].lastSkip.code, 'CAPACITY');
  assert.equal(capped.calls.length, 1);
  assert.equal((await capped.host.run({ action: 'operationList', id: capBoard.id })).runs.length, 1);
});

test('edit trigger ignores an idempotent replay of an edit published before arming, then fires once on a new commit', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, [triggersFor(probe)[0]]).definition;
  const { host, calls } = hostFor(t, { answer: probe.output });
  const board = await createBoard(host, definition, probe.data);
  const oldEdit = {
    action: 'edit', id: board.id, expectedRevision: 1, requestId: 't81-old-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }],
  };
  let current = await host.run(oldEdit);
  assert.equal(current.revision, 2);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 0);
  assert.equal(calls.length, 0);
  await host.run(triggerArm(current, 'after_subject', { maxCalls: 5, maxTokens: 10000 }));
  // Replaying the old requestId returns the prior Board revision; nothing was published.
  const replay = await host.run(oldEdit);
  assert.equal(replay.revision, 2);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 0, 'replay after arming must not trigger');
  assert.equal(calls.length, 0);
  // A genuinely new matching commit still fires exactly one proposal.
  const freshEdit = {
    action: 'edit', id: board.id, expectedRevision: 2, requestId: 't81-new-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }],
  };
  current = await host.run(freshEdit);
  assert.equal(current.revision, 3);
  const run = await waitTriggerRun(host, board.id);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  assert.equal(run.baseRevision, 3);
  assert.equal(calls.length, 1);
  // Replaying the post-arm commit is also deduplicated.
  assert.equal((await host.run(freshEdit)).revision, 3);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 1);
  assert.equal(calls.length, 1);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 3);
});

test('two peers arming the same trigger yield at most one triggered run per published commit', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, [triggersFor(probe)[0]]).definition;
  const { host, calls } = hostFor(t, { answer: probe.output });
  const board = await createBoard(host, definition, probe.data);
  const peer1 = new AbortController(), peer2 = new AbortController();
  const first = await host.run(triggerArm(board, 'after_subject', { maxCalls: 5, maxTokens: 10000 }), undefined, peer1.signal, () => true);
  const second = await host.run(triggerArm(board, 'after_subject', { maxCalls: 5, maxTokens: 10000 }), undefined, peer2.signal, () => true);
  assert.notEqual(first.trigger.triggerId, second.trigger.triggerId);
  assert.equal((await armedStatus(host, board.id, peer1.signal)).armed.length, 1);
  assert.equal((await armedStatus(host, board.id, peer2.signal)).armed.length, 1);
  const edited = await host.run({ action: 'edit', id: board.id, expectedRevision: 1, requestId: 'multi-peer-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(edited.revision, 2);
  const run = await waitTriggerRun(host, board.id, () => true, 3000, peer1.signal);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  await delay(30);
  const peer1Runs = (await host.run({ action: 'operationList', id: board.id }, undefined, peer1.signal)).runs;
  const peer2Runs = (await host.run({ action: 'operationList', id: board.id }, undefined, peer2.signal)).runs;
  const triggered = [...peer1Runs, ...peer2Runs].filter(item => item.source === 'trigger');
  assert.equal(triggered.length, 1, 'one commit, one trigger run across all armed peers');
  assert.equal(calls.length, 1);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 2, 'the trigger proposal never writes the Board');
});

test('arm token budget below maxTokensPerCall stays usable across calls and stops with OVER_BUDGET', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, [
    { key: 'any_subject', label: '主题变化', operation: probe.operation, on: { type: 'edit', field: 'subject' } },
  ]).definition;
  let clock = 5_000_000;
  const { host, calls } = hostFor(t, {
    answer: probe.output,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    options: {
      operations: { now: () => clock, maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 8, maxRunsPerHour: 20 },
      budget: { maxCallsPerHour: 10, maxTokensPerHour: 100000, maxTokensPerCall: 16384 },
    },
  });
  const board = await createBoard(host, definition, probe.data, 'small-arm-budget');
  await host.run(triggerArm(board, 'any_subject', { maxCalls: 5, maxTokens: 40 }));
  const edit = (expectedRevision, requestId, value) => host.run({
    action: 'edit', id: board.id, expectedRevision, requestId,
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value }],
  });
  await edit(1, 'small-arm-1', '甲');
  let run = await waitTriggerRun(host, board.id);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  let status = await armedStatus(host, board.id);
  assert.deepEqual([status.armed[0].budget.callsUsed, status.armed[0].budget.tokensUsed, status.armed[0].budget.remainingTokens], [1, 15, 25]);
  // The second call fits the remaining arm budget even though maxTokensPerCall is much larger.
  await edit(2, 'small-arm-2', '乙');
  run = await waitTriggerRun(host, board.id, item => item.baseRevision === 3);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  status = await armedStatus(host, board.id);
  assert.deepEqual([status.armed[0].budget.callsUsed, status.armed[0].budget.tokensUsed, status.armed[0].budget.remainingTokens], [2, 30, 10]);
  // The third call reserves the remaining 10 tokens; actual usage 15 overshoots the arm cap.
  await edit(3, 'small-arm-3', '丙');
  run = await waitTriggerRun(host, board.id, item => item.baseRevision === 4);
  assert.equal(run.status, 'failed', JSON.stringify(run));
  assert.equal(run.error.code, 'OVER_BUDGET');
  assert.deepEqual(run.usage, { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  // Once exhausted the next matching commit is skipped with a fixed code and no model call.
  await edit(4, 'small-arm-4', '丁');
  await delay(20);
  status = await armedStatus(host, board.id);
  assert.equal(status.armed[0].lastSkip.code, 'OVER_BUDGET');
  assert.deepEqual([status.armed[0].budget.callsUsed, status.armed[0].budget.tokensUsed, status.armed[0].budget.remainingTokens], [3, 45, 0]);
  assert.equal(calls.length, 3, 'the exhausted arm never dispatches another model call');
  const list = await host.run({ action: 'operationList', id: board.id });
  assert.equal(list.runs.filter(item => item.source === 'trigger').length, 3);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 5, 'only the human edits changed the Board');
});

test('owner demotion, archive/purge, peer disconnect, dispose and reload disarm without auto-resume', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, triggersFor(probe)).definition;
  const fake = fakeLlm(probe.output);
  const storageDomain = memory();
  const ctx = { storageDomain, get(name) { return name === 'llm' ? fake.llm : null; } };
  const host = createStudioHost(ctx);
  t.after(() => host.dispose());
  const board = await createBoard(host, definition, probe.data, 'lifecycle-board');
  let owner = true;
  const peer = new AbortController();
  const arm = triggerArm(board, 'after_subject', { maxCalls: 2, maxTokens: 100000 });
  await host.run(arm, undefined, peer.signal, () => owner);
  assert.equal((await armedStatus(host, board.id, peer.signal, () => owner)).armed.length, 1);
  owner = false;
  await delay(400);
  owner = true;
  assert.equal((await armedStatus(host, board.id, peer.signal, () => owner)).armed.length, 0);
  // Re-arm, then archive: disarm persists after unarchive.
  await host.run(arm, undefined, peer.signal, () => owner);
  const archived = await host.run({ action: 'archive', id: board.id, expectedRevision: 1, requestId: 'archive-trigger', value: true });
  assert.equal(archived.archived, true);
  assert.equal((await armedStatus(host, board.id, peer.signal, () => owner)).armed.length, 0);
  await host.run({ action: 'archive', id: board.id, expectedRevision: 2, requestId: 'unarchive-trigger', value: false });
  assert.equal((await armedStatus(host, board.id, peer.signal, () => owner)).armed.length, 0);
  // Re-arm with a live peer, then abort/revoke that connection: no trigger run occurs.
  const peerB = new AbortController();
  const afterUnarchive = await host.run({ action: 'get', id: board.id });
  await host.run(triggerArm(afterUnarchive, 'after_subject', { maxCalls: 2, maxTokens: 100000 }), undefined, peerB.signal, () => true);
  peerB.abort();
  host.revoke(peerB.signal);
  const before = await host.run({ action: 'get', id: board.id });
  const edited = await host.run({ action: 'edit', id: board.id, expectedRevision: before.revision, requestId: 'after-disconnect',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(edited.revision, before.revision + 1);
  await delay(20);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.length, 0);
  assert.equal(fake.calls.length, 0);
  // Another live peer arms, then the host is disposed/reloaded: memory arms are gone.
  const peerC = new AbortController();
  await host.run(triggerArm(edited, 'after_subject', { maxCalls: 2, maxTokens: 100000 }), undefined, peerC.signal, () => true);
  assert.equal((await armedStatus(host, edited.id, peerC.signal)).armed.length, 1);
  await host.dispose();
  const reloaded = createStudioHost(ctx);
  t.after(() => reloaded.dispose());
  assert.equal((await reloaded.run({ action: 'triggerStatus', id: edited.id })).armed.length, 0);
  const reloadEdit = await reloaded.run({ action: 'edit', id: edited.id, expectedRevision: edited.revision, requestId: 'after-reload',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(reloadEdit.revision, edited.revision + 1);
  await delay(20);
  assert.equal((await reloaded.run({ action: 'operationList', id: edited.id })).runs.length, 0);
});

test('gated concurrent manual starts and an edit trigger share admission and cannot exceed the host call budget', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, [triggersFor(probe)[0]]).definition;
  const fake = fakeLlm(probe.output);
  const gates = [];
  let holding = false;
  const baseList = fake.llm.listModels;
  fake.llm.listModels = async provider => {
    if (holding) {
      const gate = Promise.withResolvers();
      gates.push(gate);
      await gate.promise;
    }
    return baseList(provider);
  };
  const { host } = hostFor(t, { llm: fake.llm, options: {
    operations: { maxConcurrent: 2, maxPerBoard: 2, maxPendingPerBoard: 10, maxRunsPerHour: 10 },
    budget: { maxCallsPerHour: 2, maxActiveCalls: 2 },
  } });
  const board = await createBoard(host, definition, probe.data);
  await host.run(triggerArm(board, 'after_subject', { maxCalls: 2, maxTokens: 100000 }));
  holding = true;
  const edited = await host.run({ action: 'edit', id: board.id, expectedRevision: 1, requestId: 'gated-edit',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(edited.revision, 2);
  const deadline = Date.now() + 2000;
  while (gates.length < 1 && Date.now() < deadline) await delay(2);
  assert.equal(gates.length, 1, 'the triggered run reached gated model discovery after admission');
  const manual1 = host.run(operationStart(probe, edited));
  const manual2 = host.run(operationStart({ ...probe, inputRow: 'T2' }, edited));
  while (gates.length < 3 && Date.now() < deadline) await delay(2);
  assert.equal(gates.length, 3, 'both manual starts reached gated model discovery');
  holding = false;
  for (const gate of gates) gate.resolve();
  const settled = await Promise.allSettled([manual1, manual2]);
  const accepted = settled.filter(item => item.status === 'fulfilled').map(item => item.value);
  const rejected = settled.filter(item => item.status === 'rejected').map(item => item.reason);
  assert.equal(accepted.length + rejected.length, 2);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].code, 'OVER_BUDGET');
  const acceptedRun = await waitRun(host, accepted[0].runId);
  assert.equal(acceptedRun.status, 'proposed', JSON.stringify(acceptedRun));
  const triggerRun = await waitTriggerRun(host, board.id);
  assert.equal(triggerRun.status, 'proposed', JSON.stringify(triggerRun));
  const list = await host.run({ action: 'operationList', id: board.id });
  assert.equal(list.runs.length, 2, 'trigger plus one manual start only');
  assert.equal(list.budget.used.calls, 2);
  assert.equal(fake.calls.length, 2, 'the rejected manual start never reached provider stream');
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 2, 'no trigger proposal auto-committed');
});

function renameAll(definition, data, output) {
  const map = new Map();
  let serial = 0;
  const add = key => {
    if (!map.has(key)) map.set(key, `k${++serial}`);
    return map.get(key);
  };
  for (const table of definition.tables) {
    add(table.key);
    for (const field of table.fields) add(field.key);
  }
  for (const view of definition.views) add(view.key);
  for (const operation of definition.operations ?? []) add(operation.key);
  for (const trigger of definition.triggers ?? []) add(trigger.key);
  for (const action of definition.actions ?? []) add(action.key);
  const expression = value => value?.replace(/[A-Za-z][A-Za-z0-9_]*/g, token => map.get(token) ?? token);
  const rename = key => map.get(key) ?? key;
  const next = structuredClone(definition);
  next.name = 'Neutral workbench';
  for (const table of next.tables) {
    table.key = rename(table.key);
    if (table.primary) table.primary = rename(table.primary);
    if (table.scan) table.scan.field = rename(table.scan.field);
    for (const field of table.fields) {
      field.key = rename(field.key);
      if (field.formula) field.formula = expression(field.formula);
    }
  }
  for (const view of next.views) {
    view.key = rename(view.key);
    view.table = rename(view.table);
    if (view.fields) view.fields = view.fields.map(rename);
    if (view.labelField) view.labelField = rename(view.labelField);
    if (view.link) view.link = { ...view.link, table: rename(view.link.table), field: rename(view.link.field), target: rename(view.link.target) };
    if (view.sort) view.sort = { ...view.sort, field: rename(view.sort.field) };
    if (view.actions) view.actions = view.actions.map(rename);
    if (view.operations) view.operations = view.operations.map(rename);
    if (view.visibleWhen) view.visibleWhen = expression(view.visibleWhen);
  }
  for (const action of next.actions ?? []) {
    action.key = rename(action.key);
    action.table = rename(action.table);
    if (action.when) action.when = expression(action.when);
    for (const effect of action.effects) {
      effect.field = rename(effect.field);
      effect.formula = expression(effect.formula);
    }
  }
  for (const operation of next.operations ?? []) {
    operation.key = rename(operation.key);
    operation.table = rename(operation.table);
    if (operation.when) operation.when = expression(operation.when);
    operation.input.fields = operation.input.fields.map(rename);
    for (const item of operation.output.fields) item.field = rename(item.field);
  }
  for (const trigger of next.triggers ?? []) {
    trigger.key = rename(trigger.key);
    trigger.operation = rename(trigger.operation);
    if (trigger.on.field) trigger.on.field = rename(trigger.on.field);
  }
  if (next.layout) next.layout.items = next.layout.items.map(item => ({ ...item, view: rename(item.view) }));
  const nextData = {};
  for (const [table, rows] of Object.entries(data)) nextData[rename(table)] = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key === '_id' ? key : rename(key), value])));
  const nextOutput = Object.fromEntries(Object.entries(output).map(([key, value]) => [rename(key), value]));
  return { definition: next, data: nextData, output: nextOutput, map };
}

function triggerValue(probe) {
  const field = probe.definition.tables.find(table => table.key === probe.definition.operations[0].table).fields.find(item => item.key === probe.inputField);
  const current = probe.data[probe.definition.tables.find(table => table.key === probe.definition.operations[0].table).key].find(row => row._id === probe.inputRow)[probe.inputField];
  return field.type === 'number' ? current + 1 : `${current}·触发`;
}

for (const [name, make] of PROBES) {
  test(`${name} domain: edit and interval triggers use the same domain-neutral implementation and never auto-write`, async t => {
    const probe = make();
    const to = triggerValue(probe);
    const table = probe.definition.operations[0].table;
    const triggers = [
      { key: 'edit_hit', operation: probe.operation, on: { type: 'edit', field: probe.inputField, to } },
      { key: 'interval_hit', operation: probe.operation, on: { type: 'interval', seconds: 60 } },
    ];
    const definition = withTriggers(probe, triggers).definition;
    validateDefinition(definition);
    const host = hostFor(t, { answer: probe.output });
    const board = await createBoard(host.host, definition, probe.data, `domain-trigger-${name}`);
    await host.host.run(triggerArm(board, 'edit_hit', { maxCalls: 5, maxTokens: 100000 }));
    const edited = await host.host.run({ action: 'edit', id: board.id, expectedRevision: 1, requestId: `trigger-edit-${name}`,
      actions: [{ type: 'edit', table, id: probe.inputRow, field: probe.inputField, value: to }] });
    assert.equal(edited.revision, 2);
    const run = await waitTriggerRun(host.host, board.id);
    assert.equal(run.status, 'proposed', `${name}: ${JSON.stringify(run)}`);
    assert.equal(run.rowId, probe.inputRow);
    assert.equal(run.trigger, 'edit_hit');
    assert.deepEqual(run.diff.map(item => item.field), Object.keys(probe.output));
    assert.equal((await host.host.run({ action: 'get', id: board.id })).revision, 2);

    let clock = 3_000_000;
    const intervalHost = hostFor(t, { answer: probe.output, options: {
      operations: { now: () => clock },
      budget: { maxCallsPerHour: 5, maxTokensPerHour: 100000 },
    } });
    const singleData = { ...probe.data, [table]: probe.data[table].filter(row => row._id === probe.inputRow) };
    const intervalBoard = await createBoard(intervalHost.host, definition, singleData, `domain-interval-${name}`);
    await intervalHost.host.run(triggerArm(intervalBoard, 'interval_hit', { maxCalls: 5, maxTokens: 100000 }));
    clock += 59_000;
    await intervalHost.host.triggerTick();
    await delay(10);
    assert.equal(intervalHost.calls.length, 0);
    clock += 1000;
    await intervalHost.host.triggerTick();
    const intervalRun = await waitTriggerRun(intervalHost.host, intervalBoard.id);
    assert.equal(intervalRun.status, 'proposed', `${name}: ${JSON.stringify(intervalRun)}`);
    assert.equal(intervalRun.trigger, 'interval_hit');
    assert.deepEqual(intervalRun.diff.map(item => item.field), Object.keys(probe.output));
    assert.equal((await intervalHost.host.run({ action: 'get', id: intervalBoard.id })).revision, 1);
  });
}

test('neutral key renaming changes only identifiers across triggers, operations, data and proposals', async t => {
  const probe = feedbackProbe();
  const to = triggerValue(probe);
  const triggers = [
    { key: 'edit_hit', operation: probe.operation, on: { type: 'edit', field: probe.inputField, to } },
    { key: 'interval_hit', operation: probe.operation, on: { type: 'interval', seconds: 60 } },
  ];
  const renamed = renameAll(withTriggers(probe, triggers).definition, probe.data, probe.output);
  validateDefinition(renamed.definition);
  const host = hostFor(t, { answer: renamed.output });
  const board = await createBoard(host.host, renamed.definition, renamed.data, 'neutral-trigger-board');
  const triggerKey = renamed.map.get('edit_hit');
  await host.host.run(triggerArm(board, triggerKey, { maxCalls: 5, maxTokens: 100000 }));
  const table = renamed.map.get(probe.definition.operations[0].table);
  const field = renamed.map.get(probe.inputField);
  await host.host.run({ action: 'edit', id: board.id, expectedRevision: 1, requestId: 'neutral-trigger-edit',
    actions: [{ type: 'edit', table, id: probe.inputRow, field, value: to }] });
  const run = await waitTriggerRun(host.host, board.id);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  assert.equal(run.operation, renamed.map.get(probe.operation));
  assert.equal(run.trigger, triggerKey);
  assert.equal(run.diff.every(item => item.table === table && item.id === probe.inputRow), true);
  assert.deepEqual(run.diff.map(item => item.field), Object.keys(renamed.output));
  assert.equal((await host.host.run({ action: 'get', id: board.id })).revision, 2);
});

test('replaying an old hit commit after more than 256 later commits never creates a trigger run or mutates the arm', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, [triggersFor(probe)[0]]).definition;
  const { host, calls } = hostFor(t, { answer: probe.output, options: {
    operations: { maxConcurrent: 1, maxPerBoard: 1, maxPendingPerBoard: 1, maxPendingPerHost: 1, maxRunsPerHour: 1000 },
  } });
  const board = await createBoard(host, definition, probe.data, 'eviction-board');
  // Occupy the only pending slot so matching commits are still real publishes
  // but their trigger enqueue is skipped with CAPACITY (no provider calls).
  const manual = await host.run(operationStart(probe, board));
  assert.equal((await waitRun(host, manual.runId)).status, 'proposed');
  await host.run(triggerArm(board, 'after_subject', { maxCalls: 5, maxTokens: 100000 }));
  const edit = (expectedRevision, requestId, value) => host.run({
    action: 'edit', id: board.id, expectedRevision, requestId,
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value }],
  });
  let revision = 1;
  // 257 matching commits, each preceded by a non-matching write so every hit is
  // a genuinely new published revision (Board revision ends at 515).
  for (let i = 1; i <= 257; i++) {
    await edit(revision, `evict-reset-${i}`, '其他主题');
    revision++;
    const hit = await edit(revision, `evict-hit-${i}`, '需要分诊');
    assert.equal(hit.revision, revision + 1);
    revision++;
  }
  await delay(30);
  assert.equal(calls.length, 1, 'only the manual run reached the provider');
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.filter(item => item.source === 'trigger').length, 0);
  const armBefore = (await armedStatus(host, board.id)).armed[0];
  assert.equal(armBefore.lastSkip.code, 'CAPACITY');
  // Free the pending slot, then replay the first hit requestId (expectedRevision
  // 2). The store returns historical revision 3 without publishing anything.
  await host.run({ action: 'operationDiscard', runId: manual.runId });
  const replay = await host.run({ action: 'edit', id: board.id, expectedRevision: 2, requestId: 'evict-hit-1',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(replay.revision, 3, 'the replay returned the historical board without publishing');
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 515);
  await delay(30);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.filter(item => item.source === 'trigger').length, 0,
    'no ghost trigger run after the old commit history grew past 256');
  assert.equal(calls.length, 1, 'no provider call for the replay');
  assert.deepEqual((await armedStatus(host, board.id)).armed[0], armBefore,
    'the replay did not mutate arm lastRun/lastTriggeredAt/lastSkip');
  // A genuinely new matching commit still fires exactly one proposal.
  const fresh = await edit(revision, 'evict-new-hit', '需要分诊');
  assert.equal(fresh.revision, revision + 1);
  const run = await waitTriggerRun(host, board.id);
  assert.equal(run.status, 'proposed', JSON.stringify(run));
  assert.equal(run.baseRevision, revision + 1);
  assert.equal(calls.length, 2);
  assert.equal((await host.run({ action: 'operationList', id: board.id })).runs.filter(item => item.source === 'trigger').length, 1);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, revision + 1, 'the trigger proposal never writes the Board');
});

test('explicit single/all disarm cancels only unconfirmed triggered runs with DISARMED and never touches manual proposals', async t => {
  const probe = feedbackProbe();
  const definition = withTriggers(probe, triggersFor(probe)).definition;
  const { host, calls } = hostFor(t, { answer: probe.output, options: { budget: { maxCallsPerHour: 6, maxTokensPerHour: 100000 } } });
  const board = await createBoard(host, definition, probe.data);
  const armed = await host.run(triggerArm(board, 'after_subject', { maxCalls: 3, maxTokens: 5000 }));
  assert.equal(calls.length, 0);
  // A manual proposal and an explicit edit-triggered proposal coexist.
  const manual = await host.run(operationStart(probe, board));
  assert.equal((await waitRun(host, manual.runId)).status, 'proposed');
  const current = await host.run({ action: 'edit', id: board.id, expectedRevision: 1, requestId: 'disarm-edit-1',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(current.revision, 2);
  const triggerRun = await waitTriggerRun(host, board.id);
  assert.equal(triggerRun.status, 'proposed');
  assert.equal(calls.length, 2);
  const beforeDisarm = await host.run({ action: 'operationList', id: board.id });
  const pendingBefore = await host.run({ action: 'triggerStatus', id: board.id });
  assert.equal(pendingBefore.pending[board.id], 2);
  // triggerStatus carries the same atomic runs snapshot as operationList so
  // the client can update runs, budget, armed counters and pending together.
  assert.equal(Array.isArray(pendingBefore.runs), true);
  assert.equal(pendingBefore.runs.length, 2);
  assert.equal(pendingBefore.runs.find(run => run.runId === triggerRun.runId).status, 'proposed');
  assert.equal(beforeDisarm.runs.find(run => run.runId === triggerRun.runId).error, undefined);

  // Single-trigger disarm: its unconfirmed run is cancelled with the explicit
  // localized reason, while the manual proposal and Host budget are untouched.
  const disarmed = await host.run({ action: 'triggerDisarm', triggerId: armed.trigger.triggerId });
  assert.deepEqual(disarmed.armed, []);
  assert.equal(disarmed.pending[board.id], 1, 'only the manual proposal remains pending');
  assert.equal(disarmed.runs.length, 2);
  const disarmedTriggerRun = disarmed.runs.find(run => run.runId === triggerRun.runId);
  assert.equal(disarmedTriggerRun.status, 'cancelled');
  assert.equal(disarmedTriggerRun.error.code, 'DISARMED');
  assert.deepEqual(disarmedTriggerRun.diff, []);
  assert.equal(disarmed.runs.find(run => run.runId === manual.runId).status, 'proposed');
  const afterDisarm = await host.run({ action: 'operationList', id: board.id });
  const cancelled = afterDisarm.runs.find(run => run.runId === triggerRun.runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error.code, 'DISARMED');
  assert.equal(cancelled.error.message, '触发器已撤防，尚未确认的触发提案已取消，未写回。');
  assert.deepEqual(cancelled.diff, []);
  const stillManual = afterDisarm.runs.find(run => run.runId === manual.runId);
  assert.equal(stillManual.status, 'proposed');
  assert.equal(stillManual.error, undefined);
  assert.deepEqual(afterDisarm.budget, beforeDisarm.budget, 'disarm is not a budget change');
  assert.equal(calls.length, 2, 'disarm never reaches the provider');

  // Re-arm, fire a second triggered proposal, then disarm all: same reason,
  // once more manual proposal survives, no retries or automatic submission.
  await host.run(triggerArm(current, 'after_subject', { maxCalls: 3, maxTokens: 5000 }));
  const nonMatch = await host.run({ action: 'edit', id: board.id, expectedRevision: 2, requestId: 'disarm-edit-2',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '其他主题' }] });
  const hit2 = await host.run({ action: 'edit', id: board.id, expectedRevision: nonMatch.revision, requestId: 'disarm-edit-3',
    actions: [{ type: 'edit', table: 'tickets', id: 'T2', field: 'subject', value: '需要分诊' }] });
  assert.equal(hit2.revision, 4);
  const trigger2 = await waitTriggerRun(host, board.id, run => run.runId !== triggerRun.runId && run.status === 'proposed');
  assert.equal(trigger2.status, 'proposed');
  assert.equal(calls.length, 3);
  const beforeAll = await host.run({ action: 'operationList', id: board.id });
  const all = await host.run({ action: 'triggerDisarm', id: board.id, all: true });
  assert.deepEqual(all.armed, []);
  assert.equal(all.pending[board.id], 1);
  const final = await host.run({ action: 'operationList', id: board.id });
  const cancelled2 = final.runs.find(run => run.runId === trigger2.runId);
  assert.equal(cancelled2.status, 'cancelled');
  assert.equal(cancelled2.error.code, 'DISARMED');
  assert.deepEqual(cancelled2.diff, []);
  const manualFinal = final.runs.find(run => run.runId === manual.runId);
  assert.equal(manualFinal.status, 'proposed');
  assert.deepEqual(final.budget, beforeAll.budget);
  assert.equal(calls.length, 3);
  assert.equal((await host.run({ action: 'get', id: board.id })).revision, 4, 'no disarm path wrote the Board');
});
