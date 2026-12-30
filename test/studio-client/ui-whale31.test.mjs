import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { style as sharedStyle } from '../../src/dshome/platform/studio/client/ui.mjs';
import { css as viewsCss } from '../../src/dshome/platform/studio/views/style.mjs';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';
import { makeBoard, makeTask, makeProposal, makeDraft, makeApi, mountTasks, makeRun } from '../studio-tasks/fixtures.mjs';
import { tokens } from '../../src/dshome/platform/theme/palette.mjs';

const tr = key => studioZh['studio' + key] ?? key;

function blockOf(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...css.matchAll(new RegExp(escaped + '\\{([^}]*)\\}', 'g'))];
  assert.ok(matches.length, `missing CSS rule for ${selector}`);
  return matches.map(m => m[1]).join(';');
}

function descendantsOf(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) descendantsOf(child, out); return out; }
  out.push(node);
  descendantsOf(node.children, out);
  return out;
}

function scanDefinition(formula, scan = { field: 'x', min: 0, max: 2, step: 1 }) {
  return {
    version: 3, name: '参数扫描台',
    tables: [
      { key: 'items', label: '明细', primary: 'name', fields: [
        { key: 'name', label: '名称', type: 'text' }, { key: 'amount', label: '金额', type: 'number' }] },
      { key: 'params', label: '参数', singleton: true, fields: [{ key: 'rate', label: '费率', type: 'number' }] },
      { key: 'sweep', label: '扫描', scan, fields: [
        { key: 'x', label: 'X', type: 'number' }, { key: 'y', label: 'Y', type: 'number', formula }] },
    ],
    views: [
      { key: 'v_items_form', title: '登记明细', kind: 'form', table: 'items' },
      { key: 'v_params_form', title: '填写参数', kind: 'form', table: 'params' },
      { key: 'v_chart', title: '扫描曲线', kind: 'chart', table: 'sweep', x: 'x', series: [{ field: 'y', kind: 'line' }] },
    ],
  };
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// CSS color-mix(in srgb, a p%, b) on the two palette colors, as #rrggbb.
function mixHex(a, b, p) {
  const channels = [1, 3, 5].map(i => Math.round(
    parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p)));
  return '#' + channels.map(v => v.toString(16).padStart(2, '0')).join('');
}

function libraryApi(boards, calls = []) {
  return {
    t: (key, fallback) => tr(key) ?? fallback,
    setDirty() {},
    subscribe: () => () => {},
    async ai() { return { models: [] }; },
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'list') return { boards: boards.map(({ definition, data, base, ...rest }) => rest) };
      if (req.action === 'get') return boards.find(b => b.id === req.id) ?? { ok: true };
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'history') return { history: [], boards: [] };
      if (req.action === 'taskList') return { ok: true, tasks: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      return { ok: true };
    },
  };
}

function emptyViewsDefinition(extraToolProgram = 'return [{type:"note",key:"n",value:"作者说明"}];') {
  return {
    version: 3, name: '每周经营复盘台', extensions: [{ key: 'tool', version: 1 }],
    tables: [
      { key: 'tasks', label: '跟进事项', primary: 'title', fields: [
        { key: 'title', label: '事项标题', type: 'text' }, { key: 'stage', label: '阶段', type: 'enum', options: ['待处理', '进行中'] }] },
      { key: 'metrics', label: '月度指标', fields: [
        { key: 'month', label: '月份', type: 'text' }, { key: 'income', label: '收入', type: 'number' }] },
    ],
    views: [
      { key: 'v_table', title: '全部事项', kind: 'table', table: 'tasks' },
      { key: 'v_board', title: '按阶段推进', kind: 'board', table: 'tasks', group: 'stage' },
      { key: 'v_form', title: '登记新事项', kind: 'form', table: 'tasks' },
      { key: 'v_chart', title: '收入趋势', kind: 'chart', table: 'metrics', x: 'month', series: [{ field: 'income', label: '收入', kind: 'line' }] },
      { key: 'v_tool', title: '快捷备忘', kind: 'extension', extension: 'tool', table: 'tasks', config: { program: extraToolProgram, initial: {} } },
    ],
  };
}

test('Library 空首屏：隐藏无意义的筛选工具行，空态给出主行动与刷新，点击主行动进入制作页', async t => {
  const api = libraryApi([]);
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: {}, locale: 'zh', initialMode: 'home' }));
  await runtime.settle(8);

  assert.equal(runtime.find(n => n.props?.className === 'wsc-row wsc-lib-tools'), undefined, 'empty library hides search/filter toolbar');
  const empty = runtime.find(n => n.props?.['data-lib-empty'] === 'true');
  assert.ok(empty, 'empty library panel rendered');
  const inside = descendantsOf(empty);
  assert.ok(inside.some(n => n.type === 'h3' && runtime.textOf(n) === tr('EmptyBoardTitle')), 'empty title tells the user there are no workbenches yet');
  assert.ok(inside.some(n => String(n.props?.className || '').includes('wsc-empty-hint') && runtime.textOf(n) === tr('EmptyBoardHint')), 'empty hint explains what happens after saving');
  const create = inside.find(n => n.type === 'button' && runtime.textOf(n) === tr('Create'));
  assert.ok(create, 'primary create action lives inside the empty panel');
  assert.ok(String(create.props.className).includes('wsc-cta'), 'create is the clear primary action');
  assert.ok(inside.find(n => n.type === 'button' && runtime.textOf(n) === tr('Reload')), 'empty state still offers reload');
  assert.ok(runtime.find(n => n.props?.className === 'wsc-tide'), 'library hero carries the shared tide mark');

  runtime.click(create);
  await runtime.settle(6);
  assert.ok(runtime.find(n => n.props?.['data-whale-focus'] === 'studio-request'), 'clicking create opens the Studio prompt page');
});

test('Library 卡片：徽标、打开主行动与更多菜单；已打开卡片带状态胶囊且点击打开进入 Desk', async t => {
  const board = { ...makeBoard(), id: 'b-open', name: '日常跟进台', project: '运营', revision: 3, archived: false };
  const calls = [];
  const api = libraryApi([board, { id: 'b-old', name: '旧归档台', project: '历史', revision: 2, archived: true }], calls);
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: {}, locale: 'zh', initialMode: 'open', initialBoardId: 'b-open' }));
  await runtime.settle(8);
  runtime.click(runtime.find(n => n.type === 'button' && runtime.textOf(n) === tr('Library')));
  await runtime.settle(6);

  const card = runtime.find(n => n.props?.['data-lib-card'] === 'b-open');
  assert.ok(card, 'library card rendered');
  assert.equal(card.props.className, 'wsc-card wsc-item', 'legacy card class contract kept');
  const inside = descendantsOf(card);
  assert.ok(inside.find(n => String(n.props?.className || '').includes('wsc-lib-badge')), 'card has a brand badge like the hub cards');
  const open = inside.find(n => n.type === 'button' && n.props?.['data-lib-open'] === 'b-open');
  assert.ok(open, 'explicit open action present');
  assert.equal(runtime.textOf(open), `${tr('OpenShort')} →`);
  assert.ok(String(open.props['aria-label']).includes('日常跟进台'), 'open action keeps accessible name');
  assert.equal(open.props['aria-label'], '打开工作台 · 日常跟进台');
  const cover = inside.find(n => n.type === 'button' && String(n.props?.className || '').includes('cover'));
  assert.ok(cover, 'cover action present');
  assert.equal(cover.props['aria-label'], '日常跟进台 · 运营 · v3', 'cover names the workbench it opens from its visible content');
  assert.notEqual(cover.props['aria-label'], open.props['aria-label'], 'cover and explicit open buttons have distinct names');
  assert.equal(inside.filter(n => n.type === 'button' && n.props['aria-label'] === open.props['aria-label']).length, 1,
    'only the explicit open button carries the open label');
  assert.ok(inside.some(n => String(n.props?.className || '').includes('wsc-pill') && runtime.textOf(n) === tr('OpenedShort')), 'opened board shows its status pill');
  const more = inside.find(n => n.type === 'details' && String(n.props?.className || '').includes('wsc-lib-more'));
  assert.ok(more, 'archive/purge live in the more menu');
  const moreInside = descendantsOf(more);
  const archive = moreInside.find(n => n.type === 'button' && runtime.textOf(n) === tr('ArchiveAction'));
  const purge = moreInside.find(n => n.type === 'button' && runtime.textOf(n) === tr('PurgeAction'));
  assert.ok(archive && purge, 'archive and purge actions remain available with their labels');
  assert.equal(archive.props.disabled, false);

  runtime.click(open);
  await runtime.settle(6);
  const detail = calls.filter(c => c.action === 'get').at(-1);
  assert.ok(detail && detail.id === 'b-open', 'open action opens the board desk');
});

test('视图空态：表格/看板/图表给出下一步与入口；看板空数据不再渲染空泳道；去录入会展开目标视图', async t => {
  const def = emptyViewsDefinition();
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  rt.mount(rt.h(Views, { definition: def, data: {}, ui: { selected: {} }, locale: 'zh', onAction() {} }));
  await rt.settle(4);

  const card = key => rt.find(n => n.props?.['data-view'] === key);
  const emptyOf = key => descendantsOf(card(key)).find(n => String(n.props?.className || '').includes('wsv-empty') && !String(n.props?.className || '').includes('compact'));
  for (const key of ['v_table', 'v_board', 'v_chart']) {
    const empty = emptyOf(key);
    assert.ok(empty, `${key} renders a structured empty state`);
    const inside = descendantsOf(empty);
    assert.ok(inside.find(n => String(n.props?.className || '').includes('wsv-empty-title') && rt.textOf(n) === '还没有数据'), `${key} names the empty state`);
    assert.ok(inside.find(n => String(n.props?.className || '').includes('wsv-empty-hint')), `${key} explains what happens next`);
  }
  assert.equal(rt.find(n => String(n.props?.className || '').includes('wsv-lane')), undefined, 'empty board hides zero-count lanes');

  const tableEmpty = emptyOf('v_table');
  const go = descendantsOf(tableEmpty).find(n => n.type === 'button' && rt.textOf(n) === '去录入');
  assert.ok(go, 'non-entry table view points at the entry view');
  assert.ok(String(go.props['aria-label']).includes('登记新事项'), 'entry action names the target view');
  assert.ok(String(go.props.className).includes('wsv-primary'), 'entry action is the primary action');
  const chartText = rt.textOf(emptyOf('v_chart'));
  assert.ok(chartText.includes('改版工作台'), 'chart without an entry view explains the next step in words');
  assert.equal(descendantsOf(emptyOf('v_chart')).filter(n => n.type === 'button').length, 0, 'chart empty state fabricates no direct action');

  // Collapse the entry form view, then "去录入" must reveal it again.
  const collapseForm = rt.find(n => n.props?.['data-view-collapse'] === 'v_form');
  rt.click(collapseForm); rt.flush();
  assert.equal(rt.find(n => n.props?.['data-view-collapse'] === 'v_form').props['aria-expanded'], 'false');
  rt.click(go); await rt.settle(3);
  assert.equal(rt.find(n => n.props?.['data-view-collapse'] === 'v_form').props['aria-expanded'], 'true', 'entry view is expanded by the empty-state action');

  // Authored tool content is not overwritten by the generic empty state.
  assert.ok(rt.text().includes('作者说明'), 'tool view keeps its authored content');
  assert.equal(rt.text().includes('暂无可显示的内容'), false);
});

test('scan 空态：去填写参数只指向扫描依赖表的唯一录入视图，多表单不跳错，无法确定时不渲染', async t => {
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  rt.mount(rt.h(Views, { definition: scanDefinition('x * params.rate'), data: {}, ui: { selected: {} }, locale: 'zh', onAction() {} }));
  await rt.settle(4);

  const chart = rt.find(n => n.props?.['data-view'] === 'v_chart');
  const empty = descendantsOf(chart).find(n => String(n.props?.className || '').includes('wsv-empty') &&
    !String(n.props?.className || '').includes('compact'));
  assert.ok(empty, 'sweep table with empty upstream inputs shows its structured empty state');
  assert.ok(descendantsOf(empty).some(n => rt.textOf(n) === '还没有结果'), 'sweep empty state names the missing result');
  const go = descendantsOf(empty).find(n => n.type === 'button' && rt.textOf(n) === '去填写参数');
  assert.ok(go, 'sweep empty state offers the upstream input action');
  assert.equal(go.props['aria-label'], '去填写参数 · 填写参数', 'action targets the form on the sweep dependency table');
  assert.ok(String(go.props.className).includes('wsv-primary'), 'upstream input action is primary');

  const collapse = key => rt.find(n => n.props?.['data-view-collapse'] === key);
  rt.click(collapse('v_items_form')); rt.flush();
  rt.click(collapse('v_params_form')); rt.flush();
  assert.equal(collapse('v_params_form').props['aria-expanded'], 'false');
  rt.click(go); await rt.settle(3);
  assert.equal(collapse('v_params_form').props['aria-expanded'], 'true', 'related form expands from the sweep action');
  assert.equal(collapse('v_items_form').props['aria-expanded'], 'false', 'unrelated first form is not revealed');

  const rt2 = createRuntime();
  t.after(() => rt2.unmount());
  const Views2 = createStudioViews(rt2.React);
  rt2.mount(rt2.h(Views2, { definition: scanDefinition('x * params.rate + sum(items.amount)'), data: {}, ui: { selected: {} }, locale: 'zh', onAction() {} }));
  await rt2.settle(4);
  const chart2 = rt2.find(n => n.props?.['data-view'] === 'v_chart');
  const empty2 = descendantsOf(chart2).find(n => String(n.props?.className || '').includes('wsv-empty') &&
    !String(n.props?.className || '').includes('compact'));
  assert.ok(empty2, 'ambiguous sweep still explains the empty result');
  assert.ok(rt2.textOf(empty2).includes('填写上游参数或来源数据'), 'ambiguous sweep still explains the next step');
  assert.equal(descendantsOf(empty2).filter(n => n.type === 'button').length, 0,
    'no action is rendered when the related entry view is not unique');
});

test('scan 反例：依赖表为空但公式仍算出有效值时显示真实结果，不误判为空态', async t => {
  const cases = [
    ['coalesce(sum(items.amount), x * 2)', ['Y: 2', 'Y: 4', 'Y: 6']],
    ['count(items.amount)', ['Y: 0', 'Y: 0', 'Y: 0']],
    ['coalesce(sum(items.amount), 0) + x', ['Y: 1', 'Y: 2', 'Y: 3']],
  ];
  for (const [formula, expected] of cases) {
    const rt = createRuntime();
    t.after(() => rt.unmount());
    const Views = createStudioViews(rt.React);
    rt.mount(rt.h(Views, {
      definition: scanDefinition(formula, { field: 'x', min: 1, max: 3, step: 1 }),
      data: {}, ui: { selected: {} }, locale: 'zh', onAction() {},
    }));
    await rt.settle(4);
    const card = rt.find(n => n.props?.['data-view'] === 'v_chart');
    const inside = descendantsOf(card);
    assert.equal(inside.find(n => String(n.props?.className || '').includes('wsv-empty')), undefined,
      `${formula}: empty items alone must not replace the chart with an empty state`);
    assert.ok(rt.textOf(card).includes('扫描 · 3'), `${formula}: header keeps the three real scan rows`);
    assert.equal(rt.textOf(card).includes('还没有结果'), false, `${formula}: real rows are not hidden behind empty copy`);
    const points = inside.filter(n => n.type === 'g' && n.props?.role === 'button' &&
      String(n.props?.['data-row'] || '').startsWith('scan:'));
    assert.equal(points.length, 3, `${formula}: all three computed scan rows are plotted`);
    expected.forEach((value, index) => {
      const label = String(points[index].props['aria-label']);
      assert.ok(label.includes(value), `${formula}: scan row ${index} shows ${value} (got ${label})`);
    });
  }
});

test('自定义工具视图保留程序自己声明的空态；筛选无结果时提供清除筛选行动并恢复数据', async t => {
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  const authored = 'return [{type:"note",key:"n",value:"这个工具还没有可处理的数据，先在上方填写标题。"},{type:"input",key:"title",label:"标题"}];';
  rt.mount(rt.h(Views, { definition: emptyViewsDefinition(authored), data: {}, ui: { selected: {} }, locale: 'zh', onAction() {} }));
  await rt.settle(4);
  const toolCard = rt.find(n => n.props?.['data-view'] === 'v_tool');
  const toolText = rt.textOf(toolCard);
  assert.ok(toolText.includes('这个工具还没有可处理的数据'), 'tool view keeps the empty guidance authored by its own program');
  assert.ok(toolText.includes('标题'), 'tool view keeps its own entry controls');
  assert.equal(toolText.includes('还没有数据'), false, 'generic empty copy never replaces authored tool content');
  assert.ok(rt.find(n => n.props?.['data-tool'] === 'v_tool'), 'tool view root rendered');

  const rt2 = createRuntime();
  t.after(() => rt2.unmount());
  const Views2 = createStudioViews(rt2.React);
  const data = { tasks: [{ _id: 'a', title: '合同复核', stage: '待处理' }, { _id: 'b', title: '回款跟进', stage: '进行中' }] };
  function Harness() {
    const [ui, setUi] = rt2.React.useState({ selected: {} });
    return rt2.h(Views2, { definition: emptyViewsDefinition(), data, ui, onUiChange: setUi, locale: 'zh', onAction() {} });
  }
  rt2.mount(rt2.h(Harness));
  await rt2.settle(4);
  const search = rt2.find(n => n.props?.type === 'search' && String(n.props['aria-label']).includes('全部事项'));
  assert.ok(search, 'table search rendered');
  rt2.change(search, '不存在'); await rt2.settle(3);
  const tableCard = () => rt2.find(n => n.props?.['data-view'] === 'v_table');
  const empty = descendantsOf(tableCard()).find(n => String(n.props?.className || '').includes('wsv-empty') && !String(n.props?.className || '').includes('compact'));
  assert.ok(empty, 'filtered table renders empty state');
  const clear = descendantsOf(empty).find(n => n.type === 'button' && rt2.textOf(n) === '清除筛选');
  assert.ok(clear && String(clear.props.className).includes('wsv-primary'), 'clear filter is the direct primary action');
  rt2.click(clear); await rt2.settle(3);
  const values = rt2.inputs().map(n => n.props.value);
  assert.ok(values.includes('合同复核') && values.includes('回款跟进'), 'clearing the filter restores the rows');
});

test('视图分段与收起/展开工具：分组按钮只在分段轨道内，工具按钮带禁用态且不影响旧标签', async t => {
  const def = {
    version: 3, name: '多组台',
    tables: ['a', 'b'].map(k => ({ key: k, label: `数据域${k.toUpperCase()}`, primary: 'id', fields: [{ key: 'id', label: '编号', type: 'text' }] })),
    views: [
      { key: 'a1', title: '甲表一', kind: 'table', table: 'a' }, { key: 'a2', title: '甲表二', kind: 'table', table: 'a' },
      { key: 'b1', title: '乙表一', kind: 'table', table: 'b' }, { key: 'b2', title: '乙表二', kind: 'table', table: 'b' },
    ],
  };
  const data = { a: [{ _id: 'r1', id: 'A1' }], b: [{ _id: 'r2', id: 'B1' }] };
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  rt.mount(rt.h(Views, { definition: def, data, ui: { selected: {} }, locale: 'zh' }));
  await rt.settle(3);

  const nav = rt.find(n => n.props?.['data-view-nav'] === 'true');
  assert.ok(nav, 'group nav rendered');
  const inside = descendantsOf(nav);
  const tabs = inside.find(n => String(n.props?.className || '').includes('wsv-viewtabs'));
  const tools = inside.find(n => String(n.props?.className || '').includes('wsv-viewtools'));
  assert.ok(tabs && tools, 'view groups and collapse tools are distinct clusters');
  assert.ok(!descendantsOf(tabs).includes(tools), 'tools do not live inside the segmented group track');
  assert.equal(descendantsOf(tabs).filter(n => n.type === 'button').length, 3, 'segmented track holds all + two table groups only');
  assert.ok(descendantsOf(tabs).every(n => n.type !== 'button' || n.props['aria-pressed'] !== undefined), 'group buttons keep pressed state semantics');
  const collapse = descendantsOf(tools).find(n => n.type === 'button' && rt.textOf(n) === '收起当前');
  const expand = descendantsOf(tools).find(n => n.type === 'button' && rt.textOf(n) === '展开当前');
  assert.equal(collapse.props.disabled, false);
  assert.equal(expand.props.disabled, true, 'expand is disabled when every view is already open');
  rt.click(collapse); rt.flush();
  assert.equal(rt.all(n => n.props?.['data-view-collapse'] !== undefined && n.props['aria-expanded'] === 'false').length, 4, 'collapse closes all current cards');
  const toolsAfter = descendantsOf(rt.find(n => n.props?.['data-view-nav'] === 'true')).find(n => String(n.props?.className || '').includes('wsv-viewtools'));
  const collapseAfter = descendantsOf(toolsAfter).find(n => n.type === 'button' && rt.textOf(n) === '收起当前');
  const expandAfter = descendantsOf(toolsAfter).find(n => n.type === 'button' && rt.textOf(n) === '展开当前');
  assert.equal(collapseAfter.props.disabled, true);
  assert.equal(expandAfter.props.disabled, false);
  rt.click(expandAfter); rt.flush();
  assert.equal(rt.all(n => n.props?.['data-view-collapse'] !== undefined && n.props['aria-expanded'] === 'true').length, 4);
});

test('任务面板：状态胶囊、审批提示条、审阅详情与决策区保持原语义并接上新层级类', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-ui', title: '审阅合同甲', status: 'awaiting_review' });
  task.runs = [makeRun({ taskId: task.id })];
  task.drafts = [makeDraft()];
  task.proposals = [makeProposal(task, { id: 'proposal-1', status: 'pending' })];
  const { api, calls } = makeApi({ board, tasks: [task], draftText: '# 报告' });
  const { runtime } = mountTasks(t, { board, api, pollMs: 60000 });
  await runtime.settle(8);

  const head = runtime.find(n => String(n.props?.className || '') === 'wsc-task-head');
  assert.ok(head, 'task panel has a structured header');
  assert.ok(descendantsOf(head).some(n => n.props?.className === 'wsc-task-title' && runtime.textOf(n) === tr('TasksTitle')));
  assert.ok(descendantsOf(head).some(n => n.props?.className === 'wsc-task-rev' && runtime.textOf(n).includes('工作台修订 · v1')));
  const card = runtime.find(n => n.props?.['data-task-card'] === 'task-ui');
  const cardInside = descendantsOf(card);
  const pill = cardInside.find(n => String(n.props?.className || '').includes('wsc-task-status'));
  assert.ok(pill, 'task card carries a status pill');
  assert.equal(pill.props['data-task-status'], 'awaiting_review');
  assert.equal(pill.props['data-tone'], 'warn');
  assert.equal(runtime.textOf(pill), '待审批');
  const select = cardInside.find(n => n.props?.['data-task-select'] === 'task-ui');
  assert.ok(select && runtime.textOf(select).includes('审阅合同甲'), 'select button keeps the task title in its label');
  assert.equal(select.props['aria-label'], '查看任务 · 审阅合同甲');
  assert.ok(cardInside.some(n => String(n.props?.className || '').includes('wsc-task-card-foot') && runtime.textOf(n).includes('合同审阅员')), 'role sits in the card footer');

  const overview = runtime.find(n => n.props?.['data-pending-overview'] === 'true');
  assert.ok(overview && String(overview.props.className).includes('wsc-task-callout'), 'pending overview is a callout');
  assert.ok(String(overview.props.className).includes('wsc-flag'), 'legacy flag class retained');
  const viewPending = descendantsOf(overview).find(n => n.type === 'button' && runtime.textOf(n) === '查看待处理任务');
  assert.ok(viewPending, 'pending overview keeps its direct action');
  runtime.click(viewPending);
  await runtime.settle(8);

  const detail = runtime.find(n => n.props?.['data-task-detail'] === 'task-ui');
  assert.ok(detail, 'task detail renders');
  const detailText = runtime.textOf(detail);
  assert.match(detailText, /任务详情 · 审阅合同甲/);
  assert.match(detailText, /任务预算: 轮次/);
  const detailHead = descendantsOf(detail).find(n => String(n.props?.className || '').includes('wsc-task-detail-head'));
  assert.ok(descendantsOf(detailHead).some(n => String(n.props?.className || '').includes('wsc-task-status') && n.props['data-task-status'] === 'awaiting_review'));
  assert.ok(descendantsOf(detail).some(n => n.props?.className === 'wsc-task-goal' && runtime.textOf(n).includes('阅读所选合同')));
  const sectionTitles = descendantsOf(detail).filter(n => n.props?.className === 'wsc-task-section-title').map(n => runtime.textOf(n));
  for (const title of ['计划', 'Run 时间线', '提案与审批']) assert.ok(sectionTitles.includes(title), `section title ${title} present`);
  const proposal = descendantsOf(detail).find(n => n.props?.['data-proposal'] === 'proposal-1');
  assert.ok(proposal && String(proposal.props.className).includes('wsc-task-proposal'), 'proposal card carries the review surface class');
  assert.equal(proposal.props['data-status'], 'pending');

  const approve = runtime.buttonAria('批准提案 · 更新合同风险并新建审阅报告');
  assert.ok(approve, 'approve action preserved');
  runtime.click(approve); await runtime.settle(4);
  const decision = runtime.find(n => n.props?.role === 'group' && String(n.props?.className || '').includes('wsc-task-decision'));
  assert.ok(decision, 'decision area is a distinct callout');
  assert.match(runtime.textOf(decision), /确认批准并提交/);
  const confirm = descendantsOf(decision).find(n => n.type === 'button' && runtime.textOf(n) === '确认批准并提交');
  runtime.click(confirm); await runtime.settle(8);
  assert.ok(calls.some(c => c.action === 'taskDecide' && c.proposalId === 'proposal-1' && c.decision === 'approve'), 'decision confirmation still dispatches taskDecide');
});

test('样式统一：reduce-motion、active、focus-visible 与新增面板/空态规则齐全', () => {
  assert.match(sharedStyle, /@media \(prefers-reduced-motion: reduce\)\{/);
  assert.match(viewsCss, /@media \(prefers-reduced-motion: reduce\)\{/);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-btn:not(:disabled):active'), /transform/);
  assert.match(blockOf(viewsCss, '.wsv-root button:not(:disabled):active'), /transform/);
  const focus = blockOf(sharedStyle, '.wsc-root :is(.wsc-input,.wsc-btn,.wsc-check input,.wsc-details>summary,.wsc-more>summary,.wsc-asst-sessitem,a.wsc-btn):focus-visible');
  assert.match(focus, /outline:2px solid var\(--ws-accent\)/);
  const emptyPrimary = blockOf(viewsCss, '.wsv-root .wsv-empty-actions button.wsv-primary');
  const emptyPrimaryHover = blockOf(viewsCss, '.wsv-root .wsv-empty-actions button.wsv-primary:enabled:hover');
  assert.match(emptyPrimary, /background:color-mix\(in srgb,var\(--wv-accent\) 82%,var\(--wv-ink\)\)/);
  assert.match(emptyPrimary, /color:var\(--wv-bg\)/);
  assert.match(emptyPrimaryHover, /background:color-mix\(in srgb,var\(--wv-accent\) 68%,var\(--wv-ink\)\)/);
  assert.match(emptyPrimaryHover, /color:var\(--wv-bg\)/);
  assert.doesNotMatch(emptyPrimary + ';' + emptyPrimaryHover, /#[0-9a-f]{3,8}/i, 'empty primary action has no hardcoded color anchor');
  const toolPrimary = blockOf(viewsCss, '.wsv-tool button.wsv-tool-button[data-tone=accent]:enabled');
  const toolPrimaryHover = blockOf(viewsCss, '.wsv-tool button.wsv-tool-button[data-tone=accent]:enabled:hover');
  assert.match(toolPrimary, /background:color-mix\(in srgb,var\(--accent\) 78%,var\(--wv-ink\)\)/);
  assert.match(toolPrimary, /color:var\(--wv-bg\)/);
  assert.doesNotMatch(toolPrimary + ';' + toolPrimaryHover, /#[0-9a-f]{3,8}|color:white/i, 'tool primary action has no hardcoded color anchor');
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-empty-lib'), /dashed/);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-task-status[data-tone=warn]'), /state-warn/);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-task-callout'), /state-warn/);
  assert.match(blockOf(viewsCss, '.wsv-root .wsv-viewtabs'), /border-radius:10px/);
  const reducedShared = sharedStyle.slice(sharedStyle.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reducedShared, /transition-duration:\.01ms!important/);

  // AA for the solid primary actions in both palette halves: the fill mixes
  // the brand accent with that theme's ink, and the label is that theme's base.
  const themes = ['light', 'dark'];
  for (const theme of themes) {
    const accent = tokens['--dsw-alias-brand-primary'][theme];
    const ink = tokens['--dsw-alias-label-primary'][theme];
    const bg = tokens['--dsw-alias-bg-base'][theme];
    for (const [name, weight] of [['empty default', 0.82], ['empty hover', 0.68], ['tool default', 0.78], ['tool hover', 0.64]]) {
      const ratio = contrastRatio(bg, mixHex(accent, ink, weight));
      assert.ok(ratio >= 4.5, `${theme} ${name} contrast ${ratio.toFixed(2)}:1 meets AA 4.5:1`);
    }
  }
});
