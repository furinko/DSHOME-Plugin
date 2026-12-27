import test from 'node:test';
import assert from 'node:assert/strict';
import { createRail } from '../../src/dshome/platform/navigation/rail.mjs';
import { createNavigation } from '../../src/dshome/platform/navigation/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

const studioItem = {
  id: 'studio:s1', name: '长篇小说创作中枢', subtitle: '长篇小说工作台 · v3',
  open: true, current: true, space: false, favorite: true,
};
const plainItem = {
  id: 'b1', name: 'Outline', open: false, current: false, space: true, favorite: false,
};

function mountRail(t, items, wide = true) {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const opened = [];
  const listeners = new Set();
  let snapshot = { ready: true, disabled: false, home: false, items };
  const navigation = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => snapshot,
    open(id) { opened.push(id); },
    home() { opened.push('home'); },
  };
  const ctx = { locale: { subscribe: () => () => {}, getSnapshot: () => ({ active: 'zh' }) } };
  const api = { t: (_k, fb) => fb };
  const Rail = createRail(runtime.React, ctx, api, navigation);
  const props = { wide, expandSidebar() {}, useSectionScroller: () => ({ bindScrollerRef: () => {} }) };
  runtime.mount(runtime.h(Rail, props));
  return {
    runtime, opened,
    setItems(next) { snapshot = { ...snapshot, items: next }; runtime.update(runtime.h(Rail, props)); },
  };
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(n => findAll(n, predicate, out)); return out; }
  if (predicate(node)) out.push(node);
  (node.children || []).forEach(ch => findAll(ch, predicate, out));
  return out;
}

test('宽栏 Studio 行纯名称放 whn-label，副标题独立放 whn-sub，title/aria-label 保留完整提示', t => {
  const { runtime, opened } = mountRail(t, [studioItem, plainItem], true);
  const links = runtime.all(n => n.type === 'button' && typeof n.props.className === 'string' && n.props.className.startsWith('whn-link'));
  assert.equal(links.length, 3, 'home link plus two board links');

  const studioLink = links.find(l => l.props.key === 'studio:s1');
  assert.ok(studioLink, 'studio row link found');
  assert.equal(studioLink.props.className, 'whn-link whn-has-sub');
  assert.equal(studioLink.props['aria-current'], 'page');
  assert.equal(studioLink.props.title, '长篇小说创作中枢 · 长篇小说工作台 · v3 · 已打开 · 收藏');
  assert.equal(studioLink.props['aria-label'], studioLink.props.title);
  const label = findAll(studioLink, n => n.props?.className === 'whn-label')[0];
  const sub = findAll(studioLink, n => n.props?.className === 'whn-sub')[0];
  assert.ok(label && sub);
  assert.equal(runtime.textOf(label), '长篇小说创作中枢', 'whn-label only holds pure item.name');
  assert.equal(label.props.dir, 'auto');
  assert.equal(sub.props.dir, 'auto');
  assert.equal(runtime.textOf(sub), '长篇小说工作台 · v3');
  assert.ok(runtime.textOf(studioLink).indexOf('长篇小说创作中枢') < runtime.textOf(studioLink).indexOf('长篇小说工作台 · v3'));

  const classicLink = links.find(l => l.props.key === 'b1');
  assert.ok(classicLink);
  assert.equal(classicLink.props.className, 'whn-link', 'row without subtitle stays compact single-line');
  assert.equal(classicLink.props.title, 'Outline');
  assert.equal(findAll(classicLink, n => n.props?.className === 'whn-sub').length, 0);

  runtime.click(studioLink);
  assert.deepEqual(opened, ['studio:s1']);
});

test('slim 模式保持纯图标入口不渲染副标题节点；subtitle 变化触发导航快照更新', t => {
  const { runtime } = mountRail(t, [studioItem], false);
  const links = runtime.all(n => typeof n.props?.className === 'string' && n.props.className.startsWith('whn-link'));
  assert.equal(links.length, 2, 'slim rail renders Home and Expand icon entries');
  assert.equal(runtime.all(n => n.props?.className === 'whn-sub').length, 0, 'slim never renders .whn-sub');

  const panel = 'dshome-whale-platform';
  let activePanelId = panel;
  const listeners = new Set();
  const nav = createNavigation({
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId }), subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } } },
    slots: { inject: () => () => {}, register: () => () => {} },
  }, {}, {}, { panel, enter: () => true, leave: () => { activePanelId = null; } });
  nav.enter();
  let updates = 0;
  const off = nav.subscribe(() => { updates += 1; });
  const pub = rows => nav.publish({ state: null, hasStudio: true, home: false, disabled: false, studioRows: rows, onHome() {}, onOpen() {}, onCreate() {} });
  pub([studioItem]);
  assert.equal(updates, 1);
  pub([{ ...studioItem }]);
  assert.equal(updates, 1, 'identical subtitle keeps snapshot');
  pub([{ ...studioItem, subtitle: '长篇小说工作台 · v4' }]);
  assert.equal(updates, 2, 'subtitle change publishes fresh snapshot');
  assert.equal(nav.getSnapshot().items[0].subtitle, '长篇小说工作台 · v4');
  off();
  nav.dispose();
});

test('筛选分段按钮保留原文本与 aria-pressed 切换', t => {
  const { runtime } = mountRail(t, [studioItem], true);
  const filterGroup = runtime.find(n => n.props?.className === 'whn-filters');
  assert.ok(filterGroup);
  const buttons = findAll(filterGroup, n => n.type === 'button');
  assert.deepEqual(buttons.map(b => runtime.textOf(b)), ['全部', '已打开', '收藏']);
  assert.deepEqual(buttons.map(b => b.props['aria-pressed']), [true, false, false]);
  runtime.click(buttons[2]);
  runtime.flush();
  const next = findAll(runtime.find(n => n.props?.className === 'whn-filters'), n => n.type === 'button');
  assert.deepEqual(next.map(b => b.props['aria-pressed']), [false, false, true]);
});
