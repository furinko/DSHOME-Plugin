import test from 'node:test';
import assert from 'node:assert/strict';
import { createTasks } from '../../src/dshome/platform/studio/client/tasks.mjs';
import { translator } from '../../src/dshome/platform/studio/client/locale.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createRuntime } from './runtime.mjs';
import { makeBoard, makeTask, makeApi, listOk, getOk } from './fixtures.mjs';

const byAria = (runtime, label) => runtime.find(node => node.props?.['aria-label'] === label);
function within(node, predicate) {
  const out = [];
  (function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (predicate(value)) out.push(value);
    visit(value.children);
  })(node);
  return out;
}

function mountActiveTasks(t, { api, board, pollMs = 100, active = true } = {}) {
  const runtime = createRuntime();
  const Tasks = createTasks(runtime.React, controls(runtime.React), { pollMs });
  let currentActive = active, currentIssue = null;
  const makeProps = () => ({
    board,
    x: { api, t: translator(api, 'zh'), state: {}, locale: 'zh', active: currentActive, snap: { issue: currentIssue } },
  });
  const render = () => runtime.update(runtime.h(Tasks, makeProps()));
  runtime.mount(runtime.h(Tasks, makeProps()));
  t.after(() => runtime.unmount());
  return {
    runtime, render,
    setActive(value) { currentActive = value; render(); },
    setIssue(value) { currentIssue = value; render(); },
  };
}

test('quiet 列表轮询在途时点「刷新任务」不被吞：等 quiet 落定后补新列表读并刷新详情', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const board = makeBoard();
  const task = makeTask({ id: 'task-live', title: '在途刷新任务', status: 'running' });
  const quietGate = Promise.withResolvers();
  let holdQuietList = false, listCalls = 0, getCalls = 0, detailTitle = task.title;
  const { api } = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action === 'taskList') {
        listCalls += 1;
        if (holdQuietList) {
          holdQuietList = false;
          return quietGate.promise;
        }
        return listOk(board, [task]);
      }
      if (request.action === 'taskGet') {
        getCalls += 1;
        return getOk(board, { ...task, title: detailTitle });
      }
      return undefined;
    },
  });
  const { runtime } = mountActiveTasks(t, { api, board, pollMs: 100 });
  await runtime.settle(8);
  assert.equal(listCalls, 1);
  assert.equal(runtime.click(byAria(runtime, '查看任务 · 在途刷新任务')), true);
  await runtime.settle(8);
  assert.equal(getCalls, 1);
  assert.match(runtime.text(), /任务详情 · 在途刷新任务/);

  detailTitle = '手动刷新后的详情';
  holdQuietList = true;
  const listBefore = listCalls, getBefore = getCalls;
  t.mock.timers.tick(100);
  await runtime.settle(4);
  assert.equal(listCalls, listBefore + 1, 'quiet poll started one list read');

  const reload = byAria(runtime, '刷新任务');
  assert.ok(reload, 'manual reload exists');
  assert.equal(reload.props.disabled, false, 'quiet read does not disable manual reload');
  assert.equal(runtime.click(reload), true);
  await runtime.settle(4);
  assert.equal(listCalls, listBefore + 1, 'manual refresh never overlaps the in-flight quiet read in parallel');

  quietGate.resolve(listOk(board, [task]));
  await runtime.settle(16);
  assert.equal(listCalls, listBefore + 2, 'manual refresh issues a fresh list read after quiet read settles');
  assert.ok(getCalls > getBefore, 'manual refresh also issues a fresh detail read');
  assert.match(runtime.text(), /任务详情 · 手动刷新后的详情/);
  assert.equal(byAria(runtime, '刷新任务').props.disabled, false);
});

test('x.active=false 停止定时器并只 abort quiet 读；隐藏时 linkLost 仍撤防；恢复可见立即 quiet 刷新', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const board = makeBoard();
  const task = makeTask({ id: 'task-vis', title: '可见性任务', status: 'running' });
  const quietGate = Promise.withResolvers(), manualGate = Promise.withResolvers();
  let mode = 'normal', listCalls = 0, quietSignal, manualSignal;
  const { api } = makeApi({
    board, tasks: [task],
    onStudio: async (request, signal) => {
      if (request.action === 'taskList') {
        listCalls += 1;
        if (mode === 'quiet') {
          mode = 'normal';
          quietSignal = signal;
          return quietGate.promise;
        }
        if (mode === 'manual') {
          mode = 'hold-manual';
          manualSignal = signal;
          return manualGate.promise;
        }
        return listOk(board, [task]);
      }
      if (request.action === 'taskGet') return getOk(board, task);
      return undefined;
    },
  });
  const mount = mountActiveTasks(t, { api, board, pollMs: 100, active: true });
  const { runtime } = mount;
  await runtime.settle(8);
  assert.equal(listCalls, 1);

  mode = 'quiet';
  t.mock.timers.tick(100);
  await runtime.settle(3);
  assert.equal(listCalls, 2, 'quiet poll list request is in flight');
  assert.ok(quietSignal && !quietSignal.aborted);

  mount.setActive(false);
  await runtime.settle(4);
  assert.equal(quietSignal.aborted, true, 'leaving active aborts in-flight quiet list read');
  const hiddenCount = listCalls;
  t.mock.timers.tick(5000);
  await runtime.settle(4);
  assert.equal(listCalls, hiddenCount, 'active=false stops taskList polling timer');

  // Manual non-quiet read while hidden, then linkLost: linkLost effect must still run and abort requests.
  mode = 'manual';
  const beforeManual = listCalls;
  assert.equal(runtime.click(byAria(runtime, '刷新任务')), true);
  await runtime.settle(4);
  assert.equal(listCalls, beforeManual + 1, 'manual click while hidden started a list read for linkLost abort verification');
  assert.equal(manualSignal.aborted, false, 'non-quiet read is not aborted by quiet visibility cleanup');

  const discText = translator(api, 'zh')('TasksDisconnected');
  mount.setIssue({ code: 'DISCONNECTED' });
  await runtime.settle(4);
  assert.match(runtime.text(), new RegExp(discText), 'linkLost UI effect runs even when active=false');
  assert.equal(manualSignal.aborted, true, 'linkLost effect still aborts in-flight requests while hidden');

  quietGate.resolve(listOk(board, [task]));
  manualGate.resolve(listOk(board, [task]));
  await runtime.settle(6);

  mount.setIssue(null);
  await runtime.settle(4);
  assert.equal(listCalls, beforeManual + 1, 'reconnect while still inactive does not auto-read');

  const beforeResume = listCalls;
  mount.setActive(true);
  await runtime.settle(4);
  assert.equal(listCalls, beforeResume + 1, 'returning to active triggers one immediate quiet refresh');
});


test('隐藏不 abort taskStart 写请求或 UNCERTAIN 人工核对读，核对完成后正常解锁', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-unc-hide', title: '核对隐藏任务', status: 'paused' });
  const startGate = Promise.withResolvers(), checkDetailGate = Promise.withResolvers();
  let writeSignal, checkDetailSignal, holdWrite = true, holdCheckDetail = false;
  const { api } = makeApi({
    board, tasks: [task],
    onStudio: async (request, signal) => {
      if (request.action === 'taskStart') {
        if (holdWrite) {
          holdWrite = false;
          writeSignal = signal;
          return startGate.promise;
        }
        return undefined;
      }
      if (request.action === 'taskGet') {
        if (holdCheckDetail) {
          holdCheckDetail = false;
          checkDetailSignal = signal;
          return checkDetailGate.promise;
        }
        return getOk(board, task);
      }
      return undefined;
    },
  });
  const { runtime, setActive } = mountActiveTasks(t, { api, board, active: true });
  await runtime.settle(8);
  assert.equal(runtime.click(byAria(runtime, '查看任务 · 核对隐藏任务')), true);
  await runtime.settle(8);

  const button = label => runtime.buttons().find(node => runtime.textOf(node).trim() === label);
  assert.equal(runtime.click(button('发起任务')), true);
  await runtime.settle(3);
  const select = label => runtime.find(node => node.type === 'select' && node.props?.['aria-label'] === label);
  runtime.change(select('任务模板'), 'review_contract');
  await runtime.settle(3);
  runtime.change(select('选择合同'), 'c1');
  runtime.change(select('任务模型'), '0');
  const consentLabel = runtime.find(node => node.type === 'label' && runtime.textOf(node).includes('我明确同意用所选模型发起本次任务'));
  const consent = within(consentLabel, node => node.type === 'input')[0];
  runtime.change(consent, true);
  await runtime.settle(3);
  assert.equal(runtime.click(button('同意并开始')), true);
  await runtime.settle(3);
  assert.ok(writeSignal, 'taskStart write is in flight');

  setActive(false);
  await runtime.settle(4);
  assert.equal(writeSignal.aborted, false, 'hiding never aborts the taskStart write controller');

  startGate.reject(Object.assign(Error('network unknown'), { code: 'UNCERTAIN' }));
  await runtime.settle(10);
  const checkBtn = button('我已核对，刷新任务列表');
  assert.ok(checkBtn, 'UNCERTAIN lock is active after write settles');

  holdCheckDetail = true;
  assert.equal(runtime.click(checkBtn), true);
  await runtime.settle(8);
  assert.ok(checkDetailSignal, 'explicit check reached its detail read');

  setActive(true);
  await runtime.settle(2);
  setActive(false);
  await runtime.settle(4);
  assert.equal(checkDetailSignal.aborted, false, 'hiding does not abort UNCERTAIN verification detail read');

  checkDetailGate.resolve(getOk(board, task));
  await runtime.settle(10);
  assert.equal(button('我已核对，刷新任务列表'), undefined, 'verification completed and released UNCERTAIN lock');
  assert.equal(button('同意并开始')?.props.disabled, false, 'checked start form is submittable again');
});
