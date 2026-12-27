import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { studioSession, disposeStudio } from '../../src/dshome/platform/studio/client/session.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { importPackage } from '../../src/dshome/platform/studio/portable/index.mjs';
import { studioZh, studioEn } from '../../src/dshome/platform/studio/client/locale.mjs';
import { feedbackProbe } from './probes.mjs';

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

// Stateful React harness with real effect semantics (deps, cleanup, unmount,
// render/effect loop detection). State updates schedule a re-render on the
// next refresh()/settle; tests drive timers with node:test mock timers.
function createEffectRuntime({ maxPasses = 40 } = {}) {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const instances = new Map(), typeIds = new WeakMap();
  let nextTypeId = 1, active = null, seen = new Set(), root = null, rendered = null;
  let pendingEffects = [], renders = 0, effectRuns = 0, loopDetected = false;
  const typeId = type => {
    if (!typeIds.has(type)) typeIds.set(type, nextTypeId++);
    return typeIds.get(type);
  };
  function renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${path}/${index}`)).filter(Boolean);
    if (typeof node !== 'object') return node;
    if (node.type === Fragment) return renderNode(node.children, path);
    if (typeof node.type === 'function') {
      const key = `${path}:${typeId(node.type)}`;
      let inst = instances.get(key);
      if (!inst) { inst = { states: [], refs: [], effects: [], hook: 0, dirty: false, unmounted: false }; instances.set(key, inst); }
      inst.hook = 0;
      inst.dirty = false;
      seen.add(key);
      const previous = active;
      active = inst;
      let output;
      try { output = node.type({ ...node.props, children: node.children }); }
      finally { active = previous; }
      return renderNode(output, key);
    }
    return { type: node.type, props: node.props || {}, path, children: renderNode(node.children, `${path}/c`) };
  }
  function effectHook(fn, deps) {
    const inst = active, index = inst.hook++;
    const prev = inst.effects[index];
    const changed = !prev || !Array.isArray(deps) || !Array.isArray(prev.deps) ||
      deps.length !== prev.deps.length || deps.some((value, i) => !Object.is(value, prev.deps[i]));
    if (!changed) return;
    const record = { deps, fn, cleanup: prev?.cleanup, hasCleanup: prev?.hasCleanup === true, run: true };
    inst.effects[index] = record;
    pendingEffects.push({ inst, index, record });
  }
  function runCleanup(record) {
    if (!record?.hasCleanup) return;
    record.hasCleanup = false;
    const cleanup = record.cleanup;
    record.cleanup = undefined;
    cleanup?.();
  }
  const React = {
    Fragment, createElement: h,
    useState(initial) {
      const inst = active, index = inst.hook++;
      if (!(index in inst.states)) inst.states[index] = typeof initial === 'function' ? initial() : initial;
      return [inst.states[index], value => {
        if (inst.unmounted) return;
        const prev = inst.states[index];
        const next = typeof value === 'function' ? value(prev) : value;
        if (!Object.is(next, prev)) { inst.states[index] = next; inst.dirty = true; }
      }];
    },
    useRef(initial) {
      const inst = active, index = inst.hook++;
      if (!(index in inst.refs)) inst.refs[index] = { current: initial };
      return inst.refs[index];
    },
    useLayoutEffect(fn, deps) { effectHook(fn, deps); },
    useEffect(fn, deps) { effectHook(fn, deps); },
    useSyncExternalStore(_subscribe, read) { return read(); },
    useCallback(fn) { active.hook++; return fn; },
    useMemo(fn) { active.hook++; return fn(); },
    useId() { active.hook++; return 'effect-runtime-id'; },
  };
  function flushEffects() {
    let guard = 0;
    while (pendingEffects.length) {
      if (++guard > 1000) throw new Error('effect flush loop');
      const list = pendingEffects; pendingEffects = [];
      for (const { inst, index, record } of list) {
        if (inst.unmounted || inst.effects[index] !== record || !record.run) continue;
        record.run = false;
        runCleanup(record);
        effectRuns++;
        const cleanup = record.fn();
        if (typeof cleanup === 'function') { record.hasCleanup = true; record.cleanup = cleanup; }
      }
    }
  }
  function unmountInstance(inst) {
    if (inst.unmounted) return;
    inst.unmounted = true;
    for (let index = inst.effects.length - 1; index >= 0; index--) runCleanup(inst.effects[index]);
  }
  function renderPass() {
    renders++;
    seen = new Set();
    rendered = renderNode(root, 'root');
    for (const [key, inst] of [...instances]) {
      if (seen.has(key)) continue;
      unmountInstance(inst);
      instances.delete(key);
    }
  }
  const hasDirty = () => { for (const key of seen) if (instances.get(key)?.dirty) return true; return false; };
  function refresh() {
    let passes = 0;
    renderPass();
    flushEffects();
    while (hasDirty()) {
      if (++passes > maxPasses) { loopDetected = true; throw new Error(`render/effect loop detected after ${maxPasses} passes`); }
      renderPass();
      flushEffects();
    }
    return rendered;
  }
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node !== 'object') return '';
    return textOf(node.children);
  };
  const elements = () => {
    const out = [];
    (function walk(node) {
      if (node == null || typeof node === 'boolean') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node !== 'object') return;
      out.push(node);
      walk(node.children);
    })(rendered);
    return out;
  };
  return {
    React, h,
    mount(element) { root = element; return refresh(); },
    refresh,
    unmount() {
      for (const inst of instances.values()) unmountInstance(inst);
      instances.clear(); pendingEffects = []; seen = new Set(); root = null; rendered = null;
    },
    all(predicate) { return elements().filter(predicate); },
    find(predicate) { return elements().find(predicate); },
    button(label) { return elements().find(node => node.type === 'button' && textOf(node).trim() === label); },
    buttons() { return elements().filter(node => node.type === 'button'); },
    click(node) { if (!node || node.props.disabled) return false; node.props.onClick?.(); return true; },
    change(node, checked) { node.props.onChange({ target: { checked } }); },
    choose(node, value) { node.props.onChange({ target: { value } }); },
    text: () => textOf(rendered),
    deskTitle: () => textOf(elements().find(node => node.props.className === 'wsc-desk-titlebar')),
    stats: () => ({ renders, effectRuns, loopDetected }),
  };
}

const clone = value => structuredClone(value);

function feedbackBoard(probe, data = probe.data) {
  return { id: 'board-1', name: '反馈分诊', project: '', revision: 1, updatedAt: 1, archived: false,
    definition: probe.definition, data, base: probe.data, bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [] };
}

function boardWithTriggers(probe, triggers) {
  const board = feedbackBoard(probe);
  board.definition = clone(probe.definition);
  board.definition.triggers = clone(triggers);
  return board;
}

function makeRun(probe, overrides = {}) {
  return {
    runId: 'run-1', boardId: 'board-1', operation: probe.operation, rowId: probe.inputRow,
    baseRevision: 1, provider: 'fake', model: 'model-a', status: 'proposed',
    createdAt: 1, updatedAt: 2, elapsedMs: 5,
    events: [{ status: 'queued', at: 1, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: 1, operation: probe.operation, rowId: probe.inputRow },
      { status: 'proposed', at: 2, operation: probe.operation, rowId: probe.inputRow }],
    diff: [
      { table: 'tickets', id: probe.inputRow, field: 'category', old: 'other', new: 'account' },
      { table: 'tickets', id: probe.inputRow, field: 'priority', old: 'low', new: 'high' },
      { table: 'tickets', id: probe.inputRow, field: 'reply_draft', old: '', new: probe.output.reply_draft },
    ],
    ...overrides,
  };
}

function armedEdit(overrides = {}) {
  return {
    triggerId: 'trig-edit', boardId: 'board-1', trigger: 'after_subject', operation: 'triage', table: 'tickets',
    provider: 'fake', model: 'model-a', armedAt: 1, condition: { type: 'edit', field: 'subject', to: '需要分诊' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 0, callsReserved: 0, tokensUsed: 0, tokensReserved: 0, remainingCalls: 5, remainingTokens: 5000 },
    ...overrides,
  };
}

function armedInterval(overrides = {}) {
  return {
    triggerId: 'trig-interval', boardId: 'board-1', trigger: 'periodic', operation: 'triage', table: 'tickets',
    provider: 'fake', model: 'model-a', armedAt: 1, condition: { type: 'interval', seconds: 60 },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 0, callsReserved: 0, tokensUsed: 0, tokensReserved: 0, remainingCalls: 5, remainingTokens: 5000 },
    ...overrides,
  };
}

function budgetSnapshot(used = { calls: 1, makerSteps: 0, tokens: 100 }, reserved = { tokens: 0 }, activeCalls = 0) {
  const limits = { maxCallsPerHour: 5, maxMakerStepsPerHour: 3, maxTokensPerHour: 1000, maxTokensPerCall: 500, maxActiveCalls: 2 };
  return { limits, used, reserved, activeCalls,
    remaining: { calls: limits.maxCallsPerHour - used.calls, makerSteps: limits.maxMakerStepsPerHour - used.makerSteps, tokens: limits.maxTokensPerHour - used.tokens } };
}

function createFakeHost({ board, runs = [], armed = [], budget, pending = {}, extra, pollTime = false }) {
  const state = { board, runs, armed, budget, pending };
  const handler = async request => {
    if (extra) {
      const result = await extra(request, state);
      if (result !== undefined) return result;
    }
    if (request.action === 'list') return { boards: [clone(state.board)] };
    if (request.action === 'get') return clone(state.board);
    if (request.action === 'operationList') return { runs: clone(state.runs), budget: clone(state.budget) };
    if (request.action === 'triggerStatus') return { armed: clone(state.armed), budget: clone(state.budget), pending: clone(state.pending) };
    if (request.action === 'operationPoll') {
      const run = state.runs.find(item => item.runId === request.runId);
      if (!run) throw Object.assign(Error('missing'), { code: 'NOT_FOUND' });
      // Real Host snapshots carry changing time fields every poll; they must
      // not be mistaken for a state transition.
      return clone(pollTime ? { ...run, elapsedMs: Number(Date.now()), updatedAt: Number(Date.now()) } : run);
    }
    throw Error(`Unexpected request: ${JSON.stringify(request)}`);
  };
  return { state, handler };
}

async function mountOperations(t, { board, handler, ai }) {
  const runtime = createEffectRuntime();
  const calls = [];
  const connection = { notify: null };
  const api = {
    t: undefined,
    setDirty() {},
    subscribe(fn) { connection.notify = fn; return () => { if (connection.notify === fn) connection.notify = null; }; },
    async ai(request, signal) {
      calls.push({ action: 'ai', request: request.action });
      if (ai) return ai(request, signal);
      return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
    },
    async studio(input, signal) {
      const request = parse(input);
      calls.push(request);
      if (request.action === 'assistantProjects') return { version: 0, items: [] };
      return handler(request, signal);
    },
  };
  const session = studioSession(api);
  t.after(() => { runtime.unmount(); session.dispose(); disposeStudio(api); });
  session.open('desk', { id: board.id });
  await tick();
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, { api, state: {}, active: true, locale: 'zh', navigationKey: 1, initialMode: 'resume' }));
  return { runtime, api, calls, session, connection };
}

const flush = async (runtime, rounds = 5) => {
  for (let i = 0; i < rounds; i++) {
    await tick(4);
    runtime.refresh();
  }
};
const count = (calls, action) => calls.filter(call => call.action === action).length;
const budgetDetail = runtime => runtime.find(node => node.props?.['data-ops-budget'] === 'true')?.props.title ?? '';
const usageDetail = runtime => runtime.all(node => Boolean(node.props?.['data-run-usage'])).map(node => node.props.title ?? '').join('\n');

function listOf(calls) {
  return calls.map(call => call.action).filter(action => action !== 'ai');
}

test('D1: unchanged polls send no extra reads; running→proposed auto-updates budget/armed/pending once and stops polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(1_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const running = makeRun(probe, { runId: 'run-1', status: 'running', diff: [], usage: null,
    events: [{ status: 'queued', at: 1, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: 2, operation: probe.operation, rowId: probe.inputRow }] });
  const proposed = makeRun(probe, { runId: 'run-1', status: 'proposed',
    usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    events: [{ status: 'queued', at: 1, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: 2, operation: probe.operation, rowId: probe.inputRow },
      { status: 'usage', at: 3, operation: probe.operation, rowId: probe.inputRow, usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      { status: 'proposed', at: 3, operation: probe.operation, rowId: probe.inputRow }] });
  const host = createFakeHost({
    board, runs: [running], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 100 }, { tokens: 500 }, 1),
    armed: [armedEdit({ lastRun: { runId: 'run-1', status: 'running' },
      budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 0, callsReserved: 1, tokensUsed: 0, tokensReserved: 500, remainingCalls: 4, remainingTokens: 4500 } })],
    pending: { 'board-1': 0 }, pollTime: true,
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);

  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.equal(count(calls, 'operationPoll'), 0);
  let text = runtime.text();
  assert.match(text, /运行中/);
  assert.match(text, /预留 500/);
  assert.match(text, /并发中 1/);
  assert.match(text, /调用 0\/5 · 剩余 4 · token 0\/5000 · 剩余 4500/);

  // Two unchanged poll ticks (time fields keep changing) cause zero extra reads.
  t.mock.timers.tick(700); await flush(runtime);
  t.mock.timers.tick(700); await flush(runtime);
  assert.equal(count(calls, 'operationPoll'), 2);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.match(runtime.text(), /运行中/);

  // The next poll observes running→proposed with settled usage.
  host.state.runs = [proposed];
  host.state.budget = budgetSnapshot({ calls: 2, makerSteps: 0, tokens: 115 }, { tokens: 0 }, 0);
  host.state.armed = [armedEdit({ lastRun: { runId: 'run-1', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 15, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4985 } })];
  host.state.pending = { 'board-1': 1 };
  t.mock.timers.tick(700); await flush(runtime);
  assert.equal(count(calls, 'operationPoll'), 3);
  assert.equal(count(calls, 'operationList'), 2, 'one status reconcile on the transition');
  assert.equal(count(calls, 'triggerStatus'), 2, 'one trigger reconcile on the transition');
  text = runtime.text();
  assert.match(text, /待审提案/);
  assert.match(usageDetail(runtime), /合计 15/);
  assert.match(budgetDetail(runtime), /调用 2\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 115\/1000/);
  assert.match(budgetDetail(runtime), /预留 0 · 并发中 0/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 15\/5000 · 剩余 4985/);
  assert.match(text, /待审提案 · 1/);
  assert.ok(runtime.button('确认写回'));
  assert.ok(runtime.button('丢弃提案'));

  // No active run remains: no polling loop, no status reads while idle.
  const settledCounts = listOf(calls).length;
  t.mock.timers.tick(700 * 8); await flush(runtime);
  assert.equal(listOf(calls).length, settledCounts, 'idle panel stops polling');
  assert.equal(count(calls, 'operationPoll'), 3);
  // Reads only: no Host write, no model completion was triggered by refreshing.
  assert.equal(count(calls, 'assistantProjects'), 1, 'unbound boards check once and never poll for project changes');
  const allowed = new Set(['get', 'list', 'assistantProjects', 'operationList', 'triggerStatus', 'operationPoll']);
  assert.equal(listOf(calls).every(action => allowed.has(action)), true, listOf(calls).join(','));
  const aiCalls = calls.filter(call => call.action === 'ai');
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].request, 'models');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: start/confirm/discard/stop reconcile budget, pending and runs without manual refresh or extra writes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(2_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const updated = clone(board); updated.revision = 2;
  updated.data.tickets[0] = { ...updated.data.tickets[0], ...probe.output };
  const newRunId = index => `run-${index}`;
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedEdit()], pending: {}, pollTime: true,
    extra: async (request, state) => {
      if (request.action === 'operationStart') {
        const run = makeRun(probe, { runId: newRunId(1), status: 'running', diff: [], usage: null, createdAt: 10,
          events: [{ status: 'queued', at: 10, operation: probe.operation, rowId: probe.inputRow },
            { status: 'running', at: 11, operation: probe.operation, rowId: probe.inputRow }] });
        state.runs = [run]; state.budget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 500 }, 1);
        return clone(run);
      }
      if (request.action === 'operationConfirm') {
        state.board = clone(updated);
        state.runs = [{ ...makeRun(probe, { runId: newRunId(1), status: 'confirmed', resultRevision: 2,
          usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 } }), diff: [] }];
        state.pending = { 'board-1': 0 };
        return clone(state.board);
      }
      if (request.action === 'operationDiscard') {
        const run = state.runs.find(item => item.runId === request.runId);
        const discarded = { ...run, status: 'discarded', diff: [], error: null, updatedAt: 30 };
        state.runs = state.runs.map(item => item.runId === run.runId ? discarded : item);
        state.pending = { 'board-1': 0 };
        return clone(discarded);
      }
      if (request.action === 'operationStop') {
        const run = state.runs.find(item => item.runId === request.runId);
        const cancelled = { ...run, status: 'cancelled', diff: [], error: { code: 'CANCELLED', message: 'x' }, updatedAt: 40 };
        state.runs = state.runs.map(item => item.runId === run.runId ? cancelled : item);
        state.budget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0);
        return clone(cancelled);
      }
      return undefined;
    },
  });
  const { runtime, calls, session } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.match(budgetDetail(runtime), /调用 0\/5 · 剩余 5 · 制作步数 0\/3 · token\(含缓存读\) 0\/1000/);

  // Start a manual run: the reserved Host budget appears automatically.
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  const modelSelect = () => runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  assert.ok(modelSelect(), 'model list auto-loaded by the mount effect');
  runtime.choose(modelSelect(), '0'); runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  runtime.change(opConsent(), true); runtime.refresh();
  assert.equal(runtime.button('开始运行').props.disabled, false);
  assert.equal(runtime.click(runtime.button('开始运行')), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationStart'), 1);
  let text = runtime.text();
  assert.match(text, /运行中/);
  assert.match(text, /预留 500/);
  assert.match(text, /并发中 1/);
  const afterStartReads = count(calls, 'operationList');

  // running → proposed observed by the existing 700ms poll.
  host.state.runs = [makeRun(probe, { runId: newRunId(1), status: 'proposed',
    usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 } })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 15 }, { tokens: 0 }, 0);
  host.state.pending = { 'board-1': 1 };
  t.mock.timers.tick(700); await flush(runtime);
  assert.equal(count(calls, 'operationList'), afterStartReads + 1);
  text = runtime.text();
  assert.match(text, /待审提案/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 15\/1000/);
  assert.match(text, /待审提案 · 1/);

  // Confirm: pending drops to 0 and the Board moves to v2 without manual refresh.
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationConfirm'), 1);
  text = runtime.text();
  assert.match(text, /已写回/);
  assert.equal(runtime.deskTitle(), board.name + 'v2');
  assert.match(text, /待审提案 · 0/);
  assert.equal(runtime.button('确认写回'), undefined);
  assert.equal(session.read().tabs[0].read().board.revision, 2);
  assert.equal(session.read().tabs[0].read().opConfirm, '');

  // Discard a fresh proposal: pending returns to 0 automatically.
  host.state.runs = [makeRun(probe, { runId: 'run-2', status: 'proposed', baseRevision: 2,
    usage: { available: true, inputTokens: 1, outputTokens: 1, totalTokens: 2 } })];
  host.state.pending = { 'board-1': 1 };
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.match(runtime.text(), /待审提案 · 1/);
  assert.equal(runtime.click(runtime.button('丢弃提案')), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationDiscard'), 1);
  text = runtime.text();
  assert.match(text, /已丢弃/);
  assert.match(text, /待审提案 · 0/);
  assert.equal(runtime.button('确认写回'), undefined);

  // Stop a running manual run: budget reservation is released automatically.
  host.state.runs = [makeRun(probe, { runId: 'run-3', status: 'running', diff: [], usage: null, baseRevision: 2 })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 15 }, { tokens: 500 }, 1);
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.match(runtime.text(), /预留 500 · 并发中 1/);
  assert.equal(runtime.click(runtime.button('停止')), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationStop'), 1);
  text = runtime.text();
  assert.match(text, /已取消/);
  assert.match(budgetDetail(runtime), /预留 0 · 并发中 0/);
  assert.equal(runtime.button('确认写回'), undefined);

  // running → failed observed by the poll: fixed error and settled budget
  // appear automatically as well.
  host.state.runs = [makeRun(probe, { runId: 'run-4', status: 'running', diff: [], usage: null, baseRevision: 2 })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 15 }, { tokens: 500 }, 1);
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.match(runtime.text(), /运行中/);
  host.state.runs = [makeRun(probe, { runId: 'run-4', status: 'failed', diff: [], baseRevision: 2,
    error: { code: 'OVER_BUDGET', message: 'x' }, usage: { available: true, inputTokens: 2, outputTokens: 1, totalTokens: 3 } })];
  host.state.budget = budgetSnapshot({ calls: 2, makerSteps: 0, tokens: 18 }, { tokens: 0 }, 0);
  t.mock.timers.tick(700); await flush(runtime);
  text = runtime.text();
  assert.match(text, /失败/);
  assert.match(text, /OVER_BUDGET/);
  assert.match(budgetDetail(runtime), /调用 2\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 18\/1000/);
  assert.match(budgetDetail(runtime), /预留 0 · 并发中 0/);

  // Only the user's explicit actions were writes; status refresh stayed read-only.
  assert.equal(count(calls, 'operationStart'), 1);
  assert.equal(count(calls, 'operationConfirm'), 1);
  assert.equal(count(calls, 'operationDiscard'), 1);
  assert.equal(count(calls, 'operationStop'), 1);
  assert.equal(count(calls, 'assistantProjects'), 1);
  assert.equal(listOf(calls).some(action => !['get', 'list', 'assistantProjects', 'operationList', 'triggerStatus', 'operationPoll', 'operationStart', 'operationConfirm', 'operationDiscard', 'operationStop'].includes(action)), false, listOf(calls).join(','));
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: edit trigger submission and OVER_BUDGET skip auto-refresh on Board revision without polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(3_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedEdit()], pending: {}, pollTime: true,
  });
  const { runtime, calls, session } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.match(budgetDetail(runtime), /调用 0\/5 · 剩余 5/);
  const tab = session.read().tabs[0];

  // A published revision fires the edit trigger on the Host; the new run and
  // reserved budget/arm counters appear without clicking "刷新运行".
  host.state.runs = [makeRun(probe, { runId: 'run-trig', status: 'running', source: 'trigger', trigger: 'after_subject', triggerId: 'trig-edit',
    diff: [], usage: null, baseRevision: 2, events: [{ status: 'queued', at: 20, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: 21, operation: probe.operation, rowId: probe.inputRow }] })];
  host.state.budget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 500 }, 1);
  host.state.armed = [armedEdit({ lastRun: { runId: 'run-trig', status: 'running' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 0, callsReserved: 1, tokensUsed: 0, tokensReserved: 500, remainingCalls: 4, remainingTokens: 4500 } })];
  assert.equal(tab.replaceBoard({ ...clone(board), revision: 2, updatedAt: 20 }), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 2, 'revision change reconciles once');
  assert.equal(count(calls, 'triggerStatus'), 2);
  let text = runtime.text();
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /预留 500 · 并发中 1/);
  assert.match(text, /调用 0\/5 · 剩余 4 · token 0\/5000 · 剩余 4500/);
  assert.equal(runtime.deskTitle(), board.name + 'v2');

  // The polled run settles to a proposal with usage: status + arm counters catch up.
  host.state.runs = [makeRun(probe, { runId: 'run-trig', status: 'proposed', source: 'trigger', trigger: 'after_subject', triggerId: 'trig-edit',
    usage: { available: true, inputTokens: 8, outputTokens: 4, totalTokens: 12 }, baseRevision: 2 })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 12 }, { tokens: 0 }, 0);
  host.state.armed = [armedEdit({ lastRun: { runId: 'run-trig', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } })];
  host.state.pending = { 'board-1': 1 };
  t.mock.timers.tick(700); await flush(runtime);
  text = runtime.text();
  assert.match(usageDetail(runtime), /合计 12/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 12\/1000/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.match(text, /待审提案 · 1/);

  // A later matching edit is skipped by the arm's OVER_BUDGET cap; only the
  // lastSkip and counters change, with no new run or provider call.
  const beforeSkipPoll = count(calls, 'operationPoll');
  const beforeSkipList = count(calls, 'operationList');
  const beforeSkipStatus = count(calls, 'triggerStatus');
  host.state.armed = [armedEdit({ lastRun: { runId: 'run-trig', status: 'proposed' }, lastSkip: { code: 'OVER_BUDGET', at: 30 },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } })];
  assert.equal(tab.replaceBoard({ ...clone(board), revision: 3, updatedAt: 30 }), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), beforeSkipList + 1);
  assert.equal(count(calls, 'triggerStatus'), beforeSkipStatus + 1);
  assert.equal(count(calls, 'operationPoll'), beforeSkipPoll, 'no active run, no poll');
  text = runtime.text();
  assert.match(text, /最近跳过 已达到次数或输出预算上限。 \[OVER_BUDGET\]/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.match(text, /待审提案 · 1/);
  // No armed interval trigger exists: idle time sends nothing.
  const idleCount = listOf(calls).length;
  t.mock.timers.tick(700 * 10); await flush(runtime);
  assert.equal(listOf(calls).length, idleCount);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1+D2: armed interval nextAt schedules one refresh per Host tick; CAPACITY skip and disarm stop timers with localized reason', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(4_000_000);
  const start = Number(Date.now());
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedInterval({ nextAt: start + 60_000 })], pending: {}, pollTime: true,
    extra: async (request, state) => {
      if (request.action === 'triggerDisarm') {
        state.armed = [];
        state.runs = state.runs.map(run => run.source === 'trigger' && run.status === 'proposed'
          ? { ...run, status: 'cancelled', diff: [], error: { code: 'DISARMED', message: '触发器已撤防' } } : run);
        state.pending = { 'board-1': 0 };
        return { armed: [], budget: clone(state.budget), pending: clone(state.pending) };
      }
      return undefined;
    },
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  let text = runtime.text();
  assert.match(text, /按间隔触发 60s/);
  assert.match(text, /已武装/);
  assert.match(budgetDetail(runtime), /调用 0\/5 · 剩余 5/);

  // Nothing happens before the due time: there is no polling loop.
  t.mock.timers.tick(59_999); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);

  // Host tick at +60s enqueues and runs a trigger run; nextAt advances.
  host.state.armed = [armedInterval({ nextAt: start + 120_000, lastTriggeredAt: start + 60_250, lastRun: { runId: 'run-int', status: 'running' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 0, callsReserved: 1, tokensUsed: 0, tokensReserved: 500, remainingCalls: 4, remainingTokens: 4500 } })];
  host.state.runs = [makeRun(probe, { runId: 'run-int', status: 'running', source: 'trigger', trigger: 'periodic', triggerId: 'trig-interval',
    diff: [], usage: null, createdAt: 100, events: [{ status: 'queued', at: start + 60_100, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: start + 60_200, operation: probe.operation, rowId: probe.inputRow }] })];
  host.state.budget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 500 }, 1);
  t.mock.timers.tick(351); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 2, 'one scheduled status read at the due tick');
  assert.equal(count(calls, 'triggerStatus'), 2);
  text = runtime.text();
  assert.match(text, /触发运行 · periodic/);
  assert.match(text, /运行中/);
  assert.match(text, /预留 500 · 并发中 1/);
  assert.match(text, /调用 0\/5 · 剩余 4 · token 0\/5000 · 剩余 4500/);

  // The discovered active run joins the existing 700ms poll; settling updates all.
  host.state.runs = [makeRun(probe, { runId: 'run-int', status: 'proposed', source: 'trigger', trigger: 'periodic', triggerId: 'trig-interval',
    usage: { available: true, inputTokens: 6, outputTokens: 6, totalTokens: 12 }, createdAt: 100 })];
  host.state.armed = [armedInterval({ nextAt: start + 120_000, lastTriggeredAt: start + 60_250, lastRun: { runId: 'run-int', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 12 }, { tokens: 0 }, 0);
  host.state.pending = { 'board-1': 1 };
  t.mock.timers.tick(700); await flush(runtime);
  text = runtime.text();
  assert.match(text, /待审提案/);
  assert.match(usageDetail(runtime), /合计 12/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 12\/1000/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.match(text, /待审提案 · 1/);
  const afterSettle = listOf(calls).length;
  t.mock.timers.tick(7_000); await flush(runtime);
  assert.equal(listOf(calls).length, afterSettle, 'no poll after the proposal settles');

  // Next Host tick is skipped for CAPACITY: one scheduled read shows lastSkip.
  const now = Number(Date.now());
  host.state.armed = [armedInterval({ nextAt: start + 180_000, lastTriggeredAt: start + 60_250, lastSkip: { code: 'CAPACITY', at: start + 120_300 },
    lastRun: { runId: 'run-int', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } })];
  t.mock.timers.tick(start + 120_351 - now); await flush(runtime);
  text = runtime.text();
  assert.match(text, /最近跳过 超过队列、并发或待审提案上限。 \[CAPACITY\]/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.match(text, /待审提案 · 1/);
  assert.equal(count(calls, 'operationPoll'), 1, 'skipped tick created no run');

  // Disarm cancels the pending triggered proposal with a localized reason,
  // updates pending/armed, and clears both the nextAt timer and polling.
  assert.equal(runtime.find(node => node.type === 'button' && node.props['data-trigger-disarm'] === 'periodic').props.title.includes('会取消尚未确认的触发提案'), true);
  assert.equal(runtime.click(runtime.find(node => node.type === 'button' && node.props['data-trigger-disarm'] === 'periodic')), true);
  await flush(runtime);
  assert.equal(count(calls, 'triggerDisarm'), 1);
  text = runtime.text();
  assert.match(text, /已随触发器撤防取消，未写回。 \[DISARMED\]/);
  assert.equal(text.includes('授权连接已失效或已取消'), false);
  assert.match(text, /待审提案 · 0/);
  assert.match(text, /未武装/);
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 12\/1000/);
  const afterDisarm = listOf(calls).length;
  t.mock.timers.tick(200_000); await flush(runtime);
  assert.equal(listOf(calls).length, afterDisarm, 'disarmed panel sends no timers or polls');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D2: disarm-all copy and result are explicit; manual proposals stay proposed and nothing auto-submits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(5_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const triggerEdit = makeRun(probe, { runId: 'run-trigger-edit', source: 'trigger', trigger: 'after_subject', triggerId: 'trig-edit',
    usage: { available: true, inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  const triggerInterval = makeRun(probe, { runId: 'run-trigger-interval', source: 'trigger', trigger: 'periodic', triggerId: 'trig-interval',
    usage: { available: true, inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
  const manual = makeRun(probe, { runId: 'run-manual' });
  const host = createFakeHost({
    board, runs: [triggerEdit, triggerInterval, manual], budget: budgetSnapshot({ calls: 3, makerSteps: 0, tokens: 24 }, { tokens: 0 }, 0),
    armed: [armedEdit({ lastRun: { runId: 'run-trigger-edit', status: 'proposed' } }),
      armedInterval({ nextAt: Number(Date.now()) + 3_600_000, lastRun: { runId: 'run-trigger-interval', status: 'proposed' } })],
    pending: { 'board-1': 3 }, pollTime: true,
    extra: async (request, state) => {
      if (request.action === 'triggerDisarm' && request.all === true) {
        state.armed = [];
        state.runs = state.runs.map(run => run.source === 'trigger'
          ? { ...run, status: 'cancelled', diff: [], error: { code: 'DISARMED', message: '触发器已撤防' } } : run);
        state.pending = { 'board-1': 1 };
        return { armed: [], budget: clone(state.budget), pending: clone(state.pending) };
      }
      return undefined;
    },
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  let text = runtime.text();
  assert.match(text, /撤防（含一键撤防全部）会立即取消尚未确认的触发运行提案/);
  assert.match(text, /手动提案不受影响/);
  assert.match(text, /也不会自动提交或重试/);
  const allButton = runtime.button('一键撤防全部');
  assert.ok(allButton);
  assert.equal(allButton.props.title.includes('会取消尚未确认的触发提案'), true);
  assert.equal(allButton.props.disabled, false);
  assert.match(text, /待审提案 · 3/);
  assert.equal(runtime.click(allButton), true);
  await flush(runtime);
  assert.equal(calls.filter(call => call.action === 'triggerDisarm' && call.all === true && call.id === 'board-1').length, 1);
  text = runtime.text();
  assert.equal((text.match(/已随触发器撤防取消，未写回。 \[DISARMED\]/g) ?? []).length, 2);
  assert.equal(text.includes('授权连接已失效或已取消'), false);
  assert.match(text, /待审提案 · 1/);
  assert.match(text, /未武装/);
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  // The manual proposal is untouched and still manually confirmable/discardable;
  // the two cancelled trigger runs no longer offer confirmation.
  assert.equal(runtime.button('确认写回') !== undefined, true);
  assert.equal(runtime.button('丢弃提案') !== undefined, true);
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.match(text, /运行记录（仅内存） · 3/);
  assert.match(text, /待审提案/);
  assert.equal(calls.some(call => ['operationConfirm', 'operationStart', 'triggerArm', 'edit'].includes(call.action)), false);
  assert.equal(calls.filter(call => call.action === 'ai').length, 1);
  const afterAll = listOf(calls).length;
  t.mock.timers.tick(200_000); await flush(runtime);
  assert.equal(listOf(calls).length, afterAll, 'nextAt timer cleared by disarm all');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: a proposed run expiring on the Host TTL updates to expired and pending 0 via one scheduled read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(7_000_000);
  const start = Number(Date.now());
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const proposed = makeRun(probe, { runId: 'run-exp', expiresAt: start + 1_800_000 });
  const host = createFakeHost({
    board, runs: [proposed], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 20 }, { tokens: 0 }, 0),
    armed: [], pending: { 'board-1': 1 }, pollTime: true,
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.match(runtime.text(), /待审提案 · 1/);
  assert.match(runtime.text(), /确认写回/);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  // Proposed runs are not active runs: nothing is polled before the TTL.
  t.mock.timers.tick(1_799_999); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'operationPoll'), 0);
  // The Host TTL monitor expires the proposal; one scheduled read reflects it.
  host.state.runs = [makeRun(probe, { runId: 'run-exp', status: 'expired', diff: [], expiresAt: start + 1_800_000,
    error: { code: 'TIMEOUT', message: 'x' } })];
  host.state.pending = { 'board-1': 0 };
  t.mock.timers.tick(351); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 2);
  assert.equal(count(calls, 'triggerStatus'), 2);
  let text = runtime.text();
  assert.match(text, /已过期/);
  assert.match(text, /TIMEOUT/);
  assert.match(text, /待审提案 · 0/);
  assert.equal(runtime.button('确认写回'), undefined);
  const after = listOf(calls).length;
  t.mock.timers.tick(120_000); await flush(runtime);
  assert.equal(listOf(calls).length, after, 'no timers remain once the proposal is expired');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: unmount and disconnect abort timers/in-flight work and never update or request afterwards', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(6_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const running = makeRun(probe, { runId: 'run-1', status: 'running', diff: [], usage: null,
    events: [{ status: 'queued', at: 1, operation: probe.operation, rowId: probe.inputRow },
      { status: 'running', at: 2, operation: probe.operation, rowId: probe.inputRow }] });
  const host = createFakeHost({
    board, runs: [running], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 100 }, { tokens: 500 }, 1),
    armed: [armedEdit(), armedInterval({ nextAt: Number(Date.now()) + 60_000 })], pending: { 'board-1': 0 }, pollTime: true,
  });
  const { runtime, calls, connection } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.match(runtime.text(), /已武装/);
  assert.equal(count(calls, 'operationList'), 1);

  // Disconnect: UI clears armed badges immediately.
  assert.equal(typeof connection.notify, 'function');
  connection.notify();
  await flush(runtime);
  let text = runtime.text();
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  assert.match(text, /尚未读取触发器状态/);
  assert.match(text, /未武装/);
  assert.equal(text.includes('已武装'), false);
  // Neither the 700ms poll nor the interval nextAt timer may fire afterwards.
  const afterDisconnect = listOf(calls).length;
  t.mock.timers.tick(200_000); await flush(runtime);
  assert.equal(listOf(calls).length, afterDisconnect, 'disconnect stops polling and scheduled reads');
  runtime.unmount();

  // Unmount with a poll response still in flight: its late result updates nothing.
  const probe2 = feedbackProbe();
  const board2 = boardWithTriggers(probe2, [
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const gate = Promise.withResolvers();
  const late = [];
  const host2 = createFakeHost({
    board: board2, runs: [makeRun(probe2, { runId: 'run-2', status: 'running', diff: [], usage: null })],
    budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 100 }, { tokens: 500 }, 1),
    armed: [armedInterval({ nextAt: Number(Date.now()) + 60_000 })], pending: { 'board-1': 0 },
    extra: async request => {
      if (request.action === 'operationPoll') {
        late.push(request);
        return gate.promise;
      }
      return undefined;
    },
  });
  const second = await mountOperations(t, { board: board2, handler: host2.handler });
  await flush(second.runtime);
  t.mock.timers.tick(700);
  await tick(4);
  assert.equal(late.length, 1, 'poll request is in flight when the panel unmounts');
  const beforeUnmount = listOf(second.calls).length;
  second.runtime.unmount();
  gate.resolve(makeRun(probe2, { runId: 'run-2', status: 'proposed',
    usage: { available: true, inputTokens: 1, outputTokens: 1, totalTokens: 2 } }));
  await tick(8);
  assert.equal(listOf(second.calls).length, beforeUnmount, 'no reconcile after unmount');
  t.mock.timers.tick(200_000);
  await tick(8);
  assert.equal(listOf(second.calls).length, beforeUnmount, 'no timers survive unmount');
});

test('UX: a failed model catalog reload clears selectedIndex, operation consent and trigger consent', async t => {
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0), armed: [], pending: {},
  });
  const aiState = { fail: false };
  const { runtime, calls } = await mountOperations(t, {
    board, handler: host.handler,
    ai: async () => {
      if (aiState.fail) throw Object.assign(Error('SECRET-RAW-RELOAD'), { code: 'UNAVAILABLE' });
      return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
    },
  });
  await flush(runtime);
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  const modelSelect = () => runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  runtime.choose(modelSelect(), '0'); runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  const triggerConsent = () => runtime.find(node => node.type === 'input' && node.props['data-trigger-consent'] === 'after_subject');
  runtime.change(opConsent(), true); runtime.refresh();
  runtime.change(triggerConsent(), true); runtime.refresh();
  const armButton = () => runtime.find(node => node.type === 'button' && node.props['data-trigger-arm'] === 'after_subject');
  assert.equal(runtime.button('开始运行').props.disabled, false);
  assert.equal(armButton().props.disabled, false);

  aiState.fail = true;
  assert.equal(runtime.click(runtime.button('重新加载模型')), true);
  await flush(runtime);
  const latestAi = calls.filter(call => call.action === 'ai').at(-1);
  assert.ok(latestAi);
  assert.equal(runtime.text().includes('SECRET-RAW-RELOAD'), false);
  assert.match(runtime.text(), /\[UNAVAILABLE\]/);
  assert.equal(modelSelect().props.value, '');
  assert.equal(opConsent().props.checked, false);
  assert.equal(triggerConsent().props.checked, false);
  assert.equal(runtime.button('开始运行').props.disabled, true);
  assert.equal(armButton().props.disabled, true);
  assert.equal(runtime.stats().loopDetected, false);
});

test('UX: import definition hint, errors and localized copy all explain the whale-app share-package shell', async t => {
  const probe = feedbackProbe();
  for (const dict of [studioZh, studioEn]) {
    const hint = dict.studioImportHint;
    assert.ok(hint.includes('"format":"whale-app"'));
    assert.ok(hint.includes('"version":3'));
    assert.ok(hint.includes('"definition"'));
    assert.ok(hint.includes('分享包') || hint.includes('share package'));
    assert.ok(hint.includes('裸定义') || hint.includes('bare definition'));
  }
  assert.throws(() => importPackage(JSON.stringify(probe.definition)), error => {
    const message = String(error.message);
    assert.match(message, /需要鲸鱼 v3 纯定义分享包/);
    assert.ok(message.includes('"format":"whale-app"'));
    assert.ok(message.includes('"version":3'));
    assert.ok(message.includes('"definition"'));
    assert.ok(message.includes('裸定义'));
    return true;
  });
  assert.throws(() => importPackage('{not json'), error => {
    const message = String(error.message);
    assert.match(message, /JSON 格式错误/);
    assert.ok(message.includes('"format":"whale-app"'));
    assert.ok(message.includes('"version":3'));
    assert.ok(message.includes('"definition"'));
    return true;
  });
  assert.throws(() => importPackage('x'.repeat(1024 * 1024 + 1)), error => {
    const message = String(error.message);
    assert.match(message, /1 MiB/);
    assert.ok(message.includes('"format":"whale-app"'));
    return true;
  });

  // The rendered Import page shows the same shell hint in both locales.
  for (const [locale, needles] of [['zh', ['鲸鱼 v3 分享包', '"format":"whale-app"', '不接受裸定义']],
    ['en', ['Whale v3 share package', '"format":"whale-app"', 'bare definition']]]) {
    const runtime = createEffectRuntime();
    const api = {
      t: undefined, setDirty() {}, subscribe() { return () => {}; },
      async ai() { return { models: [] }; },
      async studio(input) {
        const request = parse(input);
        if (request.action === 'list') return { boards: [] };
        throw Error(`Unexpected request: ${JSON.stringify(request)}`);
      },
    };
    const session = studioSession(api);
    t.after(() => { runtime.unmount(); session.dispose(); disposeStudio(api); });
    session.open('import');
    const Studio = createStudio(runtime.React);
    runtime.mount(runtime.h(Studio, { api, state: {}, active: true, locale, navigationKey: 1, initialMode: 'resume' }));
    await tick(4);
    runtime.refresh();
    const text = runtime.text();
    for (const needle of needles) assert.ok(text.includes(needle), `${locale} import page missing ${needle}`);
    runtime.unmount();
    session.dispose();
    disposeStudio(api);
  }
});

test('D1: a late manual refresh response never overwrites a newer automatic reconcile (B1)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(8_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedEdit()], pending: {}, pollTime: true,
  });
  const oldGate = Promise.withResolvers();
  let listCount = 0;
  const handler = async (request, signal) => {
    if (request.action === 'operationList') {
      listCount += 1;
      if (listCount === 2) {
        const old = { runs: clone(host.state.runs), budget: clone(host.state.budget) };
        await oldGate.promise;
        return old;
      }
      return { runs: clone(host.state.runs), budget: clone(host.state.budget) };
    }
    return host.handler(request, signal);
  };
  const { runtime, calls, session } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(listCount, 1);
  assert.match(budgetDetail(runtime), /调用 0\/5 · 剩余 5/);
  const tab = session.read().tabs[0];

  // Manual refresh #2 read the old Host state; its response is delayed.
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(6);
  runtime.refresh();
  assert.equal(listCount, 2, 'manual operationList request is in flight');
  assert.match(runtime.text(), /正在处理作业/);

  // A published revision triggers an automatic reconcile while manual is stale.
  host.state.runs = [makeRun(probe, { runId: 'run-trig', status: 'proposed', source: 'trigger', trigger: 'after_subject',
    triggerId: 'trig-edit', usage: { available: true, inputTokens: 8, outputTokens: 4, totalTokens: 12 }, baseRevision: 2 })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 12 }, { tokens: 0 }, 0);
  host.state.armed = [armedEdit({ lastRun: { runId: 'run-trig', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } })];
  host.state.pending = { 'board-1': 1 };
  assert.equal(tab.replaceBoard({ ...clone(board), revision: 2, updatedAt: 20 }), true);
  await flush(runtime);
  assert.equal(listCount, 3, 'newer automatic reconcile reads fresh state');
  let text = runtime.text();
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /待审提案 · 1/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 12\/1000/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.ok(runtime.button('确认写回'));
  assert.equal(runtime.button('刷新运行').props.disabled, false, 'superseded manual refresh releases busy');

  // Releasing the older manual response must not clobber the newer snapshot.
  oldGate.resolve();
  await flush(runtime);
  text = runtime.text();
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /待审提案 · 1/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.ok(runtime.button('确认写回'), 'new proposal stays confirmable');
  assert.equal(runtime.button('丢弃提案').props.disabled, false);
  assert.equal(listCount, 3, 'late manual response issues no new read');
  assert.equal(count(calls, 'triggerStatus'), 2, 'late superseded manual fetch does not call triggerStatus');
  const afterSettle = listOf(calls).length;
  t.mock.timers.tick(1000); await flush(runtime);
  assert.equal(listOf(calls).length, afterSettle, 'no residual timer or loop');
  assert.equal(count(calls, 'assistantProjects'), 1, 'unbound boards check once and never poll for project changes');
  const allowed = new Set(['get', 'list', 'assistantProjects', 'operationList', 'triggerStatus', 'operationPoll']);
  assert.equal(listOf(calls).every(action => allowed.has(action)), true, listOf(calls).join(','));
  assert.equal(calls.filter(call => call.action === 'ai').length, 1);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: atomic triggerStatus.runs snapshot wins over a stale operationList runs list (B1)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(8_500_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const oldBudget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0);
  const currentBudget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 12 }, { tokens: 0 }, 0);
  const currentRun = makeRun(probe, { runId: 'run-atomic', status: 'proposed', source: 'trigger', trigger: 'after_subject',
    triggerId: 'trig-edit', usage: { available: true, inputTokens: 8, outputTokens: 4, totalTokens: 12 }, baseRevision: 1 });
  const currentArmed = armedEdit({ lastRun: { runId: 'run-atomic', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } });
  const host = createFakeHost({ board, runs: [], budget: oldBudget, armed: [], pending: {}, pollTime: true });
  let listCalls = 0;
  const handler = async (request, signal) => {
    if (request.action === 'operationList') {
      listCalls += 1;
      return { runs: [], budget: clone(oldBudget) };
    }
    if (request.action === 'triggerStatus') {
      return { armed: [clone(currentArmed)], budget: clone(currentBudget), pending: { 'board-1': 1 }, runs: [clone(currentRun)] };
    }
    return host.handler(request, signal);
  };
  const { runtime, calls } = await mountOperations(t, { board, handler });
  await flush(runtime);
  const text = runtime.text();
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /待审提案 · 1/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(budgetDetail(runtime), /token\(含缓存读\) 12\/1000/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.ok(runtime.button('确认写回'));
  assert.equal(listCalls, 1, 'atomic status read needs no consistency follow-up');
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: disconnect during an in-flight manual refresh clears busy and recovers after reconnect (B2)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(9_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedEdit()], pending: {}, pollTime: true,
  });
  const gate = Promise.withResolvers();
  let listCalls = 0;
  const handler = async (request, signal) => {
    if (request.action === 'operationList') {
      listCalls += 1;
      if (listCalls === 2) {
        const snapshot = { runs: [], budget: clone(host.state.budget) };
        await gate.promise;
        return snapshot;
      }
      return { runs: clone(host.state.runs), budget: clone(host.state.budget) };
    }
    return host.handler(request, signal);
  };
  const { runtime, calls, session, connection } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(typeof connection.notify, 'function');
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(6); runtime.refresh();
  assert.match(runtime.text(), /正在处理作业/);
  assert.equal(runtime.button('刷新运行').props.disabled, true);

  // The session reports DISCONNECTED while the manual read is still pending.
  connection.notify();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false, 'busy cleared on disconnect');
  assert.equal(runtime.button('刷新运行').props.disabled, true, 'a disconnected panel refuses new actions');
  gate.resolve();
  await flush(runtime);
  assert.equal(listCalls, 2, 'late response after disconnect causes no new read');

  // Reconnect through the session reload path; the panel must stay usable.
  await session.reload();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false, 'busy stays cleared after reconnect');
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  const afterReconnect = listCalls;
  assert.equal(afterReconnect, 3, 'reconnect triggers one automatic reconcile');
  host.state.runs = [makeRun(probe, { runId: 'run-fresh', status: 'proposed', source: 'trigger', trigger: 'after_subject',
    triggerId: 'trig-edit', usage: { available: true, inputTokens: 2, outputTokens: 1, totalTokens: 3 }, baseRevision: 1 })];
  host.state.budget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 3 }, { tokens: 0 }, 0);
  host.state.pending = { 'board-1': 1 };
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.equal(listCalls, afterReconnect + 1);
  assert.match(runtime.text(), /待审提案 · 1/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: disconnect during an in-flight action clears busy and its late response is not applied after reconnect (B2)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(9_500_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const startGate = Promise.withResolvers();
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [], pending: {}, pollTime: true,
    extra: async (request, state) => {
      if (request.action === 'operationStart') {
        await startGate.promise;
        const run = makeRun(probe, { runId: 'run-late', status: 'running', diff: [], usage: null, createdAt: 10 });
        state.runs = [run];
        return clone(run);
      }
      return undefined;
    },
  });
  const { runtime, calls, session, connection } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  runtime.choose(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型'), '0');
  runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  runtime.change(opConsent(), true); runtime.refresh();
  assert.equal(runtime.click(runtime.button('开始运行')), true);
  await tick(6); runtime.refresh();
  assert.match(runtime.text(), /正在处理作业/);
  assert.equal(runtime.button('刷新运行').props.disabled, true);

  connection.notify();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false, 'busy cleared on disconnect');
  assert.equal(runtime.button('刷新运行').props.disabled, true, 'a disconnected panel refuses new actions');

  // Reconnect before the old start resolves: the automatic reconcile sees an
  // empty Host run list, then the stale start response arrives.
  await session.reload();
  await flush(runtime);
  assert.equal(runtime.text().includes('运行中'), false);
  startGate.resolve();
  await flush(runtime);
  assert.equal(count(calls, 'operationStart'), 1);
  assert.equal(runtime.text().includes('运行中'), false, 'late start response was ignored');
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  // Explicit refresh reads the authoritative Host state and shows the run.
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.match(runtime.text(), /运行中/);
  assert.match(runtime.text(), /run-late|触发运行|准备写回|分诊/);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: an UNCERTAIN proposal past expiresAt schedules no timer reads (B3)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(10_000_000);
  const start = Number(Date.now());
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const uncertain = makeRun(probe, { runId: 'run-uncertain', expiresAt: start + 1_800_000, uncertain: true,
    error: { code: 'UNCERTAIN', message: 'x' } });
  const host = createFakeHost({
    board, runs: [uncertain], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 20 }, { tokens: 0 }, 0),
    armed: [armedEdit()], pending: { 'board-1': 1 }, pollTime: true,
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.match(runtime.text(), /待审提案 · 1/);
  // Move past the TTL in steps; a 1s retry timer would fire repeatedly.
  for (let i = 0; i < 7; i++) { t.mock.timers.tick(300_000); await flush(runtime, 2); }
  assert.equal(count(calls, 'operationList'), 1, 'uncertain proposals never arm the TTL timer');
  assert.equal(count(calls, 'triggerStatus'), 1);
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(1000); await flush(runtime, 2); }
  assert.equal(count(calls, 'operationList'), 1, 'no persistent 1Hz loop after expiry');
  assert.equal(count(calls, 'triggerStatus'), 1);
  assert.equal(count(calls, 'operationPoll'), 0);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: a normal proposed run past TTL is refreshed once, then bounded if the Host keeps it proposed (B3)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(11_000_000);
  const start = Number(Date.now());
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const proposed = makeRun(probe, { runId: 'run-slow', expiresAt: start + 60_000 });
  const host = createFakeHost({
    board, runs: [proposed], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 5 }, { tokens: 0 }, 0),
    armed: [], pending: { 'board-1': 1 }, pollTime: true,
  });
  const { runtime, calls, session } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  t.mock.timers.tick(60_000 + 350); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 2, 'one read at expiry');
  assert.equal(count(calls, 'triggerStatus'), 2);
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(1000); await flush(runtime, 2); }
  assert.equal(count(calls, 'operationList'), 2, 'no persistent 1s retry after the one attempt');
  assert.equal(count(calls, 'triggerStatus'), 2);
  // A later real state change (Board revision) still refreshes normally.
  const tab = session.read().tabs[0];
  assert.equal(tab.replaceBoard({ ...clone(board), revision: 2, updatedAt: 99 }), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 3);
  assert.equal(runtime.stats().loopDetected, false);
});

test('UX: reloading the model catalog after the operations set changes clears stale selection and consents', async t => {
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0), armed: [], pending: {},
  });
  let modelSets = 0;
  const { runtime, session } = await mountOperations(t, {
    board, handler: host.handler,
    ai: async () => {
      modelSets += 1;
      return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
    },
  });
  await flush(runtime);
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  const modelSelect = () => runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  runtime.choose(modelSelect(), '0'); runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  const triggerConsent = () => runtime.find(node => node.type === 'input' && node.props['data-trigger-consent'] === 'after_subject');
  runtime.change(opConsent(), true); runtime.refresh();
  runtime.change(triggerConsent(), true); runtime.refresh();
  assert.equal(modelSelect().props.value, '0');
  assert.equal(opConsent().props.checked, true);
  assert.equal(triggerConsent().props.checked, true);
  assert.equal(modelSets, 1);

  // A definition change adds a second operation, so the catalog effect reloads.
  const next = clone(board);
  next.revision = 2;
  next.definition.operations.push({ ...clone(next.definition.operations[0]), key: 'triage_second', label: '第二次分诊' });
  const tab = session.read().tabs[0];
  assert.equal(tab.replaceBoard(next), true);
  await flush(runtime);
  assert.equal(modelSets, 2, 'catalog reloaded for the changed operations set');
  assert.equal(modelSelect().props.value, '');
  assert.equal(opConsent().props.checked, false);
  assert.equal(triggerConsent().props.checked, false);
  assert.equal(runtime.button('开始运行').props.disabled, true);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: far-future nextAt/expiresAt delays are clamped and only reconcile once actually due', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(12_000_000);
  const now = Number(Date.now());
  const far = now + 2147484947; // just past the 32-bit setTimeout maximum
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const proposed = makeRun(probe, { runId: 'run-far', expiresAt: far });
  const host = createFakeHost({
    board, runs: [proposed], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 5 }, { tokens: 0 }, 0),
    armed: [armedInterval({ nextAt: far })], pending: { 'board-1': 1 }, pollTime: true,
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);

  // At the clamped timer boundary neither deadline is due: no read, no 1ms storm.
  t.mock.timers.tick(2147483647); await flush(runtime, 3);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'triggerStatus'), 1);
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(10); await flush(runtime, 2); }
  assert.equal(count(calls, 'operationList'), 1, 'clamped re-arm never tight-loops');

  // At the real deadline the Host expires the run and advances nextAt; one
  // coalesced read picks both up.
  host.state.runs = [makeRun(probe, { runId: 'run-far', status: 'expired', diff: [], expiresAt: far,
    error: { code: 'TIMEOUT', message: 'x' } })];
  host.state.armed = [armedInterval({ nextAt: far + 120_000 })];
  host.state.pending = { 'board-1': 0 };
  t.mock.timers.tick(5350); await flush(runtime);
  assert.equal(count(calls, 'operationList'), 2);
  assert.equal(count(calls, 'triggerStatus'), 2);
  assert.match(runtime.text(), /待审提案 · 0/);
  const idle = listOf(calls).length;
  t.mock.timers.tick(60_000); await flush(runtime, 2);
  assert.equal(listOf(calls).length, idle);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: a Host nextAt that never advances is attempted at most three times, then stops polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(13_000_000);
  const now = Number(Date.now());
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  // nextAt is already due but the Host keeps returning the same stale value.
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [armedInterval({ nextAt: now - 1000 })], pending: {}, pollTime: true,
  });
  const { runtime, calls } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  // First retry fires after 1s; the Host still reports the same nextAt.
  for (let i = 0; i < 6; i++) { t.mock.timers.tick(1000); await flush(runtime, 3); }
  assert.equal(count(calls, 'operationList'), 4, 'initial read + 3 bounded attempts');
  assert.equal(count(calls, 'triggerStatus'), 4);
  const afterBound = listOf(calls).length;
  t.mock.timers.tick(60_000); await flush(runtime, 2);
  assert.equal(listOf(calls).length, afterBound, 'no timer remains after the bounded attempts');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: a mixed two-read snapshot triggers one bounded follow-up reconcile until pending matches visible runs (B1)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(14_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const oldBudget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0);
  const newBudget = budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 12 }, { tokens: 0 }, 0);
  const currentRun = makeRun(probe, { runId: 'run-mixed', status: 'proposed', source: 'trigger', trigger: 'after_subject',
    triggerId: 'trig-edit', usage: { available: true, inputTokens: 8, outputTokens: 4, totalTokens: 12 }, baseRevision: 1 });
  const currentArmed = armedEdit({ lastRun: { runId: 'run-mixed', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } });
  const host = createFakeHost({ board, runs: [], budget: oldBudget, armed: [], pending: {}, pollTime: true });
  let listCalls = 0;
  const handler = async (request, signal) => {
    if (request.action === 'operationList') {
      listCalls += 1;
      // First read is the stale side of a mixed snapshot; later reads are fresh.
      if (listCalls === 1) return { runs: [], budget: clone(oldBudget) };
      return { runs: [clone(currentRun)], budget: clone(newBudget) };
    }
    if (request.action === 'triggerStatus') {
      // Older-shape Host without runs: pending is updated but operationList lags.
      return { armed: [clone(currentArmed)], budget: clone(newBudget), pending: { 'board-1': 1 } };
    }
    return host.handler(request, signal);
  };
  const { runtime, calls } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(listCalls, 2, 'mismatch triggered exactly one follow-up read');
  assert.equal(count(calls, 'operationList'), 2);
  assert.equal(count(calls, 'triggerStatus'), 2);
  const text = runtime.text();
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /待审提案 · 1/);
  assert.match(budgetDetail(runtime), /调用 1\/5/);
  assert.match(text, /调用 1\/5 · 剩余 4 · token 12\/5000 · 剩余 4988/);
  assert.ok(runtime.button('确认写回'), 'proposal matching the pending count is visible');
  const after = listOf(calls).length;
  t.mock.timers.tick(60_000); await flush(runtime, 2);
  assert.equal(listOf(calls).length, after, 'consistent snapshot ends reconciliation');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1 B2b: while DISCONNECTED every action control is disabled and its entry refuses without RPC, busy or lock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(15_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ]);
  const proposed = makeRun(probe, { runId: 'run-prop', status: 'proposed',
    usage: { available: true, inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
  const running = makeRun(probe, { runId: 'run-run', status: 'running', diff: [], usage: null,
    events: [{ status: 'queued', at: 1, operation: probe.operation, rowId: probe.inputRow }] });
  const host = createFakeHost({
    board, runs: [proposed, running], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 6 }, { tokens: 500 }, 1),
    armed: [armedEdit()], pending: { 'board-1': 1 }, pollTime: true,
  });
  const { runtime, calls, session, connection } = await mountOperations(t, { board, handler: host.handler });
  await flush(runtime);
  // Open an operation request and grant the model/operation/trigger consents
  // so every action control is rendered enabled while connected.
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  runtime.choose(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型'), '0');
  runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  const triggerConsent = () => runtime.find(node => node.type === 'input' && node.props['data-trigger-consent'] === 'periodic');
  runtime.change(opConsent(), true); runtime.refresh();
  runtime.change(triggerConsent(), true); runtime.refresh();
  const armButton = () => runtime.find(node => node.type === 'button' && node.props['data-trigger-arm'] === 'periodic');
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.equal(runtime.button('丢弃提案').props.disabled, false);
  assert.equal(runtime.button('停止').props.disabled, false);
  assert.equal(runtime.button('开始运行').props.disabled, false);
  assert.equal(runtime.button('重新加载模型').props.disabled, false);
  assert.equal(armButton().props.disabled, false);

  const guarded = ['operationStart', 'operationConfirm', 'operationDiscard', 'operationStop',
    'triggerArm', 'triggerDisarm', 'operationList', 'triggerStatus'];
  const before = Object.fromEntries([...guarded, 'ai'].map(action => [action, count(calls, action)]));
  connection.notify();
  await flush(runtime);
  // Every Host-facing control is disabled while DISCONNECTED.
  for (const label of ['刷新运行', '确认写回', '丢弃提案', '停止', '开始运行', '重新加载模型', '一键撤防全部']) {
    assert.equal(runtime.button(label).props.disabled, true, `${label} is disabled while disconnected`);
  }
  assert.equal(armButton().props.disabled, true);
  assert.equal(opConsent().props.disabled, true);
  assert.equal(triggerConsent().props.disabled, true);
  // The running run keeps its own progress line; the panel-level busy line
  // (the only other wsc-status element) must not appear for refused actions.
  const statusNodes = () => runtime.all(node => node.props && node.props.className === 'wsc-status').length;
  const statusBefore = statusNodes();
  // The normal click path refuses disabled buttons...
  for (const label of ['刷新运行', '确认写回', '丢弃提案', '停止', '开始运行', '重新加载模型', '一键撤防全部']) {
    assert.equal(runtime.click(runtime.button(label)), false, `${label} click is refused while disconnected`);
  }
  // ...and even a direct handler invocation is rejected at the entry: no RPC,
  // no busy state and no tab confirm lock are taken.
  for (const label of ['刷新运行', '确认写回', '丢弃提案', '停止', '开始运行', '重新加载模型', '一键撤防全部']) {
    runtime.button(label).props.onClick();
  }
  armButton().props.onClick();
  await tick(8); runtime.refresh();
  for (const action of guarded) {
    assert.equal(count(calls, action), before[action], `${action} is not called while disconnected`);
  }
  assert.equal(count(calls, 'ai'), before.ai, 'no catalog reload was triggered either');
  assert.equal(statusNodes(), statusBefore, 'no refused action entered busy');
  assert.equal(session.read().tabs[0].read().opConfirm, '');

  // Reconnecting restores the controls and the ordinary auto reconcile.
  await session.reload();
  await flush(runtime);
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.equal(count(calls, 'operationList') > before.operationList, true, 'reconnect reconciles once');
  const readsAfterReconnect = count(calls, 'operationList');
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), readsAfterReconnect + 1);
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1 B2b: a confirm in flight during a disconnect releases busy and tab lock; a late settle cannot clear a newer busy', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(15_500_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const proposed = makeRun(probe, { runId: 'run-1', status: 'proposed',
    usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
  const confirmGate = Promise.withResolvers();
  const listGate = Promise.withResolvers();
  let holdList = false;
  const host = createFakeHost({
    board, runs: [proposed], budget: budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 15 }, { tokens: 0 }, 0),
    armed: [], pending: { 'board-1': 1 }, pollTime: true,
    extra: async request => (request.action === 'operationConfirm' ? confirmGate.promise : undefined),
  });
  const handler = async (request, signal) => {
    if (request.action === 'operationList' && holdList) {
      await listGate.promise;
      return { runs: clone(host.state.runs), budget: clone(host.state.budget) };
    }
    return host.handler(request, signal);
  };
  const { runtime, calls, session, connection } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await tick(6); runtime.refresh();
  assert.equal(count(calls, 'operationConfirm'), 1);
  assert.equal(session.read().tabs[0].read().opConfirm, 'confirm:run-1');
  assert.match(runtime.text(), /正在处理作业/);
  assert.equal(runtime.button('确认写回').props.disabled, true);

  // Disconnect while the confirmation is still in flight.
  connection.notify();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false, 'busy released on disconnect');
  assert.equal(session.read().tabs[0].read().opConfirm, '', 'tab confirm lock released on disconnect');

  // Reconnect: the proposal is still pending on the Host and can be acted on.
  await session.reload();
  await flush(runtime);
  assert.equal(runtime.button('确认写回').props.disabled, false, 'confirm is usable again after reconnect');
  assert.equal(runtime.button('刷新运行').props.disabled, false);

  // Start a newer read-only refresh that stays in flight...
  holdList = true;
  const beforeList = count(calls, 'operationList');
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(6); runtime.refresh();
  assert.equal(count(calls, 'operationList'), beforeList + 1);
  assert.match(runtime.text(), /正在处理作业/);
  assert.equal(runtime.button('刷新运行').props.disabled, true);

  // ...then let the old confirmation settle. It must neither apply its
  // response, retry itself, nor clear the newer refresh's busy state.
  confirmGate.resolve(clone(board));
  await tick(12); runtime.refresh();
  assert.equal(count(calls, 'operationConfirm'), 1, 'no automatic retry of the confirmation');
  assert.equal(session.read().tabs[0].read().board.revision, 1, 'late confirmation response ignored');
  assert.match(runtime.text(), /正在处理作业/, 'newer refresh still owns busy');
  assert.equal(runtime.button('刷新运行').props.disabled, true);
  listGate.resolve();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false);
  assert.equal(runtime.button('刷新运行').props.disabled, false);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1 B2b: a manual model reload left hanging by a disconnect is discarded and the catalog reloads on reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(16_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [], pending: {}, pollTime: true,
  });
  const modelGate = Promise.withResolvers();
  let aiCalls = 0, holdModels = false;
  const ai = async () => {
    aiCalls += 1;
    if (holdModels) { await modelGate.promise; return { models: [{ provider: 'late', model: 'late', name: 'Late' }] }; }
    return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
  };
  const { runtime, session, connection } = await mountOperations(t, { board, handler: host.handler, ai });
  await flush(runtime);
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  const modelSelect = () => runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  runtime.choose(modelSelect(), '0'); runtime.refresh();
  const opConsent = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && !('data-trigger-consent' in node.props))[0];
  runtime.change(opConsent(), true); runtime.refresh();
  assert.equal(modelSelect().props.value, '0');
  assert.equal(opConsent().props.checked, true);
  assert.equal(aiCalls, 1);

  // Manual catalog reload hangs; busy 'models' locks the panel.
  holdModels = true;
  assert.equal(runtime.click(runtime.button('重新加载模型')), true);
  await tick(4); runtime.refresh();
  assert.equal(aiCalls, 2);
  assert.match(runtime.text(), /正在处理作业/);
  assert.equal(runtime.button('重新加载模型').props.disabled, true);

  // Disconnect: local busy, route choice and consent are cleared; the
  // in-flight reload cannot keep the panel locked.
  connection.notify();
  await flush(runtime);
  assert.equal(runtime.text().includes('正在处理作业'), false, 'busy cleared on disconnect');
  assert.equal(modelSelect().props.value, '');
  assert.equal(opConsent().props.checked, false);

  // Reconnect reloads the catalog through the initial-effect epoch path.
  holdModels = false;
  await session.reload();
  await flush(runtime);
  assert.equal(aiCalls, 3, 'catalog reloaded once on reconnect');
  assert.equal(runtime.button('重新加载模型').props.disabled, false);
  assert.ok(runtime.text().includes('Model A'));
  // The old hanging reload settles after reconnect: ignored entirely.
  modelGate.resolve();
  await flush(runtime);
  assert.equal(runtime.text().includes('Late'), false, 'late catalog response ignored');
  assert.ok(runtime.text().includes('Model A'));
  assert.equal(modelSelect().props.value, '');
  assert.equal(opConsent().props.checked, false);
  assert.equal(runtime.button('重新加载模型').props.disabled, false);
  assert.equal(runtime.text().includes('正在处理作业'), false);
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: an old Host pending mismatch gets one bounded follow-up per independent signal and never loops', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(16_500_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const oldBudget = budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0);
  const currentArmed = armedEdit({ lastRun: { runId: 'run-hidden', status: 'proposed' },
    budget: { maxCalls: 5, maxTokens: 5000, callsUsed: 1, callsReserved: 0, tokensUsed: 12, tokensReserved: 0, remainingCalls: 4, remainingTokens: 4988 } });
  let listCalls = 0;
  const handler = async request => {
    if (request.action === 'operationList') { listCalls += 1; return { runs: [], budget: clone(oldBudget) }; }
    if (request.action === 'triggerStatus') return { armed: [clone(currentArmed)], budget: clone(oldBudget), pending: { 'board-1': 1 } };
    if (request.action === 'get') return clone(board);
    if (request.action === 'list') return { boards: [clone(board)] };
    throw Error(`Unexpected request: ${JSON.stringify(request)}`);
  };
  const { runtime, calls } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(listCalls, 2, 'initial read plus one follow-up only');
  assert.equal(count(calls, 'triggerStatus'), 2);
  assert.match(runtime.text(), /待审提案 · 1/);
  // A sticky mismatch does not keep scheduling follow-ups in the background.
  const settled = listOf(calls).length;
  t.mock.timers.tick(60_000); await flush(runtime, 2);
  assert.equal(listOf(calls).length, settled);
  // A new independent signal (manual refresh) may retry once more, bounded.
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime);
  assert.equal(listCalls, 4, 'the new signal gets its own single follow-up');
  assert.equal(count(calls, 'triggerStatus'), 4);
  assert.equal(runtime.button('刷新运行').props.disabled, false, 'manual busy is released');
  t.mock.timers.tick(60_000); await flush(runtime, 2);
  assert.equal(listCalls, 4, 'still no background loop');
  assert.equal(runtime.stats().loopDetected, false);
});

test('D1: a catalog response started before a disconnect is discarded across reconnect (initial effect epoch)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(17_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ]);
  const host = createFakeHost({
    board, runs: [], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }, { tokens: 0 }, 0),
    armed: [], pending: {}, pollTime: true,
  });
  const staleGate = Promise.withResolvers();
  let aiCalls = 0;
  const ai = async () => {
    aiCalls += 1;
    if (aiCalls === 1) { await staleGate.promise; return { models: [{ provider: 'stale', model: 'stale', name: 'Stale Catalog' }] }; }
    return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
  };
  const { runtime, session, connection } = await mountOperations(t, { board, handler: host.handler, ai });
  await tick(4); runtime.refresh();
  assert.equal(aiCalls, 1, 'initial catalog request is in flight');
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh(); await tick(4); runtime.refresh();
  assert.equal(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型'), undefined);
  connection.notify();
  await flush(runtime);
  await session.reload();
  await flush(runtime);
  assert.equal(aiCalls, 2, 'reconnect reloads the catalog once');
  assert.ok(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型'));
  assert.match(runtime.text(), /Model A/);
  assert.equal(runtime.text().includes('Stale Catalog'), false);
  // The pre-disconnect response arrives late and must not replace the fresh catalog.
  staleGate.resolve();
  await flush(runtime);
  assert.match(runtime.text(), /Model A/);
  assert.equal(runtime.text().includes('Stale Catalog'), false, 'late pre-disconnect catalog ignored');
  assert.equal(aiCalls, 2);
  assert.equal(runtime.stats().loopDetected, false);
});


test('B-poll: two active runs resolve out of order without aborting each other, reordering or overlapping batches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(20_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, []);
  const runA = makeRun(probe, { runId: 'run-a', status: 'running', model: 'model-a0', diff: [], usage: null });
  const runB = makeRun(probe, { runId: 'run-b', status: 'running', model: 'model-b0', diff: [], usage: null });
  const state = { runs: [runB, runA], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }) };
  const gates = new Map([['run-a', Promise.withResolvers()], ['run-b', Promise.withResolvers()]]);
  const firstSignals = new Map(), pollCounts = new Map(), inFlight = new Map();
  let maxPerRunInFlight = 0;
  const handler = async (request, signal) => {
    if (request.action === 'list') return { boards: [clone(board)] };
    if (request.action === 'get') return clone(board);
    if (request.action === 'operationList') return { runs: clone(state.runs), budget: clone(state.budget) };
    if (request.action === 'operationPoll') {
      const id = request.runId;
      const seen = (pollCounts.get(id) ?? 0) + 1;
      pollCounts.set(id, seen);
      if (seen === 1) firstSignals.set(id, signal);
      inFlight.set(id, (inFlight.get(id) ?? 0) + 1);
      maxPerRunInFlight = Math.max(maxPerRunInFlight, inFlight.get(id));
      try {
        if (seen === 1) return clone(await gates.get(id).promise);
        return clone(state.runs.find(item => item.runId === id));
      } finally {
        inFlight.set(id, inFlight.get(id) - 1);
      }
    }
    throw Error(`Unexpected request: ${JSON.stringify(request)}`);
  };
  const { runtime } = await mountOperations(t, { board, handler });
  await flush(runtime);
  const runOrder = () => runtime.all(node => node.props?.['data-run']).map(node => node.props['data-run']);
  assert.deepEqual(runOrder(), ['run-b', 'run-a']);

  t.mock.timers.tick(700);
  await tick(4);
  assert.equal(pollCounts.get('run-a'), 1);
  assert.equal(pollCounts.get('run-b'), 1);
  t.mock.timers.tick(700);
  await tick(4);
  assert.equal(pollCounts.get('run-a'), 1, 'slow in-flight batch does not overlap at 700ms');
  assert.equal(pollCounts.get('run-b'), 1);

  const nextA = { ...clone(runA), model: 'model-a1', updatedAt: Number(Date.now()) + 10 };
  const nextB = { ...clone(runB), model: 'model-b1', updatedAt: Number(Date.now()) + 10 };
  state.runs = [nextB, nextA];
  gates.get('run-b').resolve(nextB);
  await flush(runtime, 3);
  assert.equal(firstSignals.get('run-a').aborted, false, 'run-b settling never aborts run-a in-flight poll');
  assert.equal(firstSignals.get('run-b').aborted, false, 'activeKey membership is unchanged so effect did not restart');

  gates.get('run-a').resolve(nextA);
  await flush(runtime, 5);
  assert.deepEqual(runOrder(), ['run-b', 'run-a'], 'mergeRun updates in place instead of moving last reply to front');
  assert.match(runtime.text(), /model-a1/);
  assert.match(runtime.text(), /model-b1/);
  assert.equal(maxPerRunInFlight, 1);

  t.mock.timers.tick(700);
  await flush(runtime, 5);
  assert.equal(pollCounts.get('run-a'), 2, 'next batch starts only after previous batch settled');
  assert.equal(pollCounts.get('run-b'), 2);
  assert.equal(maxPerRunInFlight, 1);
});

test('B-poll: a late poll snapshot cannot overwrite a newer applied status reconcile even when poll ctrl is not aborted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(21_000_000);
  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, []);
  const initial = makeRun(probe, { runId: 'run-stay', status: 'running', model: 'model-initial', diff: [], usage: null });
  const fresh = { ...clone(initial), model: 'model-fresh',
    usage: { available: true, inputTokens: 6, outputTokens: 4, totalTokens: 10 } };
  let hostRuns = [initial];
  const pollGate = Promise.withResolvers();
  let pollSignal, pollCalls = 0;
  const handler = async (request, signal) => {
    if (request.action === 'list') return { boards: [clone(board)] };
    if (request.action === 'get') return clone(board);
    if (request.action === 'operationList') {
      return { runs: clone(hostRuns), budget: clone(budgetSnapshot({ calls: 1, makerSteps: 0, tokens: 10 })) };
    }
    if (request.action === 'operationPoll') {
      pollCalls += 1;
      pollSignal = signal;
      return pollGate.promise;
    }
    throw Error(`Unexpected request: ${JSON.stringify(request)}`);
  };
  const { runtime, calls } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.match(runtime.text(), /model-initial/);

  t.mock.timers.tick(700);
  await tick(4);
  assert.equal(pollCalls, 1, 'poll is in flight');

  hostRuns = [fresh];
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await flush(runtime, 5);
  assert.match(runtime.text(), /model-fresh/, 'manual status refresh applied fresh run state');
  assert.equal(pollSignal.aborted, false, 'activeKey stayed the same so poll request was not aborted');

  const listBefore = count(calls, 'operationList');
  pollGate.resolve({ ...clone(initial), model: 'model-stale-late', updatedAt: Number(Date.now()) + 500 });
  await flush(runtime, 6);
  assert.match(runtime.text(), /model-fresh/);
  assert.equal(runtime.text().includes('model-stale-late'), false, 'late poll issued before reconcile was discarded');
  assert.equal(count(calls, 'operationList'), listBefore, 'discarded stale poll triggers no extra reconcile');
});

test('B-poll: document.hidden pauses Operations poll and auto reconcile, aborts in-flight poll, resumes with one read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(22_000_000);
  const listeners = new Set();
  const fakeDoc = {
    hidden: false, visibilityState: 'visible',
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn); },
  };
  const previousDoc = globalThis.document;
  globalThis.document = fakeDoc;
  t.after(() => {
    if (globalThis.document === fakeDoc) {
      if (previousDoc === undefined) delete globalThis.document;
      else globalThis.document = previousDoc;
    }
  });
  const setHidden = hidden => {
    fakeDoc.hidden = hidden;
    fakeDoc.visibilityState = hidden ? 'hidden' : 'visible';
    for (const fn of [...listeners]) fn();
  };

  const probe = feedbackProbe();
  const board = boardWithTriggers(probe, []);
  const running = makeRun(probe, { runId: 'run-vis', status: 'running', model: 'model-vis', diff: [], usage: null });
  const host = createFakeHost({
    board, runs: [running], budget: budgetSnapshot({ calls: 0, makerSteps: 0, tokens: 0 }), pollTime: true,
  });
  const gate = Promise.withResolvers();
  let firstPoll = true, pollSignal;
  const handler = async (request, signal) => {
    if (request.action === 'operationPoll') {
      if (firstPoll) {
        firstPoll = false;
        pollSignal = signal;
        return gate.promise;
      }
      return clone(running);
    }
    return host.handler(request, signal);
  };
  const { runtime, calls } = await mountOperations(t, { board, handler });
  await flush(runtime);
  assert.equal(count(calls, 'operationList'), 1);
  assert.equal(count(calls, 'operationPoll'), 0, 'mount itself does not issue an immediate operationPoll');

  t.mock.timers.tick(700);
  await tick(4);
  assert.equal(count(calls, 'operationPoll'), 1);
  setHidden(true);
  await flush(runtime, 3);
  assert.equal(pollSignal.aborted, true, 'hiding aborts in-flight read-only operationPoll');

  t.mock.timers.tick(10_000);
  await flush(runtime, 3);
  assert.equal(count(calls, 'operationPoll'), 1, 'hidden panel sends no further operationPoll');
  assert.equal(count(calls, 'operationList'), 1, 'hidden panel sends no status reconcile');

  setHidden(false);
  await flush(runtime, 5);
  assert.equal(count(calls, 'operationList'), 2, 'restoring visibility triggers one immediate read-only status refresh');
  t.mock.timers.tick(700);
  await flush(runtime, 5);
  assert.equal(count(calls, 'operationPoll'), 2, 'poll timer resumed after visibility returns');
  gate.resolve(running);
  await flush(runtime, 3);
});
