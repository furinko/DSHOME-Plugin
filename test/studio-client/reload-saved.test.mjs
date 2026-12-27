import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { studioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { buildDeskMetaSummary } from '../../src/dshome/platform/studio/client/preview.mjs';
import { studioZh } from '../../src/dshome/platform/studio/client/locale.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

function workbench() {
  const definition = validateDefinition({
    version: 3, name: '后台核对台',
    tables: [
      { key: 'teams', label: '团队', primary: 'name', fields: [{ key: 'name', label: '名称', type: 'text' }] },
      { key: 'work', label: '项目', primary: 'name', fields: [{ key: 'name', label: '名称', type: 'text' }] },
    ],
    views: [{ key: 'v_work', title: '项目', table: 'work', kind: 'table' }],
  });
  const data = { teams: [{ _id: 'A', name: 'A' }], work: [{ _id: 'w1', name: '初版' }] };
  return { id: 'desk', name: '后台核对台', project: '', revision: 3, archived: false,
    definition, data, base: structuredClone(data), bindings: {}, evidence: [], warnings: [], assumptions: [] };
}

async function mount(t, onGet) {
  const ui = createRuntime();
  const state = { board: workbench() };
  let getCalls = 0;
  const api = {
    t: (_, fallback) => fallback, setDirty() {}, subscribe: () => () => {},
    async studio(req, signal) {
      if (req.action === 'list') return { boards: [structuredClone(state.board)] };
      if (req.action === 'get') {
        getCalls += 1;
        const custom = await onGet?.(req, signal, getCalls, state);
        if (custom !== undefined) return custom;
        return structuredClone(state.board);
      }
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'assistantProjects') return { version: 0, items: [] };
      throw Error(`Unexpected ${req.action}`);
    },
  };
  const Studio = createStudio(ui.React, { projectPollMs: 60000, assistantPollMs: 60000 });
  const props = { api, state: {}, locale: 'zh', initialMode: 'open', initialBoardId: 'desk' };
  ui.mount(ui.h(Studio, props));
  t.after(() => { ui.unmount(); disposeStudio(api); });
  await ui.settle(10);
  const session = studioSession(api), tab = session.read().tabs[0];
  const assertNotFrozen = () => {
    const content = ui.find(node => node.props?.className === 'wsc-content');
    assert.ok(content, 'desk content rendered');
    assert.equal(content.props.inert, false, 'background check never sets inert');
    assert.equal(content.props['aria-busy'], false, 'background check never sets aria-busy');
    assert.equal(ui.all(node => node.props?.role === 'status').some(node => ui.textOf(node).includes(studioZh.studioWaiting)), false,
      'background check renders no Waiting status');
  };
  return { ui, api, state, tab, session, assertNotFrozen, getCalls: () => getCalls };
}

test('reloadSaved 后台只读核对不冻结界面，应用新版本时保留 instance 与 ui', async t => {
  const gate = Promise.withResolvers();
  const env = await mount(t, (req, signal, count) => count === 2 ? gate.promise : undefined);
  const { ui, tab, assertNotFrozen } = env;
  const nextUi = { selected: { teams: 'A' }, filters: { work: '初版' } };
  tab.set({ ui: nextUi });
  await ui.settle();
  const instance = tab.read().instance;

  const pending = tab.reloadSaved();
  assert.ok(pending instanceof Promise);
  assert.equal(tab.read().busy, '');
  await ui.settle(3);
  assertNotFrozen();

  const next = structuredClone(env.state.board);
  next.revision = 4;
  next.data = { ...next.data, work: [{ _id: 'w1', name: '后台新版' }] };
  gate.resolve(next);
  await pending;
  await ui.settle();

  assert.equal(tab.read().board.revision, 4);
  assert.equal(tab.read().data.work[0].name, '后台新版');
  assert.deepEqual(tab.read().ui, nextUi, 'filters/selection survive background apply');
  assert.equal(tab.read().instance, instance, 'Canvas key instance is not bumped');
  assert.equal(tab.read().busy, '');
  assertNotFrozen();
});

test('reloadSaved 在途重复触发合并为一次尾随读取，最终应用最新 v3 不丢刷新', async t => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const env = await mount(t, (req, signal, count) => count === 2 ? first.promise : count === 3 ? second.promise : undefined);
  const { tab, getCalls } = env;
  const beforeInstance = tab.read().instance;

  const p1 = tab.reloadSaved();
  const p2 = tab.reloadSaved();
  const p3 = tab.reloadSaved();
  assert.equal(p2, p1, 'in-flight calls share the same Promise');
  assert.equal(p3, p1);
  assert.equal(getCalls(), 2, 'only one background get is in flight');

  first.resolve({ ...structuredClone(env.state.board), revision: 4 });
  await env.ui.settle(5);
  assert.equal(getCalls(), 3, 'exactly one trailing get issued after the first settles');
  assert.equal(tab.read().board.revision, 4, 'first result applied while clean');
  assert.equal(tab.read().busy, '');

  second.resolve({ ...structuredClone(env.state.board), revision: 5 });
  await p1;
  await env.ui.settle();
  assert.equal(tab.read().board.revision, 5, 'latest trailing result wins');
  assert.equal(getCalls(), 3, 'no fourth unrequested read');
  assert.equal(tab.read().instance, beforeInstance);
});

test('reloadSaved 在途期间本地编辑使旧回包失效，脏台发起前直接拒绝', async t => {
  const gate = Promise.withResolvers();
  const env = await mount(t, (req, signal, count) => count === 2 ? gate.promise : undefined);
  const { tab, getCalls, ui } = env;

  const pending = tab.reloadSaved();
  const current = tab.read(), localData = structuredClone(current.data);
  localData.work[0].name = '本地未保存输入';
  tab.action(current.instance, { type: 'edit', table: 'work', id: 'w1', field: 'name', value: '本地未保存输入' }, { data: localData });
  await ui.settle();
  gate.resolve({ ...structuredClone(env.state.board), revision: 4 });
  await pending;
  await ui.settle();
  assert.equal(tab.read().board.revision, 3);
  assert.equal(tab.read().data.work[0].name, '本地未保存输入');
  assert.equal(tab.read().changes.length, 1);
  assert.equal(tab.reloadSaved(), undefined, 'dirty tab refuses to start a read');
  assert.equal(getCalls(), 2);

  tab.set({ changes: [], data: tab.read().board.data });
  await ui.settle();
});

test('reloadSaved 在途期间经历本地编辑又还原或写入尝试后，仍不应用旧回包', async t => {
  let bgGate = Promise.withResolvers();
  const env = await mount(t, (req, signal, count) => count >= 2 ? bgGate.promise : undefined);
  const { tab, getCalls, ui } = env;

  const firstPromise = tab.reloadSaved();
  const before = tab.read(), draft = structuredClone(before.data);
  draft.work[0].name = '短暂编辑';
  tab.set({ changes: [{ type: 'edit' }], data: draft });
  tab.set({ changes: [], data: before.board.data });
  bgGate.resolve({ ...structuredClone(env.state.board), revision: 4, data: { ...structuredClone(before.data), work: [{ _id: 'w1', name: '迟到后台版' }] } });
  await firstPromise;
  await ui.settle();
  assert.equal(tab.read().board.revision, 3, 'local data epoch changed so stale reply is ignored');

  bgGate = Promise.withResolvers();
  const secondPromise = tab.reloadSaved();
  tab.set({ busy: 'edit' });
  tab.set({ busy: '' });
  bgGate.resolve({ ...structuredClone(env.state.board), revision: 5 });
  await secondPromise;
  await ui.settle();
  assert.equal(tab.read().board.revision, 3, 'in-flight write lifecycle invalidates background reply');
  assert.equal(getCalls(), 3);
});

test('后台 get 在途时手动 tab.load 照走原 flight，tab 关闭 abort 后台请求且迟到结果不落地', async t => {
  const bgGate = Promise.withResolvers();
  let bgSignal;
  const env = await mount(t, (req, signal, count, state) => {
    if (count === 2) { bgSignal = signal; return bgGate.promise; }
    if (count === 3) return { ...structuredClone(state.board), data: { ...structuredClone(state.board.data), work: [{ _id: 'w1', name: '手动读取' }] } };
    return undefined;
  });
  const { tab, ui, session } = env;
  const bgPromise = tab.reloadSaved();
  assert.equal(tab.read().busy, '');
  const manualPromise = tab.load();
  assert.equal(tab.read().busy, 'get', 'manual load keeps original call busy lifecycle');
  await manualPromise;
  await ui.settle();
  assert.equal(tab.read().busy, '');
  assert.equal(tab.read().data.work[0].name, '手动读取');

  bgGate.resolve({ ...structuredClone(env.state.board), revision: 9 });
  await bgPromise;
  await ui.settle();
  assert.equal(tab.read().board.revision, 3, 'late background reply cannot overwrite newer manual load');
  assert.equal(tab.read().data.work[0].name, '手动读取');
  assert.equal(session.read().tabs.includes(tab), true);
});

test('tab dispose abort 在途后台 get，迟到回包不再触发状态写入', async t => {
  let gate = Promise.withResolvers(), bgSignal;
  const env = await mount(t, (req, signal, count) => {
    if (count === 2) { bgSignal = signal; return gate.promise; }
    return undefined;
  });
  const { tab, session } = env;
  const before = tab.read();
  const pending = tab.reloadSaved();
  tab.close();
  assert.equal(bgSignal.aborted, true, 'close aborts background controller');
  gate.resolve({ ...structuredClone(env.state.board), revision: 8 });
  await pending;
  assert.equal(session.read().tabs.includes(tab), false);
  assert.equal(tab.read(), before, 'closed tab snapshot was never replaced');
  assert.equal(tab.read().board.revision, 3);
  gate = null;
});

test('buildDeskMetaSummary 直接读数组长度且字符串逐字不变', () => {
  const board = workbench();
  board.warnings = [{ text: 'w1' }, { text: 'w2' }];
  board.assumptions = [{ text: 'a1' }];
  const labels = { DeskMetaOverview: '概览与来源依据', Table: '表', View: '视图', Warnings: '需留意', DeskAssumptionsShort: '假设' };
  assert.equal(buildDeskMetaSummary(key => labels[key] ?? key, board), '概览与来源依据 · 2 表 · 1 视图 · 需留意 2 · 假设 1');
  assert.equal(buildDeskMetaSummary(key => labels[key] ?? key, { ...workbench() }), '概览与来源依据 · 2 表 · 1 视图');
});
