import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybookPanel, stageStateLabel } from '../../src/dshome/platform/studio/client/playbook.mjs';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { isHardIssueCode } from '../../src/dshome/platform/studio/views/model.mjs';
import { preview } from '../../src/dshome/platform/studio/client/preview.mjs';
import { createAssistantDrawer } from '../../src/dshome/platform/studio/client/assistant.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime, wait } from '../studio-tasks/runtime.mjs';

async function settleUntil(runtime, predicate, label = 'condition', timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await runtime.settle(3);
    runtime.flush();
    if (predicate()) return;
    await wait(10);
  }
  runtime.flush();
  if (!predicate()) throw new Error('timeout waiting for ' + label);
}

function fakeStorage() {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}

function makeBridge(runtime) {
  function Provider(props) { return props.children ?? null; }
  return {
    SessionProvider: Provider,
    renderSlot: name => runtime.h('div', { 'data-slot': name }),
    sessions: {
      retain: sid => ({ sessionId: sid, ready: Promise.resolve(), release() {} }),
      list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} },
    },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }), subscribe: () => () => {} } },
    openSession() { return null; },
  };
}

function basePbState() {
  return {
    ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
    activeStageKey: 's1', revision: 3, notice: null, error: null,
    stages: [
      { key: 's1', label: '立项规划', taskKey: 't1', nextKey: 's2', views: ['v1', 'v2'], outputTable: 'outputs', rowCount: 0, state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [{ key: 'a', label: '参考资料', count: 2 }] },
      { key: 's2', label: '撰写正文', taskKey: 't2', nextKey: 's3', views: ['v3'], outputTable: 'outputs', rowCount: 2, state: 'needs_review', taskId: 'task-2', taskStatus: 'awaiting_review', pendingProposals: 1, pendingItems: [{ proposalId: 'p_s2', summary: '第二章正文提案', creates: 1, updates: 0 }], canRun: false, runDisabledReason: '请先批准或处理本阶段待审提案', missingInputs: [], inputPreview: [] },
      { key: 's3', label: '审校定稿', taskKey: 't3', nextKey: null, views: ['v4'], outputTable: 'outputs', rowCount: 2, state: 'done', taskId: 'task-3', taskStatus: 'completed', pendingProposals: 0, pendingItems: [], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [] },
    ],
  };
}

test('PlaybookPanel 阶段网格点击、聚焦视图回调、全部视图切换、运行/托管/审批继续/停止 RPC', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  let pb = basePbState();
  const calls = [];
  const focusEvents = [];
  const api = {
    t: (_k, fb) => fb,
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus') return structuredClone(pb);
      if (req.action === 'playbookRun') return { ...structuredClone(pb), lastAction: { outcome: 'started', message: '已发起' }, notice: '已发起任务' };
      if (req.action === 'playbookDecide') return { ...structuredClone(pb), lastAction: { outcome: 'approve', approvedCount: 1 } };
      if (req.action === 'playbookStop') { pb = { ...pb, pipelineActive: false, mode: 'step' }; return { ...structuredClone(pb), lastAction: { outcome: 'stopped' } }; }
      throw new Error('unexpected ' + req.action);
    },
  };
  const runStageRef = { current: null };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, {
    api, board: { id: 'b-pb', revision: 3 }, selected: { contracts: ['c1'] }, locale: 'zh',
    onStageFocusChange: v => focusEvents.push(v), runStageRef,
  }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-panel'] === 'true')), 'panel mounted');

  assert.equal(runtime.all(n => typeof n.props?.['data-playbook-stage'] === 'string').length, 3);
  assert.ok(focusEvents.at(-1)?.keys && JSON.stringify(focusEvents.at(-1).keys) === JSON.stringify(['v1', 'v2']), 'initial focus reports stage views filter');

  runtime.click(runtime.find(n => n.props?.['data-playbook-stage'] === 's2'));
  await settleUntil(runtime, () => focusEvents.at(-1)?.stageKey === 's2', 'click stage s2 focuses s2');
  assert.deepEqual(focusEvents.at(-1).keys, ['v3']);

  // Approve & next stage button on needs_review stage s2.
  runtime.click(runtime.find(n => n.props?.['data-playbook-approve-next'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookDecide' && c.stageKey === 's2' && c.continueNext === true && c.decision === 'approve'), 'approve-next RPC sent');

  const decision = calls.find(c => c.action === 'playbookDecide');
  assert.equal(decision.expectedRevision, pb.revision);
  assert.equal(decision.taskId, pb.stages[1].taskId);
  assert.deepEqual(decision.proposalIds, pb.stages[1].pendingItems.map(item => item.proposalId));

  // Switch back to s1 (canRun true) for run/auto buttons.
  runtime.click(runtime.find(n => n.props?.['data-playbook-stage'] === 's1'));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-playbook-run-stage'] === 's1') && !runtime.find(n => n.props?.['data-playbook-run-stage'] === 's1').props.disabled, 's1 run button enabled');
  runtime.click(runtime.find(n => n.props?.['data-playbook-run-stage'] === 's1'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 's1' && c.mode === 'step' && c.consent === true && c.selected?.contracts?.[0] === 'c1'), 'manual step run RPC sent');

  runtime.click(runtime.find(n => n.props?.['data-playbook-run-auto'] === 's1'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 's1' && c.mode === 'auto' && c.consent === true), 'auto run RPC sent');

  // Toggle all views filter to null.
  runtime.click(runtime.find(n => n.props?.['data-playbook-view-toggle'] === 'true'));
  await settleUntil(runtime, () => focusEvents.at(-1)?.showAll === true && focusEvents.at(-1)?.keys === null, 'view toggle clears filter keys');

  // Empty view filter on stage switch while showAll remains until cell click resets showAll=false.
  runtime.click(runtime.find(n => n.props?.['data-playbook-stage'] === 's1'));
  await settleUntil(runtime, () => focusEvents.at(-1)?.showAll === false, 'stage cell click resets showAll');

  // runStageRef bridges to empty-state action.
  assert.equal(typeof runStageRef.current, 'function');
  runStageRef.current('s1', 'step');
  await settleUntil(runtime, () => calls.filter(c => c.action === 'playbookRun').length >= 3, 'runStageRef triggers playbookRun');

  assert.equal(runtime.inputs().length, 0, 'stage panel uses buttons only, zero input/select/textarea');
});

test('Desk 首屏：阶段面板在画布前渲染、默认只显示本阶段核心视图、空表卡片一键运行、可切全部视图', async t => {
  const def = validateDefinition({
    version: 3, name: '首屏阶段台',
    tables: [
      { key: 'items', label: '目标', primary: 'code', fields: [{ key: 'code', label: '编号', type: 'text' }, { key: 'title', label: '标题', type: 'text' }] },
      { key: 'refs', label: '参考', primary: 'code', fields: [{ key: 'code', label: '编号', type: 'text' }] },
      { key: 'outputs', label: '产物', primary: 'code', fields: [{ key: 'code', label: '编号', type: 'text' }, { key: 'body', label: '正文', type: 'text' }] },
    ],
    views: [
      { key: 'v_items', title: '目标视图', kind: 'table', table: 'items' },
      { key: 'v_refs', title: '参考视图', kind: 'table', table: 'refs' },
      { key: 'v_out', title: '产物视图', kind: 'table', table: 'outputs' },
      { key: 'v_items2', title: '目标卡片', kind: 'list', table: 'items' },
      ...Array.from({ length: 6 }, (_, i) => ({ key: 'v_extra' + i, title: '补充视图' + i, kind: 'table', table: i % 2 === 0 ? 'items' : 'refs' })),
    ],
    layout: { columns: 12, items: ['v_items', 'v_refs', 'v_out', 'v_items2', 'v_extra0', 'v_extra1', 'v_extra2', 'v_extra3', 'v_extra4', 'v_extra5'].map(view => ({ view, span: 6 })) },
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{ key: 'r1', label: '角色', instructions: '执行', grants: { read: [{ table: 'items', fields: ['code', 'title'] }], propose: { create: [{ table: 'outputs', fields: ['code', 'body'] }] } } }],
      tasks: [{ key: 't_a', label: '执行任务', role: 'r1', goal: '生成产物' }],
    },
    playbook: { stages: [{ key: 'st1', label: '第一步', taskKey: 't_a', views: ['v_items', 'v_refs'], outputTable: 'items' }] },
  });
  const board = {
    id: 'desk-pb-1', name: '首屏阶段台', revision: 1, project: '', archived: false, base: {},
    definition: def, data: { items: [], refs: [{ _id: 'r1', code: 'R1' }], outputs: [] }, bindings: {}, evidence: [],
  };
  const calls = [];
  const api = {
    t: (k, fb) => studioZh['studio' + k] ?? fb ?? k,
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus' || req.action === 'playbookRun') {
        return {
          ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
          activeStageKey: 'st1', revision: 1, notice: null, error: null,
          stages: [
            { key: 'st1', label: '第一步', taskKey: 't_a', nextKey: null, views: ['v_items', 'v_refs'], outputTable: 'items', rowCount: 0, state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [] },
            { key: 'st2', label: '第二步', taskKey: 't_a', nextKey: null, views: ['v_out'], outputTable: 'outputs', rowCount: 0, state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [] },
          ],
        };
      }
      if (req.action === 'scenarios') return { scenarios: [] };
      return { ok: true };
    },
  };
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const tr = key => studioZh['studio' + key] ?? key;
  const { Desk } = preview(runtime.React, controls(runtime.React), { playbookPollMs: 60000 });
  const s = { board, data: board.data, busy: '', stale: false, valid: true, changes: [], ui: { selected: {} }, scenario: null, instance: 1 };
  const tab = { read: () => s, set() {}, load() {}, action() {}, scenario() {}, applyScenario() {}, begin() {} };
  const x = { t: tr, tab, s, locale: 'zh', api, session: { open() {}, checkLifecycle: () => true, restore: async () => {} }, validity() {}, ask() {}, askLifecycle() {} };

  runtime.mount(runtime.h(Desk, { x }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-panel'] === 'true')), 'playbook panel on Desk');

  const els = runtime.elements();
  const pIdx = els.findIndex(n => n.props?.['data-playbook-panel'] === 'true');
  const cIdx = els.findIndex(n => n.props && 'data-desk-canvas' in n.props);
  const mIdx = els.findIndex(n => n.props && 'data-desk-meta' in n.props);
  assert.ok(pIdx > 0 && cIdx > pIdx && mIdx > cIdx, 'PlaybookPanel renders before business canvas and meta panels');

  const cards = () => runtime.all(n => n.props?.className === 'wsv-card');
  assert.equal(cards().length, 2, 'only focused stage views rendered by default, not all 10 views');
  assert.ok(cards().every(n => n.props['data-view'] === 'v_items' || n.props['data-view'] === 'v_refs'));
  assert.ok(runtime.find(n => n.props?.['data-stage-view-bar'] === 'true'), 'stage view bar shown instead of 35-item group nav');
  assert.equal(runtime.find(n => n.props?.['data-view-nav'] === 'true'), undefined, 'old table-group nav hidden during stage focus');

  const emptyBtn = runtime.find(n => n.props?.['data-empty-stage-run'] === 'v_items');
  assert.ok(emptyBtn, 'empty table view in focused stage shows run-stage button');
  assert.equal(emptyBtn.props.disabled, false);
  runtime.click(emptyBtn);
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 'st1' && c.mode === 'step'), 'empty state action starts stage task');

  runtime.click(runtime.find(n => n.props?.['data-playbook-view-toggle'] === 'true'));
  await settleUntil(runtime, () => cards().length === 10, 'toggle to All views resets stale first-group selection and shows all 10 cards');
  assert.ok(runtime.find(n => n.props?.['data-view-nav'] === 'true'), 'original group nav restored in All views mode');
  assert.equal(runtime.find(n => n.props?.['data-view-group'] === 'all')?.props['aria-pressed'], true, 'All chip active after switching from stage focus');
});

test('抽屉 UI 收敛：两行顶栏（切换+新对话同行）、三审批按钮、合并待办面板、自动批横幅与零 input 红线', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const storage = fakeStorage();
  const bridge = makeBridge(runtime);
  const snap = {
    sessionId: 'hs-ui-1', hostSession: true, status: 'bound', seq: 1, boardId: 'b-ui',
    cards: [
      { cardId: 'c-pend', kind: 'data', boardId: 'b-ui', baseRevision: 1, title: '待确认数据卡', summary: '改标题', status: 'pending', createdAt: 2, ops: [], hasRemove: false },
    ],
    approvalMode: 'data', linkageNotice: { text: '已自动写入 1 张确认卡', isError: false, at: 1 },
    trackedTasks: [
      { taskId: 'wt1', boardId: 'b-ui', templateKey: 't1', title: '助手任务1', status: 'awaiting_review', pendingProposals: 1, pendingItems: [{ proposalId: 'pr1', status: 'pending', summary: '任务提案1', baseRevision: 1, creates: 1, updates: 0, tables: ['t'], previews: [] }] },
    ],
    lastTaskCommit: null, context: { selected: {} },
  };
  const api = {
    t: (_k, fb) => fb,
    async studio(req) {
      if (req.action === 'assistantOpen' || req.action === 'assistantGet') return { ...structuredClone(snap), sessionId: req.sessionId ?? 'hs-ui-1' };
      return { ...structuredClone(snap), sessionId: req.sessionId };
    },
  };
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 60000, storage });
  runtime.mount(runtime.h(Drawer, {
    api, board: { ...basePbStateBoard(), id: 'b-ui' }, selected: {}, locale: 'zh', open: true,
    onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge,
  }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-todo-panel'] === 'true')), 'merged todo panel rendered');

  const modes = runtime.all(n => typeof n.props?.['data-assistant-approval-mode'] === 'string').map(n => n.props['data-assistant-approval-mode']);
  assert.deepEqual(modes, ['manual', 'data', 'all']);
  assert.equal(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data').props['aria-pressed'], true);

  const head = runtime.all(n => n.props?.className === 'wsc-asst-head')[0];
  assert.ok(head, 'head row present');
  assert.ok(head.children.some(ch => ch?.props?.['data-assistant-session-switcher-toggle'] === 'true'), 'switcher toggle in row 1');
  assert.ok(head.children.some(ch => ch?.props?.['data-assistant-new-chat'] === 'true'), 'New Chat button in same row 1');

  assert.equal(runtime.all(n => n.props?.['data-assistant-todo-panel'] === 'true').length, 1);
  assert.equal(runtime.all(n => n.props?.className === 'wsc-asst-cardsbox').length, 0, 'no separate tall cards box');
  assert.ok(runtime.find(n => n.props?.['data-assistant-cards'] === 'true'), 'cards inside merged todo panel');
  assert.ok(runtime.find(n => n.props?.['data-assistant-tasks'] === 'true'), 'tasks inside merged todo panel');
  assert.ok(String(runtime.textOf(runtime.find(n => n.props?.['data-assistant-linkage-notice'] === 'true'))).includes('已自动写入'));

  runtime.click(runtime.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true'));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-session-switcher'] === 'true')), 'dropdown opens over content');
  assert.equal(runtime.inputs().length, 0, 'dropdown open still zero input/select/textarea');

  runtime.click(runtime.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true'));
  runtime.click(runtime.find(n => n.props?.['data-todo-box-toggle'] === 'true'));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-tasks'] === 'true') === undefined, 'todo collapse hides inner tasks/cards');
  assert.ok(runtime.find(n => n.props?.['data-assistant-todo-panel'] === 'true'), 'merged panel shell remains for quick reopen');
  assert.equal(runtime.inputs().length, 0);
});

function basePbStateBoard() {
  const definition = validateDefinition({
    version: 3, name: '台', tables: [{ key: 't', label: 'T', primary: 'k', fields: [{ key: 'k', label: 'K', type: 'text' }] }],
    views: [{ key: 'v', title: 'V', kind: 'table', table: 't' }],
  });
  return { id: 'b-ui', name: '台', project: '', revision: 1, archived: false, definition, data: { t: [] }, bindings: {}, evidence: [] };
}

test('软公式提示（MISSING/INCOMPLETE）用中性 wsv-softnote 非告警样式，硬故障（DIV_ZERO）仍用 wsv-error 且提示条标硬故障', async t => {
  const def = validateDefinition({
    version: 3, name: '软提示样式台',
    tables: [{ key: 't', label: '表', primary: 'k', fields: [
      { key: 'k', label: '键', type: 'text' },
      { key: 'a', label: '未评分项', type: 'number' },
      { key: 'min_score', label: '最低分', type: 'number', formula: 'a' },
      { key: 'div_zero', label: '除零', type: 'number', formula: '1 / 0' },
    ] }],
    views: [{ key: 'v1', title: '表视图', kind: 'table', table: 't' }],
  });
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Views = createStudioViews(runtime.React);
  runtime.mount(runtime.h(Views, { definition: def, data: { t: [{ _id: 'r1', k: 'K1', a: null }] }, ui: { selected: {} }, locale: 'zh' }));
  await runtime.settle(3);
  runtime.flush();

  const softNotes = runtime.all(n => n.props?.className === 'wsv-softnote');
  const errNotes = runtime.all(n => n.props?.className === 'wsv-error');
  assert.ok(softNotes.length >= 2, 'soft MISSING/DIV_ZERO on formula cells classified properly (div_zero is hard, min_score soft): ' + softNotes.length);
  assert.ok(isHardIssueCode('DIV_ZERO') && !isHardIssueCode('MISSING') && !isHardIssueCode('INCOMPLETE'));
  assert.ok(softNotes.every(n => n.props.className !== 'wsv-error'));
  assert.ok(errNotes.some(n => runtime.textOf(n).includes('除数为零')), 'hard DIV_ZERO keeps red wsv-error');
  assert.ok(softNotes.some(n => runtime.textOf(n).includes('计算所需的值缺失')), 'soft MISSING text preserved');
  const probBox = runtime.find(n => typeof n.props?.className === 'string' && n.props.className.includes('wsv-problems'));
  assert.ok(probBox && probBox.props['data-hard-faults'] === true, 'hard fault details box flagged true when DIV_ZERO present');
});

test('软提示汇总条在无硬故障时 data-hard-faults=false，且阶段错误与通知同文案时只渲染一次', async t => {
  assert.equal(stageStateLabel('queued', 'zh'), '排队中');
  assert.equal(stageStateLabel('no_change', 'zh'), '无新提案');
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const msg = '阶段「文风」任务未完成（TIMEOUT），已停止自动推进并切回手动。';
  const api = {
    async studio(req) {
      if (req.action === 'playbookStatus') {
        return {
          ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
          activeStageKey: 's1', revision: 1, notice: msg, error: { code: 'TIMEOUT', message: msg, at: 1 },
          stages: [{ key: 's1', label: '文风', taskKey: 't', nextKey: null, views: [], outputTable: 'x', rowCount: 0, state: 'error', taskId: 't1', taskStatus: 'failed', pendingProposals: 0, pendingItems: [], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [] }],
        };
      }
      return { ok: true };
    },
  };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'b1', revision: 1 }, selected: {}, locale: 'zh' }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'error')), 'single error status rendered');
  const panelText = runtime.textOf(runtime.find(n => n.props?.['data-playbook-panel'] === 'true'));
  const occurrences = panelText.split(msg).length - 1;
  assert.equal(occurrences, 1, 'identical error and notice message rendered only once, got ' + occurrences);
  assert.equal(runtime.all(n => n.props?.['data-playbook-status'] === 'true').length, 1, 'at most one status block rendered');
});

test('软提示样式补充：纯 MISSING（无硬故障）汇总条 data-hard-faults=false 且单元格不渲染 wsv-error', async t => {
  const def = validateDefinition({
    version: 3, name: '纯软提示台',
    tables: [{ key: 't', label: '表', primary: 'k', fields: [
      { key: 'k', label: '键', type: 'text' }, { key: 'a', label: '分', type: 'number' },
      { key: 'mn', label: '最低分', type: 'number', formula: 'min(a, 100)' },
    ] }],
    views: [{ key: 'v1', title: '表视图', kind: 'table', table: 't' }],
  });
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Views = createStudioViews(runtime.React);
  runtime.mount(runtime.h(Views, { definition: def, data: { t: [{ _id: 'r1', k: 'K1', a: null }] }, ui: { selected: {} }, locale: 'zh' }));
  await runtime.settle(3);
  runtime.flush();
  assert.equal(runtime.all(n => n.props?.className === 'wsv-error').length, 0, 'pure soft MISSING never renders red wsv-error');
  assert.ok(runtime.all(n => n.props?.className === 'wsv-softnote').length >= 1);
  const probBox = runtime.find(n => typeof n.props?.className === 'string' && n.props.className.includes('wsv-problems'));
  assert.ok(probBox && probBox.props['data-hard-faults'] === false, 'data-hard-faults=false when only soft issues');
});

test('PlaybookPanel 非线性扩展：锁定目标条、分支提示与轮次、环路暂停两键操作、no_change 走 resolvedNextKey', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const pb = basePbState();
  pb.stages[0] = { ...pb.stages[0], state: 'no_change', taskStatus: 'completed', canRun: true, nextKey: 's2', resolvedNextKey: 's3', branchTargets: ['s3'], visits: 2 };
  pb.targets = [{ table: 'jobs', tableLabel: '工作对象', ids: ['j1'], labels: ['J-NEW'] }];
  pb.loopPause = { fromStageKey: 's1', attemptedStageKey: 's3', visits: 3, maxVisits: 3 };
  pb.notice = '阶段「审校定稿」在本链已运行 3 次（上限 3），已暂停自动推进防循环并切回手动。';
  const calls = [];
  const api = {
    t: (_k, fb) => fb,
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus') return structuredClone(pb);
      if (req.action === 'playbookRun') return { ...structuredClone(pb), lastAction: { outcome: 'started', message: 'ok' } };
      if (req.action === 'playbookStop') { pb.loopPause = null; return { ...structuredClone(pb), lastAction: { outcome: 'stopped' } }; }
      throw new Error('unexpected ' + req.action);
    },
  };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'b-pb', revision: 3 }, selected: {}, locale: 'zh' }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'loop')), 'loop pause status rendered');
  const ctxText = runtime.textOf(runtime.find(n => n.props?.['data-playbook-context'] === 'true'));
  assert.ok(ctxText.includes('J-NEW') && ctxText.includes('分支可去'), 'targets and branch hints merged into single context line: ' + ctxText);
  assert.equal(runtime.all(n => n.props?.['data-playbook-context'] === 'true').length, 1);
  assert.match(runtime.text(), /第2轮/);
  assert.equal(runtime.find(n => n.props?.['data-playbook-next-stage'])?.props['data-playbook-next-stage'], 's3', 'no_change next button uses resolvedNextKey s3 over static nextKey s2');

  runtime.click(runtime.find(n => n.props?.['data-playbook-loop-continue'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 's3' && c.mode === 'auto') && !runtime.find(n => n.props?.['data-playbook-loop-continue'] === 'true')?.props?.disabled, 'loop continue RPC sent and idle');

  runtime.click(runtime.find(n => n.props?.['data-playbook-next-stage']));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 's3' && c.mode === 'step') && !runtime.find(n => n.props?.['data-playbook-next-stage'])?.props?.disabled, 'no_change resolvedNextKey click sends step run and idle');

  runtime.click(runtime.find(n => n.props?.['data-playbook-loop-dismiss'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookStop') && !runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'loop'), 'loop dismiss calls stop and clears loop status');
  assert.equal(runtime.inputs().length, 0);
});

test('PlaybookPanel dirty 锁定：未保存时禁运行/托管/批准（含 runStageRef 与按钮回调守卫），提示明确，驳回/停止/聚焦仍可用', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const pb = basePbState();
  pb.stages[0] = { ...pb.stages[0], state: 'idle', canRun: true, taskStatus: null, taskId: null };
  const calls = [];
  const focusEvents = [];
  const api = {
    t: (_k, fb) => fb,
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus') return structuredClone(pb);
      return structuredClone(pb);
    },
  };
  const runStageRef = { current: null };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'b-dirty', revision: 3 }, selected: {}, locale: 'zh', dirty: true, runStageRef, onStageFocusChange: v => focusEvents.push(v) }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'dirty')), 'dirty hint rendered');
  assert.equal(runtime.all(n => n.props?.['data-playbook-status'] === 'true').length, 1, 'dirty produces exactly one status block');
  assert.equal(runtime.find(n => n.props?.['data-playbook-run-stage'])?.props?.disabled, true, 'run stage disabled when dirty');
  assert.equal(runtime.find(n => n.props?.['data-playbook-run-auto'])?.props?.disabled, true, 'run auto disabled when dirty');
  assert.match(runtime.text(), /只读取已保存的工作台数据/);

  // Imperative bridge / ref path must also be guarded.
  runStageRef.current('s1', 'auto');
  await runtime.settle(5);
  assert.equal(calls.filter(c => c.action === 'playbookRun').length, 0, 'runStageRef imperative call blocked while dirty');

  // Stage focus switching still works while dirty.
  runtime.click(runtime.find(n => n.props?.['data-playbook-stage'] === 's2'));
  await settleUntil(runtime, () => focusEvents.at(-1)?.stageKey === 's2', 'stage focus still works while dirty');
  assert.equal(runtime.find(n => n.props?.['data-playbook-approve-only'])?.props?.disabled, true);
  assert.equal(runtime.find(n => n.props?.['data-playbook-approve-next'])?.props?.disabled, true);
  assert.equal(runtime.find(n => n.props?.['data-playbook-prop-approve'])?.props?.disabled, true);
  assert.equal(runtime.find(n => n.props?.['data-playbook-prop-reject'])?.props?.disabled, false, 'reject proposal remains enabled while dirty');

  // Direct onClick invocation bypassing disabled prop is still guarded.
  runtime.click(runtime.find(n => n.props?.['data-playbook-approve-only']));
  await runtime.settle(5);
  assert.equal(calls.filter(c => c.action === 'playbookDecide' && c.decision === 'approve').length, 0, 'approve decide blocked while dirty');

  runtime.click(runtime.find(n => n.props?.['data-playbook-prop-reject']));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookDecide' && c.decision === 'reject'), 'reject decide allowed while dirty');
  assert.equal(runtime.inputs().length, 0);
});

test('PlaybookPanel 自动批准开关与 stale_closed 单一状态提示：开关 RPC、aria-pressed 状态、失效关闭提示与一键重跑/关闭', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const pb = basePbState();
  pb.autoApprove = false;
  pb.stages[0] = { ...pb.stages[0], state: 'done', taskStatus: 'completed', canRun: true, pendingItems: [], pendingProposals: 0 };
  const calls = [];
  const api = {
    t: (_k, fb) => fb,
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus') return structuredClone(pb);
      if (req.action === 'playbookAutoApprove') {
        pb.autoApprove = req.enabled === true;
        return { ...structuredClone(pb), lastAction: { outcome: pb.autoApprove ? 'auto_approve_on' : 'auto_approve_off', message: 'ok' } };
      }
      if (req.action === 'playbookDecide') {
        return { ...structuredClone(pb), stages: pb.stages.map(s => s.key === 's2' ? { ...s, canRun: true } : s), lastAction: { outcome: 'stale_closed', approvedCount: 0, staleClosedCount: 1, message: '所选提案基于旧版本已无法直接落表，已关闭 1 项失效提案。本阶段已解锁，请点击「按最新版本重新生成本阶段」。' } };
      }
      if (req.action === 'playbookRun') return { ...structuredClone(pb), lastAction: { outcome: 'started', message: '已发起' } };
      return structuredClone(pb);
    },
  };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'b-aa', revision: 3 }, selected: {}, locale: 'zh' }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-auto-approve'] === 'true')), 'autoApprove toggle rendered');
  const tg0 = runtime.find(n => n.props?.['data-playbook-auto-approve'] === 'true');
  assert.equal(tg0.props['aria-pressed'], false);
  assert.match(runtime.text(), /自动批准提案：关/);

  runtime.click(tg0);
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookAutoApprove' && c.enabled === true) && runtime.find(n => n.props?.['data-playbook-auto-approve'])?.props['aria-pressed'] === true, 'autoApprove toggled on');

  // Trigger stale_closed via decideStage path (use needs_review state on s2 then click approve only).
  runtime.click(runtime.find(n => n.props?.['data-playbook-stage'] === 's2'));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-approve-only'])), 's2 proposals shown');
  runtime.click(runtime.find(n => n.props?.['data-playbook-approve-only']));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'stale')), 'stale_closed status rendered');
  assert.match(runtime.text(), /本阶段已解锁/);
  assert.equal(runtime.all(n => n.props?.['data-playbook-status'] === 'true').length, 1, 'stale status replaces other status blocks instead of stacking');

  runtime.click(runtime.find(n => n.props?.['data-playbook-stale-dismiss'] === 'true'));
  await settleUntil(runtime, () => !runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'stale'), 'stale status dismissed locally');

  runtime.click(runtime.find(n => n.props?.['data-playbook-approve-only']));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'stale')), 'stale status rendered again');
  runtime.click(runtime.find(n => n.props?.['data-playbook-stale-rerun'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'playbookRun' && c.stageKey === 's2' && c.mode === 'step'), 'stale rerun button sends step run for stage');
  assert.equal(runtime.inputs().length, 0);
});

test('U1 开关操作成功后，较早发出的状态查询不能覆盖新状态', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  const review = { key: 'review', label: 'Review', taskKey: 'review_contract' };
  const snapshot = {
    supported: true, mode: 'step', autoApprove: false, activeStageKey: review.key,
    stages: [{ ...review, state: 'idle', canRun: true, views: [] }],
  };
  const delayed = Promise.withResolvers();
  let reads = 0;
  const api = {
    async studio(req) {
      if (req.action === 'playbookStatus') return ++reads === 1 ? { ...snapshot, revision: 1 } : delayed.promise;
      assert.equal(req.action, 'playbookAutoApprove');
      return { ...snapshot, revision: 2, autoApprove: req.enabled };
    },
  };
  const panel = revision => runtime.h(Panel, { api, board: { id: 'board', revision } });
  const toggle = () => runtime.find(n => n.props?.['data-playbook-auto-approve'] === 'true');
  runtime.mount(panel(1));
  await runtime.settle();
  runtime.update(panel(2));
  assert.equal(reads, 2);
  assert.ok(runtime.click(toggle()));
  await runtime.settle();
  assert.equal(toggle().props['aria-pressed'], true);
  delayed.resolve({ ...snapshot, revision: 2 });
  await runtime.settle();
  assert.equal(toggle().props['aria-pressed'], true);
});

function mountPanel(t, reply, selected = {}) {
  const ui = createRuntime();
  t.after(() => ui.unmount());
  const Panel = createPlaybookPanel(ui.React, controls(ui.React), { pollMs: 60000 });
  const calls = [];
  const api = { studio: req => { calls.push(req); return reply(req); } };
  const panel = (selection, id = 'board') => ui.h(Panel, { api, board: { id, revision: 3 }, selected: selection });
  ui.mount(panel(selected));
  const find = (name, value = 'true') => ui.find(n => n.props?.['data-playbook-' + name] === value);
  return { ui, calls, find, change: (...args) => ui.update(panel(...args)) };
}

test('切换所选行立即刷新预览，旧查询迟到不能替换新目标，未核对前禁运行', async t => {
  const next = Promise.withResolvers();
  const reply = req => {
    if (req.selected.contracts[0] === 'b') return next.promise;
    const pb = basePbState();
    pb.stages[0].inputPreview[0].labels = [req.selected.contracts[0]];
    return pb;
  };
  const { ui, find, change, calls } = mountPanel(t, reply, { contracts: ['a'] });
  await ui.settle();
  change({ contracts: ['b'] });
  assert.equal(find('run-stage', 's1').props.disabled, true);
  assert.deepEqual(calls.at(-1).selected.contracts, ['b']);
  change({ contracts: ['c'] });
  await ui.settle();
  next.resolve(basePbState());
  await ui.settle();
  assert.match(ui.text(), /（c）/);
  ui.click(find('run-stage', 's1'));
  assert.equal(calls.at(-1).action, 'playbookRun');
  assert.deepEqual(calls.at(-1).selected.contracts, ['c']);
  assert.equal(calls.at(-1).expectedRevision, 3);
});

test('同版本多提案禁批量，单项审批只传本次选中的提案', async t => {
  const state = basePbState();
  const stage = state.stages[1];
  stage.pendingItems.push({ ...stage.pendingItems[0], proposalId: 'new', summary: '另一个提案' });
  stage.pendingProposals = 2;
  state.activeStageKey = stage.key;
  const { ui, find, calls } = mountPanel(t, () => structuredClone(state));
  await ui.settle();
  assert.match(ui.text(), /选择一份/);
  assert.equal(find('approve-only').props.disabled, true);
  assert.equal(find('approve-next').props.disabled, true);
  ui.click(find('prop-approve', 'new'));
  const decision = calls.at(-1);
  assert.equal(decision.action, 'playbookDecide');
  assert.equal(decision.taskId, stage.taskId);
  assert.equal(decision.proposalId, 'new');
  assert.equal(decision.proposalIds, undefined);
});

test('启动应答尚未返回也可以停止，停止后迟到的启动应答无效', async t => {
  const started = Promise.withResolvers();
  const { ui, calls, find } = mountPanel(t, req => req.action === 'playbookRun' ? started.promise : basePbState());
  await ui.settle();
  ui.click(find('run-auto', 's1'));
  await ui.settle();
  assert.equal(calls.at(-1).action, 'playbookRun');
  assert.equal(find('stop').props.disabled, false);
  ui.click(find('stop'));
  assert.equal(calls.at(-1).action, 'playbookStop');
  await ui.settle();
  started.resolve({ ...basePbState(), pipelineActive: true, mode: 'auto' });
  await ui.settle();
  assert.ok(find('mode-label', 'step'));
  assert.equal(find('stop').props.disabled, true);
});

test('阶段面板标明关闭过期提案，多份当前提案只允许逐项确认', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const state = basePbState();
  state.activeStageKey = 's2';
  const stage = state.stages[1];
  const [item] = stage.pendingItems;
  stage.stalePendingCount = 1;
  stage.pendingProposals = 3;
  stage.pendingItems = [2, 3, 3].map((baseRevision, index) => ({ ...item, proposalId: 'p' + index, baseRevision }));
  const calls = [];
  const api = { async studio(req) { calls.push(req); return structuredClone(state); } };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'b-choice', revision: 3 } }));
  const approve = id => runtime.find(node => node.props?.['data-playbook-prop-approve'] === id);
  await settleUntil(runtime, () => approve('p0'));
  assert.match(runtime.text(), /关闭过期提案/);
  assert.match(runtime.text(), /选择一份/);
  for (const attr of ['data-playbook-approve-only', 'data-playbook-approve-next']) {
    assert.equal(runtime.find(node => node.props?.[attr])?.props.disabled, true);
  }
  runtime.click(approve('p2'));
  await settleUntil(runtime, () => calls.some(req => req.action === 'playbookDecide'));
  const [decision] = calls.filter(req => req.action === 'playbookDecide');
  assert.equal(decision.proposalId, 'p2');
  assert.equal(decision.proposalIds, undefined);
  assert.equal(decision.taskId, stage.taskId);
  assert.equal(decision.expectedRevision, 3);
});

test('紧急停止时阻止运行、批准和开启自动批准，保留驳回和关闭开关', async t => {
  for (const autoApprove of [false, true]) {
    const state = { ...basePbState(), halted: true, autoApprove };
    const { ui, calls, find } = mountPanel(t, () => structuredClone(state));
    await ui.settle();
    assert.match(ui.text(), /已紧急停止.*任务面板.*解除/);
    for (const key of ['run-stage', 'run-auto']) {
      const btn = find(key, 's1');
      assert.equal(btn.props.disabled, true);
      btn.props.onClick();
    }
    ui.click(find('stage', 's2'));
    await ui.settle();
    for (const btn of [find('approve-only'), find('approve-next'), find('prop-approve', 'p_s2')]) {
      assert.equal(btn.props.disabled, true);
      btn.props.onClick();
    }
    const toggle = find('auto-approve');
    assert.equal(toggle.props.disabled, !autoApprove);
    toggle.props.onClick();
    await ui.settle();
    assert.deepEqual(calls.filter(c => c.action !== 'playbookStatus').map(c => [c.action, c.enabled]),
      autoApprove ? [['playbookAutoApprove', false]] : []);
    assert.ok(ui.click(find('prop-reject', 'p_s2')));
    assert.equal(calls.at(-1).decision, 'reject');
  }
});

test('停止和自动批准携带本次预览的选行与阶段，途中选行改变必须重新核对', async t => {
  for (const action of ['playbookAutoApprove', 'playbookStop']) {
    const command = Promise.withResolvers(), refresh = Promise.withResolvers();
    const state = { ...basePbState(), pipelineActive: action === 'playbookStop' };
    const { ui, calls, find, change } = mountPanel(t, req => {
      if (req.action === action) return command.promise;
      return req.selected.contracts[0] === 'B' ? refresh.promise : structuredClone(state);
    }, { contracts: ['A'] });
    await ui.settle();
    assert.ok(ui.click(find(action === 'playbookStop' ? 'stop' : 'auto-approve')));
    assert.deepEqual(calls.at(-1).selected, { contracts: ['A'] });
    assert.equal(calls.at(-1).focusStageKey, 's1');
    change({ contracts: ['B'] });
    command.resolve(basePbState());
    await ui.settle();
    assert.equal(calls.at(-1).action, 'playbookStatus');
    assert.deepEqual(calls.at(-1).selected, { contracts: ['B'] });
    assert.equal(find('run-stage', 's1').props.disabled, true);
    refresh.resolve(basePbState());
    await ui.settle();
    assert.ok(ui.click(find('run-stage', 's1')));
    assert.deepEqual(calls.at(-1).selected, { contracts: ['B'] });
  }
});

test('失效应答迟到时，重跑按钮只属于原阶段', async t => {
  const pending = Promise.withResolvers();
  const state = basePbState();
  const { ui, find, calls } = mountPanel(t, req => req.action === 'playbookDecide' ? pending.promise : structuredClone(state));
  await ui.settle();
  ui.click(find('stage', 's2'));
  await ui.settle();
  assert.ok(ui.click(find('prop-approve', 'p_s2')));
  ui.click(find('stage', 's3'));
  await ui.settle();
  Object.assign(state.stages[1], { state: 'paused', canRun: true, pendingProposals: 0, pendingItems: [] });
  pending.resolve({ ...state, lastAction: { outcome: 'stale_closed', message: '已关闭过期提案。' } });
  await ui.settle();
  assert.equal(find('stale-rerun'), undefined);
  ui.click(find('stage', 's2'));
  await ui.settle();
  assert.ok(ui.click(find('stale-rerun')));
  assert.equal(calls.at(-1).stageKey, 's2');
});
