import test from 'node:test';
import assert from 'node:assert/strict';
import { preview } from '../../src/dshome/platform/studio/client/preview.mjs';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { studioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { createPlaybookPanel } from '../../src/dshome/platform/studio/client/playbook.mjs';
import { controls, style as sharedStyle } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

const tr = key => studioZh['studio' + key] ?? key;

function deskFixture() {
  const definition = validateDefinition({
    version: 3, name: '合同复核工作台',
    tables: [{ key: 'contracts', label: '合同', primary: 'code', fields: [
      { key: 'code', label: '编号', type: 'text' }, { key: 'title', label: '标题', type: 'text' },
    ] }],
    views: [{ key: 'v_contracts', title: '合同列表', kind: 'table', table: 'contracts' }],
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{ key: 'r1', label: '复核员', instructions: '复核', grants: { read: [{ table: 'contracts', fields: ['code'] }] } }],
      tasks: [{ key: 't_review', label: '条款复核', role: 'r1', goal: '复核合同' }],
    },
    playbook: { stages: [{ key: 'st1', label: '条款初审', taskKey: 't_review', views: ['v_contracts'] }] },
  });
  const data = { contracts: [{ _id: 'c1', code: 'HT-001', title: '星海传媒合同' }] };
  const board = { id: 'desk-hier', name: '合同复核工作台', project: '法务与商务合同', revision: 3, archived: false,
    definition, data, base: structuredClone(data), bindings: {}, evidence: [], warnings: [], assumptions: [] };
  const pb = {
    ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
    activeStageKey: 'st1', revision: 3, autoApprove: false, notice: null, error: null,
    stages: [{ key: 'st1', label: '条款初审', taskKey: 't_review', nextKey: null, views: ['v_contracts'], outputTable: 'contracts',
      rowCount: 1, state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true,
      runDisabledReason: null, missingInputs: [], inputPreview: [] }],
  };
  return { board, pb };
}

function descendants(node) {
  const out = [];
  (function walk(n) {
    if (n == null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    out.push(n);
    walk(n.children);
  })(node);
  return out;
}

async function settleUntil(runtime, predicate, label, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await runtime.settle(3);
    runtime.flush();
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  runtime.flush();
  assert.ok(predicate(), 'timeout waiting for ' + label);
}

test('Desk dirty 拆分：invalid 且无 changes 不显示未保存横幅/还原/保存，显示 Invalid 且保持锁定与 Playbook 无误报', async t => {
  const { board, pb } = deskFixture();
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const calls = [];
  const api = {
    t: (key, fallback) => tr(key) ?? fallback,
    async ai() { return { models: [] }; },
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'playbookStatus') return structuredClone(pb);
      if (req.action === 'taskList') return { ok: true, tasks: [] };
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      return { ok: true };
    },
  };
  const { Desk } = preview(runtime.React, controls(runtime.React), { playbookPollMs: 60000, projectPollMs: 60000 });
  const s = { board, data: board.data, busy: '', stale: false, valid: true, changes: [], ui: { selected: {} }, scenario: null, instance: 1, projects: null };
  const tab = { read: () => s, set() {}, load() {}, edit() {}, reset() {}, action() {}, scenario() {}, applyScenario() {}, begin() {}, reloadSaved() {} };
  const x = {
    t: tr, tab, s, locale: 'zh', api, validity: value => { s.valid = value; }, ask() {}, askLifecycle() {},
    session: { open() {}, checkLifecycle: () => true, restore: async () => {}, reload() {} },
  };
  runtime.mount(runtime.h(Desk, { x }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-panel'] === 'true')), 'playbook panel mounted');

  const modifyBtn = () => runtime.find(n => n.props?.['data-desk-modify'] === 'true');
  const saveBtn = () => runtime.find(n => n.props?.['data-desk-save'] === 'true');
  const rollbackBtn = () => runtime.buttons().find(n => runtime.textOf(n) === tr('RollbackEdits'));

  // Clean initial state: save/rollback placeholders absent, Modify present with tooltip, more menu items in DOM.
  assert.ok(modifyBtn(), 'modify button rendered');
  assert.equal(modifyBtn().props.disabled, false);
  assert.equal(runtime.textOf(modifyBtn()), '改版工作台');
  assert.match(modifyBtn().props.title, /修改工作台结构与视图.*单元格编辑/);
  assert.equal(saveBtn(), undefined, 'clean desk does not render save button');
  assert.equal(rollbackBtn(), undefined, 'clean desk does not render rollback button');
  assert.ok(runtime.find(n => n.type === 'details' && n.props?.className === 'wsc-more'), 'more menu details kept');
  assert.ok(runtime.text().includes(tr('Edit')) && runtime.text().includes(tr('SaveAs')) && runtime.text().includes(tr('History')));

  // Invoke the onValidityChange callback Desk wires into Canvas with zero local changes.
  x.validity(false);
  await runtime.settle(3);
  runtime.flush();

  assert.equal(s.changes.length, 0);
  assert.equal(s.valid, false);
  assert.equal(rollbackBtn(), undefined, 'invalid-only state never offers Revert unsaved edits');
  assert.equal(runtime.text().includes(tr('RollbackEdits')), false);
  assert.equal(runtime.text().includes(tr('UnsavedHint')), false, 'UnsavedHint absent when only invalid');
  assert.equal(saveBtn(), undefined, 'save button absent when not unsaved');
  const invalidNote = runtime.find(n => typeof n.props?.className === 'string' && n.props.className.includes('wsc-desk-invalid'));
  assert.ok(invalidNote, 'compact Invalid hint rendered');
  assert.equal(runtime.textOf(invalidNote), tr('Invalid'));
  assert.equal(modifyBtn().props.disabled, true, 'structural Modify remains locked while invalid');
  const pbPanel = runtime.find(n => n.props?.['data-playbook-panel'] === 'true');
  assert.equal(runtime.textOf(pbPanel).includes('请先保存或还原未保存修改'), false, 'PlaybookPanel never blames unsaved edits for invalid-only state');
  assert.equal(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'dirty'), undefined);

  // Meta <details> stay collapsed in props while mounting Tasks/Scenarios children inside.
  const metaDetails = runtime.all(n => n.type === 'details' && String(n.props?.className).includes('wsc-meta-details'));
  assert.ok(metaDetails.length >= 3, 'tasks, scenarios and overview details rendered');
  assert.ok(metaDetails.every(d => d.props.open === undefined), 'meta details default collapsed');
  assert.ok(calls.some(c => c.action === 'taskList'), 'Tasks inside closed meta details still mounts and loads');
  assert.ok(runtime.text().includes(tr('Invalid')));

  // Real unsaved edits bring back rollback, UnsavedHint, save count and Playbook dirty notice.
  s.changes = [{ type: 'edit', table: 'contracts', id: 'c1', field: 'code', value: 'HT-002' }];
  s.valid = true;
  await runtime.settle(3);
  runtime.flush();
  assert.ok(rollbackBtn(), 'rollback button appears for real unsaved edits');
  assert.ok(runtime.text().includes(tr('UnsavedHint')), 'UnsavedHint shown for real unsaved edits');
  assert.ok(saveBtn(), 'save button appears for real unsaved edits');
  assert.match(runtime.textOf(saveBtn()), /· 1$/);
  assert.ok(runtime.find(n => n.props?.['data-playbook-status'] === 'true' && n.props?.['data-kind'] === 'dirty'),
    'PlaybookPanel shows dirty hint only for real unsaved changes');

  s.changes = [];
  await runtime.settle(2);
  runtime.flush();
  assert.equal(saveBtn(), undefined, 'save button disappears again after reverting changes');

  // Scenarios inner panel is mounted inside collapsed meta details and loads on click when clean.
  const currentMetaDetails = runtime.all(n => n.type === 'details' && String(n.props?.className).includes('wsc-meta-details'));
  const scenarioEntry = currentMetaDetails
    .flatMap(d => descendants(d))
    .find(n => n.type === 'button' && runtime.textOf(n) === '情景试算');
  assert.ok(scenarioEntry, 'Scenarios component mounted inside meta details');
  assert.equal(runtime.click(scenarioEntry), true);
  await runtime.settle(4);
  runtime.flush();
  assert.ok(calls.some(c => c.action === 'scenarios'), 'Scenarios loads scenarios list from inside collapsed meta details');
});

test('PlaybookPanel 胶囊条/弱化停止按钮/提案分组说明头不污染 .wsc-pb-prop 计数，样式不含硬编码浅蓝', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const state = {
    ok: true, supported: true, hasPlaybook: true, isFallback: false, mode: 'step', pipelineActive: false,
    activeStageKey: 's1', revision: 3, autoApprove: false, notice: null, error: null,
    stages: [
      { key: 's1', label: '条款初审', taskKey: 't1', nextKey: 's2', views: [], outputTable: 'contracts', rowCount: 4,
        state: 'needs_review', taskId: 'task-1', taskStatus: 'awaiting_review', pendingProposals: 2,
        pendingItems: [
          { proposalId: 'p1', summary: 'C-1001 风险等级 低→中', creates: 0, updates: 2, baseRevision: 3 },
          { proposalId: 'p2', summary: 'C-1002 补充担保主体信息', creates: 1, updates: 0, baseRevision: 3 },
        ], canRun: true, runDisabledReason: null, missingInputs: [], inputPreview: [] },
      { key: 's2', label: '定稿归档', taskKey: 't2', nextKey: null, views: [], outputTable: 'contracts', rowCount: 1,
        state: 'idle', taskId: null, taskStatus: null, pendingProposals: 0, pendingItems: [], canRun: true,
        runDisabledReason: null, missingInputs: [], inputPreview: [] },
    ],
  };
  const api = { async studio() { return structuredClone(state); } };
  const Panel = createPlaybookPanel(runtime.React, controls(runtime.React), { pollMs: 60000 });
  runtime.mount(runtime.h(Panel, { api, board: { id: 'pb-cap', revision: 3 }, selected: {}, locale: 'zh' }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-playbook-panel'] === 'true')), 'panel ready');

  const cssText = runtime.all(n => n.type === 'style').map(n => runtime.textOf(n)).join('\n');
  assert.match(cssText, /\.wsc-pb-grid\{display:flex;/);
  assert.doesNotMatch(cssText, /grid-template-columns/);
  assert.doesNotMatch(cssText, /\.wsc-pb-cell\{[^}]*flex-direction:column/);
  assert.doesNotMatch(cssText, /#9db0ff|#c9d6ff/i);
  assert.doesNotMatch(sharedStyle, /#9db0ff|#c9d6ff/i);
  assert.match(sharedStyle, /\.wsc-btn\.wsc-cta\{[^}]*var\(--dsw-alias-button-primary-fill\)/);

  const cells = runtime.all(n => String(n.props?.className || '').split(/\s+/).includes('wsc-pb-cell'));
  assert.equal(cells.length, 2, 'stage capsules rendered');
  assert.ok(cells.every(c => c.type === 'button' && c.props['data-playbook-stage']));

  const stop = runtime.find(n => n.props?.['data-playbook-stop'] === 'true');
  assert.ok(stop, 'stop button kept');
  assert.ok(String(stop.props.className).includes('wsc-pb-stop'));
  assert.ok(!String(stop.props.className).split(/\s+/).includes('danger'), 'stop button uses quiet ghost style, not danger block');

  const autoToggle = runtime.find(n => n.props?.['data-playbook-auto-approve'] === 'true');
  assert.ok(String(autoToggle.props.className).includes('wsc-pb-auto'));
  assert.equal(autoToggle.props['aria-pressed'], false);

  const propsBox = runtime.find(n => n.props?.['data-playbook-proposals'] === 'true');
  assert.ok(propsBox);
  const head = runtime.find(n => n.props?.className === 'wsc-pb-list-head');
  assert.ok(head, 'proposal group header rendered');
  assert.equal(head.props['data-playbook-prop'], undefined, 'header never carries data-playbook-prop');
  assert.ok(!String(head.props.className).split(/\s+/).includes('wsc-pb-prop'), 'header never uses wsc-pb-prop class');
  assert.match(runtime.textOf(head), /阶段提案/);
  assert.match(runtime.textOf(head), /2 份待确认/);
  assert.equal(runtime.all(n => n.props?.className === 'wsc-pb-prop').length, 2, 'exactly two proposal rows, header not counted');
  assert.equal(runtime.all(n => n.props?.['data-playbook-prop']).length, 2, 'data-playbook-prop count unchanged');
  assert.equal(runtime.all(n => n.props?.className === 'wsc-pb-delta').length, 2, 'delta tags styled with chip class');
  assert.ok(runtime.textOf(propsBox).includes('批准'), 'Approve text kept');
  assert.ok(runtime.textOf(propsBox).includes('驳回'), 'Reject text kept');
  assert.equal(runtime.all(n => n.props?.['data-playbook-prop-approve']).length, 2);
  assert.ok(runtime.all(n => n.props?.['data-playbook-prop-reject']).length === 2);
  assert.ok(runtime.find(n => n.props?.['data-playbook-approve-only'] === 'true'));
  assert.ok(runtime.find(n => n.props?.['data-playbook-approve-next'] === 'true'));
});

test('Studio 标签页可见文本为纯工作台名称，完整名称/项目/版本与关闭 aria-label 分离', async t => {
  const { board } = deskFixture();
  const api = {
    t: undefined, setDirty() {}, subscribe: () => () => {},
    async ai() { return { models: [] }; },
    async studio(req) {
      if (req.action === 'list') return { boards: [structuredClone(board)] };
      if (req.action === 'get') return structuredClone(board);
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      if (req.action === 'taskList') return { ok: true, tasks: [] };
      return { ok: true };
    },
  };
  const ui = createRuntime();
  t.after(() => { ui.unmount(); disposeStudio(api); });
  const session = studioSession(api);
  t.after(() => session.dispose());
  session.open('desk', { id: board.id });
  await new Promise(resolve => setTimeout(resolve, 10));
  const Studio = createStudio(ui.React, { projectPollMs: 60000, assistantPollMs: 60000, playbookPollMs: 60000 });
  ui.mount(ui.h(Studio, { api, state: {}, locale: 'zh', active: true, initialMode: 'open', initialBoardId: board.id }));
  await ui.settle(8);

  const groups = ui.all(n => n.props?.className === 'wsc-group');
  assert.equal(groups.length, 1);
  const labelBtn = ui.find(n => n.type === 'button' && n.props?.['aria-pressed'] === true && String(n.props.className).startsWith('wsc-btn'));
  assert.ok(labelBtn, 'tab label button rendered');
  assert.equal(ui.textOf(labelBtn), board.name, 'visible tab label is pure board.name');
  assert.equal(labelBtn.props.title, `${board.name} · ${board.project} · v${board.revision}`);
  const panel = ui.find(n => n.props?.className === 'wsc-panel');
  assert.equal(panel.props['aria-label'], board.name);

  // Dirty marker prefixes bullet while title tooltip keeps full board context.
  const tab = session.read().tabs[0];
  tab.set({ changes: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'code', value: 'HT-9' }] });
  await ui.settle(3);
  const dirtyLabelBtn = ui.find(n => n.type === 'button' && n.props?.['aria-pressed'] === true && String(n.props.className).startsWith('wsc-btn'));
  assert.equal(ui.textOf(dirtyLabelBtn), `• ${board.name}`);
  assert.equal(dirtyLabelBtn.props.title, `${board.name} · ${board.project} · v${board.revision}`);
});
