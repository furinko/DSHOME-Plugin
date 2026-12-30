import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState } from '../../src/dshome/platform/core/index.mjs';
import { templates } from '../../src/dshome/platform/apps/index.mjs';
import { createCenter } from '../../src/dshome/platform/center/index.mjs';
import { centerSession } from '../../src/dshome/platform/center/session.mjs';
import { centerZh, centerEn } from '../../src/dshome/platform/center/locale.mjs';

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
    useReducer(reducer, initial) {
      const hook = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [hook.value, action => { hook.value = reducer(hook.value, action); }];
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
  if (Array.isArray(node)) { for (const child of node) walk(child, predicate, out); return out; }
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) walk(child, predicate, out);
  return out;
}

function clickTree(runtime, node) {
  node.props.onClick?.({ preventDefault() {}, stopPropagation() {}, detail: 0 });
  return runtime.refresh();
}

async function mountHub({ hidden = [], query = '', withStudio = true } = {}) {
  const app = templates()[0];
  let state = applyCommand(emptyState(), { type: 'create', app });
  state = applyCommand(state, { type: 'close', boardId: state.active });
  if (hidden.length) state = applyCommand(state, { type: 'prefs', prefs: { ...state.prefs, hidden } });
  const api = {
    t: (_key, fallback) => fallback,
    studio: async () => ({}),
    async load() { return state; },
    async dispatch(command, revision) { state = applyCommand(state, command); return state; },
    subscribe() { return () => {}; },
  };
  const session = centerSession(api);
  await session.reload();
  session.onCatalog(withStudio ? [
    { id: 's1', name: '合同复核工作台', project: '法务合同', revision: 3, archived: false },
  ] : [], withStudio ? 's1' : null, withStudio ? ['s1'] : []);
  session.update({ home: true, group: 'Home', query });
  const runtime = createNoDomRuntime();
  function StudioStub() { return null; }
  const Center = createCenter(runtime.React, StudioStub);
  const host = { leaveCalls: 0, publish() {}, leave() { this.leaveCalls += 1; return true; } };
  runtime.mount(runtime.h(Center, {
    api, navigation: host, subscribeLocale: () => () => {}, locale: () => ({ active: 'zh' }), hostBridge: {},
  }));
  return { runtime, session, state: () => state, host };
}

test('Hub 标题栏：不渲染冗余返回聊天按钮（由模式拨钮切换）、右侧操作成组且保留原文本与 handler；StudioHub 共用标题栏', async () => {
  const { runtime, host, session } = await mountHub();
  const titlebar = walk(runtime.refresh(), n => n.props?.className === 'whc-titlebar')[0];
  assert.ok(titlebar, 'whc-titlebar rendered');
  assert.equal(runtime.textOf(walk(titlebar, n => n.type === 'h1')[0]), '鲸鱼工作台');
  const chatBtn = walk(titlebar, n => n.type === 'button' && runtime.textOf(n) === '返回聊天')[0];
  assert.equal(chatBtn, undefined, 'titlebar omits redundant chat-return button');
  assert.equal(host.leaveCalls, 0);
  const actions = walk(titlebar, n => n.props?.className === 'whc-title-actions')[0];
  assert.deepEqual(walk(actions, n => n.type === 'button').map(b => runtime.textOf(b)), ['核对最新状态', '个性化']);

  session.update({ sheet: null });
  const { api } = { api: { t: (_k, fb) => fb, async load() { throw Error('offline'); }, subscribe() { return () => {}; } } };
  const s2 = centerSession(api);
  await s2.reload();
  s2.update({ home: true });
  const rt2 = createNoDomRuntime();
  function StudioStub() { return null; }
  const Center2 = createCenter(rt2.React, StudioStub);
  const localeSnap = { active: 'zh' };
  rt2.mount(rt2.h(Center2, { api, navigation: host, subscribeLocale: () => () => {}, locale: () => localeSnap, hostBridge: {} }));
  const tb2 = walk(rt2.refresh(), n => n.props?.className === 'whc-titlebar');
  assert.ok(tb2.length === 1, 'StudioHub also uses HubTitle');
  assert.equal(walk(tb2[0], n => n.type === 'button' && runtime.textOf(n) === '返回聊天').length, 0, 'StudioHub titlebar omits chat-return button');
});

test('Hub 工具行：搜索与主 CTA 保留，旧版模板/导入/组合收进 ⋯ 菜单且行为不变，返回制作区留在主行', async () => {
  const { runtime, session } = await mountHub();
  session.update({ studioRoute: { initialMode: 'home', navigationKey: 2 } });
  let root = runtime.refresh();
  const search = walk(root, n => n.type === 'input' && n.props['data-search'] === true)[0];
  assert.ok(search, 'data-search input present');
  assert.equal(search.props.type, 'search');

  const menus = walk(root, n => n.type === 'details' && n.props.className === 'whc-more-menu');
  assert.equal(menus.length, 1, 'one ⋯ details menu');
  const menu = menus[0];
  assert.equal(walk(menu, n => n.type === 'summary')[0].props['aria-label'], '更多操作');

  const insideMenu = walk(menu, n => n.type === 'button');
  assert.deepEqual(insideMenu.map(b => runtime.textOf(b)), ['旧版模板', '导入旧版包', '组合空间']);
  assert.equal(insideMenu[2].props.disabled, false);

  for (const b of walk(root, n => n.type === 'button')) {
    if (!walk(menu, m => m === b).length) {
      assert.notEqual(runtime.textOf(b), '旧版模板');
      assert.notEqual(runtime.textOf(b), '导入旧版包');
    }
  }

  const mainRow = walk(root, n => n.props?.className === 'whc-row' && walk(n, m => m === search).length)[0];
  const mainTexts = mainRow.children.filter(Boolean).map(ch => runtime.textOf(ch));
  assert.ok(mainTexts.includes('＋ 制作工作台'), 'primary Create stays on main toolbar');
  assert.ok(mainTexts.includes('返回制作区'), 'ResumeStudio stays on main toolbar');
  const createBtn = walk(mainRow, n => n.type === 'button' && runtime.textOf(n) === '＋ 制作工作台')[0];
  assert.equal(createBtn.props.className, 'whc-btn primary');
  assert.equal(walk(menu, n => n === createBtn).length, 0);

  clickTree(runtime, insideMenu[0]);
  assert.equal(session.view().sheet.kind, 'Legacy');
  session.update({ sheet: null });
  root = runtime.refresh();
  clickTree(runtime, walk(root, n => n.type === 'button' && runtime.textOf(n) === '导入旧版包')[0]);
  assert.equal(session.view().sheet.kind, 'Import');
  session.update({ sheet: null });
  root = runtime.refresh();
  clickTree(runtime, walk(root, n => n.type === 'button' && runtime.textOf(n) === '组合空间')[0]);
  assert.equal(session.view().sheet.kind, 'Compose');
});

test('Hub 更多操作菜单：打开时 Esc 只关闭菜单并归还焦点，不把启动台导航回现场', async () => {
  const { runtime, session } = await mountHub();
  const root = runtime.refresh();
  assert.equal(session.view().home, true);
  const menu = walk(root, n => n.type === 'details' && n.props.className === 'whc-more-menu')[0];
  assert.ok(menu);
  assert.equal(walk(menu, n => n.type === 'summary')[0].props['aria-label'], '更多操作');
  const summaryNode = walk(menu, n => n.type === 'summary')[0];
  let focused = 0;
  const fake = {
    open: true,
    querySelector: selector => selector.includes('summary') ? { focus() { focused += 1; } } : null,
  };
  menu.props.ref.current = fake;
  const event = { key: 'Escape', defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  menu.props.onKeyDown(event);
  assert.equal(fake.open, false, 'Escape closes the open menu');
  assert.equal(focused, 1, 'focus returns to the menu trigger');
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopped, true, 'the outer Home Escape handler must not receive the event');
  assert.ok(summaryNode);

  // Closed menu ignores Escape (no prevent, no focus move).
  const closed = { key: 'Escape', defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  fake.open = false;
  menu.props.onKeyDown(closed);
  assert.equal(closed.defaultPrevented, false);
  assert.equal(closed.stopped, false);
  assert.equal(focused, 1);
  assert.equal(session.view().home, true);
});

test('Hub 新建入口改为卡片网格内虚线卡并受 Create 显示设置控制，不再出现通栏 template 按钮', async () => {
  const { runtime, session } = await mountHub();
  let root = runtime.refresh();
  assert.equal(walk(root, n => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes('template')).length, 0,
    'full-width template button removed');

  const createCard = walk(root, n => n.type === 'button' && n.props['data-create-card'] === 'true')[0];
  assert.ok(createCard, 'dashed create card rendered');
  assert.ok(runtime.textOf(createCard).includes('制作工作台'));
  const cardsGrid = walk(root, n => n.props?.className === 'whc-cards')[0];
  assert.ok(cardsGrid, 'whc-cards grid container present');
  assert.ok(walk(cardsGrid, n => n === createCard).length === 1, 'create card lives inside the cards grid');
  assert.equal(cardsGrid.children.filter(Boolean).at(-1).props['data-create-card'], 'true', 'create card sits at the end of the grid');

  clickTree(runtime, createCard);
  assert.equal(session.view().sheet.kind, 'Create');
  assert.equal(session.view().studioRoute.navigationKey, 1);

  const hiddenMount = await mountHub({ hidden: ['Create'] });
  const hiddenRoot = hiddenMount.runtime.refresh();
  assert.equal(walk(hiddenRoot, n => n.props?.['data-create-card']).length, 0, 'hidden Create pref hides dashed card');
  assert.ok(walk(hiddenRoot, n => n.type === 'button' && runtime.textOf(n) === '＋ 制作工作台').length, 'top primary Create still available');

  const queryOnlyClassic = await mountHub({ withStudio: false });
  const qRoot = queryOnlyClassic.runtime.refresh();
  const qCard = walk(qRoot, n => n.props?.['data-create-card'] === 'true')[0];
  assert.ok(qCard, 'create card still offered when user has classic boards but zero Studio boards');
  assert.equal(qCard.props.className, 'whc-btn whc-create-card');
  const qParentGrid = walk(qRoot, n => n.props?.className === 'whc-cards' && walk(n, m => m === qCard).length)[0];
  assert.ok(qParentGrid, 'empty studio boards still place create card in a card-sized grid cell');
  assert.equal(qParentGrid.children.filter(Boolean).length, 1, 'no studio board cards matched the query, only the dashed card is in the grid');
});

test('Studio 卡片保留 cardLink 与 openStudio 路由，展示纯名称、副标题与打开状态', async () => {
  const { runtime, session } = await mountHub();
  const root = runtime.refresh();
  const cardBtn = walk(root, n => n.type === 'button' && n.props?.className === 'whc-btn cardLink')[0];
  assert.ok(cardBtn);
  assert.equal(runtime.textOf(walk(cardBtn, n => n.type === 'b')[0]), '合同复核工作台');
  assert.equal(runtime.textOf(walk(cardBtn, n => n.type === 'small')[0]), '法务合同 · v3');
  assert.equal(runtime.textOf(walk(cardBtn, n => n.props?.className === 'whc-pill')[0]), '已打开');
  assert.ok(runtime.textOf(cardBtn).includes('打开 →'));

  clickTree(runtime, cardBtn);
  assert.equal(session.view().studioRoute.initialMode, 'open');
  assert.equal(session.view().studioRoute.initialBoardId, 's1');
});

test('个性化 SectionsHelp 说明 Create 控制虚线卡入口，中英 locale 键对齐', () => {
  assert.deepEqual(Object.keys(centerZh).sort(), Object.keys(centerEn).sort());
  assert.match(centerZh.centerSectionsHelp, /虚线卡/);
  assert.ok(centerEn.centerSectionsHelp);
  assert.equal(centerZh.centerCreate, '制作工作台');
});
