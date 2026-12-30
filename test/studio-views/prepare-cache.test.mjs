import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';
import { prepare, createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';

const definition = {
  version: 3, name: 'prepare 缓存测试台',
  tables: [
    { key: 'lines', label: '行', primary: 'key', fields: [
      { key: 'key', label: '键', type: 'text' },
      { key: 'qty', label: '量', type: 'number' },
      { key: 'cost', label: '值', type: 'number' },
      { key: 'ratio', label: '比', type: 'number', formula: 'cost / qty' },
    ] },
  ],
  views: [
    { key: 'grid', kind: 'table', title: '行表', table: 'lines' },
    { key: 'metrics', kind: 'metrics', title: '指标', table: 'lines', fields: ['cost'] },
  ],
};

function createHookHarness(renderComponent) {
  let hooks = [], cursor = 0, pendingEffects = [], dirty = false, lastProps = null;
  const changed = (prev, next) => !prev || !next || prev.length !== next.length || next.some((v, i) => !Object.is(v, prev[i]));
  const registerEffect = (fn, deps) => {
    const i = cursor++;
    const prev = hooks[i];
    if (!prev || changed(prev.deps, deps)) {
      hooks[i] = { deps: deps ? [...deps] : deps, cleanup: prev?.cleanup ?? null };
      pendingEffects.push({ i, fn });
    }
  };
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      const hook = hooks[i];
      return [hook.value, next => {
        const value = typeof next === 'function' ? next(hook.value) : next;
        if (!Object.is(value, hook.value)) { hook.value = value; dirty = true; }
      }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { current: initial };
      return hooks[i];
    },
    useId() {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { id: 'rid-' + i };
      return hooks[i].id;
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = hooks[i];
      if (!prev || changed(prev.deps, deps)) hooks[i] = { value: fn(), deps: deps ? [...deps] : deps };
      return hooks[i].value;
    },
    useLayoutEffect: registerEffect,
    useEffect: registerEffect,
  };
  function run(props) {
    if (props !== undefined) lastProps = props;
    let loops = 0, tree;
    do {
      dirty = false;
      cursor = 0;
      pendingEffects = [];
      tree = renderComponent(React, lastProps);
      const jobs = pendingEffects;
      pendingEffects = [];
      for (const job of jobs) {
        hooks[job.i].cleanup?.();
        hooks[job.i].cleanup = job.fn() ?? null;
      }
    } while (dirty && ++loops < 20);
    return tree;
  }
  return {
    run,
    unmount() { for (const h of hooks) h?.cleanup?.(); hooks = []; },
  };
}

function inspectTree(node, acc = { shared: null, views: [] }) {
  if (node == null || typeof node === 'boolean') return acc;
  if (Array.isArray(node)) { for (const child of node) inspectTree(child, acc); return acc; }
  if (typeof node !== 'object') return acc;
  if (node.props?.shared && !acc.shared) acc.shared = node.props.shared;
  if (node.props?.shared && node.props?.view) acc.views.push(node.props.view.key);
  for (const child of node.children ?? []) inspectTree(child, acc);
  return acc;
}

test('prepare keeps its public contract and StudioViews reuses last applyAction result only for identical data/ui/engine refs', () => {
  const data = { lines: [
    { _id: 'l1', key: 'a', qty: 0, cost: 4 },
    { _id: 'l2', key: 'b', qty: 2, cost: 8 },
  ] };
  const fresh = prepare(createEngine(definition), definition, data, {});
  assert.deepEqual(fresh.result.issues.map(i => i.code), ['DIV_ZERO']);
  assert.equal(fresh.problem(definition.tables[0], data.lines[0], definition.tables[0].fields[3]).code, 'DIV_ZERO');
  assert.deepEqual(fresh.cards.map(c => c.view.key), ['grid', 'metrics']);
  assert.equal(fresh.waiting, false);

  let Views = null;
  const rt = createHookHarness((React, props) => {
    Views ??= createStudioViews(React);
    return Views(props);
  });
  let actionCount = 0, uiChangeCount = 0;
  let lastNext = null, lastUi = null;
  const props = {
    definition, data, ui: {},
    onAction(action, next) { actionCount += 1; lastNext = next; },
    onUiChange(nextUi) { uiChangeCount += 1; lastUi = nextUi; },
  };
  rt.run(props);
  const first = inspectTree(rt.run());
  assert.deepEqual(first.views, ['grid', 'metrics']);
  assert.equal(first.shared.result.data.lines[0].qty, 0);
  assert.equal(first.shared.problem(definition.tables[0], data.lines[0], definition.tables[0].fields[3]).code, 'DIV_ZERO');

  first.shared.perform({ type: 'edit', table: 'lines', id: 'l1', field: 'qty', value: 4 }, 'grid');
  assert.equal(actionCount, 1);
  assert.equal(uiChangeCount, 1);
  assert.ok(lastNext && lastUi);

  const expectedPrepared = prepare(createEngine(definition), definition, lastNext.data, lastNext.ui);

  // Identical engine + exact next.data/next.ui references: must reuse applyAction's result without re-evaluating.
  const cachedRender = inspectTree(rt.run({ ...props, data: lastNext.data, ui: lastNext.ui }));
  assert.equal(cachedRender.shared.result, lastNext, 'cached result reused verbatim -> engine.evaluate skipped');
  assert.deepEqual(cachedRender.shared.result.rows, expectedPrepared.result.rows);
  assert.deepEqual(cachedRender.views, expectedPrepared.cards.map(c => c.view.key));
  for (const row of lastNext.rows.lines) {
    for (const field of definition.tables[0].fields) {
      assert.deepEqual(cachedRender.shared.problem(definition.tables[0], row, field), expectedPrepared.problem(definition.tables[0], row, field));
    }
  }

  // Different ui reference -> natural miss through prepare, still identical derived values.
  const missRender = inspectTree(rt.run({ ...props, data: lastNext.data, ui: { ...lastNext.ui } }));
  assert.notEqual(missRender.shared.result, lastNext, 'reference mismatch falls back to prepare');
  assert.deepEqual(missRender.shared.result.rows, lastNext.rows);
  assert.deepEqual(missRender.views, expectedPrepared.cards.map(c => c.view.key));

  // Back to exact refs -> lastComputed still holds committed next and is reused again.
  assert.equal(inspectTree(rt.run({ ...props, data: lastNext.data, ui: lastNext.ui })).shared.result, lastNext);

  // Failing verify throws before cache write and before onAction/updateUi.
  assert.throws(() => cachedRender.shared.perform({ type: 'edit', table: 'lines', id: 'l1', field: 'qty', value: 6 }, 'grid', () => {
    throw new Error('verify rejected');
  }), /verify rejected/);
  assert.equal(actionCount, 1, 'verify failure never calls onAction');
  assert.equal(uiChangeCount, 1, 'verify failure never calls onUiChange');

  rt.run({ ...props, data: lastNext.data, ui: { ...lastNext.ui } });
  assert.equal(inspectTree(rt.run({ ...props, data: lastNext.data, ui: lastNext.ui })).shared.result, lastNext,
    'failed perform did not overwrite previous good cache');

  // External data change (different reference) also bypasses cache cleanly.
  const externalData = { lines: lastNext.data.lines.map(r => r._id === 'l2' ? { ...r, cost: 20 } : r) };
  const externalRender = inspectTree(rt.run({ ...props, data: externalData, ui: lastNext.ui }));
  assert.notEqual(externalRender.shared.result, lastNext);
  assert.deepEqual(externalRender.shared.result.rows, prepare(createEngine(definition), definition, externalData, lastNext.ui).result.rows);
  assert.equal(externalRender.shared.result.rows.lines[1].ratio, 10);

  rt.unmount();
});
