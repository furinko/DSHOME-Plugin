import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState } from '../../src/dshome/platform/core/index.mjs';
import { createCenter } from '../../src/dshome/platform/center/index.mjs';
import { centerSession, createSession } from '../../src/dshome/platform/center/session.mjs';

function createNoDomRuntime() {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const instances = new Map(), typeIds = new WeakMap();
  let nextTypeId = 1, active = null, root = null, rendered = null;
  const typeId = type => {
    if (!typeIds.has(type)) typeIds.set(type, nextTypeId++);
    return typeIds.get(type);
  };
  function renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${path}/${index}`)).filter(child => child !== null);
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (typeof node !== 'object') return null;
    if (node.type === Fragment) return renderNode(node.children, path);
    if (typeof node.type === 'function') {
      const key = `${path}:${typeId(node.type)}`;
      let inst = instances.get(key);
      if (!inst) { inst = { hooks: [] }; instances.set(key, inst); }
      inst.hook = 0;
      const previous = active;
      active = inst;
      try { return renderNode(node.type({ ...node.props, children: node.children }), key); }
      finally { active = previous; }
    }
    return { type: node.type, props: node.props || {}, children: renderNode(node.children, `${path}/c`) };
  }
  const slot = initial => {
    const inst = active, index = inst.hook++;
    if (!(index in inst.hooks)) inst.hooks[index] = initial();
    return inst.hooks[index];
  };
  const React = {
    Fragment, createElement: h,
    useState(initial) {
      const hook = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [hook.value, value => { hook.value = typeof value === 'function' ? value(hook.value) : value; }];
    },
    useRef(initial) { return slot(() => ({ current: initial })); },
    useId() { slot(() => ({})); return `noid-${active.hook}`; },
    useMemo(fn) { slot(() => ({})); return fn(); },
    useCallback(fn) { slot(() => ({})); return fn; },
    useEffect() { slot(() => ({})); },
    useLayoutEffect() { slot(() => ({})); },
    useSyncExternalStore(_subscribe, read) { slot(() => ({})); return read(); },
  };
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children);
  };
  return {
    React, h, textOf,
    mount(element) { root = element; return this.refresh(); },
    refresh() { rendered = renderNode(root, 'root'); return rendered; },
  };
}

function walk(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) walk(child, predicate, out);
  return out;
}

test('History 折叠时不生成/挂载 JSON <pre>，展开才生成，summary 与回退按钮保留', async () => {
  const v1 = { name: '初版台', modules: [{ key: 'n1', kind: 'notes', title: '旧模块' }] };
  const v2 = { name: '第二版台', modules: [{ key: 'n1', kind: 'notes', title: '新模块' }] };
  let state = applyCommand(emptyState(), { type: 'create', app: v1, project: null });
  const boardId = state.active;
  state = applyCommand(state, { type: 'revise', boardId, app: v2 });
  state = { ...state, open: [] };
  const board = state.boards[0];
  assert.equal(board.history.length, 1);

  let ownKeysCalls = 0;
  board.history[0].app = new Proxy(board.history[0].app, {
    ownKeys(target) { ownKeysCalls += 1; return Reflect.ownKeys(target); },
  });

  const api = {
    t: (_key, fallback) => fallback,
    async load() { return state; },
    async dispatch() { return state; },
    subscribe() { return () => {}; },
  };
  const session = centerSession(api);
  await session.reload();
  session.update({ sheet: { kind: 'Manage', boardId }, home: false });

  const runtime = createNoDomRuntime();
  function StudioStub() { return null; }
  const Center = createCenter(runtime.React, StudioStub);
  runtime.mount(runtime.h(Center, {
    api, subscribeLocale: () => () => {}, locale: () => ({ active: 'zh' }), hostBridge: {},
  }));

  const details = () => walk(runtime.refresh(), node => node.type === 'details' && !node.props?.className)[0];
  assert.ok(details(), `history details rendered: ${runtime.textOf(runtime.refresh())}`);
  assert.match(runtime.textOf(details()), /v1 · 初版台/);
  assert.equal(walk(details(), node => node.type === 'pre').length, 0, 'collapsed entry mounts no JSON pre');
  assert.equal(ownKeysCalls, 0, 'collapsed entry never serializes entry.app');
  runtime.refresh();
  assert.equal(ownKeysCalls, 0, 'unrelated renders of collapsed entry still do not stringify');
  const rollback = () => walk(details(), node => node.type === 'button' && runtime.textOf(node).includes('回退到此定义'));
  assert.equal(rollback().length, 1, 'Rollback button stays mounted while collapsed');

  details().props.onToggle({ currentTarget: { open: true } });
  runtime.refresh();
  const pre = walk(details(), node => node.type === 'pre');
  assert.equal(pre.length, 1, 'expanding mounts the JSON pre');
  assert.ok(ownKeysCalls > 0, 'expanding serializes entry.app lazily');
  assert.deepEqual(JSON.parse(runtime.textOf(pre[0])), v1);
  assert.equal(rollback().length, 1, 'Rollback button still present when expanded');

  details().props.onToggle({ currentTarget: { open: false } });
  runtime.refresh();
  assert.equal(walk(details(), node => node.type === 'pre').length, 0, 'collapsing unmounts the JSON pre again');
});

test('onCatalog 对 id/name/project/revision/open 与 studioCurrent 浅比较，内容未变不触发订阅者', () => {
  const session = createSession({});
  let notifications = 0;
  session.subscribe(() => { notifications += 1; });
  const input = [
    { id: 's1', name: '甲', project: 'P', revision: 3, archived: false },
    { id: 's2', name: '乙', project: null, revision: 1, archived: false },
    { id: 'arch', name: '归档', project: 'P', revision: 9, archived: true },
  ];
  session.onCatalog(input, 's1', ['s1', 's2']);
  assert.equal(notifications, 1);
  const rowsRef = session.view().studioBoards;

  session.onCatalog(input.map(row => ({ ...row })), 's1', ['s1', 's2']);
  assert.equal(notifications, 1, 'same fields in fresh objects do not publish');
  assert.equal(session.view().studioBoards, rowsRef, 'studioBoards array reference retained');

  session.onCatalog([input[0], input[1], { ...input[2], revision: 100 }], 's1', ['s1', 's2']);
  assert.equal(notifications, 1, 'changes to filtered archived rows do not publish');

  session.onCatalog(input, 's1', ['s1']);
  assert.equal(notifications, 2, 'open flag change publishes');
  session.onCatalog(input, 's2', ['s1']);
  assert.equal(notifications, 3, 'studioCurrent change publishes');
  session.onCatalog(input.map(row => row.id === 's2' ? { ...row, revision: 2 } : row), 's2', ['s1']);
  assert.equal(notifications, 4, 'revision change publishes');
  session.onCatalog(input.map(row => row.id === 's2' ? { ...row, project: 'P2' } : row), 's2', ['s1']);
  assert.equal(notifications, 5, 'project change publishes');
});

test('Hub 卡片/列表切换成组为 whc-seg 且切换命令与 aria-pressed 不变，卡片底脚样式对齐', async () => {
  const { css: centerCss } = await import('../../src/dshome/platform/center/style.mjs');
  const app = { name: '测试独立台', modules: [{ key: 'n1', kind: 'notes', title: '笔记' }] };
  let state = applyCommand(emptyState(), { type: 'create', app });
  state = applyCommand(state, { type: 'close', boardId: state.active });
  const commands = [];
  const api = {
    t: (_key, fallback) => fallback,
    studio: async () => ({}),
    async load() { return state; },
    async dispatch(command) { commands.push(command); state = applyCommand(state, command); return state; },
    subscribe() { return () => {}; },
  };
  const session = centerSession(api);
  await session.reload();
  session.update({ home: true, group: 'Home', query: '' });

  const runtime = createNoDomRuntime();
  function StudioStub() { return null; }
  const Center = createCenter(runtime.React, StudioStub);
  const localeSnap = { active: 'zh' };
  runtime.mount(runtime.h(Center, {
    api, subscribeLocale: () => () => {}, locale: () => localeSnap, hostBridge: {},
  }));

  const seg = walk(runtime.refresh(), node => node.props?.className === 'whc-seg')[0];
  assert.ok(seg, 'Cards/List toggle wrapped in whc-seg segment group');
  const segButtons = walk(seg, node => node.type === 'button');
  assert.deepEqual(segButtons.map(b => runtime.textOf(b)), ['卡片', '列表']);
  assert.equal(segButtons[0].props['aria-pressed'], true);
  assert.equal(segButtons[1].props['aria-pressed'], false);

  segButtons[1].props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(commands.at(-1), { type: 'prefs', prefs: { display: 'list' } }, 'List button still dispatches prefs display=list');
  const after = walk(runtime.refresh(), node => node.props?.className === 'whc-seg')[0];
  assert.equal(walk(after, node => node.type === 'button')[1].props['aria-pressed'], true, 'List becomes pressed after dispatch');

  assert.match(centerCss, /\.whc-card-foot\{margin-top:auto\}/);
  assert.match(centerCss, /\.whc-root \.whc-seg>\.whc-btn\[aria-pressed=true\]/);
});
