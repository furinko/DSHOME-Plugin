import test from 'node:test';
import assert from 'node:assert/strict';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import {
  makeBoard, makeTask, makeRun, makeProposal, makeApi, mountTasks,
} from './fixtures.mjs';

const taskButton = (runtime, label) => runtime.buttons().find(node => runtime.textOf(node).trim() === label);
const selectAria = (runtime, label) => runtime.find(node => node.type === 'select' && node.props['aria-label'] === label);
function within(node, predicate) {
  const out = [];
  (function walk(value) {
    if (value == null || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value.type && predicate(value)) out.push(value);
    walk(value.children);
  })(node);
  return out;
}
function checkbox(runtime, text) {
  const label = runtime.find(node => node.type === 'label'
    && String(node.props.className || '').includes('wsc-check')
    && runtime.textOf(node).includes(text));
  return label ? within(label, node => node.type === 'input')[0] : undefined;
}

test('template list is expanded by default and per-template start preselects template without bypassing gates', async t => {
  const board = makeBoard();
  const { api, calls } = makeApi({ board, tasks: [] });
  const { runtime } = mountTasks(t, { board, api, pollMs: 1000 });
  await runtime.settle();

  const details = runtime.find(node => node.type === 'details' && node.props['aria-label'] === '任务模板');
  assert.ok(details, 'templates details exist');
  assert.equal(details.props.open, true, 'templates details open by default');

  const startButtons = () => runtime.buttons().filter(node => runtime.textOf(node).trim() === '发起此任务');
  assert.equal(startButtons().length, 2);
  assert.ok(startButtons().every(node => node.props.disabled === false));

  runtime.click(startButtons()[1]);
  await runtime.settle();
  assert.equal(selectAria(runtime, '任务模板').props.value, 'plan_restock');
  assert.equal(selectAria(runtime, '任务模型').props.value, '', 'model is never preselected');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'start disabled before model and consent');

  runtime.change(selectAria(runtime, '任务模型'), '0');
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'model selection alone is not consent');
  const consentBox = checkbox(runtime, '我明确同意用所选模型发起本次任务');
  assert.ok(consentBox);
  runtime.change(consentBox, true);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false, 'restock template with model and consent is ready');
  assert.equal(calls.filter(request => request.action === 'taskStart').length, 0, 'preselecting never auto-starts a run');

  runtime.click(startButtons()[0]);
  await runtime.settle();
  assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'switching template revokes prior consent');
  assert.equal(selectAria(runtime, '选择合同').props.value, '', 'input selection resets per template');

  runtime.change(selectAria(runtime, '选择合同'), 'c1');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  assert.equal(calls.filter(request => request.action === 'taskStart').length, 0);
});

test('UNCERTAIN start lock disables per-template start buttons and direct clicks cannot clear lock or switch template', async t => {
  const board = makeBoard({ revision: 1 });
  const { api, calls } = makeApi({
    board, tasks: [],
    onStudio: async request => {
      if (request.action === 'taskStart') throw Object.assign(new Error('network lost after accept'), { code: 'UNCERTAIN' });
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api, pollMs: 1000 });
  await runtime.settle();

  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  runtime.change(selectAria(runtime, '任务模板'), 'review_contract');
  await runtime.settle();
  runtime.change(selectAria(runtime, '选择合同'), 'c1');
  await runtime.settle();
  runtime.change(selectAria(runtime, '任务模型'), '0');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  runtime.click(taskButton(runtime, '同意并开始'));
  await runtime.settle();
  assert.equal(calls.filter(request => request.action === 'taskStart').length, 1);
  assert.match(runtime.text(), /\[UNCERTAIN\]/);

  const labels = ['发起此任务 · 审阅合同并起草报告', '发起此任务 · 制定补货计划'];
  for (const label of labels) {
    const button = runtime.buttonAria(label);
    assert.ok(button, `${label} exists`);
    assert.equal(button.props.disabled, true, `${label} disabled while UNCERTAIN`);
    assert.equal(runtime.click(button), false);
    button.props.onClick();
    await runtime.settle();
    assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract', `template unchanged after direct ${label} handler`);
    assert.equal(selectAria(runtime, '选择合同').props.value, 'c1', `input selection preserved after direct ${label} handler`);
    assert.match(runtime.text(), /\[UNCERTAIN\]/, 'lock still visible after direct handler');
  }
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract', 'template not switched while locked');
  assert.equal(selectAria(runtime, '选择合同').props.value, 'c1', 'input selection preserved while locked');
  assert.match(runtime.text(), /\[UNCERTAIN\]/, 'lock alert still visible');
  assert.equal(calls.filter(request => request.action === 'taskStart').length, 1);
});

test('board overview surfaces pending and uncertain proposal counts and jumps to first review task', async t => {
  const board = makeBoard();
  const plain = makeTask({ id: 'task-plain', title: '已完成无提案任务', status: 'completed', proposals: [] });
  const reviewA = makeTask({ id: 'task-review-a', title: '合同审阅甲', status: 'awaiting_review', proposals: [] });
  reviewA.proposals = [makeProposal(reviewA, { id: 'p-a1', status: 'pending' })];
  const reviewB = makeTask({
    id: 'task-review-b', title: '补货任务乙', templateKey: 'plan_restock', roleKey: 'replenishment_planner',
    status: 'awaiting_review', proposals: [],
  });
  reviewB.proposals = [makeProposal(reviewB, { id: 'p-b1', status: 'uncertain' })];

  const { api, calls } = makeApi({ board, tasks: [plain, reviewA, reviewB] });
  const { runtime } = mountTasks(t, { board, api, pollMs: 1000 });
  await runtime.settle();

  const banner = runtime.find(node => node.props?.['data-pending-overview'] === 'true');
  assert.ok(banner, 'overview banner rendered');
  const bannerText = runtime.textOf(banner);
  assert.ok(bannerText.includes('待人工批准提案：1 项'), bannerText);
  assert.ok(bannerText.includes('待对账（结果未确认）：1 项'), bannerText);
  assert.doesNotMatch(bannerText, /%[a-z]+%/);

  const before = calls.filter(request => request.action === 'taskGet' && request.taskId === 'task-review-a').length;
  const jump = runtime.buttonAria('查看待处理任务');
  assert.ok(jump && jump.props.disabled === false);
  runtime.click(jump);
  await runtime.settle();
  const after = calls.filter(request => request.action === 'taskGet' && request.taskId === 'task-review-a').length;
  assert.ok(after > before, 'jump loads the first task with pending/uncertain proposals');
  assert.ok(runtime.find(node => node.type === 'h4' && runtime.textOf(node).includes('合同审阅甲'))
    || runtime.textOf(runtime.find(node => node.props?.['data-tasks-panel'] === 'true')).includes('合同审阅甲'));
});

test('overview banner handles uncertain-only boards and stays hidden when nothing awaits review', async t => {
  const board = makeBoard();
  const uncertain = makeTask({ id: 'task-u-only', title: '仅待对账', status: 'awaiting_review', proposals: [] });
  uncertain.proposals = [makeProposal(uncertain, { id: 'p-u1', status: 'uncertain' })];
  const first = mountTasks(t, { board, api: makeApi({ board, tasks: [uncertain] }).api, pollMs: 1000 });
  await first.runtime.settle();
  const banner = first.runtime.find(node => node.props?.['data-pending-overview'] === 'true');
  assert.ok(banner);
  assert.match(first.runtime.textOf(banner), /待对账（结果未确认）：1 项/);
  assert.doesNotMatch(first.runtime.textOf(banner), /待人工批准提案：/);

  const done = makeTask({ id: 'task-done', status: 'completed', proposals: [] });
  const second = mountTasks(t, { board, api: makeApi({ board, tasks: [done] }).api, pollMs: 1000 });
  await second.runtime.settle();
  assert.equal(second.runtime.find(node => node.props?.['data-pending-overview'] === 'true'), undefined);
});

test('budget_exhausted LIMIT shows step/output limit label while OVER_BUDGET keeps budget label', async t => {
  const board = makeBoard();
  const limitTask = makeTask({
    id: 'task-limit', title: '步数上限任务', status: 'failed', proposals: [],
    runs: [makeRun({ id: 'run-limit', taskId: 'task-limit', status: 'budget_exhausted', error: { code: 'LIMIT' } })],
  });
  const budgetTask = makeTask({
    id: 'task-budget', title: '预算上限任务', status: 'failed', proposals: [],
    runs: [makeRun({ id: 'run-budget', taskId: 'task-budget', status: 'budget_exhausted', error: { code: 'OVER_BUDGET' } })],
  });
  const { api } = makeApi({ board, tasks: [limitTask, budgetTask] });
  const { runtime } = mountTasks(t, { board, api, pollMs: 1000 });
  await runtime.settle();

  const lastNotes = () => runtime.elements().filter(node => node.type === 'p' && runtime.textOf(node).startsWith(`${studioZh.studioTaskLastRun}:`));
  const limitCardNote = lastNotes().find(node => runtime.textOf(node).includes('达到步数或输出上限'));
  assert.ok(limitCardNote, `LIMIT card shows step/output label: ${lastNotes().map(node => runtime.textOf(node))}`);
  assert.doesNotMatch(runtime.textOf(limitCardNote), /预算耗尽/);
  const budgetCardNote = lastNotes().find(node => runtime.textOf(node).includes('预算耗尽'));
  assert.ok(budgetCardNote, 'OVER_BUDGET card keeps budget exhausted label');

  runtime.click(runtime.find(node => node.type === 'button' && node.props['aria-pressed'] !== undefined && runtime.textOf(node).includes('步数上限任务')));
  await runtime.settle();
  const runSummaries = () => runtime.elements().filter(node => node.type === 'summary' && runtime.textOf(node).includes('fixture / model-a'));
  assert.ok(runSummaries().length >= 1);
  assert.match(runtime.textOf(runSummaries().at(-1)), /达到步数或输出上限/);
  assert.doesNotMatch(runtime.textOf(runSummaries().at(-1)), /预算耗尽/);

  runtime.click(runtime.find(node => node.type === 'button' && node.props['aria-pressed'] !== undefined && runtime.textOf(node).includes('预算上限任务')));
  await runtime.settle();
  assert.match(runtime.textOf(runSummaries().at(-1)), /预算耗尽/);
});

test('reselecting an already-selected task via banner or card keeps detail visible instead of blanking it', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-same', title: '已选中审阅任务', status: 'awaiting_review', proposals: [] });
  task.proposals = [makeProposal(task, { id: 'p-same', status: 'pending' })];
  const { api } = makeApi({ board, tasks: [task] });
  const { runtime } = mountTasks(t, { board, api, pollMs: 1000 });
  await runtime.settle();

  runtime.click(runtime.buttonAria('查看任务 · 已选中审阅任务'));
  await runtime.settle();
  const approveBtn = () => taskButton(runtime, '批准…');
  assert.ok(approveBtn() && approveBtn().props.disabled === false, 'approve button visible after initial selection');

  const bannerBtn = runtime.buttonAria('查看待处理任务');
  assert.ok(bannerBtn && bannerBtn.props.disabled === false);
  runtime.click(bannerBtn);
  await runtime.settle();
  assert.ok(approveBtn() && approveBtn().props.disabled === false, 'detail still shows proposal after banner reselect');

  runtime.click(runtime.buttonAria('查看任务 · 已选中审阅任务'));
  await runtime.settle();
  assert.ok(approveBtn() && approveBtn().props.disabled === false, 'detail still shows proposal after card reselect');
});
