import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio, studioZh, studioEn } from '../../src/dshome/platform/studio/client/index.mjs';
import { failureReason } from '../../src/dshome/platform/studio/client/locale.mjs';
import { studioSession, disposeStudio } from '../../src/dshome/platform/studio/client/session.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';
import { feedbackProbe } from './probes.mjs';

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Minimal stateful React harness matching the existing studio client tests.
function createRuntime() {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const instances = new Map(), typeIds = new WeakMap();
  let nextTypeId = 1, nextId = 1, active = null, seen = new Set(), root = null, rendered = null;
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
      if (!inst) { inst = { states: [], refs: [], hook: 0 }; instances.set(key, inst); }
      inst.hook = 0;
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
  const React = {
    Fragment, createElement: h,
    useState(initial) {
      const inst = active, index = inst.hook++;
      if (!(index in inst.states)) inst.states[index] = typeof initial === 'function' ? initial() : initial;
      return [inst.states[index], value => {
        const next = typeof value === 'function' ? value(inst.states[index]) : value;
        if (!Object.is(next, inst.states[index])) inst.states[index] = next;
      }];
    },
    useRef(initial) {
      const inst = active, index = inst.hook++;
      if (!(index in inst.refs)) inst.refs[index] = { current: initial };
      return inst.refs[index];
    },
    useLayoutEffect() { active.hook++; },
    useEffect() { active.hook++; },
    useSyncExternalStore(_subscribe, read) { return read(); },
    useId() {
      const inst = active, index = inst.hook++;
      if (!(index in inst.states)) inst.states[index] = `ui-${nextId++}`;
      return inst.states[index];
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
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
    mount(element) { root = element; rendered = renderNode(root, 'root'); return rendered; },
    refresh() {
      seen = new Set();
      rendered = renderNode(root, 'root');
      for (const key of [...instances.keys()]) if (!seen.has(key)) instances.delete(key);
      return rendered;
    },
    all(predicate) { return elements().filter(predicate); },
    find(predicate) { return elements().find(predicate); },
    button(label) { return elements().find(node => node.type === 'button' && textOf(node).trim() === label); },
    click(node) { if (!node || node.props.disabled) return false; node.props.onClick?.(); return true; },
    change(node, checked) { node.props.onChange({ target: { checked } }); },
    choose(node, value) { node.props.onChange({ target: { value } }); },
    text: () => textOf(rendered),
    textOf,
    deskTitle: () => textOf(elements().find(node => node.props.className === 'wsc-desk-titlebar')),
  };
}

const clone = value => structuredClone(value);

function baseApi(boards, handler) {
  const calls = [];
  const api = {
    t: undefined,
    setDirty() {},
    subscribe() { return () => {}; },
    async ai(request) {
      calls.push({ action: 'ai', ...request });
      return { models: [{ provider: 'fake', model: 'model-a', name: 'Model A' }] };
    },
    async studio(input, signal) {
      const request = parse(input);
      calls.push(request);
      const result = handler ? await handler(request, signal) : undefined;
      if (result !== undefined) return result;
      if (request.action === 'list') return { boards };
      if (request.action === 'get') return boards.find(board => board.id === request.id);
      throw Error(`Unexpected request: ${JSON.stringify(request)}`);
    },
  };
  return { api, calls };
}

function feedbackBoard(probe, data = probe.data) {
  return { id: 'board-1', name: '反馈分诊', project: '', revision: 1, updatedAt: 1, archived: false,
    definition: probe.definition, data, base: probe.data, bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [] };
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

async function mountDesk(t, probe, board, handler) {
  const runtime = createRuntime();
  const { api, calls } = baseApi([board], handler);
  const session = studioSession(api);
  t.after(() => { session.dispose(); disposeStudio(api); });
  session.open('desk', { id: board.id });
  await tick();
  const StudioComponent = createStudio(runtime.React);
  runtime.mount(runtime.h(StudioComponent, { api, state: {}, active: true, locale: 'zh' }));
  runtime.refresh();
  return { runtime, api, calls, session };
}

async function chooseModelAndConsent(runtime) {
  assert.equal(runtime.click(runtime.button('加载模型')), true);
  await tick(); runtime.refresh();
  const select = runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  assert.ok(select);
  runtime.choose(select, '0');
  runtime.refresh();
  const consent = runtime.find(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.ok(consent);
  runtime.change(consent, true);
  runtime.refresh();
}

test('declared view operation exposes disclosure, model choice, consent, status, diff review and confirm', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const updated = clone(board);
  updated.revision = 2;
  updated.data.tickets[0] = { ...updated.data.tickets[0], ...probe.output };
  const run = makeRun(probe);
  let listed = [];
  const { runtime, calls } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationStart') { listed = [run]; return run; }
    if (request.action === 'operationConfirm') {
      listed = [{ ...run, status: 'confirmed', error: null, uncertain: false, resultRevision: updated.revision }];
      return updated;
    }
  });

  // View card has a native, keyboard-focusable operation button.
  const entry = runtime.all(node => node.type === 'button' && node.props['data-operation'] === 'triage');
  assert.equal(entry.length, 1);
  assert.equal(entry[0].props.type, 'button');
  assert.equal(runtime.text().includes('分诊起草'), true);
  assert.equal(runtime.click(entry[0]), true);
  runtime.refresh();

  // Disclosure lists every field that will be sent and its current value, plus the model disclosure.
  let text = runtime.text();
  assert.match(text, /AI 作业/);
  assert.match(text, /将发送给模型的字段/);
  assert.match(text, /主题（subject）: 无法登录后台/);
  assert.match(text, /正文（message）: 从今早开始提示密码错误/);
  assert.match(text, /产品（product）: Console/);
  assert.match(text, /不会发送整表/);
  assert.equal(text.includes('SECRET-OTHER-ROW'), false);
  assert.equal(runtime.button('开始运行').props.disabled, true);

  await chooseModelAndConsent(runtime);
  assert.equal(runtime.button('开始运行').props.disabled, false);
  assert.equal(runtime.click(runtime.button('开始运行')), true);
  await tick();
  runtime.refresh();

  const startCall = calls.find(call => call.action === 'operationStart');
  assert.ok(startCall);
  assert.equal(startCall.id, 'board-1');
  assert.equal(startCall.expectedRevision, 1);
  assert.equal(startCall.operation, 'triage');
  assert.equal(startCall.rowId, 'T1');
  assert.equal(startCall.consent, true);
  assert.deepEqual([startCall.provider, startCall.model], ['fake', 'model-a']);
  assert.equal('secret' in startCall, false);

  text = runtime.text();
  assert.ok(runtime.find(node => node.type === 'table' && node.props.className === 'wsc-diff' && node.props['aria-label'] === '字段差异提案'), 'diff proposal table rendered');
  assert.match(text, /回复草稿/);
  assert.match(text, /other/);
  assert.match(text, /account/);
  assert.ok(runtime.button('确认写回'));
  assert.ok(runtime.button('丢弃提案'));
  assert.ok(runtime.button('停止'));
  for (const label of ['确认写回', '丢弃提案', '停止']) assert.equal(runtime.button(label).props.type, 'button');

  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await tick();
  runtime.refresh();
  const confirmCall = calls.find(call => call.action === 'operationConfirm');
  assert.ok(confirmCall);
  assert.equal(confirmCall.runId, 'run-1');
  assert.equal(confirmCall.expectedRevision, 1);
  assert.match(confirmCall.requestId, /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
  text = runtime.text();
  assert.match(text, /已确认写回/);
  assert.equal(runtime.deskTitle(), board.name + 'v2');
  assert.equal(runtime.button('确认写回'), undefined);

  // Discard works for a fresh proposal in a separate request handler.
  const discarded = { ...run, runId: 'run-discard', status: 'discarded', diff: [] };
  let discardedList = [];
  const second = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: discardedList };
    if (request.action === 'operationStart') { discardedList = [{ ...run, runId: 'run-discard' }]; return discardedList[0]; }
    if (request.action === 'operationDiscard') { discardedList = [discarded]; return discarded; }
  });
  second.runtime.click(second.runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  second.runtime.refresh();
  await chooseModelAndConsent(second.runtime);
  second.runtime.click(second.runtime.button('开始运行'));
  await tick(); second.runtime.refresh();
  assert.equal(second.runtime.click(second.runtime.button('丢弃提案')), true);
  await tick(); second.runtime.refresh();
  const discardCall = second.calls.find(call => call.action === 'operationDiscard');
  assert.ok(discardCall);
  assert.match(second.runtime.text(), /已丢弃/);
  assert.equal(second.runtime.button('确认写回'), undefined);
});

test('operation errors show fixed localized codes and never raw exception text', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const run = makeRun(probe);
  let listed = [];
  const { runtime } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationStart') { listed = [run]; return run; }
    if (request.action === 'operationDiscard') {
      throw Object.assign(Error('SECRET-RAW-FAILURE'), { code: 'STALE', publicMessage: 'SECRET-RAW-FAILURE' });
    }
  });
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh();
  await chooseModelAndConsent(runtime);
  runtime.click(runtime.button('开始运行'));
  await tick(); runtime.refresh();
  runtime.click(runtime.button('丢弃提案'));
  await tick(); runtime.refresh();
  const text = runtime.text();
  assert.match(text, /STALE/);
  assert.match(text, /版本或状态已变化/);
  assert.equal(text.includes('SECRET-RAW-FAILURE'), false);
});

test('stop in UI marks a running proposal cancelled and never offers confirm', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const running = makeRun(probe, { status: 'running', diff: [] });
  const cancelled = { ...running, status: 'cancelled', error: { code: 'CANCELLED', message: 'x' } };
  let listed = [];
  const { runtime, calls } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationStart') { listed = [running]; return running; }
    if (request.action === 'operationStop') { listed = [cancelled]; return cancelled; }
  });
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh();
  await chooseModelAndConsent(runtime);
  runtime.click(runtime.button('开始运行'));
  await tick(); runtime.refresh();
  assert.ok(runtime.button('停止'));
  assert.equal(runtime.button('确认写回'), undefined);
  assert.equal(runtime.click(runtime.button('停止')), true);
  await tick(); runtime.refresh();
  assert.equal(calls.filter(call => call.action === 'operationStop').length, 1);
  assert.match(runtime.text(), /已取消/);
  assert.match(runtime.text(), /CANCELLED/);
  assert.equal(runtime.button('确认写回'), undefined);
});

test('XSS-looking proposal text renders as literal text nodes, never as HTML elements', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const run = makeRun(probe, { diff: [{ table: 'tickets', id: 'T1', field: 'reply_draft', old: '', new: payload }] });
  const { runtime } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: [run] };
  });
  // Load the run list through the panel's explicit refresh button (effects are not run in the harness).
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(); runtime.refresh();
  const text = runtime.text();
  assert.equal(text.includes(payload), true);
  assert.equal(runtime.all(node => node.type === 'img' || node.type === 'script' || node.type === 'iframe').length, 0);
  assert.equal(runtime.all(node => node.props && Object.hasOwn(node.props, 'dangerouslySetInnerHTML')).length, 0);
});

test('UNCERTAIN confirmation retries with the original requestId and resolves through the receipt', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const updated = clone(board);
  updated.revision = 2;
  updated.data.tickets[0] = { ...updated.data.tickets[0], ...probe.output };
  const run = makeRun(probe);
  let confirms = 0;
  let listed = [];
  const { runtime, calls } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationStart') { listed = [run]; return run; }
    if (request.action === 'operationConfirm') {
      confirms++;
      if (confirms === 1) throw Object.assign(Error('write result unknown'), { code: 'UNCERTAIN' });
      listed = [{ ...run, status: 'confirmed', error: null, uncertain: false, resultRevision: updated.revision }];
      return updated;
    }
  });
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh();
  await chooseModelAndConsent(runtime);
  runtime.click(runtime.button('开始运行'));
  await tick(); runtime.refresh();
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await tick(); runtime.refresh();
  assert.match(runtime.text(), /UNCERTAIN/);
  assert.equal(calls.filter(call => call.action === 'operationConfirm').length, 1);
  // Still proposed and reviewable: the retry is the receipt check for the same write.
  assert.ok(runtime.find(node => node.type === 'table' && node.props.className === 'wsc-diff' && node.props['aria-label'] === '字段差异提案'), 'diff proposal table rendered');
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await tick(); runtime.refresh();
  const confirmCalls = calls.filter(call => call.action === 'operationConfirm');
  assert.equal(confirmCalls.length, 2);
  assert.equal(confirmCalls[1].requestId, confirmCalls[0].requestId);
  assert.equal(confirmCalls[1].expectedRevision, 1);
  assert.match(runtime.text(), /已确认写回/);
  assert.equal(runtime.deskTitle(), board.name + 'v2');
  assert.equal(runtime.button('确认写回'), undefined);
});

test('dirty Desk blocks confirmation; an in-flight confirmation locks every edit path and keeps view state', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const updated = clone(board);
  updated.revision = 2;
  updated.data.tickets[0] = { ...updated.data.tickets[0], ...probe.output };
  const run = makeRun(probe);
  const gate = deferred();
  let listed = [run];
  const { runtime, calls, session } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationConfirm') return gate.promise.then(result => {
      listed = [{ ...run, status: 'confirmed', error: null, uncertain: false, resultRevision: updated.revision }];
      return result;
    });
  });
  // The initial operationList effect is not executed by this harness; load the
  // pending proposal through the explicit refresh button.
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(); runtime.refresh();
  assert.ok(runtime.button('确认写回'));
  const tab = session.read().tabs[0];
  const viewState = { selected: { tickets: 'T1' }, filters: { tickets: 'Console' } };
  tab.set({ ui: viewState });
  runtime.refresh();
  const change = { type: 'edit', table: 'tickets', id: 'T1', field: 'subject', value: 'unsaved local edit' };
  tab.set({ changes: [change] });
  runtime.refresh();
  assert.equal(runtime.button('确认写回').props.disabled, true);
  assert.equal(runtime.click(runtime.button('确认写回')), false);
  await tick(); runtime.refresh();
  assert.equal(calls.filter(call => call.action === 'operationConfirm').length, 0);
  assert.equal(tab.read().changes.length, 1);
  assert.equal(tab.read().data.tickets[0].subject, probe.data.tickets[0].subject);

  // Clear the dirty state so confirmation is allowed. The write stays in
  // flight while the user tries every edit path.
  tab.set({ changes: [] });
  runtime.refresh();
  assert.equal(runtime.button('确认写回').props.disabled, false);
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  runtime.refresh();
  assert.equal(tab.read().opConfirm, 'confirm:run-1');
  assert.equal(tab.read().changes.length, 0);
  // The Canvas receives busy/read-only through the session-level lock.
  const canvases = runtime.all(node => node.props && Object.hasOwn(node.props, 'data-readonly'));
  assert.ok(canvases.length >= 1);
  assert.equal(canvases.some(node => node.props['data-readonly'] === true), true);
  // A real Canvas edit callback is rejected and creates no local change.
  const editAction = { type: 'edit', table: 'tickets', id: 'T1', field: 'subject', value: 'typed while confirm in flight' };
  const next = createEngine(probe.definition).applyAction(tab.read().data, tab.read().ui, editAction);
  assert.throws(() => tab.action(tab.read().instance, editAction, next), /STALE|版本|状态/);
  assert.equal(tab.read().changes.length, 0);
  assert.equal(tab.read().data.tickets[0].subject, probe.data.tickets[0].subject);
  // Scenario edits and saves are locked out for the same in-flight window.
  assert.throws(() => tab.applyScenario(tab.read().instance, [editAction]), /STALE|版本|状态/);
  tab.scenario(tab.read().instance, { pending: 'scenario-edit' });
  assert.equal(tab.read().scenario, null);
  const editsBefore = calls.filter(call => call.action === 'edit').length;
  tab.edit();
  await tick();
  assert.equal(calls.filter(call => call.action === 'edit').length, editsBefore);
  assert.equal(tab.read().changes.length, 0);
  assert.equal(calls.filter(call => call.action === 'operationConfirm').length, 1);

  gate.resolve(updated);
  await tick(12); runtime.refresh();
  assert.equal(calls.filter(call => call.action === 'operationConfirm').length, 1);
  const after = tab.read();
  assert.equal(after.opConfirm, '');
  assert.equal(after.board.revision, 2);
  assert.equal(after.data.tickets[0].category, 'account');
  assert.deepEqual(after.changes, []);
  assert.equal(after.trial, null);
  assert.equal(after.form.modified, undefined);
  assert.deepEqual(after.ui, viewState);
  assert.match(runtime.text(), /已确认写回/);
  assert.equal(runtime.button('确认写回'), undefined);
});

test('a stale receipt never rolls back a newer Board; the client reloads the current revision', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe, clone(probe.data));
  board.revision = 3;
  board.data.tickets[0] = { ...board.data.tickets[0], subject: 'later revision on board' };
  const staleReceipt = feedbackBoard(probe, clone(probe.data));
  staleReceipt.revision = 2;
  staleReceipt.data.tickets[0] = { ...staleReceipt.data.tickets[0], ...probe.output };
  const run = makeRun(probe, { baseRevision: 1 });
  let listed = [run];
  const { runtime, calls, session } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: listed };
    if (request.action === 'operationConfirm') {
      listed = [{ ...run, status: 'confirmed', error: null, uncertain: false, resultRevision: 2 }];
      return staleReceipt;
    }
  });
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(); runtime.refresh();
  const tab = session.read().tabs[0];
  assert.equal(tab.read().board.revision, 3);
  assert.equal(runtime.click(runtime.button('确认写回')), true);
  await tick(16); runtime.refresh();
  const confirmCall = calls.find(call => call.action === 'operationConfirm');
  assert.ok(confirmCall);
  assert.equal(confirmCall.expectedRevision, 3);
  assert.equal(tab.read().board.revision, 3);
  assert.equal(tab.read().board.data.tickets[0].subject, 'later revision on board');
  assert.equal(tab.read().board.data.tickets[0].category, 'other');
  assert.equal(tab.read().opConfirm, '');
  // open() loaded once; the stale receipt triggered one fresh get instead of replacing.
  assert.equal(calls.filter(call => call.action === 'get').length, 2);
  assert.match(runtime.text(), /已确认写回/);
  assert.equal(runtime.button('确认写回'), undefined);
});

test('changing or reloading the selected model route clears consent and requires it again', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  const { runtime, api } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: [] };
  });
  api.ai = async () => ({ models: [
    { provider: 'fake', model: 'model-a', name: 'Model A' },
    { provider: 'fake', model: 'model-b', name: 'Model B' },
  ] });
  assert.equal(runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage')), true);
  runtime.refresh();
  assert.equal(runtime.click(runtime.button('加载模型')), true);
  await tick(); runtime.refresh();
  const modelSelect = () => runtime.find(node => node.type === 'select' && node.props['aria-label'] === '本次模型');
  const consentBox = () => runtime.find(node => node.type === 'input' && node.props.type === 'checkbox');
  runtime.choose(modelSelect(), '0');
  runtime.refresh();
  runtime.change(consentBox(), true);
  runtime.refresh();
  assert.equal(consentBox().props.checked, true);
  assert.equal(runtime.button('开始运行').props.disabled, false);
  // Switching the route invalidates the previous consent immediately.
  runtime.choose(modelSelect(), '1');
  runtime.refresh();
  assert.equal(consentBox().props.checked, false);
  assert.equal(runtime.button('开始运行').props.disabled, true);
  runtime.change(consentBox(), true);
  runtime.refresh();
  assert.equal(runtime.button('开始运行').props.disabled, false);
  // Reloading the catalog clears both the selection and its consent.
  assert.equal(runtime.click(runtime.button('重新加载模型')), true);
  await tick(); runtime.refresh();
  assert.equal(modelSelect().props.value, '');
  assert.equal(consentBox().props.checked, false);
  assert.equal(runtime.button('开始运行').props.disabled, true);
});

test('pure v3 boards render no operations panel or entry buttons', async t => {
  const runtime = createRuntime();
  const { api } = baseApi([]);
  const plain = { version: 3, name: '纯 v3', tables: [{ key: 'items', label: '项目', fields: [{ key: 'name', label: '名称', type: 'text' }] }],
    views: [{ key: 'list', title: '列表', kind: 'table', table: 'items' }] };
  const board = { id: 'plain-1', name: '纯 v3', project: '', revision: 1, updatedAt: 1, archived: false,
    definition: plain, data: { items: [{ _id: 'a', name: 'x' }] }, base: { items: [{ _id: 'a', name: 'x' }] }, bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [] };
  const previousStudio = api.studio;
  api.studio = async input => {
    const request = parse(input);
    if (request.action === 'get') return board;
    if (request.action === 'list') return { boards: [board] };
    return previousStudio(input);
  };
  const session = studioSession(api);
  t.after(() => { session.dispose(); disposeStudio(api); });
  session.open('desk', { id: board.id });
  await tick();
  const StudioComponent = createStudio(runtime.React);
  runtime.mount(runtime.h(StudioComponent, { api, state: {}, active: true, locale: 'zh' }));
  runtime.refresh();
  assert.equal(runtime.all(node => node.props && ('data-operation' in node.props || 'data-operations' in node.props)).length, 0);
  assert.equal(runtime.text().includes('AI 作业'), false);
  assert.match(runtime.text(), /纯 v3/);
});

test('capability_gap question renders as an explicit gap list, not as an ordinary clarification', async t => {
  const runtime = createRuntime();
  const { api } = baseApi([], request => {
    if (request.action === 'list') return { boards: [] };
    if (request.action === 'start') return {
      jobId: 'job-gap', status: 'question', revision: 1, events: [],
      question: '当前版本不支持所需能力，不会用台账冒充执行。', questionKind: 'capability_gap',
      questionGaps: ['定时或后台触发', '自动写回/自动提交'],
    };
  });
  const session = studioSession(api);
  t.after(() => { session.dispose(); disposeStudio(api); });
  const tab = session.open('create', { prompt: '自动托管并定时运行' });
  await tab.run({ action: 'start', provider: 'fake', model: 'model-a', prompt: '自动托管并定时运行', consent: true });
  await tick();
  const StudioComponent = createStudio(runtime.React);
  runtime.mount(runtime.h(StudioComponent, { api, state: {}, active: true, locale: 'zh' }));
  runtime.refresh();
  const text = runtime.text();
  assert.match(text, /当前能力不支持该需求/);
  assert.match(text, /没有用表格、台账或手工步骤冒充自动执行/);
  assert.match(text, /定时或后台触发/);
  assert.match(text, /自动写回\/自动提交/);
  assert.match(text, /当前版本不支持所需能力/);
  assert.equal(text.includes('补充说明'), false);
  assert.equal(runtime.button('提交并继续'), undefined);
  assert.equal(text.includes('确认创建'), false);
});

test('locale has matching zh/en keys for every operations, status and error code label', () => {
  assert.deepEqual(Object.keys(studioEn), Object.keys(studioZh));
  const keys = ['OpsTitle', 'OpsHint', 'OpsWorking', 'OpsRefresh', 'OpsLoadModels', 'OpsReloadModels',
    'OpsModelsNeeded', 'OpsNoModels', 'OpsModel', 'OpsConsent', 'OpsNoTools', 'OpsLocked', 'OpsSendFields',
    'OpsDisclosure', 'OpsStatus', 'OpsRuns', 'OpsNoRuns', 'OpsDiff', 'OpsField', 'OpsOld', 'OpsNew', 'OpsNoDiff',
    'OpsConfirm', 'OpsDiscard', 'OpsConfirmed', 'OpsUncertain', 'OpsStaleProposal',
    'OpsStart', 'OpsStop',
    'OpsStatus_queued', 'OpsStatus_running', 'OpsStatus_proposed', 'OpsStatus_confirmed', 'OpsStatus_discarded',
    'OpsStatus_failed', 'OpsStatus_cancelled', 'OpsStatus_expired',
    'CapabilityGap', 'CapabilityGapHint', 'CapabilityGapList', 'CapabilityGapNext',
    'OpINVALID', 'OpDENIED', 'OpCANCELLED', 'OpDISARMED', 'OpSTALE', 'OpNOT_FOUND', 'OpCAPACITY', 'OpUNAVAILABLE', 'OpUNCERTAIN',
    'OpFAILED', 'OpNO_MODEL', 'OpROUTE', 'OpTIMEOUT', 'OpOUTPUT_INVALID', 'OpOUTPUT_TOO_LARGE', 'OpOVER_BUDGET', 'OpUNSUPPORTED'];
  for (const key of ['OpsTriggerHint', 'OpsTriggerDisarmHint', 'OpsTriggerDisarmCaveat', 'OpsTriggerPending',
    'OpsTriggerLastSkip', 'OpsTriggerNoStatus', 'OpsTriggerFields', 'OpsTriggered', 'ImportHint', 'Large']) {
    assert.ok(studioZh['studio' + key], `missing zh ${key}`);
    assert.ok(studioEn['studio' + key], `missing en ${key}`);
  }
  for (const key of keys) {
    assert.ok(studioZh['studio' + key], `missing zh ${key}`);
    assert.ok(studioEn['studio' + key], `missing en ${key}`);
  }
});

function budgetSnapshot(overrides = {}) {
  return {
    limits: { maxCallsPerHour: 5, maxMakerStepsPerHour: 3, maxTokensPerHour: 1000, maxTokensPerCall: 500, maxActiveCalls: 2 },
    used: { calls: 1, makerSteps: 0, tokens: 12 },
    reserved: { tokens: 0 }, activeCalls: 0,
    remaining: { calls: 4, makerSteps: 3, tokens: 988 },
    ...overrides,
  };
}

test('Operations UI shows budget, usage/unavailable/OVER_BUDGET, and explicit trigger arm/disarm/reload states', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  board.definition.triggers = [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ];
  const budget = budgetSnapshot();
  let armed = [];
  const armRequests = [];
  const { runtime, calls } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') {
      return { runs: [
        makeRun(probe, { runId: 'run-trigger', source: 'trigger', trigger: 'after_subject',
          usage: { available: true, inputTokens: 10, outputTokens: 5, totalTokens: 15 } }),
        makeRun(probe, { runId: 'run-unavailable', status: 'failed', diff: [],
          error: { code: 'OVER_BUDGET', message: 'x' }, usage: { available: false } }),
      ], budget };
    }
    if (request.action === 'triggerStatus') return { armed, budget, pending: { 'board-1': 1 } };
    if (request.action === 'triggerArm') {
      armRequests.push(request);
      const trigger = { triggerId: 'trig-' + request.trigger, boardId: 'board-1', trigger: request.trigger,
        operation: 'triage', table: 'tickets', provider: request.provider, model: request.model, armedAt: 1,
        condition: request.trigger === 'after_subject'
          ? { type: 'edit', field: 'subject', to: '需要分诊' } : { type: 'interval', seconds: 60 },
        budget: { maxCalls: request.budget.maxCalls, maxTokens: request.budget.maxTokens,
          callsUsed: 0, callsReserved: 0, tokensUsed: 0, tokensReserved: 0,
          remainingCalls: request.budget.maxCalls, remainingTokens: request.budget.maxTokens } };
      armed = [...armed.filter(item => item.trigger !== trigger.trigger), trigger];
      return { trigger, budget };
    }
    if (request.action === 'triggerDisarm') {
      if (request.triggerId) armed = armed.filter(item => item.triggerId !== request.triggerId);
      else if (request.all === true) armed = armed.filter(item => item.boardId !== request.id);
      return { armed, budget, pending: { 'board-1': 0 } };
    }
    return undefined;
  });
  // Before any status read, triggers are rendered as not armed, never assumed armed.
  let text = runtime.text();
  assert.match(text, /触发器（仅显式武装）/);
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  assert.match(text, /尚未读取触发器状态/);
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(); runtime.refresh();
  text = runtime.text();
  const budgetEl = runtime.find(node => node.props && node.props['data-ops-budget'] === 'true');
  assert.ok(budgetEl, 'budget summary element rendered');
  assert.match(runtime.textOf(budgetEl), /1\/5 次/);
  assert.match(runtime.textOf(budgetEl), /12\/1000/);
  assert.match(budgetEl.props.title, /模型调用预算/);
  assert.match(budgetEl.props.title, /调用 1\/5/);
  assert.match(budgetEl.props.title, /剩余 4/);
  assert.match(budgetEl.props.title, /token\(含缓存读\) 12\/1000/);
  const runUsageEl = runtime.find(node => node.props && node.props['data-run-usage'] === 'run-trigger');
  assert.ok(runUsageEl, 'run usage summary element rendered');
  assert.match(runtime.textOf(runUsageEl), /共 15 tokens/);
  assert.match(runUsageEl.props.title, /输入 10 · 输出 5 · 合计 15/);
  assert.match(text, /用量不可用（provider 未返回）/);
  assert.match(text, /达到.*预算上限/);
  assert.match(text, /OVER_BUDGET/);
  assert.match(text, /触发运行 · after_subject/);
  assert.match(text, /待审提案 · 1/);
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  // Choose a model and explicit trigger consent; arming sends provider/model/consent/budget.
  runtime.click(runtime.find(node => node.type === 'button' && node.props['data-operation'] === 'triage'));
  runtime.refresh();
  await chooseModelAndConsent(runtime);
  const triggerConsent = () => runtime.find(node => node.type === 'input' && node.props['data-trigger-consent'] === 'after_subject');
  const armButton = key => runtime.find(node => node.type === 'button' && node.props['data-trigger-arm'] === key);
  assert.ok(triggerConsent());
  assert.equal(armButton('after_subject').props.disabled, true);
  runtime.change(triggerConsent(), true); runtime.refresh();
  assert.equal(armButton('after_subject').props.disabled, false);
  assert.equal(runtime.click(armButton('after_subject')), true);
  await tick(); runtime.refresh();
  assert.equal(armRequests.length, 1);
  assert.equal(armRequests[0].action, 'triggerArm');
  assert.deepEqual([armRequests[0].trigger, armRequests[0].provider, armRequests[0].model, armRequests[0].consent],
    ['after_subject', 'fake', 'model-a', true]);
  assert.deepEqual(armRequests[0].budget, { maxCalls: 10, maxTokens: 50000 });
  text = runtime.text();
  assert.match(text, /已武装/);
  assert.match(text, /fake \/ model-a/);
  assert.match(text, /调用 0\/10/);
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'after_subject').props['data-armed'], 'true');
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'periodic').props['data-armed'], 'false');
  // Per-trigger disarm removes only that trigger.
  const disarmButton = runtime.find(node => node.type === 'button' && node.props['data-trigger-disarm'] === 'after_subject');
  assert.equal(runtime.click(disarmButton), true);
  await tick(); runtime.refresh();
  assert.equal(calls.some(call => call.action === 'triggerDisarm' && call.triggerId === 'trig-after_subject'), true);
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'after_subject').props['data-armed'], 'false');
  // Re-arm and use the one-click disarm-all action.
  runtime.change(triggerConsent(), true); runtime.refresh();
  assert.equal(runtime.click(armButton('after_subject')), true);
  await tick(); runtime.refresh();
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'after_subject').props['data-armed'], 'true');
  assert.equal(runtime.click(runtime.button('一键撤防全部')), true);
  await tick(); runtime.refresh();
  assert.equal(calls.some(call => call.action === 'triggerDisarm' && call.all === true && call.id === 'board-1'), true);
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  // A reloaded/expired status response clears armed; the UI must not retain a stale armed badge.
  armed = [];
  assert.equal(runtime.click(runtime.button('刷新运行')), true);
  await tick(); runtime.refresh();
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  assert.match(runtime.text(), /未武装/);
});

test('capacity failures localize in English and Chinese with their fixed stage code', () => {
  const en = key => studioEn['studio' + key] ?? key;
  const zh = key => studioZh['studio' + key] ?? key;
  const raw = '当前模型调用并发已达上限，已停止且不会自动重试。 [WH-A-CAPACITY]';
  assert.equal(failureReason(en, raw), 'Model-call concurrency limit reached. [WH-A-CAPACITY]');
  assert.equal(failureReason(zh, raw), '模型调用并发已达上限 [WH-A-CAPACITY]');
  assert.equal(failureReason(en, raw).includes('并发已达上限'), false);
  assert.equal(studioEn['studioWH-A-CAPACITY'], 'Model-call concurrency limit reached.');
});

test('operations UI drops stale armed badges and consent as soon as the session reports a disconnect', async t => {
  const probe = feedbackProbe();
  const board = feedbackBoard(probe);
  board.definition.triggers = [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
  ];
  const armedTrigger = {
    triggerId: 'trig-1', boardId: 'board-1', trigger: 'after_subject', operation: 'triage', table: 'tickets',
    provider: 'fake', model: 'model-a', armedAt: 1, condition: { type: 'edit', field: 'subject', to: '需要分诊' },
    budget: { maxCalls: 10, maxTokens: 50000, callsUsed: 0, callsReserved: 0, tokensUsed: 0, tokensReserved: 0,
      remainingCalls: 10, remainingTokens: 50000 },
  };
  const { runtime, api, session } = await mountDesk(t, probe, board, request => {
    if (request.action === 'operationList') return { runs: [], budget: budgetSnapshot() };
    if (request.action === 'triggerStatus') return { armed: [armedTrigger], budget: budgetSnapshot(), pending: { 'board-1': 0 } };
    return undefined;
  });
  runtime.click(runtime.button('刷新运行'));
  await tick(); runtime.refresh();
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'after_subject').props['data-armed'], 'true');
  assert.match(runtime.text(), /已武装/);
  // Wire the studio session's connection-changed callback, then report a disconnect.
  let disconnected;
  api.subscribe = fn => { disconnected = fn; return () => {}; };
  session.connect();
  await tick();
  assert.equal(typeof disconnected, 'function');
  disconnected();
  runtime.refresh();
  const text = runtime.text();
  assert.equal(runtime.all(node => node.props && node.props['data-armed'] === 'true').length, 0);
  assert.match(text, /尚未读取触发器状态/);
  assert.match(text, /未武装/);
  assert.equal(text.includes('已武装'), false);
  assert.equal(runtime.find(node => node.props && node.props['data-trigger'] === 'after_subject').props['data-armed'], 'false');
});

test('maker progress and review pages render per-step usage, unavailable attempts, budget remaining and tool failure codes', async t => {
  const probe = feedbackProbe();
  const draft = { definition: probe.definition, data: probe.data, bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [] };
  const usage = {
    available: true, unavailableCalls: 1,
    calls: [
      { index: 0, step: 1, usage: { available: true, inputTokens: 10, outputTokens: 2, totalTokens: 12 } },
      { index: 1, step: 2, attempt: true, usage: { available: false } },
      { index: 2, step: 2, usage: { available: true, inputTokens: 3, outputTokens: 1, totalTokens: 4 } },
    ],
    totals: { inputTokens: 13, outputTokens: 3, totalTokens: 16 },
  };
  const budget = budgetSnapshot({ used: { calls: 3, makerSteps: 2, tokens: 16 }, remaining: { calls: 2, makerSteps: 1, tokens: 984 } });
  const baseJob = {
    jobId: 'job-ui', revision: 1, events: [{ message: '查看设计能力未完成 [INVALID]' }],
    usage, budget,
  };
  for (const [status, extra] of [
    ['running', {}],
    ['ready', { revision: 2, draft }],
  ]) {
    const runtime = createRuntime();
    const job = { ...baseJob, status, ...extra };
    const api = baseApi([]).api;
    api.studio = async input => {
      const request = parse(input);
      if (request.action === 'start') return job;
      if (request.action === 'poll' || request.action === 'renew' || request.action === 'stop') return job;
      if (request.action === 'list') return { boards: [] };
      throw Error(`Unexpected request: ${JSON.stringify(request)}`);
    };
    const session = studioSession(api);
    t.after(() => { session.dispose(); disposeStudio(api); });
    const tab = session.open('create', { prompt: '制作' });
    await tab.run({ action: 'start', provider: 'fake', model: 'model-a', prompt: '制作', consent: true });
    await tick();
    const StudioComponent = createStudio(runtime.React);
    runtime.mount(runtime.h(StudioComponent, { api, state: {}, active: true, locale: 'zh' }));
    runtime.refresh();
    const text = runtime.text();
    assert.match(text, /模型用量/);
    assert.match(text, /输入 13 · 输出 3 · 合计 16/);
    assert.match(text, /用量不可用（provider 未返回） × 1/);
    assert.match(text, /步骤 1: 输入 10 · 输出 2 · 合计 12/);
    assert.match(text, /步骤 2 \(重试\): 用量不可用/);
    assert.match(text, /模型调用预算/);
    assert.match(text, /调用 3\/5/);
    assert.match(text, /制作步数 2\/3/);
    assert.match(text, /剩余 2/);
    assert.match(text, /查看设计能力未完成 \[INVALID\]/);
    assert.equal(text.includes('SECRET'), false);
  }
});

test('failed job UI localizes budget errors, shows the fixed code and never renders raw provider detail', async t => {
  const runtime = createRuntime();
  const job = {
    jobId: 'job-budget', status: 'failed', revision: 2,
    error: '模型调用预算已耗尽，已停止且不会自动重试。 [WH-A-BUDGET]', errorCode: 'OVER_BUDGET',
    events: [{ message: '制作助手第 1 步开始' }],
  };
  const api = baseApi([]).api;
  api.studio = async input => {
    const request = parse(input);
    if (request.action === 'start') return job;
    if (request.action === 'poll' || request.action === 'renew' || request.action === 'stop') return job;
    if (request.action === 'list') return { boards: [] };
    throw Error(`Unexpected request: ${JSON.stringify(request)}`);
  };
  const session = studioSession(api);
  t.after(() => { session.dispose(); disposeStudio(api); });
  const tab = session.open('create', { prompt: '制作' });
  await tab.run({ action: 'start', provider: 'fake', model: 'model-a', prompt: '制作', consent: true });
  await tick();
  runtime.mount(runtime.h(createStudio(runtime.React), { api, state: {}, active: true, locale: 'zh' }));
  runtime.refresh();
  const text = runtime.text();
  assert.match(text, /模型调用预算已耗尽，已停止且不会自动重试/);
  assert.equal(text.split('[WH-A-BUDGET]').length - 1, 1, 'WH-A-BUDGET tag appears once');
  assert.equal(text.includes('[OVER_BUDGET]'), false, 'OVER_BUDGET alias tag is deduplicated');
  assert.equal(text.includes('模型调用预算或并发已达上限'), false, 'conflated budget/concurrency text removed');
  assert.equal(text.includes('SECRET-PROVIDER'), false);
});
