import test from 'node:test';
import assert from 'node:assert/strict';
import { groupCardsByTable, defaultGroupSelection, VIEW_GROUP_ALL_THRESHOLD } from '../../src/dshome/platform/studio/views/model.mjs';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { preview, buildDeskMetaSummary } from '../../src/dshome/platform/studio/client/preview.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { ENGINE_GUIDE } from '../../src/dshome/platform/studio/engine/index.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

function makeBigDef() {
  const tables = ['a', 'b', 'c'].map((k, i) => ({
    key: k, label: `数据域${k.toUpperCase()}`, primary: 'id',
    fields: [{ key: 'id', label: '编号', type: 'text' }, { key: 'val', label: '数值', type: 'number' }],
  }));
  const views = [];
  for (const t of tables) {
    for (let i = 0; i < 4; i++) views.push({ key: `${t.key}_v${i}`, title: `${t.label}视图${i + 1}`, kind: 'table', table: t.key });
  }
  return { version: 3, name: '多视图通用台', tables, views };
}

test('同表筛选与增删各保留一个入口，折叠后由仍可见的视图接替',t=>{
  const def=makeBigDef(), rt=createRuntime();
  def.views=[def.views[0],{...def.views[1],kind:'form'}];
  const data={a:[{_id:'a',id:'A'},{_id:'b',id:'B'}]};
  t.after(()=>rt.unmount());
  rt.mount(rt.h(createStudioViews(rt.React),{definition:def,data,onAction(){}}));
  const toggle=key=>{rt.click(rt.find(n=>n.props?.['data-view-collapse']===key));rt.flush();};
  const check=title=>{
    const search=rt.all(n=>n.props?.type==='search');
    assert.equal(search.length,1);
    assert.equal(search[0].props['aria-label'],'筛选 '+title);
    for (const label of ['＋ 新增','删除选中项']) {
      assert.equal(rt.all(n=>n.type==='button' && rt.textOf(n)===label).length,1,label);
    }
  };
  check(def.views[0].title);
  toggle('a_v0');check(def.views[1].title);
  toggle('a_v0');toggle('a_v1');check(def.views[0].title);
});

test('pure table grouping orders groups by first appearance and defaults large boards to first group only above threshold', () => {
  const def = validateDefinition(makeBigDef());
  const cards = def.views.map(view => ({ view, span: 2 }));
  const groups = groupCardsByTable(cards, def);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map(g => g.key), ['a', 'b', 'c']);
  assert.equal(groups[0].label, '数据域A');
  assert.equal(defaultGroupSelection(cards), 'a', '12 views default to first group');
  assert.equal(defaultGroupSelection(cards.slice(0, VIEW_GROUP_ALL_THRESHOLD)), 'all', 'threshold-sized board defaults to all');
  assert.equal(defaultGroupSelection(cards.slice(0, 3)), 'all');
});

test('StudioViews renders group tabs and per-card collapse toggles and filters rendered grid cards', async t => {
  const def = validateDefinition(makeBigDef());
  const data = { a: [{ _id: '1', id: 'A1', val: 5 }], b: [{ _id: '2', id: 'B1', val: 6 }], c: [{ _id: '3', id: 'C1', val: 7 }] };
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const Views = createStudioViews(rt.React);
  rt.mount(rt.h(Views, { definition: def, data, ui: { selected: {} }, locale: 'zh' }));
  await rt.settle(3);

  const renderedCards = () => rt.all(n => n.props?.className === 'wsv-card');
  assert.equal(renderedCards().length, 4, 'default group renders only first table 4 views, not all 12');
  assert.ok(renderedCards().every(n => n.props['data-view'].startsWith('a_v')));

  const allChip = rt.all(n => n.props?.['data-view-group'] === 'all')[0];
  assert.ok(allChip);
  rt.click(allChip);
  rt.flush();
  assert.equal(renderedCards().length, 12, 'All chip shows every view');

  const bChip = rt.all(n => n.props?.['data-view-group'] === 'b')[0];
  rt.click(bChip);
  rt.flush();
  assert.equal(renderedCards().length, 4);
  assert.ok(renderedCards().every(n => n.props['data-view'].startsWith('b_v')));

  // Collapse first card in group b.
  const foldBtn = rt.all(n => n.props?.['data-view-collapse'] === 'b_v0')[0];
  assert.ok(foldBtn);
  rt.click(foldBtn);
  rt.flush();
  assert.equal(rt.all(n => n.props?.['data-view-collapse'] === 'b_v0')[0].props['aria-expanded'], 'false');

  // Collapsed card keeps only its header and an empty hidden body target.
  const cardB0 = rt.find(n => n.props?.['data-view'] === 'b_v0');
  assert.ok(cardB0);
  assert.equal(cardB0.children.length, 2, 'collapsed card renders its header plus the addressed body target');
  assert.equal(cardB0.children[1].props.hidden, true, 'collapsed body target is hidden');
  assert.equal(cardB0.children[1].children.length, 0, 'collapsed card mounts no body content');

  // Expand all via toolbar button (展开全部).
  const expandBtn = rt.buttons().find(b => rt.textOf(b).includes('展开全部'));
  rt.click(expandBtn);
  rt.flush();
  assert.equal(rt.all(n => n.props?.['data-view-collapse'] === 'b_v0')[0].props['aria-expanded'], 'true');
});

test('Desk renders business Canvas before collapsible task/scenario/meta panels, collapses warnings & assumptions, and nests purge in More menu', async t => {
  const base = validateDefinition({
    version: 3, name: '清爽外壳台',
    tables: [{ key: 't', label: '表', primary: 'id', fields: [{ key: 'id', label: '键', type: 'text' }, { key: 'v', label: '值', type: 'number' }] }],
    views: [{ key: 'v1', title: '主表视图', kind: 'table', table: 't' }],
  });
  const board = {
    id: 'board-ia', name: '清爽外壳台', revision: 3, project: '', archived: false, base: { t: [] },
    definition: base, data: { t: [{ _id: '1', id: 'r1', v: 1 }] }, bindings: {}, evidence: [],
    warnings: Array.from({ length: 21 }, (_, i) => '需留意项' + i),
    assumptions: Array.from({ length: 16 }, (_, i) => '假设项' + i),
  };
  const rt = createRuntime();
  t.after(() => rt.unmount());
  const tr = key => studioZh['studio' + key] ?? key;
  const { Desk } = preview(rt.React, controls(rt.React));
  const s = { board, data: board.data, busy: '', stale: false, valid: true, changes: [], ui: { selected: {} }, scenario: null, instance: 1 };
  const tab = { read: () => ({ ...s, board }), set() {}, action() {}, scenario() {}, applyScenario() {} };
  const x = {
    t: tr, tab, s, locale: 'zh', api: { studio: async () => ({ scenarios: [] }) },
    session: { open() {}, checkLifecycle: () => true, restore: async () => {} },
    validity() {}, ask() {}, askLifecycle() {},
  };
  rt.mount(rt.h(Desk, { x }));
  await rt.settle(4);

  const els = rt.elements();
  const canvasIdx = els.findIndex(n => n.props && 'data-desk-canvas' in n.props);
  const metaIdx = els.findIndex(n => n.props && 'data-desk-meta' in n.props);
  const gridIdx = els.findIndex(n => n.props?.className === 'wsv-grid');
  assert.ok(canvasIdx > 0 && gridIdx > canvasIdx, 'business canvas and its view grid render inside Desk');
  assert.ok(metaIdx > gridIdx, 'meta/task/scenario panels render AFTER business grid, not before it');

  const metaDetails = rt.all(n => typeof n.props?.className === 'string' && n.props.className.includes('wsc-meta-details'));
  assert.ok(metaDetails.length >= 2, 'scenario and overview meta details rendered');
  assert.ok(metaDetails.every(d => d.props.open === undefined), 'meta details default collapsed');

  const moreDanger = rt.find(n => n.props?.className === 'wsc-more-danger');
  assert.ok(moreDanger, 'danger zone exists inside More menu');
  const dangerText = rt.textOf(moreDanger);
  assert.ok(dangerText.includes('归档工作台') && dangerText.includes('彻底删除'));
  assert.ok(rt.all(n => n.props?.['data-desk-more'] === 'true').length === 1);

  assert.match(buildDeskMetaSummary(tr, board), /概览与来源依据.*需留意 21.*假设 16/);
});

test('Maker assignment carries generic information-architecture constraints without mutating frozen ENGINE_GUIDE', async () => {
  const def = validateDefinition({ version: 3, name: '提示词台', tables: [{ key: 't', label: '表', primary: 'k', fields: [{ key: 'k', label: '键', type: 'text' }] }], views: [{ key: 'v', title: '表', kind: 'table', table: 't' }] });
  let prompt = '';
  await runMaker({}, {
    prompt: '做一个复杂工作台', provider: 'fake', model: 'offline', maxSteps: null, timeoutMs: null,
    runAgent: async (_ctx, opts) => {
      prompt = opts.prompt;
      const m = new Map(opts.tools.map(x => [x.name, x]));
      await m.get('workbench_define').execute({ definition: def }, opts.signal, { step: 1, maxSteps: null, remainingSteps: null });
      await m.get('workbench_validate').execute({}, opts.signal, { step: 2, maxSteps: null, remainingSteps: null });
      await m.get('workbench_submit').execute({}, opts.signal, { step: 3, maxSteps: null, remainingSteps: null });
      return 'done';
    },
  });
  assert.ok(prompt.includes('交互方案') && prompt.includes('workbench_design') && prompt.includes('workbench_test'));
  assert.ok(!prompt.includes('8–20 个') && prompt.includes('playbook') && prompt.includes('tool@1'));
  assert.equal(ENGINE_GUIDE.indexOf('canvas') < 4000, true, 'ENGINE_GUIDE frozen guide keeps canvas within default 4000-char inspect window');
});

test('Maker UI guides carry span, visibility and tool color guardrails without layout quotas', async () => {
  const { DESIGN_GUIDE, TOOL_GUIDE } = await import('../../src/dshome/platform/studio/maker/guide.mjs');
  assert.ok(DESIGN_GUIDE.includes('交互方案') && DESIGN_GUIDE.includes('8–12') && DESIGN_GUIDE.includes('visibleWhen') && DESIGN_GUIDE.includes('本表字段'));
  assert.ok(DESIGN_GUIDE.includes('config.accent') && !DESIGN_GUIDE.includes('8–20') && !TOOL_GUIDE.includes('8–20'));
  assert.ok(TOOL_GUIDE.includes('不要同时写 tone 和 color') && TOOL_GUIDE.includes('文字固定白色') && TOOL_GUIDE.includes('最多一个 tone:"accent"'));
  assert.equal(ENGINE_GUIDE.indexOf('canvas') < 4000, true);
});
