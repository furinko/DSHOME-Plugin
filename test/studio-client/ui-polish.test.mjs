import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { style as sharedStyle } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createAssistantDrawer } from '../../src/dshome/platform/studio/client/assistant.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { css as viewsCss } from '../../src/dshome/platform/studio/views/style.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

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

function libraryFixture() {
  const active = { id: 'b-active', name: '日常跟进台', project: '运营', revision: 3, archived: false };
  const archived = { id: 'b-arch', name: '旧归档台', project: '历史', revision: 2, archived: true };
  const calls = [];
  const api = {
    t: (key, fallback) => tr(key) ?? fallback,
    setDirty() {},
    subscribe: () => () => {},
    async ai() { return { models: [] }; },
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'list') return { boards: [active, archived].map(({ id, name, project, revision, archived: a }) => ({ id, name, project, revision, archived: a })) };
      if (req.action === 'scenarios') return { ok: true, scenarios: [] };
      if (req.action === 'taskList') return { ok: true, tasks: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      return { ok: true };
    },
  };
  return { api, calls };
}

test('Library 搜索、分段筛选与刷新合入同一工具行，点击已归档切换分段选中态并过滤列表', async t => {
  const { api } = libraryFixture();
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: {}, locale: 'zh', initialMode: 'home' }));
  await runtime.settle(8);

  const bar = runtime.find(n => n.props?.className === 'wsc-row wsc-lib-tools');
  assert.ok(bar, 'single combined library toolbar rendered');
  const inside = descendantsOf(bar);
  const search = inside.find(n => n.type === 'input' && n.props.type === 'search');
  assert.ok(search, 'search input lives inside combined toolbar');
  const activeBtn = inside.find(n => n.type === 'button' && runtime.textOf(n) === tr('FilterActive'));
  const archivedBtn = inside.find(n => n.type === 'button' && runtime.textOf(n) === tr('FilterArchived'));
  const reloadBtn = inside.find(n => n.type === 'button' && runtime.textOf(n) === tr('Reload'));
  assert.ok(activeBtn && archivedBtn && reloadBtn, 'filter and reload buttons live in the same toolbar');
  assert.equal(activeBtn.props['aria-pressed'], true);
  assert.equal(archivedBtn.props['aria-pressed'], false);

  const seg = runtime.find(n => n.props?.className === 'wsc-seg');
  assert.ok(seg, 'filter buttons wrapped in wsc-seg group');
  const segNodes = descendantsOf(seg);
  assert.ok(segNodes.includes(activeBtn) && segNodes.includes(archivedBtn), 'both filter buttons inside wsc-seg');
  assert.ok(!segNodes.includes(reloadBtn), 'reload button stays outside filter segment');

  assert.ok(runtime.text().includes('日常跟进台'), 'active board visible initially');
  assert.ok(!runtime.text().includes('旧归档台'), 'archived board hidden initially');

  runtime.click(archivedBtn);
  await runtime.settle(5);
  const archivedAfter = runtime.all(n => n.type === 'button' && runtime.textOf(n) === tr('FilterArchived'))[0];
  const activeAfter = runtime.all(n => n.type === 'button' && runtime.textOf(n) === tr('FilterActive'))[0];
  assert.equal(archivedAfter.props['aria-pressed'], true, 'archived segment becomes pressed');
  assert.equal(activeAfter.props['aria-pressed'], false);
  assert.ok(runtime.text().includes('旧归档台'), 'archived board visible after switch');
  assert.ok(!runtime.text().includes('日常跟进台'), 'active board filtered out after switch');
});

test('Library 卡片保留 wsc-card wsc-item 与 cover 入口结构，轻量卡片样式成对定义', async t => {
  const { api } = libraryFixture();
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: {}, locale: 'zh', initialMode: 'home' }));
  await runtime.settle(8);

  const item = runtime.find(n => n.props?.className === 'wsc-card wsc-item');
  assert.ok(item, 'library card root keeps wsc-card wsc-item');
  const cover = descendantsOf(item).find(n => n.type === 'button' && String(n.props?.className || '').includes('cover'));
  assert.ok(cover && cover.props.onClick, 'cover open button remains a clickable button');
  assert.ok(String(cover.props['aria-label']).includes('日常跟进台'), 'cover accessible label kept');

  assert.ok(sharedStyle.includes('.wsc-root{box-sizing:border-box}'));
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-lib-tools>input.wsc-input'), /width:auto/);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-seg>.wsc-btn[aria-pressed=true]'), /var\(--ws-accent\)/);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-item>.wsc-btn.cover'), /background:transparent/);
});

test('表格冻结首列不透明且置顶于数据格，交叉表头双向 sticky，浏览态输入框弱化边框', () => {
  const bodyTh = blockOf(viewsCss, '.wsv-root tbody th');
  assert.match(bodyTh, /position:sticky/);
  assert.match(bodyTh, /background:var\(--wv-paper\)/, 'unselected row-number th must be opaque to stop bleed-through');
  assert.match(bodyTh, /z-index:2/);
  assert.match(bodyTh, /min-width:46px/);

  const headCorner = blockOf(viewsCss, '.wsv-root thead th:first-child');
  assert.match(headCorner, /left:0/);
  assert.match(headCorner, /z-index:3/);
  assert.match(headCorner, /width:46px/);

  const cellInput = blockOf(viewsCss, '.wsv-root td :is(input:not([type=range]),select)');
  assert.match(cellInput, /border-color:transparent/);
  assert.match(cellInput, /text-overflow:ellipsis/);
  assert.match(viewsCss, /\.wsv-root \.wsv-row>input\[type=search\]\{[^}]*width:248px/);
});

test('助手抽屉分段控件轨道与选中态对比分离，待办栏不强制整行不换行', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const api = {
    t: (key, fallback) => fallback,
    async studio(req) {
      if (req.action === 'assistantOpen' || req.action === 'assistantGet') {
        return { sessionId: 'sess-ui', boardId: 'b-1', seq: 1, cards: [], approvalMode: 'manual' };
      }
      return { ok: true };
    },
  };
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 60000 });
  const board = { id: 'b-1', name: '测试台', revision: 1, definition: { tables: [], views: [] }, data: {} };
  runtime.mount(runtime.h(Drawer, { api, board, open: true, locale: 'zh', onOpenChange() {} }));
  await runtime.settle(8);

  const styleTag = runtime.find(n => n.type === 'style');
  assert.ok(styleTag, 'drawer style tag mounted');
  const css = styleTag.children.join('');
  const cardsbar = blockOf(css, '.wsc-asst-cardsbar');
  assert.ok(!cardsbar.includes('white-space:nowrap'), 'cardsbar container must wrap on narrow drawers');
  assert.match(blockOf(css, '.wsc-asst-viewtabs'), /color-mix/);
  assert.match(blockOf(css, '.wsc-asst-viewtabs .wsc-btn[aria-pressed=true]'), /color-mix/);
  assert.match(blockOf(css, '.wsc-asst-seg .wsc-btn[aria-pressed=true]'), /color-mix/);
});

test('Studio 支持可选 leading 节点渲染在标签栏最前，且非 desk 工具行带 wsc-panel-nav 标记', async t => {
  const { api } = libraryFixture();
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  const lead = runtime.h('button', { type: 'button', 'data-my-lead': '1' }, '回启动台');
  runtime.mount(runtime.h(Studio, { api, state: {}, locale: 'zh', initialMode: 'create', leading: lead }));
  await runtime.settle(6);

  const tabs = runtime.find(n => n.props?.className === 'wsc-tabs');
  assert.ok(tabs, 'wsc-tabs mounted');
  assert.ok(tabs.children && tabs.children[0]?.props?.['data-my-lead'] === '1', 'leading node is first item in wsc-tabs');

  const navRow = runtime.find(n => n.props?.className === 'wsc-row wsc-panel-nav');
  assert.ok(navRow, 'panel secondary toolbar carries wsc-panel-nav class');
});
test('制作方式分段固定四项不随当前页消失或换位，当前项高亮且 disabled 不灰化', async t => {
  const { api } = libraryFixture();
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: { boards: [] }, locale: 'zh', initialMode: 'create' }));
  await runtime.settle(8);

  const labelsOf = () => {
    const activePanel = runtime.all(n => n.type === 'section' && n.props?.className === 'wsc-panel' && !n.props.hidden).at(-1);
    assert.ok(activePanel, 'active visible panel exists');
    const seg = (function findIn(root) {
      if (root == null || typeof root !== 'object') return null;
      if (Array.isArray(root)) { for (const c of root) { const f = findIn(c); if (f) return f; } return null; }
      if (String(root.props?.className || '').split(/\s+/).includes('wsc-newmenu')) return root;
      return findIn(root.children);
    })(activePanel);
    assert.ok(seg, 'new-mode segment mounted in visible panel');
    const buttons = [];
    (function walk(n) {
      if (n == null || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.type === 'button') buttons.push(n);
      walk(n.children);
    })(seg);
    return { seg, buttons };
  };

  const before = labelsOf();
  const expectedLabels = [tr('Create'), tr('Blank'), tr('Import'), tr('Compose')];
  assert.deepEqual(before.buttons.map(b => runtime.textOf(b)), expectedLabels, 'four fixed mode labels in stable order');
  assert.equal(before.buttons[0].props['aria-pressed'], true);
  assert.equal(before.buttons[0].props.disabled, true, 'current mode stays highlighted instead of opening duplicate tab');
  assert.equal(before.buttons[1].props['aria-pressed'], false);

  runtime.click(before.buttons[1]);
  await runtime.settle(10);
  const after = labelsOf();
  assert.deepEqual(after.buttons.map(b => runtime.textOf(b)), expectedLabels, 'labels unchanged after switching mode');
  assert.equal(after.buttons[0].props['aria-pressed'], false);
  assert.equal(after.buttons[0].props.disabled, false, 'previous mode becomes clickable again');
  assert.equal(after.buttons[1].props['aria-pressed'], true);
  assert.equal(after.buttons[1].props.disabled, true);
  assert.match(blockOf(sharedStyle, '.wsc-root .wsc-seg>.wsc-btn[aria-pressed=true]:disabled'), /opacity:1/);
});

test('Playbook 无待审提案项时不渲染空提案与批审壳，有待审提案时正常渲染', async t => {
  const definition = {
    version: 3, name: '阶段台',
    tables: [{ key: 'drafts', label: '稿', primary: 'code', fields: [{ key: 'code', label: '编号', type: 'text' }] }],
    views: [{ key: 'v', title: '稿表', kind: 'table', table: 'drafts' }],
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{ key: 'r', label: '角色', instructions: '', grants: { read: [{ table: 'drafts', fields: ['code'] }] } }],
      tasks: [{ key: 'tk', label: '审核', role: 'r', goal: '审核' }],
    },
    playbook: { stages: [{ key: 'review', label: '审核', taskKey: 'tk', views: ['v'] }] },
  };
  const board = { id: 'pb-1', name: '阶段台', revision: 1, archived: false, definition, data: { drafts: [{ _id: 'r1', code: 'D-1' }] }, base: { drafts: [{ _id: 'r1', code: 'D-1' }] } };
  const makeApiWithPb = pb => ({
    t: (key, fallback) => tr(key) ?? fallback, setDirty() {}, subscribe: () => () => {},
    async ai() { return { models: [] }; },
    async studio(req) {
      if (req.action === 'list') return { boards: [{ id: board.id, name: board.name, revision: 1, archived: false }] };
      if (req.action === 'get') return structuredClone(board);
      if (req.action === 'playbookStatus') return structuredClone(pb);
      if (req.action === 'taskList') return { ok: true, tasks: [] };
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      return { ok: true };
    },
  });
  const basePb = {
    ok: true, supported: true, hasPlaybook: true, mode: 'manual', pipelineActive: false,
    activeStageKey: 'review', revision: 1, autoApprove: false,
    stages: [{ key: 'review', label: '审核', taskKey: 'tk', views: ['v'], outputTable: 'drafts', rowCount: 1, state: 'needs_review', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true, missingInputs: [], inputPreview: [] }],
  };

  const rt1 = createRuntime();
  t.after(() => rt1.unmount());
  const Studio1 = createStudio(rt1.React, { playbookPollMs: 60000 });
  rt1.mount(rt1.h(Studio1, { api: makeApiWithPb(basePb), state: {}, locale: 'zh', initialMode: 'open', initialBoardId: board.id }));
  await rt1.settle(12);
  assert.equal(rt1.find(n => n.props?.['data-playbook-proposals'] === 'true'), undefined, 'empty proposal shell omitted');

  const pb2 = { ...basePb, stages: [{ ...basePb.stages[0], pendingProposals: 1, pendingItems: [{ proposalId: 'p1', summary: '修改标题', creates: 0, updates: 1, baseRevision: 1 }] }] };
  const rt2 = createRuntime();
  t.after(() => rt2.unmount());
  const Studio2 = createStudio(rt2.React, { playbookPollMs: 60000 });
  rt2.mount(rt2.h(Studio2, { api: makeApiWithPb(pb2), state: {}, locale: 'zh', initialMode: 'open', initialBoardId: board.id }));
  await rt2.settle(12);
  assert.ok(rt2.find(n => n.props?.['data-playbook-proposals'] === 'true'), 'proposal box shown when proposals exist');
});

test('表格 compact 单元格控件带完整原文 title，数字列 min-width 收窄规则生效', async t => {
  const { createStudioViews } = await import('../../src/dshome/platform/studio/views/index.mjs');
  const definition = {
    version: 3, name: '宽表',
    tables: [{ key: 't', label: '表', primary: 'code', fields: [
      { key: 'code', label: '名称', type: 'text' },
      { key: 'amount', label: '金额', type: 'number' },
    ] }],
    views: [{ key: 'v', title: '表', kind: 'table', table: 't' }],
  };
  const longText = '这是一段特别特别长、在单元格宽度内肯定会被截断的客户名称全文内容有限公司';
  const data = { t: [{ _id: 'r1', code: longText, amount: 1234.5 }] };
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Views = createStudioViews(runtime.React);
  runtime.mount(runtime.h(Views, { definition, data, locale: 'zh', onAction: () => {} }));
  await runtime.settle(4);

  const inputs = runtime.inputs();
  const textInput = inputs.find(n => n.props.value === longText);
  const numInput = inputs.find(n => n.props.inputMode === 'decimal');
  assert.ok(textInput && numInput, 'text and decimal inputs rendered');
  assert.equal(textInput.props.title, longText, 'full text exposed via native title tooltip');
  assert.equal(numInput.props.title, '1234.5');
  assert.match(viewsCss, /td:has\(input\[inputmode=decimal\]\)\{width:108px;min-width:96px\}/);
});

test('助手卡片状态标签带专用类并按 pending/uncertain 语义区分样式', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const cards = [
    { cardId: 'c-p', kind: 'data', status: 'pending', title: '正常待确认卡', baseRevision: 1, ops: [] },
    { cardId: 'c-u', kind: 'data', status: 'uncertain', title: '结果待核对卡', baseRevision: 1, ops: [] },
  ];
  const api = {
    t: (key, fallback) => fallback,
    async studio(req) {
      if (req.action === 'assistantOpen' || req.action === 'assistantGet') {
        return { sessionId: 'sess-tone', boardId: 'b-1', seq: 1, cards, approvalMode: 'manual' };
      }
      return { ok: true };
    },
  };
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 60000 });
  const board = { id: 'b-1', name: '台', revision: 1, definition: { tables: [], views: [] }, data: {} };
  runtime.mount(runtime.h(Drawer, { api, board, open: true, locale: 'zh', onOpenChange() {} }));
  await runtime.settle(8);

  const tags = runtime.all(n => String(n.props?.className || '').split(/\s+/).includes('wsc-card-status-tag'));
  assert.equal(tags.length, 2, 'two status tags with dedicated class');
  assert.ok(tags.every(n => String(n.props.className).split(/\s+/).includes('wsc-flag')), 'legacy wsc-flag class retained');

  const styleTag = runtime.find(n => n.type === 'style');
  const css = styleTag.children.join('');
  assert.match(css, /data-card-status=pending\] \.wsc-card-status-tag\{color:var\(--ws-accent\)\}/);
  assert.match(css, /data-card-status=uncertain\] \.wsc-card-status-tag\{color:var\(--dsw-alias-state-warn-primary/);
});
