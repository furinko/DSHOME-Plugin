import test from 'node:test';
import assert from 'node:assert/strict';
import { installTheme } from '../../src/dshome/platform/theme/index.mjs';
import { createCenter } from '../../src/dshome/platform/center/index.mjs';
import { centerSession } from '../../src/dshome/platform/center/session.mjs';
import { emptyState } from '../../src/dshome/platform/core/index.mjs';

function createRuntime() {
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
    if (Array.isArray(node)) return node.map((c, i) => renderNode(c, `${path}/${i}`)).filter(c => c !== null);
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (typeof node !== 'object') return null;
    if (node.type === Fragment) return renderNode(node.children, path);
    if (typeof node.type === 'function') {
      const key = `${path}:${typeId(node.type)}`;
      let inst = instances.get(key);
      if (!inst) { inst = { hooks: [] }; instances.set(key, inst); }
      inst.hook = 0;
      const prev = active;
      active = inst;
      try { return renderNode(node.type({ ...node.props, children: node.children }), key); }
      finally { active = prev; }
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
    useId() { slot(() => ({})); return `id-${active.hook}`; },
    useMemo(fn) { slot(() => ({})); return fn(); },
    useCallback(fn) { slot(() => ({})); return fn; },
    useEffect() { slot(() => ({})); },
    useLayoutEffect() { slot(() => ({})); },
    useSyncExternalStore(_s, read) { slot(() => ({})); return read(); },
  };
  return {
    React, h,
    mount(el) { root = el; return this.refresh(); },
    refresh() { rendered = renderNode(root, 'root'); return rendered; },
    unmount() { instances.clear(); root = null; rendered = null; },
  };
}

function walk(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out; }
  out.push(node);
  walk(node.children, out);
  return out;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}

function fakeSlotsCtx() {
  const regs = [];
  return {
    regs,
    ctx: {
      theme: { overrideTokens: () => () => {} },
      slots: {
        inject: (_name, fn) => fn(),
        register: (desc, comp) => { regs.push({ desc, comp }); return () => {}; },
      },
    },
  };
}

function brandSetup(modeActive, onHome) {
  const { ctx, regs } = fakeSlotsCtx();
  const Mode = ({ children }) => (Array.isArray(children) ? children[0] : children)(modeActive);
  const t = (key, fallback) => fallback || key;
  installTheme(ctx, { React: createRuntime().React, t, version: '0.5.0-preview.33-whale.21', Mode, onHome });
  const pick = name => regs.filter(r => r.desc.name === name).map(r => r.comp)[0];
  return { Mark: pick('sidebar.brand.mark'), Name: pick('sidebar.brand.name') };
}

test('品牌字标在桌面模式为单一 17px 自适应文本（无双脸叠放、无 74px 死宽），点击品牌回启动台并拦截宿主回聊天', () => {
  let homeCalls = 0;
  const { Name, Mark } = brandSetup(true, () => { homeCalls += 1; });
  const rt = createRuntime();
  rt.mount(rt.h(Name, {}));
  const tree = rt.refresh();
  const word = walk(tree).filter(n => n.props?.className === 'dh-home-word');
  assert.equal(word.length, 1, 'single wordmark node');
  assert.equal(textOf(word[0]), '鲸鱼工作台');
  assert.equal(walk(tree).filter(n => String(n.props?.className || '').includes('dh-home-face')).length, 0, 'no crossfade faces');
  assert.equal(textOf(walk(tree).find(n => n.props?.className === 'dh-home-version')), 'v0.5.0', 'short version badge kept');

  const sig = walk(tree).find(n => n.props?.className === 'dh-home-signature');
  let prevented = false, stopped = false;
  sig.props.onClickCapture({ preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
  assert.equal(homeCalls, 1, 'brand home callback invoked');
  assert.ok(prevented && stopped, 'native openNewSession click intercepted');

  rt.unmount();
  rt.mount(rt.h(Mark, { size: 24 }));
  const markNode = walk(rt.refresh()).find(n => n.props?.className === 'dh-home-mark');
  markNode.props.onClickCapture({ preventDefault() {}, stopPropagation() {} });
  assert.equal(homeCalls, 2, 'brand mark click also goes home');
});

test('聊天模式下品牌字标显示 DSHOME 且不拦截宿主原生点击', () => {
  let homeCalls = 0, stopped = 0;
  const { Name, Mark } = brandSetup(false, () => { homeCalls += 1; });
  const rt = createRuntime();
  rt.mount(rt.h(Name, {}));
  const tree = rt.refresh();
  assert.equal(textOf(walk(tree).find(n => n.props?.className === 'dh-home-word')), 'DSHOME');
  walk(tree).find(n => n.props?.className === 'dh-home-signature').props.onClickCapture({
    preventDefault() {}, stopPropagation() { stopped += 1; },
  });
  assert.equal(homeCalls, 0);
  assert.equal(stopped, 0, 'chat mode does not stop host brand click');
});

test('Hero 空台首屏不渲染重复「鲸鱼工作台」小标签，标题栏无返回聊天按钮', () => {
  const state = emptyState();
  const api = {
    t: (_k, fb) => fb, studio: async () => ({}),
    async load() { return state; },
    async dispatch() { return state; },
    subscribe() { return () => {}; },
  };
  const session = centerSession(api);
  return session.reload().then(() => {
    session.onCatalog([], undefined, []);
    session.update({ home: true, group: 'Home', query: '' });
    const rt = createRuntime();
    function StudioStub() { return null; }
    const Center = createCenter(rt.React, StudioStub);
    const localeSnap = { active: 'zh' };
    rt.mount(rt.h(Center, { api, navigation: { leave() {}, publish() {} }, subscribeLocale: () => () => {}, locale: () => localeSnap, hostBridge: {} }));
    const tree = rt.refresh();
    const hero = walk(tree).find(n => n.props?.className === 'whc-hero');
    assert.ok(hero, 'hero rendered');
    assert.equal(walk(hero).filter(n => n.type === 'small').length, 0, 'fresh hero omits eyebrow small tag');
    assert.ok(textOf(hero).includes('今天，想做点什么？'));
    const titlebar = walk(tree).find(n => n.props?.className === 'whc-titlebar');
    assert.equal(walk(titlebar).filter(n => n.type === 'button' && textOf(n) === '返回聊天').length, 0);
  });
});
