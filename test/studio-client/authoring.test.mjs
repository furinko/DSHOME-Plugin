import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { studioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { definitionChanges } from '../../src/dshome/platform/studio/client/forms.mjs';
import { evaluate, validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { emptyDefinition, syncViewExtensions, viewKind } from '../../src/dshome/platform/studio/editor/model.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { workspace } from '../../src/dshome/platform/studio/maker/draft.mjs';
import { reviewSuite } from '../../src/dshome/platform/studio/maker/review.mjs';
import { prepareRevision } from '../../src/dshome/platform/studio/store/model.mjs';
import { feedbackProbe } from '../studio-operations/probes.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

test('修改单个作业、触发器、角色权限、任务或流程阶段时，分别显示具体对象和前后值', () => {
  const old = validateDefinition(feedbackProbe().definition);
  const next = structuredClone(old);
  next.operations[0].instruction = '只起草简短回复';
  const changed = definitionChanges(old, validateDefinition(next));
  assert.equal(changed.length, 1);
  assert.equal(changed[0].key, 'triage');
  assert.deepEqual(changed[0].before, old.operations[0]);
  assert.deepEqual(changed[0].after, next.operations[0]);

  const base = {
    ...old, triggers: [{ key: 'sync', interval: 120 }],
    execution: { roles: [{ key: 'author', grants: { draftWrite: false } }], tasks: [{ key: 'write', goal: '起草' }] },
    playbook: { stages: [{ key: 'review', next: 'sign' }] },
  };
  const updated = structuredClone(base);
  updated.triggers[0].interval = 240;
  updated.execution.roles[0].grants.draftWrite = true;
  updated.execution.tasks[0].goal = '补充证据';
  updated.playbook.stages[0].next = 'recheck';
  const changes = definitionChanges(base, updated);
  assert.deepEqual(changes.map(d => d.key), ['sync', 'author', 'write', 'review']);
  assert.ok(changes.every(d => d.kind === 'edit' && d.before && d.after));
  assert.equal(changes[1].before.grants.draftWrite, false);
  assert.equal(changes[1].after.grants.draftWrite, true);
  assert.deepEqual(definitionChanges(updated, old).map(d => d.kind), Array(4).fill('remove'));
});

test('表、字段、视图与操作重排不漏报，插入项目或对象属性重排不误报', () => {
  const pair = () => [{ key: 'a' }, { key: 'b' }];
  const old = { tables: pair().map(t => ({ ...t, fields: pair() })), views: pair(), actions: pair() };
  const next = structuredClone(old);
  next.tables[0].fields.reverse();
  next.tables.reverse();
  next.views.reverse();
  next.actions.reverse();
  const changes = definitionChanges(old, next);
  assert.equal(changes.length, 4);
  assert.ok(changes.every(d => d.kind === 'reorder'));
  assert.deepEqual(changes.map(d => d.before), Array(4).fill(['a', 'b']));
  assert.deepEqual(changes.map(d => d.after), Array(4).fill(['b', 'a']));
  const inserted = structuredClone(old);
  inserted.tables[0] = { fields: pair(), key: 'a' };
  inserted.views.unshift({ key: 'new' });
  assert.deepEqual(definitionChanges(old, inserted).map(d => [d.key, d.kind]), [['new', 'add']]);
});

function fixture() {
  const definition = validateDefinition({
    version: 3, name: '分摊',
    tables: [{ key: 'costs', label: '明细', fields: [
      { key: 'price', label: '单价', type: 'number' },
      { key: 'total', label: '总额', type: 'number', formula: 'price * 2' },
    ] }],
    views: [
      { key: 'entry', kind: 'form', table: 'costs', title: '调整单价' },
      { key: 'result', kind: 'metrics', table: 'costs', fields: ['total'], title: '费用合计' },
    ],
  });
  const data = { costs: [{ _id: 'r', price: 7 }] };
  const base = { costs: [{ _id: 'r', price: 5 }] };
  return { definition, data, base, id: 'costs', name: definition.name, revision: 3, bindings: {}, project: '' };
}

function replay() {
  const { definition, data } = fixture();
  const suite = reviewSuite(), name = '更新一笔单价';
  suite.plan({ goal: '核算 <总额>', approach: '修改单价后自动重算', cases: [name] });
  const broken = structuredClone(definition);
  broken.tables[0].fields[1].formula = 'price * 3';
  const input = { table: 'costs', id: 'r', field: 'price', value: 9 };
  assert.throws(() => suite.test(broken, {
    name, data, steps: [{ view: 'entry', action: { type: 'edit', ...input } }],
    expect: [input, { table: 'costs', id: 'r', field: 'total', value: 18 }],
  }), /未通过/);
  suite.test(definition, { name });
  return suite.verify(definition);
}

async function mount(t, { locale = 'zh', board, review, draft = fixture(), jobs } = {}) {
  const ui = createRuntime(), calls = [];
  const ready = { jobId: 'j', status: 'ready', revision: 1, draft };
  const api = {
    setDirty() {}, subscribe: () => () => {},
    async ai(req) {
      assert.equal(req.action, 'models');
      return { models: [{ provider: 'fixture', model: 'offline' }] };
    },
    async studio(req) {
      calls.push(req);
      if (jobs && req.action !== 'list') return jobs.run(req);
      switch (req.action) {
        case 'list': return { boards: board ? [board] : [] };
        case 'get': return board;
        case 'assistantProjects': return { version: 0, items: [] };
        case 'scenarios': return { scenarios: [] };
        case 'start': return { ...ready, review };
        case 'amend': return { ...ready, revision: 2 };
        case 'revise': return { jobId: 'j', status: 'failed', revision: 3, error: '回放未通过', events: [{ message: '总额不匹配' }] };
        case 'confirm': return { ...board, ...draft, revision: board.revision + 1 };
        case 'stop': return { jobId: 'j', status: 'stopped' };
        default: throw Error(req.action);
      }
    },
  };
  const Studio = createStudio(ui.React);
  ui.mount(ui.h(Studio, { api, locale, state: {}, initialMode: board ? 'open' : 'create', initialBoardId: board?.id }));
  t.after(() => { ui.unmount(); disposeStudio(api); });
  await ui.settle();
  const tab = studioSession(api).read().tabs[0];
  const click = async label => { assert.ok(ui.click(ui.button(label)), label); await ui.settle(); };
  const start = async () => {
    const prompt = ui.find(n => n.props['data-whale-focus'] === 'studio-request');
    ui.change(prompt, '检查总额');
    await ui.settle();
    await click(locale === 'zh' ? '核对需求与授权 →' : 'Review request & access →');
    assert.equal(calls.some(c => c.action === 'start'), false);
    await click(locale === 'zh' ? '授权并开始' : 'Authorize and start');
  };
  const reviewText = () => ui.textOf(ui.find(n => n.props.className === 'wsc-review'));
  return { ui, calls, start, click, tab, reviewText };
}

test('制作工具回放经实际 Host 返回预览，画布可独立复现结果，手动改版撤下旧报告', async t => {
  const jobs = createController({
    evaluate, authorizeModel() {}, store: { run() { assert.fail('预览不应写入'); }, close() {} },
    async make() {
      const maker = workspace({ active() {}, requireReview: true });
      const def = emptyDefinition();
      const name = '验证不足一批时仍需一批';
      maker.workbench_design({ goal: '核对分批结果', approach: '按输入数量向上取整', cases: [name] });
      maker.workbench_define({ definition: syncViewExtensions({ ...def, views: [viewKind(def.views[0], 'tool', def.tables[0])] }) });
      maker.workbench_test({ name, steps: [{ view: 'v1', key: 'total', value: 3 }], expect: [{ view: 'v1', key: 'batches', value: 1 }] });
      await maker.workbench_submit({ validate: true });
      return maker.finish();
    },
  });
  const { ui, start, tab, reviewText } = await mount(t, { jobs });
  t.after(() => jobs.dispose());
  await start();
  await tab.poll();
  await ui.settle();
  assert.equal(tab.read().job.status, 'ready');
  assert.match(reviewText(), /核对分批结果.*回放通过 · 1.*验证不足一批时仍需一批/);
  assert.doesNotMatch(reviewText(), /未核验的视图|修正次数/);
  const count = () => ui.textOf(ui.find(n => n.props['data-control'] === 'batches'));
  assert.equal(count(), '所需批次0');
  ui.change(ui.inputs().find(n => n.props['aria-label'] === '数量'), '3');
  await ui.settle();
  assert.equal(count(), '所需批次1');
  assert.deepEqual(tab.read().job.draft.data, {});
  tab.editDraft();
  tab.set({ amendment: { ...tab.read().amendment, name: '重命名后' } });
  await tab.previewAmendment();
  await ui.settle();
  assert.equal(tab.read().job.revision, 2);
  assert.equal(tab.read().job.review, undefined);
  assert.equal(reviewText(), '');
  assert.match(ui.text(), /本版没有场景回放结果/);
});

test('本版回放和未覆盖项独立呈现，真实画布试调不改变验收记录或原始数据', async t => {
  const { ui, start, tab, click, reviewText } = await mount(t, { review: replay() });
  assert.match(ui.text(), /怎样判断结果正确/);
  await start();
  const text = reviewText();
  assert.match(text, /设计与验收.*核算 <总额>.*修改单价后自动重算/);
  assert.match(text, /修正次数 · 1/);
  assert.match(text, /回放通过 · 1.*更新一笔单价.*步数 1 · 核对项 2 · 调整单价/);
  assert.match(text, /未核验的视图 · 1.*费用合计/);
  assert.match(text, /使用合成数据.*桌面交互.*仍需试用/);
  const total = () => ui.textOf(ui.find(n => n.props['data-view'] === 'result'));
  assert.match(total(), /14/);
  ui.change(ui.inputs().find(n => n.props['aria-label'] === '单价'), '9');
  await ui.settle();
  assert.match(total(), /18/);
  assert.match(reviewText(), /未包含当前试调/);
  assert.equal(ui.button('确认创建工作台').props.disabled, true);
  assert.equal(tab.read().job.draft.data.costs[0].price, 7);
  await click('结束试调，恢复草案');
  assert.match(total(), /14/);
  assert.equal(reviewText(), text);
});

test('手改清除旧报告，后续制作失败保留真实原因和工具日志', async t => {
  const { ui, start, tab, reviewText } = await mount(t, { locale: 'en', review: replay() });
  await start();
  assert.match(reviewText(), /Design and verification.*Scenarios passed.*Views not verified/);
  tab.editDraft();
  await tab.previewAmendment();
  await ui.settle();
  assert.equal(reviewText(), '');
  assert.match(ui.text(), /No scenario results for this revision/);
  assert.equal(ui.button('Create workbench').props.disabled, false);
  await tab.revise('更新设计');
  await ui.settle();
  assert.equal(reviewText(), '');
  assert.match(ui.text(), /回放未通过.*总额不匹配/);
  assert.equal(ui.button('Create workbench'), undefined);
});

test('修订从已保存版本出发，显示前后差异，确认后保留用户单价与来源基线', async t => {
  const board = fixture();
  const proposed = structuredClone(board.definition);
  proposed.tables[0].fields[1].formula = 'price * 3';
  const draft = prepareRevision(board, { definition: proposed, data: { costs: [{ _id: 'r', price: 999 }] } }, { withBase: true });
  const { ui, click, start, calls, tab } = await mount(t, { board, draft });
  await click('交给助手修改');
  assert.match(ui.text(), /保留什么、修改什么和预期效果/);
  await start();
  assert.equal(calls.find(req => req.action === 'start').expectedRevision, board.revision);
  assert.match(ui.text(), /设计变化 · 1.*总额.*costs\.total/s);
  assert.match(ui.text(), /变更前.*price \* 2.*变更后.*price \* 3/s);
  await click('确认应用修改');
  assert.equal(tab.read().board.revision, 4);
  assert.equal(tab.read().data.costs[0].price, 7);
  assert.equal(tab.read().board.base.costs[0].price, 5);
  assert.match(ui.textOf(ui.find(n => n.props['data-view'] === 'result')), /21/);
});
