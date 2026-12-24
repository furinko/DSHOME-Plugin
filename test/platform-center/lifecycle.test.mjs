import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyCommand, emptyState, readModule } from '../../src/dshome/platform/core/index.mjs';
import { centerSession, boardsFor, archivedSpaces, recentBoards, assistantAvailable, stalePreview, previewCommand,
  findStudioBoards, navigationState, lifecycleAction } from '../../src/dshome/platform/center/session.mjs';
import { createCenter } from '../../src/dshome/platform/center/index.mjs';
import { createConfirm } from '../../src/dshome/platform/center/confirm.mjs';
import { createUi } from '../../src/dshome/platform/center/ui.mjs';
import { createDialogs } from '../../src/dshome/platform/modules/dialogs.mjs';
import { centerZh, centerEn } from '../../src/dshome/platform/center/locale.mjs';

const notes = (...keys) => ({ name: '测试台', modules: keys.map(key => ({ key, kind: 'notes', title: key })) });
const run = (state, ...commands) => commands.reduce((current, command) => applyCommand(current, command), state);
const write = (state, boardId, key, data) => ({ type: 'write', boardId, key, ...readModule(state, boardId, key), data });

function build() {
  let s = applyCommand(emptyState(), { type: 'createSpace', app: notes('root'), project: 'P1' });
  const spaceId = s.spaces[0].id, rootId = s.active;
  s = run(s, { type: 'create', app: notes('child'), spaceId, project: null },
    { type: 'create', app: notes('solo'), project: null });
  const childId = s.boards[1].id, soloId = s.boards[2].id;
  return { s, spaceId, rootId, childId, soloId };
}

test('归档台、空间归档成员与归档空间在 Hub/侧栏/最近/助手/预览中统一过滤', () => {
  let { s, spaceId, rootId, childId, soloId } = build();
  const solo = s.boards.find(b => b.id === soloId);
  s = applyCommand(s, { type: 'archive', boardId: soloId, value: true });
  assert.deepEqual(boardsFor(s, 'all').map(b => b.id), [rootId, childId]);
  assert.deepEqual(boardsFor(s, 'solo'), []);
  assert.deepEqual(boardsFor(s, 'archive').map(b => b.id), [soloId]);
  assert.deepEqual(recentBoards(s).map(b => b.id).includes(soloId), false);
  assert.equal(assistantAvailable(s, { kind: 'Assistant', boardId: soloId }), false);
  assert.equal(stalePreview({ type: 'revise', boardId: soloId, version: solo.version }, s), true);
  assert.throws(() => previewCommand({ type: 'revise', boardId: soloId, version: solo.version }, notes('root'), s));
  // 归档台仍可只读复制/另存命令，不因 UI 过滤而失效
  const saveAs = previewCommand({ type: 'saveAs', boardId: soloId }, notes('copy'), s);
  assert.equal(saveAs.type, 'saveAs');
  // 单独归档子台后再归档空间：Archive 组只显示归档台，空间条目由 archivedSpaces 单列
  s = applyCommand(s, { type: 'archive', boardId: childId, value: true });
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  assert.deepEqual(boardsFor(s, 'spaces'), []);
  assert.deepEqual(boardsFor(s, 'all'), []);
  assert.deepEqual(archivedSpaces(s).map(space => space.id), [spaceId]);
  assert.deepEqual(archivedSpaces(s, 'P1').map(space => space.id), [spaceId]);
  assert.deepEqual(archivedSpaces(s, 'no-match').map(space => space.id), []);
  // 归档空间内的单独归档子台仍归在空间条目下，不作为独立卡片重复出现
  assert.deepEqual(boardsFor(s, 'archive').map(b => b.id), [soloId]);
  assert.equal(archivedSpaces(s).length, 1);
  // 恢复空间后子台仍保持自身归档
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: false });
  assert.deepEqual(boardsFor(s, 'all').map(b => b.id), [rootId]);
  assert.deepEqual(boardsFor(s, 'archive').map(b => b.id).sort(), [childId, soloId].sort());
  s = applyCommand(s, { type: 'open', boardId: rootId });
  assert.equal(assistantAvailable(s, { kind: 'Assistant', boardId: rootId }), true);
  assert.equal(assistantAvailable(s, { kind: 'Assistant', boardId: childId }), false);
});

test('Studio 行进导航与搜索前过滤归档：onCatalog/findStudioBoards 两处保守过滤', async () => {
  const state = emptyState();
  const dirty = new Map(), dispatched = [];
  let signal;
  const api = {
    subscribe(fn) { signal = fn; return () => { signal = null; }; },
    async load() { return state; },
    async dispatch(command, revision) { dispatched.push({ command, revision }); return applyCommand(emptyState(), command); },
    setDirty(key, value) { if (value) dirty.set(key, true); else dirty.delete(key); },
    isDirty(key) { return dirty.has(key); },
  };
  const session = centerSession(api);
  session.connect();
  await session.reload();
  session.onCatalog([
    { id: 'studio-a', name: 'A', project: 'P', revision: 2, archived: false },
    { id: 'studio-b', name: 'B', project: 'P', revision: 3, archived: true },
  ], 'studio-a', ['studio-a']);
  assert.deepEqual(session.view().studioBoards.map(b => b.id), ['studio-a']);
  const nav = navigationState(session);
  assert.deepEqual(nav.studioRows.map(row => row.id), ['studio:studio-a']);
  assert.deepEqual(findStudioBoards(session.view().studioBoards, '').map(b => b.id), ['studio-a']);
  assert.deepEqual(findStudioBoards([{ id: 'x', name: 'x', archived: true }], 'x'), []);
});

test('只读 dirty 守卫：centerSession.blockedByDrafts 检查 modules/record 与 pending/blocked，不写盘不 flush', async () => {
  let state = applyCommand(emptyState(), { type: 'create', app: notes('notes'), project: null });
  const boardId = state.active;
  const dirty = new Map(), calls = [];
  const api = {
    subscribe() { return () => {}; },
    async load() { return state; },
    async dispatch(command, revision) {
      calls.push(revision);
      try { state = applyCommand(state, command); return state; }
      catch (error) { throw Object.assign(error, { code: error.code === 'STALE' ? 'conflict' : 'invalid' }); }
    },
    setDirty(key, value) { if (value) dirty.set(key, true); else dirty.delete(key); },
    isDirty(key) { return dirty.has(key); },
  };
  const session = centerSession(api);
  await session.reload();
  assert.equal(session.blockedByDrafts([boardId]), false);
  // modules: 与 record: 两个来源
  let cleaned = 0;
  session.registerFlush(boardId, async () => { cleaned++; });
  dirty.set(`modules:${boardId}`, true);
  assert.equal(session.blockedByDrafts([boardId]), true);
  assert.equal(session.blockedByDrafts(['other']), false);
  assert.equal(cleaned, 0);
  dirty.delete(`modules:${boardId}`);
  dirty.set(`record:${boardId}`, true);
  assert.equal(session.blockedByDrafts([boardId]), true);
  assert.equal(cleaned, 0);
  dirty.clear();
  assert.equal(session.blockedByDrafts([boardId]), false);
  // pending 写入：排队未完成时阻止危险动作
  const gate = Promise.withResolvers();
  const oldDispatch = api.dispatch;
  api.dispatch = async (command, revision) => { await gate.promise; return oldDispatch(command, revision); };
  const pending = session.dispatch({ type: 'favorite', boardId, value: true });
  assert.equal(session.blockedByDrafts([boardId]), true);
  // 没有调用 flush 或额外写
  assert.equal(cleaned, 0);
  assert.equal(calls.length, 0);
  gate.resolve();
  await pending;
  api.dispatch = oldDispatch;
  assert.equal(session.blockedByDrafts([boardId]), false);
  assert.equal(calls.length, 1);
  // 被 veto/无效命令只发一次、不清除 dirty
  dirty.set(`record:${boardId}`, true);
  await assert.rejects(session.dispatch({ type: 'open', boardId: 'b999' }), { code: 'invalid' });
  assert.equal(dirty.get(`record:${boardId}`), true);
  assert.equal(session.blockedByDrafts([boardId]), true);
});

test('navigationState.onOpen 拒绝归档台与归档空间成员，归档台不会被误打开', async () => {
  const { s, spaceId, rootId, childId, soloId } = build();
  let state = run(s, { type: 'close', boardId: childId }, { type: 'close', boardId: soloId },
    { type: 'archive', boardId: soloId, value: true });
  const calls = [];
  let signal;
  const api = {
    subscribe(fn) { signal = fn; return () => { signal = null; }; },
    async load() { return state; },
    async dispatch(command, revision) { calls.push([command.type, revision]); state = applyCommand(state, command); return state; },
  };
  const session = centerSession(api);
  session.connect();
  await session.reload();
  const nav = navigationState(session);
  assert.equal(await nav.onOpen(soloId), false);
  assert.equal(await nav.onOpen(rootId), true);
  assert.equal(calls.filter(([type]) => type === 'open').length, 1);
  await session.dispatch({ type: 'archiveSpace', spaceId, value: true });
  assert.equal(await navigationState(session).onOpen(rootId), false);
  assert.equal(navigationState(session).studio, false);
  assert.equal(signal !== undefined, true);
});

test('HUB/Desk 生命周期入口与危险确认：文案键、复选框门禁、危险样式、只读 dirty 守卫', async () => {
  const center = await readFile(new URL('../../src/dshome/platform/center/index.mjs', import.meta.url), 'utf8');
  const ui = await readFile(new URL('../../src/dshome/platform/center/ui.mjs', import.meta.url), 'utf8');
  const confirm = await readFile(new URL('../../src/dshome/platform/center/confirm.mjs', import.meta.url), 'utf8');
  const modules = await readFile(new URL('../../src/dshome/platform/modules/index.mjs', import.meta.url), 'utf8');
  const dialogs = await readFile(new URL('../../src/dshome/platform/modules/dialogs.mjs', import.meta.url), 'utf8');
  // Hub 归档区有空间条目与恢复/彻底删除；活跃/归档台都提供归档与彻底删除
  assert.match(confirm, /function Confirm\(/);
  assert.match(confirm, /PurgeAcknowledge/);
  assert.match(confirm, /sheet\.danger \? 'danger' : 'primary'/);
  assert.match(confirm, /disabled: busy \|\| !ready/);
  assert.match(center, /const spaceCard = space =>/);
  assert.match(center, /archivedSpaceList\.map\(spaceCard\)/);
  assert.match(center, /actions\.archiveBoard\(board\)/);
  assert.match(center, /actions\.purgeBoard\(board\)/);
  assert.match(center, /actions\.restoreBoard\(board\)/);
  assert.match(center, /actions\.archiveSpace\(space\)/);
  assert.match(center, /actions\.restoreSpace\(space\)/);
  assert.match(center, /actions\.purgeSpace\(space\)/);
  assert.match(center, /actions\.restoreModule\(board, entry\)/);
  assert.match(center, /actions\.purgeModule\(board, entry\)/);
  assert.match(center, /lifecycleAction/);
  assert.match(ui, /if \(!busy\) onClose\(\)/);
  assert.match(center, /describedBy: kind === 'Confirm'/);
  assert.match(ui, /'aria-labelledby': titleId/);
  assert.match(ui, /'aria-describedby': describedBy/);
  assert.match(center, /ArchivedModules/);
  // 归档确认不使用 danger 样式；危险按钮只在确认框内、勾选后可用
  assert.match(center, /labelKey: 'Archive', danger: false/);
  assert.match(center, /labelKey: 'PurgeConfirmButton', danger: true/);
  assert.match(center, /sheet\.title \|\| t\(kind\)/);
  // Desk：移除按钮不再直接 revise，改为归档模块 + 彻底删除（带勾选确认）
  assert.match(modules, /archiveModule/);
  assert.match(modules, /purgeModule/);
  assert.match(modules, /dirtyNow\(\)/);
  assert.match(dialogs, /purgeAcknowledge/);
  assert.match(dialogs, /whm-purge-body/);
  assert.match(dialogs, /role: 'alertdialog'/);
  assert.match(dialogs, /if \(!closeDisabled\) close\(\)/);
  assert.doesNotMatch(modules, /ask\(t\('removeHint'\)/);
  // 语言键齐备（中英一致）
  assert.deepEqual(Object.keys(centerZh).sort(), Object.keys(centerEn).sort());
  for (const key of ['centerPurgeAcknowledge', 'centerDirtyBlocked', 'centerArchiveSpace', 'centerPurgeModuleBody',
    'centerArchivedModules', 'centerSourceBlocked', 'centerRestoredNotice']) {
    assert.equal(typeof centerZh[key], 'string', key);
    assert.equal(typeof centerEn[key], 'string', key);
  }
  assert.equal(typeof createCenter, 'function');
});

// Minimal element tree React stub for behavior tests (no DOM/React dependency).
function fakeReact() {
  const hooks = { refs: [], effects: [] };
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return { type, props: props ? { ...props } : {}, children: children.flat(Infinity) };
    },
    useId: () => 'id',
    useRef(initial) { const ref = { current: initial }; hooks.refs.push(ref); return ref; },
    useLayoutEffect(fn) { hooks.effects.push(fn); },
  };
  return { React, hooks };
}
function walk(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) walk(child, predicate, out);
  return out;
}
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node?.children || []).map(textOf).join('');
}
const buttonByText = (tree, text) => walk(tree, n => n.type === 'button' && textOf(n) === text)[0];
const inputs = tree => walk(tree, n => n.type === 'input');

test('Confirm 运行时组件：危险按钮默认禁用、勾选后可点、取消/Esc/busy 不误发写', () => {
  const { React, hooks } = fakeReact();
  const ui = createUi(React);
  const Confirm = createConfirm(ui);
  let writes = 0, runs = 0;
  let sheet = { kind: 'Confirm', danger: true, acknowledged: false, title: '彻底删除工作台「T」', body: '级联说明',
    labelKey: 'PurgeConfirmButton', back: { kind: 'Manage', boardId: 'b1' }, action: () => { writes++; } };
  let busy = false;
  const updates = [], amends = [];
  const render = () => Confirm({ x: {
    t: key => key, sheet, busy, update: patch => updates.push(patch),
    amend: delta => { amends.push(delta); sheet = { ...sheet, ...delta }; },
    run: fn => { runs++; return fn(); },
  } });
  let tree = render();
  let danger = buttonByText(tree, 'PurgeConfirmButton');
  assert.equal(danger.props.disabled, true);
  assert.match(danger.props.className, /danger/);
  danger.props.onClick();
  assert.equal(writes, 0, '未勾选时危险按钮不发送写请求');
  assert.equal(runs, 0);
  const box = inputs(tree).find(node => node.props.type === 'checkbox');
  assert.equal(box.props.checked, false);
  box.props.onChange({ target: { checked: true } });
  assert.deepEqual(amends, [{ acknowledged: true }]);
  assert.equal(sheet.acknowledged, true);
  // 父组件回写 sheet.acknowledged 后重渲染：危险按钮才可用
  tree = render();
  danger = buttonByText(tree, 'PurgeConfirmButton');
  assert.equal(danger.props.disabled, false);
  assert.equal(danger.props['aria-busy'], undefined);
  danger.props.onClick();
  assert.equal(runs, 1);
  assert.equal(writes, 1);
  // 取消回到 back，不触发 action
  const cancel = buttonByText(tree, 'Cancel');
  assert.equal(cancel.props.disabled, false);
  cancel.props.onClick();
  assert.deepEqual(updates.at(-1), { sheet: { kind: 'Manage', boardId: 'b1' } });
  assert.equal(writes, 1);
  // busy：两按钮 disabled，危险按钮 aria-busy，强制调用处理器也不写
  busy = true;
  tree = render();
  danger = buttonByText(tree, 'PurgeConfirmButton');
  const cancelBusy = buttonByText(tree, 'Cancel');
  assert.equal(danger.props.disabled, true);
  assert.equal(danger.props['aria-busy'], true);
  assert.equal(cancelBusy.props.disabled, true);
  const updateCount = updates.length;
  danger.props.onClick();
  cancelBusy.props.onClick();
  assert.equal(writes, 1);
  assert.equal(updates.length, updateCount, 'busy 时取消不关闭、不伪造结果');
  // 归档确认（非危险）：无需勾选、primary 样式、无 PurgeAcknowledge 复选框
  busy = false;
  sheet = { kind: 'Confirm', danger: false, title: '归档工作台「T」', body: 'b', labelKey: 'Archive',
    action: () => { writes++; } };
  tree = render();
  const archive = buttonByText(tree, 'Archive');
  assert.equal(archive.props.disabled, false);
  assert.match(archive.props.className, /primary/);
  assert.equal(inputs(tree).some(node => node.props.type === 'checkbox'), false);
  archive.props.onClick();
  assert.equal(writes, 2);
});

test('Layer 在 Confirm 外层拦截 busy 时 Esc 关闭，非 busy 时 Esc 取消且不发送写', () => {
  const { React, hooks } = fakeReact();
  const ui = createUi(React);
  const runLayer = busy => {
    hooks.refs.length = 0; hooks.effects.length = 0;
    let closed = 0;
    const tree = ui.Layer({ title: 'Confirm', onClose: () => { closed++; }, t: key => key, children: [], assistant: false,
      busy, chat: null, bookmark: { focus: new Map(), scroll: 0 }, describedBy: 'whc-confirm-body' });
    const root = { contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() {} };
    const modal = { ownerDocument: { activeElement: null }, scrollTop: 0, closest: () => root,
      querySelector: () => null, querySelectorAll: () => [], focus() {}, contains: () => false };
    hooks.refs.at(-1).current = modal;
    for (const effect of hooks.effects) effect();
    return { tree, closed: () => closed };
  };
  let layer = runLayer(true);
  const headerClose = walk(layer.tree, n => n.type === 'button' && n.props['aria-label'] === 'Cancel')[0];
  assert.equal(headerClose.props.disabled, true);
  const section = walk(layer.tree, n => n.type === 'section')[0];
  const escape = () => ({ key: 'Escape', stopPropagation() {}, preventDefault() {}, defaultPrevented: false,
    nativeEvent: { isComposing: false } });
  section.props.onKeyDown(escape());
  assert.equal(layer.closed(), 0, 'busy 时 Esc 不得关闭');
  // 遮罩层不绑定点击关闭（无 backdrop 取消路径）
  assert.equal(layer.tree.props.onClick, undefined);
  assert.equal(section.props['aria-describedby'], 'whc-confirm-body');
  layer = runLayer(false);
  const section2 = walk(layer.tree, n => n.type === 'section')[0];
  section2.props.onKeyDown(escape());
  assert.equal(layer.closed(), 1, '未发出写请求时 Esc 取消');
});

test('Dialog/PurgeConfirm 运行时：未勾选禁用、勾选才确认、busy 时 Esc/backdrop/按钮均不可关闭或写', () => {
  const { React, hooks } = fakeReact();
  const button = (label, icon, onClick, props = {}) => React.createElement('button', { onClick, ...props }, label);
  const { Dialog, PurgeConfirm } = createDialogs(React, button);
  let acknowledged = false, busy = false, confirms = 0, cancels = 0;
  const setAcknowledged = value => { acknowledged = value; };
  const renderPurge = () => PurgeConfirm({ body: '级联说明', busy, cancel: () => { if (!busy) cancels++; },
    confirm: () => { if (!busy && acknowledged) confirms++; }, acknowledged, setAcknowledged, t: key => key });
  let tree = renderPurge();
  let danger = buttonByText(tree, 'purgeConfirmButton');
  assert.equal(danger.props.disabled, true);
  danger.props.onClick();
  assert.equal(confirms, 0);
  const checkbox = inputs(tree).find(node => node.props.type === 'checkbox');
  checkbox.props.onChange({ target: { checked: true } });
  assert.equal(acknowledged, true);
  tree = renderPurge();
  danger = buttonByText(tree, 'purgeConfirmButton');
  assert.equal(danger.props.disabled, false);
  danger.props.onClick();
  assert.equal(confirms, 1);
  buttonByText(tree, 'cancel').props.onClick();
  assert.equal(cancels, 1);
  // busy：按钮与复选框禁用、aria-busy，直接调用处理器也无效
  busy = true;
  tree = renderPurge();
  danger = buttonByText(tree, 'purgeConfirmButton');
  const cancel = buttonByText(tree, 'cancel');
  assert.equal(danger.props.disabled, true);
  assert.equal(danger.props['aria-busy'], true);
  assert.equal(cancel.props.disabled, true);
  assert.equal(inputs(tree)[0].props.disabled, true);
  danger.props.onClick(); cancel.props.onClick();
  inputs(tree)[0].props.onChange({ target: { checked: false } });
  assert.equal(confirms, 1);
  assert.equal(cancels, 1);
  assert.equal(acknowledged, true);
  // Dialog：Esc（cancel）与 backdrop 在 closeDisabled 时不关闭，未禁用时关闭
  const renderDialog = closeDisabled => {
    hooks.refs.length = 0; hooks.effects.length = 0;
    let closed = 0;
    const treeD = Dialog({ title: '彻底删除模块', t: key => key, close: () => { closed++; }, closeDisabled,
      describedBy: 'whm-purge-body', alert: true, children: [React.createElement('p', { id: 'whm-purge-body' }, 'body')] });
    const node = { showModal() {}, close() {} };
    hooks.refs.at(-1).current = node;
    for (const effect of hooks.effects) effect();
    return { tree: treeD, node, closed: () => closed };
  };
  let dialog = renderDialog(true);
  assert.equal(dialog.tree.type, 'dialog');
  assert.equal(dialog.tree.props.role, 'alertdialog');
  assert.equal(dialog.tree.props['aria-modal'], true);
  assert.equal(dialog.tree.props['aria-describedby'], 'whm-purge-body');
  const header = walk(dialog.tree, n => n.type === 'button' && n.props.disabled === true)[0];
  assert.ok(header, 'busy 时关闭按钮 disabled');
  header.props.onClick();
  assert.equal(dialog.closed(), 0);
  let prevented = 0, stopped = 0;
  dialog.tree.props.onCancel({ preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(prevented, 1);
  dialog.tree.props.onClick({ target: dialog.node });
  assert.equal(dialog.closed(), 0, 'busy 时 Esc/backdrop 不可关闭');
  dialog = renderDialog(false);
  dialog.tree.props.onCancel({ preventDefault() {}, stopPropagation() {} });
  assert.equal(dialog.closed(), 1);
  dialog.tree.props.onClick({ target: dialog.node });
  assert.equal(dialog.closed(), 2);
  dialog.tree.props.onClick({ target: {} });
  assert.equal(dialog.closed(), 2, '点击对话框内容不关闭');
});

test('lifecycleAction 只读 dirty 拦截不调用 dispatch，成功后关闭弹层清焦点；失败保留错误', async () => {
  let state = applyCommand(emptyState(), { type: 'create', app: notes('notes'), project: null });
  const boardId = state.active;
  const dirty = new Map(), dispatches = [];
  let failNext = false;
  const api = {
    subscribe() { return () => {}; },
    async load() { return state; },
    async dispatch(command, revision) {
      dispatches.push({ command, revision });
      if (failNext) { failNext = false; throw Object.assign(Error('拒绝'), { code: 'invalid' }); }
      state = applyCommand(state, command);
      return state;
    },
    setDirty(key, value) { if (value) dirty.set(key, true); else dirty.delete(key); },
    isDirty(key) { return dirty.has(key); },
  };
  const session = centerSession(api);
  session.connect();
  await session.reload();
  session.local.focus.set(boardId, { anchor: 'a' });
  const t = key => key;
  session.update({ sheet: { kind: 'Confirm', danger: true, acknowledged: true }, home: false });
  dirty.set(`modules:${boardId}`, true);
  await session.run(() => lifecycleAction({ session, update: session.update, command: { type: 'archive', boardId, value: true },
    ids: [boardId], notice: 'ArchivedNotice', home: false, t }));
  assert.equal(dispatches.length, 0, 'dirty 拦截时不得调用 dispatch');
  assert.equal(session.read().state.boards[0].archived, false);
  assert.equal(session.view().error, 'DirtyBlocked');
  assert.equal(session.view().sheet?.kind, 'Confirm', '被阻止后保留确认层与错误');
  assert.equal(session.local.focus.has(boardId), true);
  // 清除 dirty 后成功：同一动作关闭弹层、清该台焦点、home 正确
  dirty.clear();
  await session.run(() => lifecycleAction({ session, update: session.update, command: { type: 'archive', boardId, value: true },
    ids: [boardId], notice: 'ArchivedNotice', home: false, t }));
  assert.equal(dispatches.length, 1);
  assert.equal(session.read().state.boards[0].archived, true);
  assert.equal(session.view().sheet, null);
  assert.equal(session.view().notice, 'ArchivedNotice');
  assert.equal(session.view().error, '');
  assert.equal(session.view().home, true);
  assert.equal(session.local.focus.has(boardId), false);
  // 失败：不更新成功视图，错误保留给 role=alert 状态区
  session.update({ sheet: { kind: 'Confirm', danger: true, acknowledged: true }, home: false });
  failNext = true;
  await session.run(() => lifecycleAction({ session, update: session.update, command: { type: 'archive', boardId, value: false },
    ids: [boardId], notice: 'RestoredNotice', home: false, t }));
  assert.equal(session.view().error, '拒绝');
  assert.equal(session.view().sheet?.kind, 'Confirm');
  assert.equal(session.view().notice, '');
  // 恢复动作默认不 dirty 检查；after=keep 保持弹层；after=manage 返回管理面板
  dirty.set(`record:${boardId}`, true);
  await session.run(() => lifecycleAction({ session, update: session.update, command: { type: 'archive', boardId, value: false },
    ids: [boardId], notice: 'RestoredNotice', guardDirty: false, after: 'keep', home: false, t }));
  assert.equal(session.read().state.boards[0].archived, false);
  assert.equal(session.view().sheet?.kind, 'Confirm');
  dirty.clear();
  await session.run(() => lifecycleAction({ session, update: session.update,
    command: { type: 'favorite', boardId, value: true }, ids: [boardId], notice: 'N',
    after: 'manage', boardId, home: false, t }));
  assert.equal(session.view().notice, 'N');
  assert.deepEqual(session.view().sheet, { kind: 'Manage', boardId });
});
