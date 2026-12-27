import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createStudio, studioZh, studioEn } from '../../src/dshome/platform/studio/client/index.mjs';
import { createStudioSession, studioSession, isDirty } from '../../src/dshome/platform/studio/client/session.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { emptyDefinition } from '../../src/dshome/platform/studio/editor/index.mjs';
import { applyAction } from '../../src/dshome/platform/studio/engine/index.mjs';

const definition = emptyDefinition('zh');
const table = definition.tables[0].key, field = definition.tables[0].fields[0].key;
const data = { [table]: [{ _id: 'A', [field]: 'test' }] };
const draft = { definition, data };
const baseBoard = { ...draft, base: data, name: definition.name, id: 'alice', revision: 1, project: '区 1', archived: false };
const otherBoard = { ...baseBoard, id: 'bob', name: '另一台', revision: 1 };
const change = value => ({ type: 'edit', table, id: 'A', field, value });
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

function makeApi(handlers = {}) {
  const calls = [], dirty = [];
  let interrupt;
  const api = {
    setDirty: (_, value) => dirty.push(value),
    subscribe: fn => { interrupt = fn; },
    async studio(input, signal) {
      const r = parse(input);
      calls.push(r);
      if (handlers[r.action]) return handlers[r.action](r, signal);
      if (r.action === 'list') return { boards: [baseBoard] };
      if (r.action === 'get') return { ...(r.id === otherBoard.id ? otherBoard : baseBoard), id: r.id };
      if (r.action === 'stop') return { status: 'stopped', jobId: r.jobId, revision: 1, events: [] };
      if (r.action === 'receipt') return { board: null };
      throw Error(`Unexpected request: ${JSON.stringify(r)}`);
    },
  };
  return { api, calls, dirty, interrupt: () => interrupt() };
}
function setup(t, handlers = {}, options = {}) {
  const { api, calls, dirty, interrupt } = makeApi(handlers);
  const session = createStudioSession(api, { newId: () => 'request-1', ...options });
  t.after(() => session.dispose());
  return { session, calls, dirty, api, interrupt };
}

// Minimal stateful React harness: function components, hook state/refs,
// click/change/keydown events and remount cleanup. Effects are not executed.
function createRuntime() {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const instances = new Map(), typeIds = new WeakMap();
  let nextTypeId = 1, active = null, seen = new Set(), root = null, rendered = null;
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
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
    useId() { return 'runtime-id'; },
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
    find(predicate) { return elements().find(predicate); },
    button(label) { return elements().find(node => node.type === 'button' && textOf(node).trim() === label); },
    click(node) { if (!node || node.props.disabled) return false; node.props.onClick?.(); return true; },
    change(node, checked) { node.props.onChange({ target: { checked } }); },
    key(node, key) {
      let prevented = false;
      node.props.onKeyDown?.({ key, preventDefault() { prevented = true; }, stopPropagation() {} });
      return { prevented };
    },
    text: () => textOf(rendered),
  };
}

test('archive/restore publish archive requests and close clean target tabs, reselecting another tab or the library', async t => {
  let boards = [baseBoard, otherBoard];
  const handlers = {
    list: () => ({ boards: [...boards] }),
    archive: r => {
      const result = { ...baseBoard, archived: r.value, revision: r.expectedRevision + 1, updatedAt: 50 };
      boards = boards.map(b => b.id === r.id ? { ...b, archived: r.value, revision: result.revision, updatedAt: 50 } : b);
      return result;
    },
  };
  const { session, calls } = setup(t, handlers);
  await session.reload();
  const target = session.open('desk', { id: baseBoard.id });
  const other = session.open('desk', { id: otherBoard.id });
  await tick();
  assert.equal(session.read().tabs.length, 2);
  session.select(target);
  assert.equal(await session.archive(baseBoard.id, true), true);
  const request = calls.find(r => r.action === 'archive');
  assert.deepEqual(request, { action: 'archive', id: baseBoard.id, expectedRevision: 1, requestId: 'request-1', value: true });
  assert.equal(session.read().tabs.length, 1);
  assert.equal(session.read().tabs[0], other);
  assert.equal(session.read().active, other.key);
  assert.equal(session.read().beside, null);
  assert.equal(session.read().lifecycle.pending, null);
  assert.equal(session.read().lifecycle.busy, '');
  assert.equal(session.read().lifecycle.notice, 'ArchivedNotice');
  assert.equal(session.read().lifecycle.issue, null);
  assert.equal(session.read().boards.find(b => b.id === baseBoard.id).archived, true);
  assert.ok(calls.filter(r => r.action === 'list').length >= 2, 'catalog reloads after archive');

  // Restore from the library sends archive value:false; no tab is opened.
  assert.equal(await session.restore(baseBoard.id), true);
  const restore = calls.filter(r => r.action === 'archive').at(-1);
  assert.deepEqual(restore, { action: 'archive', id: baseBoard.id, expectedRevision: 2, requestId: 'request-1', value: false });
  assert.equal(session.read().lifecycle.notice, 'RestoredNotice');
  assert.equal(session.read().boards.find(b => b.id === baseBoard.id).archived, false);
  assert.equal(session.read().tabs.length, 1);
});

test('dirty tabs, pending writes or active jobs block archive/purge/restore with an issue and send nothing', async t => {
  const handlers = {
    list: () => ({ boards: [baseBoard] }),
    archive: r => ({ ...baseBoard, archived: r.value, revision: 2 }),
  };
  const { session, calls } = setup(t, handlers);
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  const instance = tab.read().instance;
  const action = change('changed');
  tab.action(instance, action, applyAction(definition, data, {}, action));
  assert.equal(isDirty(tab.read()), true);
  const before = calls.filter(r => ['archive', 'purge'].includes(r.action)).length;
  assert.equal(await session.archive(baseBoard.id, true), false);
  assert.equal(await session.restore(baseBoard.id), false);
  assert.equal(await session.purge(baseBoard.id), false);
  assert.equal(calls.filter(r => ['archive', 'purge'].includes(r.action)).length, before);
  assert.equal(session.read().lifecycle.issue.code, 'UNSAVED');
  // Reset unsaved edits, then an active job blocks as well.
  tab.reset();
  tab.set({ job: { status: 'ready', jobId: 'j1', revision: 1, events: [], draft } });
  assert.equal(isDirty(tab.read()), true);
  assert.equal(await session.purge(baseBoard.id), false);
  assert.equal(session.read().lifecycle.issue.code, 'UNSAVED');
  tab.set({ job: { status: 'stopped', jobId: 'j1', revision: 1, events: [] } });
  assert.equal(await session.archive(baseBoard.id, true), true);
  assert.equal(session.read().lifecycle.notice, 'ArchivedNotice');
});

test('purge success closes every tab for the target, picks a remaining tab or the library, clears pending and removes the catalog entry', async t => {
  let boards = [baseBoard, otherBoard];
  const { session, calls } = setup(t, {
    list: () => ({ boards: [...boards] }),
    purge: r => {
      boards = boards.filter(b => b.id !== r.id);
      return { purged: { id: r.id, revision: r.expectedRevision, updatedAt: 321 } };
    },
  }, { newId: () => 'purge-1' });
  await session.reload();
  const target = session.open('desk', { id: baseBoard.id });
  const other = session.open('desk', { id: otherBoard.id });
  await tick();
  session.select(target);
  assert.equal(await session.purge(baseBoard.id), true);
  const request = calls.find(r => r.action === 'purge');
  assert.deepEqual(request, { action: 'purge', id: baseBoard.id, expectedRevision: 1, requestId: 'purge-1', confirm: true });
  assert.deepEqual(session.read().tabs, [other]);
  assert.equal(session.read().active, other.key);
  assert.equal(session.read().lifecycle.pending, null);
  assert.equal(session.read().lifecycle.checked, false);
  assert.equal(session.read().lifecycle.issue, null);
  assert.equal(session.read().lifecycle.notice, 'DeletedNotice');
  assert.deepEqual(session.read().boards.map(b => b.id), [otherBoard.id]);
  assert.ok(calls.filter(r => r.action === 'list').length >= 2);
});

test('purging the only open tab returns to the library and leaves no active tab', async t => {
  let boards = [baseBoard];
  const { session } = setup(t, {
    list: () => ({ boards: [...boards] }),
    purge: r => { boards = []; return { purged: { id: r.id, revision: 1, updatedAt: 1 } }; },
  });
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  session.select(tab);
  assert.equal(await session.purge(baseBoard.id), true);
  assert.deepEqual(session.read().tabs, []);
  assert.equal(session.read().active, null);
  assert.equal(session.read().beside, null);
  assert.equal(session.read().lifecycle.notice, 'DeletedNotice');
});

test('uncertain lifecycle writes keep the requestId for verify; receipt board or purged both settle, unknown asks for another check, abandon clears', async t => {
  let receipt;
  const handlers = {
    list: () => ({ boards: [baseBoard] }),
    archive: () => { throw Object.assign(Error('lost acknowledgement'), { code: 'UNCERTAIN' }); },
    receipt: () => receipt,
  };
  const { session, calls } = setup(t, handlers);
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  assert.equal(await session.archive(baseBoard.id, true), false);
  assert.equal(session.read().lifecycle.pending, 'request-1');
  assert.equal(session.read().lifecycle.busy, '');
  assert.equal(session.read().lifecycle.issue.code, 'UNCERTAIN');
  // Unknown requestId: keep pending, mark checked, allow abandon.
  receipt = { board: null };
  await session.verifyLifecycle();
  assert.equal(session.read().lifecycle.pending, 'request-1');
  assert.equal(session.read().lifecycle.checked, true);
  assert.equal(session.read().lifecycle.issue.code, 'NO_RECEIPT');
  session.abandonLifecycle();
  assert.equal(session.read().lifecycle.pending, null);
  assert.equal(session.read().lifecycle.checked, false);
  assert.equal(session.read().lifecycle.issue.code, 'STALE');
  assert.ok(calls.some(r => r.action === 'receipt' && r.requestId === 'request-1'));

  // A purged receipt migrates the pending lifecycle write to deletion.
  let secondBoards = [baseBoard];
  const second = setup(t, {
    list: () => ({ boards: [...secondBoards] }),
    archive: () => { throw Object.assign(Error('lost acknowledgement'), { code: 'UNCERTAIN' }); },
    receipt: () => receipt,
  }, { newId: () => 'purge-request' });
  await second.session.reload();
  const purgeTab = second.session.open('desk', { id: baseBoard.id });
  await tick();
  second.session.checkLifecycle(baseBoard.id);
  // Trigger an uncertain archive request directly through the public API.
  assert.equal(await second.session.archive(baseBoard.id, true), false);
  assert.equal(second.session.read().lifecycle.pending, 'purge-request');
  receipt = { board: null, purged: { id: baseBoard.id, revision: 1, updatedAt: 9 }, cleanup: 'pending' };
  secondBoards = [];
  await second.session.verifyLifecycle();
  assert.equal(second.session.read().lifecycle.pending, null);
  assert.equal(second.session.read().lifecycle.notice, 'DeletedCleanupPending');
  assert.equal(second.session.read().tabs.includes(purgeTab), false);
  assert.equal(second.session.read().boards.some(b => b.id === baseBoard.id), false);
  receipt = { ...receipt, cleanup: 'done', purged: { ...receipt.purged, id: otherBoard.id } };
  await second.session.reload();
  assert.equal(second.session.read().lifecycle.notice, 'DeletedCleanupPending');
  receipt.purged.id = baseBoard.id;
  await second.session.reload();
  assert.equal(second.session.read().lifecycle.notice, 'DeletedNotice');

  // A live board receipt (archive/restore success) closes the tab and shows the archived state.
  const third = setup(t, {
    list: () => ({ boards: [baseBoard] }),
    archive: () => { throw Object.assign(Error('lost'), { code: 'UNCERTAIN' }); },
    receipt: () => ({ board: { ...baseBoard, archived: true, revision: 2 } }),
  });
  await third.session.reload();
  third.session.open('desk', { id: baseBoard.id });
  await tick();
  await third.session.archive(baseBoard.id, true);
  await third.session.verifyLifecycle();
  assert.equal(third.session.read().lifecycle.pending, null);
  assert.equal(third.session.read().lifecycle.notice, 'ArchivedNotice');
  assert.deepEqual(third.session.read().tabs, []);
});

test('tab.verify migrates a purged receipt to deletion instead of showing a board or NO_RECEIPT', async t => {
  let tab;
  let alive = true;
  const { session, calls } = setup(t, {
    list: () => ({ boards: alive ? [baseBoard] : [] }),
    receipt: () => ({ board: null, purged: { id: baseBoard.id, revision: 1, updatedAt: 5 }, cleanup: 'done' }),
  });
  await session.reload();
  tab = session.open('desk', { id: baseBoard.id });
  await tick();
  tab.set({ pending: 'older-write' });
  alive = false;
  await tab.verify();
  assert.equal(session.read().tabs.includes(tab), false);
  assert.equal(session.read().active, null);
  assert.equal(session.read().boards.some(b => b.id === baseBoard.id), false);
  assert.equal(session.read().lifecycle.notice, 'DeletedNotice');
  assert.ok(calls.some(r => r.action === 'receipt' && r.requestId === 'older-write'));
});

test('an archived desk is read-only in session guards: no edit/action/applyScenario/restore writes', async t => {
  const archived = { ...baseBoard, archived: true, revision: 4 };
  const { session, calls } = setup(t, {
    list: () => ({ boards: [archived] }),
    get: () => archived,
  });
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  assert.equal(tab.read().board.archived, true);
  const instance = tab.read().instance;
  assert.throws(() => tab.action(instance, change('x'), { data: {}, ui: {} }), /STALE/);
  assert.throws(() => tab.applyScenario(instance, [change('x')]), /STALE/);
  tab.set({ changes: [change('x')] });
  tab.edit();
  tab.set({ page: 'history', form: { ...tab.read().form, snapshot: { ...archived, revision: 1, archived: false } } });
  tab.restore(1);
  await tick();
  assert.equal(calls.some(r => ['edit', 'restore', 'saveScenario', 'deleteScenario'].includes(r.action)), false);
});

test('a STALE lifecycle failure clears the pending request and fences target tabs until reread', async t => {
  const { session, calls } = setup(t, {
    list: () => ({ boards: [baseBoard] }),
    archive: () => { throw Object.assign(Error('newer revision'), { code: 'STALE' }); },
  });
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  assert.equal(await session.archive(baseBoard.id, true), false);
  assert.equal(session.read().lifecycle.pending, null);
  assert.equal(session.read().lifecycle.issue.code, 'STALE');
  assert.equal(tab.read().stale, true);
  assert.ok(calls.filter(r => r.action === 'list').length >= 2);
});

test('lightweight React render: Library cards are not nested buttons and archived desks hide content actions', async () => {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const React = {
    Fragment, createElement: h,
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: initial => ({ current: initial }),
    useLayoutEffect: () => {}, useEffect: () => {},
    useSyncExternalStore: (_subscribe, read) => read(),
    useCallback: fn => fn, useMemo: fn => fn(), useId: () => 'test-id',
  };
  const nodes = [];
  function render(node) {
    if (node == null || typeof node === 'boolean') return;
    if (Array.isArray(node)) { node.forEach(render); return; }
    if (typeof node !== 'object') return;
    if (node.type === Fragment) { render(node.children); return; }
    if (typeof node.type === 'function') { render(node.type(node.props)); return; }
    nodes.push(node);
    render(node.children);
  }
  const text = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return '';
    return text(node.children);
  };
  const buttons = () => nodes.filter(n => n.type === 'button');
  const nested = node => node.type !== 'button' ? false
    : node.children.some(child => (function has(child) {
      if (!child || typeof child !== 'object') return false;
      if (Array.isArray(child)) return child.some(has);
      if (child.type === 'button') return true;
      if (typeof child.type === 'function') return false;
      return has(child.children);
    })(child));

  // Active library: active card only, with sibling archive/delete buttons.
  const activeBoards = [baseBoard, { ...otherBoard, archived: true }];
  const activeHandlers = { list: () => ({ boards: activeBoards }), get: () => baseBoard };
  const first = makeApi(activeHandlers);
  const firstSession = studioSession(first.api);
  await firstSession.reload();
  const Studio = createStudio(React);
  nodes.length = 0;
  render(Studio({ api: first.api, state: { boards: [] }, active: true, onCatalog: () => {} }));
  const labels = buttons().map(b => text(b));
  assert.ok(labels.some(label => label.includes('归档')));
  assert.ok(labels.some(label => label.includes('彻底删除')));
  const cards = nodes.filter(n => typeof n.props.className === 'string' && n.props.className.includes('wsc-item'));
  assert.equal(cards.length, 1);
  assert.equal(buttons().some(nested), false, 'no button is nested inside another button');
  // Active Desk offers both archive and permanent delete.
  firstSession.open('desk', { id: baseBoard.id });
  await tick();
  nodes.length = 0;
  render(Studio({ api: first.api, state: { boards: [] }, active: true, onCatalog: () => {} }));
  const deskLabels = buttons().map(b => text(b).trim());
  assert.ok(deskLabels.includes('归档工作台'));
  assert.ok(deskLabels.includes('彻底删除'));
  firstSession.dispose();

  // Archived desk opened from the archived shelf: read-only, restore/delete shown, content actions hidden.
  const archived = { ...baseBoard, archived: true, revision: 3 };
  const second = makeApi({
    list: () => ({ boards: [archived] }),
    get: () => archived,
    history: () => ({ boards: [{ ...archived, archived: true }] }),
  });
  const secondSession = studioSession(second.api);
  await secondSession.reload();
  secondSession.open('desk', { id: archived.id });
  await tick();
  nodes.length = 0;
  render(Studio({ api: second.api, state: { boards: [] }, active: true, onCatalog: () => {} }));
  const archivedLabels = buttons().map(b => text(b));
  assert.ok(archivedLabels.some(label => label.includes('恢复')));
  assert.ok(archivedLabels.some(label => label.includes('彻底删除')));
  for (const hidden of ['修改设计', '交给助手修改', '改版工作台', '保存更改', '手工绑定来源', '定义另存为', '刷新项目数据']) {
    assert.equal(archivedLabels.some(label => label.includes(hidden)), false, hidden);
  }
  const allText = nodes.map(text).join(' ');
  assert.match(allText, /已归档 · 只读/);
  assert.ok(buttons().some(n => n.props.className.includes('danger')));
  secondSession.dispose();
});

test('runtime ConfirmDialog: unchecked delete is disabled, cancel/Esc send nothing, busy Esc cannot close, confirmed purge settles the UI', async () => {
  const ui = createRuntime();
  let boards = [baseBoard];
  let gate = null;
  const { api, calls } = makeApi({
    list: () => ({ boards: [...boards] }),
    get: () => ({ ...baseBoard }),
    history: () => ({ boards: [{ ...baseBoard }] }),
    scenarios: () => ({ scenarios: [] }),
    receipt: () => ({ board: null }),
    purge: r => {
      const result = { purged: { id: r.id, revision: r.expectedRevision, updatedAt: 77 } };
      const settle = () => {
        boards = boards.filter(b => b.id !== r.id);
        return result;
      };
      return gate ? gate.promise.then(settle) : settle();
    },
  });
  const session = studioSession(api);
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  session.select(null);
  const Studio = createStudio(ui.React);
  const props = { api, state: { boards: [] }, active: true, locale: 'zh', onCatalog: () => {} };
  ui.mount(ui.h(Studio, props));
  const purgeCalls = () => calls.filter(r => r.action === 'purge').length;
  const dialog = () => ui.find(node => node.props.role === 'alertdialog');
  const openDialog = () => {
    const card = ui.button('彻底删除');
    assert.ok(card, 'active card exposes permanent delete');
    assert.equal(ui.click(card), true);
    ui.refresh();
    assert.ok(dialog(), 'card opens the strong confirmation dialog');
    return dialog();
  };

  openDialog();
  // Counts have not resolved in this harness (effects are not run): the body
  // must say "all" rather than invent numbers.
  assert.match(ui.text(), /全部修订/);
  assert.match(ui.text(), /全部情景/);
  let danger = ui.button('彻底删除，不能恢复');
  assert.equal(danger.props.disabled, true);
  assert.equal(ui.click(danger), false);
  assert.equal(purgeCalls(), 0);
  // Checking enables the danger action; cancel closes without sending.
  ui.change(ui.find(node => node.type === 'input' && node.props.type === 'checkbox'), true);
  ui.refresh();
  danger = ui.button('彻底删除，不能恢复');
  assert.equal(danger.props.disabled, false);
  assert.equal(ui.click(ui.button('取消')), true);
  ui.refresh();
  assert.equal(dialog(), undefined);
  assert.equal(purgeCalls(), 0);

  // Escape on a fresh dialog closes it without sending; remount resets the checkbox.
  const freshDialog = openDialog();
  assert.equal(ui.button('彻底删除，不能恢复').props.disabled, true);
  assert.equal(ui.key(freshDialog, 'Escape').prevented, true);
  ui.refresh();
  assert.equal(dialog(), undefined);
  assert.equal(purgeCalls(), 0);

  // Confirmed purge with an in-flight response: Esc cannot close or fake success.
  openDialog();
  ui.change(ui.find(node => node.type === 'input' && node.props.type === 'checkbox'), true);
  ui.refresh();
  gate = Promise.withResolvers();
  assert.equal(ui.click(ui.button('彻底删除，不能恢复')), true);
  ui.refresh();
  assert.ok(dialog());
  assert.equal(purgeCalls(), 1);
  assert.equal(session.read().lifecycle.busy, 'purge');
  assert.equal(session.read().lifecycle.notice, '');
  assert.ok(typeof session.read().lifecycle.pending === 'string');
  assert.equal(ui.button('取消').props.disabled, true);
  assert.equal(ui.key(dialog(), 'Escape').prevented, true);
  ui.refresh();
  assert.ok(dialog(), 'Esc during an in-flight purge must not close the dialog');
  assert.equal(session.read().lifecycle.notice, '');
  assert.ok(typeof session.read().lifecycle.pending === 'string');
  gate.resolve();
  await tick(12);
  ui.refresh();
  assert.equal(dialog(), undefined);
  assert.equal(purgeCalls(), 1);
  assert.equal(session.read().lifecycle.pending, null);
  assert.equal(session.read().lifecycle.busy, '');
  assert.equal(session.read().lifecycle.notice, 'DeletedNotice');
  assert.equal(session.read().tabs.includes(tab), false);
  assert.deepEqual(session.read().tabs, []);
  assert.equal(session.read().active, null);
  assert.deepEqual(session.read().boards, []);
  assert.ok(calls.filter(r => r.action === 'list').length >= 2, 'catalog reloads after purge');
  assert.match(ui.text(), /已彻底删除，无法恢复/);
  session.dispose();
});

test('static UI contract and shared write sets cover archive/purge', () => {
  const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  const index = source('../../src/dshome/platform/studio/client/index.mjs');
  const preview = source('../../src/dshome/platform/studio/client/preview.mjs');
  const authoring = source('../../src/dshome/platform/studio/client/authoring.mjs');
  for (const needle of ['FilterActive', 'FilterArchived', 'aria-pressed', 'alertdialog', 'aria-modal', 'aria-labelledby',
    'aria-describedby', 'PurgeCheckbox', "e.key === 'Escape'", "event.key !== 'Tab'", 'shiftKey', 'cancelRef',
    'PurgeConfirm', 'disabled: busy', 'busy || !confirmed', "role: 'status'", 'wsc-card wsc-item', 'askLifecycle',
    'checkLifecycle', 'inFlight', 'snap.boards.filter(b => b.archived !== true)']) {
    assert.ok(index.includes(needle), `client index missing ${needle}`);
  }
  assert.equal(index.includes('btn(btn('), false);
  for (const needle of ["board.archived === true", "ArchivedReadOnly", "ArchivedScenariosNote", "btn(t('Modify')",
    "readOnly: archived", "ArchivedLabel", "ArchivedRestoreBlocked"]) {
    assert.ok(preview.includes(needle), `client preview missing ${needle}`);
  }
  assert.ok(authoring.includes("board.archived !== true"), 'compose/upgrade selectors exclude archived boards');
  assert.ok(authoring.includes('isArchived(state, board)'), 'upgrade selector uses effective platform archival');
  for (const key of ['FilterActive', 'FilterArchived', 'ArchiveAction', 'RestoreAction', 'PurgeAction', 'ArchiveTitle',
    'ArchiveBody', 'PurgeTitle', 'PurgeBody', 'PurgeCheckbox', 'PurgeConfirm', 'ArchivedNotice', 'RestoredNotice',
    'DeletedNotice', 'UNSAVED', 'LOCKED', 'AllRevisions', 'AllScenarios', 'CountRevisions', 'CountScenarios',
    'ArchivedReadOnly', 'ArchivedScenariosNote', 'ArchivedRestoreBlocked']) {
    assert.ok(studioZh['studio' + key], `missing zh ${key}`);
    assert.ok(studioEn['studio' + key], `missing en ${key}`);
  }
  // Source selectors on the wire/host side share the same write set.
  const wire = source('../../src/dshome/platform/wire.mjs');
  const controller = source('../../src/dshome/platform/studio/host/controller.mjs');
  assert.ok(wire.includes('STUDIO_WRITE_ACTIONS'));
  assert.ok(controller.includes('STUDIO_WRITE_ACTIONS'));
});

test('an in-flight operation confirmation disables Archive/Restore/Purge entries and refuses every lifecycle entry', async t => {
  const { api, calls } = makeApi({
    list: () => ({ boards: [baseBoard] }),
    get: () => ({ ...baseBoard }),
    archive: r => ({ ...baseBoard, archived: r.value === true, revision: 2 }),
    purge: r => ({ purged: { id: r.id, revision: r.expectedRevision, updatedAt: 9 } }),
  });
  const session = studioSession(api);
  t.after(() => { session.dispose(); });
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  assert.equal(session.checkLifecycle(baseBoard.id), true);
  assert.equal(tab.lockOperation('confirm:run-1'), true);
  const ui = createRuntime();
  const Studio = createStudio(ui.React);
  ui.mount(ui.h(Studio, { api, state: { boards: [] }, active: true, locale: 'zh', onCatalog: () => {} }));
  ui.refresh();
  // Library card entries and Desk header entries are all disabled while the
  // confirmation write is in flight.
  const archiveCard = ui.button('归档');
  const purgeCard = ui.button('彻底删除');
  const archiveDesk = ui.button('归档工作台');
  assert.ok(archiveCard, 'library archive button missing');
  assert.ok(purgeCard, 'library purge button missing');
  assert.ok(archiveDesk, 'desk archive button missing');
  assert.equal(archiveCard.props.disabled, true);
  assert.equal(purgeCard.props.disabled, true);
  assert.equal(archiveDesk.props.disabled, true);
  assert.equal(ui.click(archiveCard), false);
  assert.equal(ui.click(purgeCard), false);
  assert.equal(ui.click(archiveDesk), false);
  // Direct session/lifecycle entry also refuses with LOCKED, not UNSAVED.
  assert.equal(session.checkLifecycle(baseBoard.id), false);
  assert.equal(session.read().lifecycle.issue.code, 'LOCKED');
  assert.equal(await session.archive(baseBoard.id, true), false);
  assert.equal(await session.restore(baseBoard.id), false);
  assert.equal(await session.purge(baseBoard.id), false);
  assert.equal(session.read().lifecycle.issue.code, 'LOCKED');
  assert.equal(calls.some(r => ['archive', 'purge'].includes(r.action)), false);
  // Once the confirmation settles the lock clears and lifecycle proceeds.
  tab.unlockOperation('confirm:run-1');
  ui.refresh();
  assert.equal(ui.button('归档').props.disabled, false);
  assert.equal(ui.button('彻底删除').props.disabled, false);
  assert.equal(ui.button('归档工作台').props.disabled, false);
  assert.equal(await session.archive(baseBoard.id, true), true);
  assert.equal(calls.filter(r => r.action === 'archive').length, 1);
  assert.equal(calls.filter(r => r.action === 'purge').length, 0);
});

test('tab.verify re-reading an older write receipt keeps s.ui filters and selection', async t => {
  const verified = { ...baseBoard, revision: 2 };
  const { session, calls } = setup(t, {
    list: () => ({ boards: [baseBoard] }),
    get: () => ({ ...baseBoard }),
    receipt: () => ({ board: verified }),
  });
  await session.reload();
  const tab = session.open('desk', { id: baseBoard.id });
  await tick();
  const viewState = { selected: { [table]: 'A' }, filters: { [table]: 'test' } };
  tab.set({ ui: viewState, pending: 'older-write', busy: 'edit' });
  await tab.verify();
  await tick();
  assert.equal(calls.some(r => r.action === 'receipt' && r.requestId === 'older-write'), true);
  const after = tab.read();
  assert.equal(after.board.revision, 2);
  assert.equal(after.pending, null);
  assert.equal(after.busy, '');
  assert.deepEqual(after.ui, viewState, 'receipt refresh is not a new view and must keep filters/selection');
});
