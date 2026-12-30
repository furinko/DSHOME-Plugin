import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { createAssistantDrawer } from '../../src/dshome/platform/studio/client/assistant.mjs';
import { createProjectPanel } from '../../src/dshome/platform/studio/client/projects.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { createRuntime, wait } from '../studio-tasks/runtime.mjs';
import { makeBoard, makeApi, mountTasks } from '../studio-tasks/fixtures.mjs';
import { demoDefinition, demoData, demoBoard, demoAssistantSnapshot } from '../ui-browser/fixture.mjs';

const tr = key => studioZh['studio' + key] ?? key;

function descendantsOf(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) descendantsOf(child, out); return out; }
  out.push(node);
  descendantsOf(node.children, out);
  return out;
}

async function settleUntil(runtime, predicate, label, limit = 80) {
  for (let i = 0; i < limit; i++) {
    runtime.flush();
    if (predicate()) return;
    await wait(2);
  }
  assert.ok(predicate(), label);
}

test('视图披露统一：全部收起/展开与可见名一致，aria-controls 指向隐藏目标，重渲染保留折叠', async t => {
  const def = demoDefinition();
  const data = demoData();
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  function Harness() {
    const [ui, setUi] = rt.React.useState({ selected: {} });
    return rt.h(Views, { definition: def, data, ui, onUiChange: setUi, locale: 'zh', onAction() {} });
  }
  rt.mount(rt.h(Harness));
  await rt.settle(4);

  const toolbar = rt.elements().find(n => n.props?.className === 'wsv-viewtools');
  assert.ok(toolbar);
  const tools = descendantsOf(toolbar).filter(n => n.type === 'button');
  assert.deepEqual(tools.map(button => rt.textOf(button)), ['收起全部', '展开全部']);
  assert.deepEqual(tools.map(button => button.props['aria-label']), ['收起全部视图', '展开全部视图']);
  assert.deepEqual(tools.map(button => button.props.title), ['收起全部视图', '展开全部视图']);
  for (const button of tools) {
    assert.equal(button.props['aria-label'].includes(rt.textOf(button)), true, 'visible label stays inside the accessible name');
    const grid = rt.elements().find(n => n.props?.id === button.props['aria-controls']);
    assert.ok(grid, 'toolbar controls an existing grid');
    assert.equal(grid.props.className, 'wsv-grid');
  }
  assert.equal(tools[0].props.disabled, false);
  assert.equal(tools[1].props.disabled, true, 'expand is disabled when every view is open');

  const fold = key => rt.find(n => n.props?.['data-view-collapse'] === key);
  const card = key => rt.find(n => n.props?.['data-view'] === key);
  const bodyOf = key => {
    const button = fold(key);
    const body = descendantsOf(card(key)).find(n => n.props?.id === button.props['aria-controls']);
    assert.ok(body, `${key}: fold button addresses its body`);
    return body;
  };
  for (const key of ['contracts_table', 'contracts_board', 'contracts_form', 'reports_table']) {
    assert.equal(fold(key).props['aria-expanded'], 'true');
    assert.equal(rt.textOf(fold(key)), '▾');
    const body = bodyOf(key);
    assert.equal(body.props.hidden, undefined);
    assert.equal(body.props.className, 'wsv-stack wsv-pad');
    assert.ok(body.children.length > 0, `${key}: open body mounts its content`);
  }

  // Collapse one view: its body stays as an addressed, hidden, empty target.
  rt.click(fold('reports_table')); rt.flush();
  assert.equal(fold('reports_table').props['aria-expanded'], 'false');
  assert.equal(rt.textOf(fold('reports_table')), '▸');
  assert.equal(fold('reports_table').props['aria-controls'], bodyOf('reports_table').props.id);
  const collapsedBody = bodyOf('reports_table');
  assert.equal(collapsedBody.props.hidden, true);
  assert.equal(collapsedBody.children.length, 0, 'collapsed body mounts no input, button or link');
  assert.equal(fold('reports_table').props.title, '展开此视图');
  assert.match(fold('reports_table').props['aria-label'], /^展开此视图 · 审阅报告$/);

  // An engine UI change re-renders the parent with new props: the fold survives.
  const search = rt.inputs().find(n => n.props.type === 'search' && String(n.props['aria-label']).includes('合同列表'));
  assert.ok(search);
  rt.change(search, 'C-1002');
  await rt.settle(3);
  assert.equal(fold('reports_table').props['aria-expanded'], 'false', 'collapse state survives a ui-driven re-render');
  assert.equal(bodyOf('reports_table').props.hidden, true);
  assert.ok(rt.text().includes('云服务年度采购'), 'the filter result rendered while the other view stayed collapsed');

  // Collapse all / expand all act on every rendered view and keep targets addressable.
  rt.click(tools[0]); rt.flush();
  const allCollapsed = rt.all(n => n.props?.['data-view-collapse'] !== undefined);
  assert.equal(allCollapsed.length, 4);
  assert.ok(allCollapsed.every(button => button.props['aria-expanded'] === 'false' && button.props['aria-controls']));
  assert.ok(allCollapsed.every(button => descendantsOf(card(button.props['data-view-collapse'])).find(n => n.props?.id === button.props['aria-controls'])?.props.hidden === true));
  const toolsAfter = descendantsOf(rt.elements().find(n => n.props?.className === 'wsv-viewtools')).filter(n => n.type === 'button');
  assert.deepEqual(toolsAfter.map(button => button.props.disabled), [true, false]);
  rt.click(toolsAfter[1]); rt.flush();
  assert.ok(rt.all(n => n.props?.['data-view-collapse'] !== undefined).every(button => button.props['aria-expanded'] === 'true'));
  assert.equal(bodyOf('reports_table').props.hidden, undefined);
});

test('助手抽屉披露：会话切换 ▸/▾、待办与卡片详情/权限 aria-controls 指向真实目标', async t => {
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const board = demoBoard();
  const snapshot = demoAssistantSnapshot();
  const retained = [];
  const hostBridge = {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      retain: (id, opts) => { retained.push(id); return { ready: Promise.resolve(), release() {} }; },
    },
  };
  const storage = { data: new Map(), getItem(key) { return this.data.get(key) ?? null; }, setItem(key, value) { this.data.set(key, String(value)); } };
  const api = {
    t: (_key, fallback) => fallback ?? '',
    available: () => true,
    async studio(req) {
      if (req.action === 'assistantOpen' || req.action === 'assistantGet') return structuredClone(snapshot);
      throw Error('unexpected ' + req.action);
    },
  };
  const Drawer = createAssistantDrawer(rt.React, controls(rt.React), { pollMs: 60000, storage });
  rt.mount(rt.h(Drawer, { api, board, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge }));
  await settleUntil(rt, () => rt.find(n => n.props?.['data-assistant-todo-panel']), 'todo panel appears with a bound session');
  assert.deepEqual(retained, ['hs-demo-1']);

  const byId = id => rt.elements().find(n => n.props?.id === id);
  const switcher = () => rt.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true');
  assert.equal(switcher().props['aria-expanded'], false);
  assert.equal(rt.textOf(switcher()).endsWith('▸'), true, 'collapsed session switcher points right like other disclosures');
  const switcherId = switcher().props['aria-controls'];
  assert.ok(switcherId);
  assert.equal(byId(switcherId)?.props.hidden, true, 'closed dropdown target exists and is hidden');
  rt.click(switcher()); await rt.settle(3);
  assert.equal(switcher().props['aria-expanded'], true);
  assert.equal(rt.textOf(switcher()).endsWith('▾'), true, 'expanded session switcher points down');
  assert.equal(byId(switcherId)?.props.hidden, undefined);
  assert.equal(byId(switcherId)?.props['data-assistant-session-switcher'], 'true');
  rt.click(switcher()); await rt.settle(3);
  assert.equal(rt.textOf(switcher()).endsWith('▸'), true);

  const todoToggle = () => rt.find(n => n.props?.['data-todo-box-toggle'] === 'true');
  assert.equal(todoToggle().props['aria-expanded'], true);
  assert.equal(rt.textOf(todoToggle()), '▾');
  const todoId = todoToggle().props['aria-controls'];
  assert.ok(todoId);
  const todoBody = byId(todoId);
  assert.ok(todoBody && todoBody.props.hidden === undefined);
  assert.ok(descendantsOf(todoBody).some(n => n.props?.['data-assistant-card'] === 'card-demo-1'), 'todo body holds the cards');
  rt.click(todoToggle()); rt.flush();
  assert.equal(todoToggle().props['aria-expanded'], false);
  assert.equal(rt.textOf(todoToggle()), '▸');
  assert.equal(byId(todoId).props.hidden, true);
  assert.equal(byId(todoId).children.length, 0, 'collapsed todo body mounts no focusable content');
  rt.click(todoToggle()); rt.flush();
  assert.equal(byId(todoId).props.hidden, undefined);

  const detailToggle = () => descendantsOf(rt.find(n => n.props?.['data-assistant-card'] === 'card-demo-1')).find(n => n.type === 'button' && (rt.textOf(n) === '查看详情' || rt.textOf(n) === '收起详情'));
  assert.equal(detailToggle().props['aria-expanded'], false);
  const detailId = detailToggle().props['aria-controls'];
  assert.ok(detailId);
  assert.equal(byId(detailId)?.props.hidden, true);
  rt.click(detailToggle());
  await settleUntil(rt, () => rt.find(n => n.type === 'button' && rt.textOf(n) === '收起详情'), 'detail request starts');
  rt.click(detailToggle()); rt.flush();
  assert.equal(detailToggle().props['aria-expanded'], false);
  assert.equal(byId(detailId).props.hidden, true);
  assert.equal(byId(detailId).children.length, 0);

  const execToggle = () => descendantsOf(rt.find(n => n.props?.['data-assistant-card'] === 'card-demo-1')).find(n => n.props?.['data-assistant-exec-toggle'] === 'card-demo-1');
  assert.equal(execToggle().props['aria-expanded'], false);
  const execId = execToggle().props['aria-controls'];
  assert.ok(execId);
  assert.equal(byId(execId)?.props.hidden, true);
  rt.click(execToggle()); rt.flush();
  assert.equal(execToggle().props['aria-expanded'], true);
  assert.equal(byId(execId)?.props.hidden, undefined);
  assert.ok(rt.textOf(byId(execId)).includes('合同审阅员'), 'expanded permissions show the real execution summary');
});

test('助手会话切换 aria-controls：加载中、无会话与有会话三态引用一致', async t => {
  const board = demoBoard();
  const snapshot = demoAssistantSnapshot();
  const hostBridge = {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      retain: () => ({ ready: Promise.resolve(), release() {} }),
    },
  };
  const mountState = async studio => {
    const rt = createRuntime();
    t.after(() => rt.unmount());
    const storage = { data: new Map(), getItem(key) { return this.data.get(key) ?? null; }, setItem(key, value) { this.data.set(key, String(value)); } };
    const Drawer = createAssistantDrawer(rt.React, controls(rt.React), { pollMs: 60000, storage });
    const api = { t: (_key, fallback) => fallback ?? '', available: () => true, studio };
    rt.mount(rt.h(Drawer, { api, board, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge }));
    await rt.settle(4);
    return rt;
  };
  const byId = (rt, id) => rt.elements().filter(n => n.props?.id === id);
  const toggle = rt => rt.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true');
  const checkReferences = (rt, label) => {
    const button = toggle(rt);
    assert.ok(button, `${label}: session switcher toggle is rendered`);
    const id = button.props['aria-controls'];
    if (id === undefined) {
      assert.equal(button.props['aria-controls'], undefined);
      return { button, target: null, id: null };
    }
    assert.ok(id, `${label}: aria-controls is a non-empty id when present`);
    const targets = byId(rt, id);
    assert.equal(targets.length, 1, `${label}: aria-controls resolves to exactly one existing element`);
    return { button, target: targets[0], id };
  };

  // Loading: the session open request is still pending, so no session id yet.
  const loading = await mountState(() => new Promise(() => {}));
  const loadingRef = checkReferences(loading, 'loading');
  assert.equal(loadingRef.button.props.disabled, true);
  assert.equal(loadingRef.button.props['aria-expanded'], false);
  assert.ok(loadingRef.target, 'loading: aria-controls keeps a real target');
  assert.equal(loadingRef.target.props.hidden, true, 'loading: target is a hidden empty container');
  assert.equal(loadingRef.target.children.length, 0);

  // No session: opening fails and the error is shown; still no session id.
  const noSession = await mountState(async () => { throw Error('no host session'); });
  assert.ok(noSession.find(n => n.props?.['data-assistant-error'] === 'true'), 'no-session error is shown');
  const noSessionRef = checkReferences(noSession, 'no session');
  assert.equal(noSessionRef.button.props.disabled, true);
  assert.equal(noSessionRef.button.props['aria-expanded'], false);
  assert.ok(noSessionRef.target, 'no session: aria-controls keeps a real target');
  assert.equal(noSessionRef.target.props.hidden, true, 'no session: target is a hidden empty container');
  assert.equal(noSessionRef.target.children.length, 0);

  // With session: the toggle is enabled and closed/open both address the same target.
  const bound = await mountState(async req => {
    if (req.action === 'assistantOpen' || req.action === 'assistantGet') return structuredClone(snapshot);
    throw Error('unexpected ' + req.action);
  });
  await settleUntil(bound, () => bound.find(n => n.props?.['data-assistant-todo-panel']), 'todo panel appears with a bound session');
  const boundRef = checkReferences(bound, 'with session');
  assert.equal(boundRef.button.props.disabled, false);
  assert.equal(boundRef.button.props['aria-expanded'], false);
  assert.equal(boundRef.target.props.hidden, true);
  assert.equal(boundRef.target.children.length, 0);
  bound.click(boundRef.button); await bound.settle(3);
  assert.equal(toggle(bound).props['aria-expanded'], true);
  const openTarget = byId(bound, boundRef.id);
  assert.equal(openTarget.length, 1);
  assert.equal(openTarget[0].props.hidden, undefined);
  assert.equal(openTarget[0].props['data-assistant-session-switcher'], 'true');
  bound.click(toggle(bound)); await bound.settle(3);
  assert.equal(toggle(bound).props['aria-expanded'], false);
  assert.equal(byId(bound, boundRef.id)[0].props.hidden, true);
});

test('任务发起表单披露：aria-controls 目标常驻，展开挂载表单、收起清空目标', async t => {
  const board = makeBoard();
  const { api } = makeApi({ board, tasks: [] });
  const { runtime } = mountTasks(t, { board, api, pollMs: 60000 });
  await runtime.settle(8);
  const start = () => runtime.find(n => n.type === 'button' && n.props['aria-label'] === tr('TasksStartOpen'));
  assert.ok(start());
  assert.equal(start().props['aria-expanded'], false);
  const id = start().props['aria-controls'];
  assert.ok(id);
  const target = () => runtime.elements().find(n => n.props?.id === id);
  assert.ok(target());
  assert.equal(target().props.hidden, true);
  assert.equal(target().children.length, 0);

  runtime.click(start()); await runtime.settle(2);
  assert.equal(start().props['aria-expanded'], true);
  assert.equal(target().props.hidden, undefined);
  assert.ok(descendantsOf(target()).some(n => n.props?.role === 'group' && n.props?.['aria-label'] === tr('TasksStartTitle')), 'open form mounts inside the addressed region');
  runtime.click(runtime.find(n => n.type === 'button' && runtime.textOf(n) === tr('TasksStartClose')));
  await runtime.settle(2);
  assert.equal(start().props['aria-expanded'], false);
  assert.equal(target().props.hidden, true);
  assert.equal(target().children.length, 0);
});

test('项目面板披露：切换按钮带 aria-controls，收起时目标隐藏且展开内容不陈旧', async t => {
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Panel = createProjectPanel(rt.React, controls(rt.React), { projectPollMs: 60000 });
  const board = demoBoard();
  const s = { board, data: board.data, ui: { selected: {} }, changes: [], valid: true,
    projects: { version: 1, items: [] }, projectReadError: false };
  const tab = { read: () => s, set() {} };
  const t2 = key => studioZh['studio' + key] ?? key;
  const x = {
    tab, s, t: t2, api: { studio: async () => ({ version: 1, items: [] }) }, active: true,
    session: { read: () => ({ active: 1 }), reload: async () => {}, select() {} },
    openAssistant() {}, snap: {},
  };
  rt.mount(rt.h(Panel, { x, locked: false }));
  await rt.settle(4);
  const toggle = () => rt.find(n => n.props?.['data-project-toggle'] === 'true');
  assert.equal(toggle().props['aria-expanded'], false);
  assert.match(rt.textOf(toggle()), /^▸ /);
  const id = toggle().props['aria-controls'];
  assert.ok(id);
  const target = () => rt.elements().find(n => n.props?.id === id);
  assert.ok(target());
  assert.equal(target().props.hidden, true);
  assert.equal(target().children.length, 0);
  rt.click(toggle()); rt.flush();
  assert.equal(toggle().props['aria-expanded'], true);
  assert.match(rt.textOf(toggle()), /^▾ /);
  assert.equal(target().props.hidden, undefined);
  assert.equal(target().props.className, 'wsc-project-body');
  rt.click(toggle()); rt.flush();
  assert.equal(toggle().props['aria-expanded'], false);
  assert.equal(target().props.hidden, true);
});
