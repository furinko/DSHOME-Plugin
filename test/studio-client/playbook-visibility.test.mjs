import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybookPanel } from '../../src/dshome/platform/studio/client/playbook.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

function pbState(overrides = {}) {
  return {
    ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
    activeStageKey: 's1', revision: 1, autoApprove: false, notice: null, error: null,
    stages: [{ key: 's1', label: '立项', taskKey: 't1', nextKey: null, views: [], outputTable: 'outputs', rowCount: 0,
      state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true,
      runDisabledReason: null, missingInputs: [], inputPreview: [] }],
    ...overrides,
  };
}

test('playbookStatus 失败后成功即清除 errMsg', async t => {
  const ui = createRuntime();
  t.after(() => ui.unmount());
  let fail = false, reads = 0;
  const api = { async studio(req) {
    if (req.action !== 'playbookStatus') return { ok: true };
    reads += 1;
    if (fail) throw Error('temporary status boom');
    return pbState({ notice: '同步正常' });
  } };
  const Panel = createPlaybookPanel(ui.React, controls(ui.React), { pollMs: 60000 });
  const panel = selected => ui.h(Panel, { api, board: { id: 'b1', revision: 1 }, selected });
  ui.mount(panel({ items: ['a'] }));
  await ui.settle(6);
  assert.equal(reads, 1);

  fail = true;
  ui.update(panel({ items: ['b'] }));
  await ui.settle(6);
  assert.match(ui.text(), /temporary status boom/);
  assert.ok(ui.find(n => n.props?.['data-kind'] === 'error' && n.props?.role === 'alert'));

  fail = false;
  ui.update(panel({ items: ['c'] }));
  await ui.settle(6);
  assert.equal(reads, 3);
  assert.equal(ui.find(n => n.props?.['data-kind'] === 'error'), undefined, 'error banner cleared on success');
  assert.equal(ui.text().includes('temporary status boom'), false);
});

test('PlaybookPanel active=false 不读不轮询；隐藏只停只读轮询，用户命令完成后照常应用，恢复立即读一次', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = createRuntime();
  t.after(() => ui.unmount());
  let statusCalls = 0, statusSignal;
  const commandGate = Promise.withResolvers();
  let commandSignal = 'unset';
  const api = { async studio(req, signal) {
    if (req.action === 'playbookStatus') {
      statusCalls += 1;
      statusSignal = signal;
      return pbState();
    }
    if (req.action === 'playbookAutoApprove') {
      commandSignal = signal;
      return commandGate.promise;
    }
    throw Error(`Unexpected ${req.action}`);
  } };
  const Panel = createPlaybookPanel(ui.React, controls(ui.React), { pollMs: 100 });
  const props = { api, board: { id: 'b-live', revision: 1 }, selected: {} };
  ui.mount(ui.h(Panel, { ...props, active: false }));
  await ui.settle(4);
  assert.equal(statusCalls, 0, 'inactive panel does not read on mount');
  assert.equal(statusSignal, undefined);

  ui.update(ui.h(Panel, { ...props, active: true }));
  assert.equal(statusCalls, 1, 'becoming active reads immediately');
  await ui.settle(6);
  assert.ok(ui.find(n => n.props?.['data-playbook-panel'] === 'true'));

  const toggle = ui.find(n => n.props?.['data-playbook-auto-approve'] === 'true');
  assert.equal(ui.click(toggle), true);
  await ui.settle(2);
  assert.equal(typeof commandSignal, 'undefined', 'command RPC does not borrow the read controller');

  ui.update(ui.h(Panel, { ...props, active: false }));
  const callsWhenHidden = statusCalls;
  t.mock.timers.tick(2000);
  await ui.settle(6);
  assert.equal(statusCalls, callsWhenHidden, 'no status timer polls while inactive');

  commandGate.resolve(pbState({ autoApprove: true, lastAction: { outcome: 'auto_approve_on' } }));
  await ui.settle(6);
  assert.equal(ui.find(n => n.props?.['data-playbook-auto-approve'] === 'true').props['aria-pressed'], true,
    'in-flight user command still settles and updates UI while hidden');
  assert.equal(statusCalls, callsWhenHidden, 'hidden panel does not start command follow-up status poll');

  ui.update(ui.h(Panel, { ...props, active: true }));
  assert.equal(statusCalls, callsWhenHidden + 1, 'returning to active immediately refreshes status once');
  await ui.settle(6);
  t.mock.timers.tick(100);
  await ui.settle(6);
  assert.ok(statusCalls >= callsWhenHidden + 2, 'polling timer resumed after returning to active');
});

test('PlaybookPanel supported=false 时轮询放宽到至少 15s，慢响应不会叠加在途读取', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = createRuntime();
  t.after(() => ui.unmount());
  let statusCalls = 0;
  const api = { async studio(req) {
    if (req.action !== 'playbookStatus') return { ok: true };
    statusCalls += 1;
    return { supported: false, revision: 1 };
  } };
  const Panel = createPlaybookPanel(ui.React, controls(ui.React), { pollMs: 100 });
  ui.mount(ui.h(Panel, { api, board: { id: 'b-unsupported', revision: 1 } }));
  await ui.settle(5);
  assert.equal(statusCalls, 1);
  assert.equal(ui.find(n => n.props?.['data-playbook-panel'] === 'true'), undefined);

  t.mock.timers.tick(14_999);
  await ui.settle(4);
  assert.equal(statusCalls, 1, 'unsupported board does not poll at 100ms');
  t.mock.timers.tick(1);
  await ui.settle(6);
  assert.equal(statusCalls, 2, 'unsupported board self-heals on relaxed interval');

  const ui2 = createRuntime();
  t.after(() => ui2.unmount());
  const gate = Promise.withResolvers();
  let slowReads = 0, inFlight = 0, maxInFlight = 0;
  const slowApi = { async studio() {
    slowReads += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try { return await gate.promise; } finally { inFlight -= 1; }
  } };
  const SlowPanel = createPlaybookPanel(ui2.React, controls(ui2.React), { pollMs: 100 });
  ui2.mount(ui2.h(SlowPanel, { api: slowApi, board: { id: 'b-slow', revision: 1 } }));
  await ui2.settle(2);
  t.mock.timers.tick(1000);
  await ui2.settle(4);
  assert.equal(slowReads, 1, 'next tick waits for previous status request to settle');
  assert.equal(maxInFlight, 1);
  gate.resolve(pbState());
  await ui2.settle(6);
  t.mock.timers.tick(100);
  await ui2.settle(4);
  assert.equal(slowReads, 2, 'next read scheduled only after the slow read completed');
});
