// Real headless-Chromium regression for workspace file-pane width. The page
// mounts the production workspace component (bundled with esbuild) through a
// tiny synchronous hooks/DOM renderer using only the hooks workspace/index
// consumes. It then measures real CSS grid boxes, ARIA, range values, pointer
// drags, keyboard steps and double-click reset at several container widths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const near = (actual, expected, tolerance, message) => {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected} ±${tolerance}, got ${actual}`);
};

const ENTRY = String.raw`
import { createWorkspace } from './src/dshome/workspace/index.mjs';
import { css } from './src/dshome/workspace/styles.mjs';
import * as layout from './src/dshome/workspace/layout.mjs';

const MiniReact = (() => {
  let rootVnode = null, rootNode = null, rootHost = null, rendering = false, pending = false;
  let current = null, effectQueue = [];

  function createElement(type, props, ...kids) {
    const p = props ? { ...props } : {};
    if (kids.length === 1) p.children = kids[0];
    else if (kids.length > 1) p.children = kids;
    return { type, props: p };
  }
  function textVnode(value) { return { type: '#text', props: { nodeValue: String(value) } }; }
  function childList(children) {
    const out = [];
    const visit = value => {
      if (value === null || value === undefined || typeof value === 'boolean') return;
      if (Array.isArray(value)) { for (const item of value) visit(item); return; }
      if (typeof value === 'string' || typeof value === 'number') { out.push(textVnode(value)); return; }
      out.push(value);
    };
    visit(children);
    return out;
  }
  function keyOf(vnode) { return vnode && vnode.props ? vnode.props.key : undefined; }
  function sameVnode(old, v) {
    if (!old || old.key !== keyOf(v)) return false;
    if (v.type === '#text') return old.kind === 'text';
    if (typeof v.type === 'function') return old.kind === 'component' && old.type === v.type;
    return old.kind === 'host' && old.type === v.type;
  }
  function domOf(node) {
    if (!node) return null;
    if (node.kind === 'text') return node.dom;
    if (node.kind === 'host') return node.dom;
    return domOf(node.child);
  }
  function unmount(node) {
    if (!node) return;
    if (node.kind === 'host') {
      const ref = node.props && node.props.ref;
      if (ref && typeof ref === 'object') ref.current = null;
      for (const child of node.children) unmount(child);
    } else if (node.kind === 'component') {
      for (const hook of node.hooks) {
        if (typeof hook.cleanup === 'function') { try { hook.cleanup(); } catch {} hook.cleanup = null; }
        if (typeof hook.unsubscribe === 'function') { try { hook.unsubscribe(); } catch {} hook.unsubscribe = null; }
      }
      unmount(node.child);
      node.child = null;
    }
  }
  function nativeEvent(prop, tag) {
    if (prop === 'onDoubleClick') return 'ondblclick';
    if (prop === 'onChange' && (tag === 'input' || tag === 'textarea')) return 'oninput';
    return 'on' + prop.slice(2).toLowerCase();
  }
  function setRef(ref, value) {
    if (!ref) return;
    if (typeof ref === 'function') ref(value);
    else if (typeof ref === 'object') ref.current = value;
  }
  function patchProps(node, props) {
    const dom = node.dom, prev = node.props;
    if (prev.ref !== props.ref) setRef(prev.ref, null);
    for (const key of Object.keys(prev)) {
      if (key in props || key === 'children' || key === 'key' || key === 'ref' || key === 'style' ||
          key === 'className' || key === 'value' || key === 'checked') continue;
      if (/^on[A-Z]/.test(key)) dom[nativeEvent(key, node.type)] = null;
      else if (/^(aria|data)-/.test(key)) dom.removeAttribute(key);
    }
    for (const [key, value] of Object.entries(props)) {
      if (key === 'children' || key === 'key') continue;
      if (key === 'ref') { setRef(value, dom); continue; }
      if (key === 'className') { dom.className = value == null ? '' : value; continue; }
      if (key === 'style') {
        dom.style.cssText = '';
        for (const [name, item] of Object.entries(value || {})) {
          if (item == null) continue;
          if (name.startsWith('--')) dom.style.setProperty(name, String(item));
          else dom.style[name] = String(item);
        }
        continue;
      }
      if (/^on[A-Z]/.test(key)) { dom[nativeEvent(key, node.type)] = value == null ? null : value; continue; }
      if (/^(aria|data)-/.test(key)) {
        if (value == null) dom.removeAttribute(key); else dom.setAttribute(key, String(value));
        continue;
      }
      if (key === 'checked') { dom.checked = !!value; continue; }
      if (key === 'value') { dom.value = value == null ? '' : String(value); continue; }
      if (key === 'disabled' || key === 'hidden' || key === 'readOnly' || key === 'spellCheck' ||
          key === 'autoComplete' || key === 'tabIndex' || key === 'maxLength' || key === 'rows' ||
          key === 'title' || key === 'type' || key === 'placeholder' || key === 'dir' || key === 'accept' ||
          key === 'min' || key === 'max' || key === 'step') {
        const prop = key === 'maxLength' ? 'maxLength' : key;
        if (value == null || value === false) {
          if (typeof dom[prop] === 'boolean') dom[prop] = false;
          if (value == null) dom.removeAttribute(key.toLowerCase());
        } else if (typeof dom[prop] === 'boolean') dom[prop] = !!value;
        else if (key === 'min' || key === 'max' || key === 'step' || key === 'value') dom.setAttribute(key, String(value));
        else dom[prop] = value;
        continue;
      }
      if (key === 'viewBox' || key === 'fill' || key === 'stroke' || key === 'width' || key === 'height' ||
          key === 'strokeWidth' || key === 'strokeLinecap' || key === 'strokeLinejoin' ||
          key === 'tabIndex' || key === 'focusable' || key === 'dir' || key === 'download' || key === 'href') {
        const attr = key === 'strokeWidth' ? 'stroke-width' : key === 'strokeLinecap' ? 'stroke-linecap' :
          key === 'strokeLinejoin' ? 'stroke-linejoin' : key === 'viewBox' ? 'viewBox' : key;
        if (value != null && value !== false) dom.setAttribute(attr, String(value));
        continue;
      }
      if (value != null && value !== false) {
        try { dom[key] = value; } catch { dom.setAttribute(key, String(value)); }
      }
    }
    node.props = props;
  }
  function patchHost(inst, vnode) {
    patchProps(inst, vnode.props);
    const wanted = childList(vnode.props.children);
    const old = inst.children, used = new Set(), next = [];
    for (const v of wanted) {
      let index = -1;
      for (let i = 0; i < old.length; i++) if (!used.has(i) && sameVnode(old[i], v)) { index = i; break; }
      const previous = index >= 0 ? old[index] : null;
      if (index >= 0) used.add(index);
      next.push(renderNode(v, previous));
    }
    for (let i = 0; i < old.length; i++) if (!used.has(i)) unmount(old[i]);
    inst.children = next;
    const nodes = next.map(domOf).filter(Boolean);
    for (let i = 0; i < nodes.length; i++) {
      if (inst.dom.childNodes[i] !== nodes[i]) inst.dom.insertBefore(nodes[i], inst.dom.childNodes[i] || null);
    }
    while (inst.dom.childNodes.length > nodes.length) inst.dom.removeChild(inst.dom.lastChild);
  }
  function nextHook(create) {
    const inst = current.inst, index = current.index++;
    if (index >= inst.hooks.length) inst.hooks.push(create());
    return inst.hooks[index];
  }
  function depsChanged(hook, deps) {
    if (!hook.mounted || deps === undefined || !hook.deps || hook.deps.length !== deps.length) return true;
    return deps.some((value, index) => !Object.is(value, hook.deps[index]));
  }
  const Hooks = {
    createElement,
    useRef(initial) {
      const hook = nextHook(() => ({ current: initial }));
      return hook;
    },
    useState(initial) {
      const hook = nextHook(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      const set = value => {
        const next = typeof value === 'function' ? value(hook.value) : value;
        if (Object.is(next, hook.value)) return;
        hook.value = next;
        schedule();
      };
      return [hook.value, set];
    },
    useMemo(factory, deps) {
      const hook = nextHook(() => ({ value: undefined, deps: null, mounted: false }));
      if (depsChanged(hook, deps)) {
        hook.value = factory();
        hook.deps = deps;
        hook.mounted = true;
      }
      return hook.value;
    },
    useLayoutEffect(fn, deps) {
      const hook = nextHook(() => ({ cleanup: null, deps: null, mounted: false }));
      if (depsChanged(hook, deps)) {
        if (deps !== undefined) hook.deps = deps;
        hook.mounted = true;
        effectQueue.push({ hook, fn });
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const hook = nextHook(() => ({ subscribe: null, unsubscribe: null }));
      if (hook.subscribe !== subscribe) {
        if (typeof hook.unsubscribe === 'function') hook.unsubscribe();
        hook.subscribe = subscribe;
        const result = subscribe(schedule);
        hook.unsubscribe = typeof result === 'function' ? result : null;
      }
      return getSnapshot();
    },
  };
  function renderComponent(inst) {
    const previous = current;
    current = { inst, index: 0 };
    let out;
    try { out = inst.type(inst.props); } finally { current = previous; }
    if (Array.isArray(out)) throw Error('array component roots are not supported by the test renderer');
    if (out === null || out === undefined || typeof out === 'boolean') {
      unmount(inst.child); inst.child = null;
    } else {
      if (typeof out === 'string' || typeof out === 'number') out = textVnode(out);
      inst.child = renderNode(out, inst.child);
    }
  }
  function renderNode(vnode, old) {
    const key = keyOf(vnode);
    if (vnode.type === '#text') {
      if (old && old.kind === 'text') {
        if (old.value !== vnode.props.nodeValue) { old.dom.nodeValue = vnode.props.nodeValue; old.value = vnode.props.nodeValue; }
        return old;
      }
      if (old) unmount(old);
      return { kind: 'text', dom: document.createTextNode(vnode.props.nodeValue), value: vnode.props.nodeValue, key };
    }
    if (typeof vnode.type === 'function') {
      if (old && sameVnode(old, vnode)) { old.props = vnode.props; renderComponent(old); return old; }
      if (old) unmount(old);
      const inst = { kind: 'component', type: vnode.type, key, props: vnode.props, hooks: [], child: null };
      renderComponent(inst);
      return inst;
    }
    if (old && sameVnode(old, vnode)) { patchHost(old, vnode); return old; }
    if (old) unmount(old);
    const dom = vnode.type === 'svg' || vnode.type === 'path'
      ? document.createElementNS('http://www.w3.org/2000/svg', vnode.type)
      : document.createElement(vnode.type);
    const inst = { kind: 'host', type: vnode.type, key, props: {}, dom, children: [] };
    patchHost(inst, vnode);
    return inst;
  }
  function flush() {
    if (rendering) { pending = true; return; }
    rendering = true;
    let rounds = 0;
    try {
      while (pending) {
        if (++rounds > 60) throw Error('test renderer did not settle');
        pending = false;
        effectQueue = [];
        rootNode = renderNode(rootVnode, rootNode);
        const rootDom = domOf(rootNode);
        if (rootDom && rootDom.parentNode !== rootHost) rootHost.appendChild(rootDom);
        const effects = effectQueue;
        effectQueue = [];
        for (const { hook, fn } of effects) {
          if (typeof hook.cleanup === 'function') { const cleanup = hook.cleanup; hook.cleanup = null; cleanup(); }
          const cleanup = fn();
          hook.cleanup = typeof cleanup === 'function' ? cleanup : null;
        }
      }
    } finally { rendering = false; current = null; }
  }
  function schedule() { pending = true; if (!rendering) flush(); }
  return {
    React: Hooks,
    mount(element, host) {
      rootVnode = element; rootNode = null; rootHost = host; pending = true; flush();
      return () => { unmount(rootNode); rootNode = null; };
    },
  };
})();

let active = null;
function makeWorkspace(seed = {}) {
  const storage = new Map(Object.entries(seed));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
  });
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const host = document.createElement('div');
  host.id = 'harness-host';
  host.style.cssText = 'display:flex;width:680px;height:520px';
  document.body.appendChild(host);
  const workspace = createWorkspace({ React: MiniReact.React, ctx: {}, t: (key, zh) => zh ?? key });
  const unmount = MiniReact.mount(MiniReact.React.createElement(workspace.View, { sessionId: 'A', active: true }), host);
  return { workspace, storage, host, unmount };
}
async function frames(count = 2) {
  for (let i = 0; i < count; i++) await new Promise(resolve => requestAnimationFrame(() => resolve()));
}
function read() {
  const store = active.workspace.workspace.session('A');
  const state = store.snapshot();
  const grid = document.querySelector('.ws-grid');
  const box = node => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const splitter = document.querySelector('.ws-splitter');
  const explorer = document.querySelector('.ws-explorer');
  const editor = document.querySelector('.ws-editor');
  const range = document.querySelector('.ws-layout input[type=range]');
  const label = range ? range.closest('label') : null;
  return {
    viewportWidth: innerWidth,
    rootWidth: active.workspace.host.getBoundingClientRect().width,
    state: { width: state.layout.width, widthFit: state.widthFit, stageWidth: state.stageWidth,
      side: state.layout.side, wrap: state.layout.wrap, tree: state.tree, selected: state.selected },
    grid: box(grid), explorer: box(explorer), splitter: box(splitter), editor: box(editor),
    columns: grid ? getComputedStyle(grid).gridTemplateColumns : null,
    side: grid ? grid.dataset.side : null,
    splitterDisplay: splitter ? getComputedStyle(splitter).display : null,
    aria: splitter ? {
      role: splitter.getAttribute('role'),
      min: splitter.getAttribute('aria-valuemin'),
      max: splitter.getAttribute('aria-valuemax'),
      now: splitter.getAttribute('aria-valuenow'),
      text: splitter.getAttribute('aria-valuetext'),
    } : null,
    range: range ? { value: range.value, min: range.min, max: range.max, step: range.step,
      disabled: range.disabled, label: label ? label.textContent : null } : null,
    presets: Object.fromEntries([...document.querySelectorAll('.ws-drawer > .ws-row:first-child > button')]
      .map(button => [button.textContent.trim(), button.getAttribute('aria-pressed')])),
    storage: Object.fromEntries(active.workspace.storage),
  };
}
window.__dshomeWidth = {
  boot(seed = {}, outerWidth = 680) {
    active = { workspace: makeWorkspace(seed) };
    active.workspace.host.style.width = outerWidth + 'px';
    return true;
  },
  setOuter(width) { active.workspace.host.style.width = width + 'px'; },
  async frames(count) { await frames(count); },
  store() { return active.workspace.workspace.session('A'); },
  async open() {
    const store = active.workspace.workspace.session('A');
    await store.revealFiles();
    store.newNote();
    await frames(3);
    return read();
  },
  setLayout(value) { active.workspace.workspace.session('A').layout('set', value); return read(); },
  layout(action, value) { active.workspace.workspace.session('A').layout(action, value); return read(); },
  resizeWidth(value) { active.workspace.workspace.session('A').resizeWidth(value); return read(); },
  async openDrawer() {
    const toggle = document.querySelector('.ws-layout-tools button[aria-expanded]');
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    await frames(3);
    return read();
  },
  read,
  layoutApi: layout,
  async sweep(outerWidths) {
    const store = active.workspace.workspace.session('A');
    const rows = [];
    for (const outer of outerWidths) {
      active.workspace.host.style.width = outer + 'px';
      await frames(3);
      for (const side of ['left', 'right']) {
        for (let p = 22; p <= 45; p++) {
          store.layout('set', { side, width: p });
          const r = read();
          rows.push({ outer, p, side, ...r });
        }
      }
    }
    return rows;
  },
};
`;

let browser;
const evidence = { browser: null, sweep: null, drag: {} };
const dragSnap = r => ({ file: r.explorer.width, splitterLeft: r.splitter.left, ariaNow: r.aria.now,
  config: r.state.width, fitted: r.state.widthFit });
// Preset button labels in the harness dictionary (t(key, zh) => zh).
const PRESET_LABELS = { split: '开发', review: '审阅', focus: '专注' };
const pressedState = reading => Object.fromEntries(Object.entries(PRESET_LABELS)
  .map(([name, label]) => [name, reading.presets?.[label]]));
const expectOnlyPressed = (reading, expected, where) => {
  const actual = pressedState(reading);
  for (const name of Object.keys(PRESET_LABELS)) {
    assert.equal(actual[name], name === expected ? 'true' : 'false', `${where}: ${name} aria-pressed`);
  }
};
// A fractional fit whose rounded config equals the preset integer must never
// light that preset (nor any other). The mutant control below fails here too.
const assertFractionalFitNotPreset = (reading, presetWidth, where) => {
  assert.equal(reading.state.width, presetWidth, `${where}: rounded config equals the preset integer`);
  assert.equal(Number.isInteger(reading.state.width), true);
  assert.equal(typeof reading.state.widthFit, 'number', `${where}: fractional fit is active`);
  assert.ok(Math.abs(reading.state.widthFit - presetWidth) < 0.5 && reading.state.widthFit !== presetWidth,
    `${where}: fit ${reading.state.widthFit} is fractional and rounds to ${presetWidth}`);
  near(Number(reading.aria.now), reading.state.widthFit, 0.001, `${where}: ARIA reports the effective fitted width`);
  expectOnlyPressed(reading, null, where);
};
test('real headless Chromium: workspace width, ARIA, slider, drag, keyboard and reset agree', { timeout: 90000 }, async t => {
  const candidates = [
    process.env.DSHOME_WIDTH_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  const executablePath = candidates.find(path => path && existsSync(path));
  const built = await build({
    stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'js' }, bundle: true, write: false,
    format: 'iife', platform: 'browser', target: ['chrome120'], logLevel: 'silent',
  });
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  evidence.browser = `${browser.version()} (${executablePath || 'channel: chrome'})`;
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  try {
    await page.route('http://dshome-width.test/', route => route.fulfill({
      status: 200, contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><style>:root{--dh-ink:#1a2233;--dh-muted:#4a5a78;--dh-accent:#4d6bfe;--dh-hover:#eef;--dh-base:#fff;--dh-surface:#fff;--dh-line:#e3e9f3;--dh-edge:#d3dcea;--dh-strong:#3649a1;--dh-keyline:#9aa;--dh-wash:#eef;--dh-canvas:#fbfcff;--dh-radius:12px;--dh-shadow:none}html,body{margin:0;padding:0}#harness-host{margin:0}</style><body></body>',
    }));
    await page.goto('http://dshome-width.test/');
    await page.addScriptTag({ content: built.outputFiles[0].text });
    await page.evaluate(() => window.__dshomeWidth.boot({}, 680));
    let reading = await page.evaluate(() => window.__dshomeWidth.open());
    assert.equal(reading.side, 'left');
    assert.equal(reading.splitterDisplay, 'grid');
    near(reading.grid.width, 660, 0.01, 'outer 680px leaves a 660px grid content box');
    near(reading.aria.now, 30.91, 0.001, 'default 29% clamps to the effective minimum at 660px');
    near(reading.explorer.width, 204.006, 0.02, 'file pane starts at the 204px floor');
    near(reading.explorer.width, reading.grid.width * Number(reading.aria.now) / 100, 0.05, 'ARIA percent matches rendered pixels');

    await t.test('every visible tier and side agrees with ARIA and the real range input', async () => {
      if (!(await page.locator('.ws-layout input[type=range]').count())) {
        await page.locator('.ws-layout-tools button[aria-expanded]').click();
      }
      const rows = await page.evaluate(() => window.__dshomeWidth.sweep([640, 641, 660, 680, 700, 720, 800, 880, 900, 1000]))
      evidence.sweep = rows.filter(r => [641, 660, 680, 700, 800, 900].includes(r.outer)).map(r => ({
        outer: r.outer, side: r.side, p: r.p, grid: r.grid.width, file: r.explorer.width,
        editor: r.editor.width, splitterLeft: r.splitter.left, ariaMin: r.aria.min, ariaNow: r.aria.now,
        ariaText: r.aria.text, range: r.range?.value, rangeStep: r.range?.step,
        splitterDisplay: r.splitterDisplay, config: r.state.width,
      }));
      const visible = rows.filter(r => r.grid.width > 620);
      const hidden = rows.filter(r => r.grid.width <= 620);
      assert.equal(hidden.length, 48, 'outer 640 -> grid 620 stays single-pane for both sides and all tiers');
      for (const r of hidden) {
        assert.equal(r.splitterDisplay, 'none', `${r.outer}/${r.side}/${r.p} hides splitter`);
        assert.equal(r.aria.now, String(r.p), 'hidden splitter keeps its configured ARIA value');
        assert.equal(r.aria.min, '22');
        assert.equal(r.aria.max, '45');
        assert.equal(r.aria.text, r.p + '%');
        assert.equal(r.state.width, r.p, 'configured tiers stay untouched in single-pane mode');
        assert.equal(r.range.value, String(r.p), 'range keeps integer config in single-pane mode');
        assert.equal(r.range.step, '1');
        assert.equal(r.range.min, '22');
        assert.equal(r.range.max, '45');
      }
      assert.ok(visible.length >= 400, 'visible sweep covers all tiers, both sides and many widths');
      for (const r of visible) {
        const where = `outer=${r.outer} grid=${r.grid.width} ${r.side} p=${r.p}`;
        assert.ok(r.aria && r.aria.role === 'separator', where + ' separator present');
        const now = Number(r.aria.now), min = Number(r.aria.min);
        assert.ok(Number.isFinite(now) && Number.isFinite(min), where + ' numeric ARIA');
        assert.ok(now >= min && now <= 45, where + ' effective value within range');
        assert.equal(r.aria.max, '45');
        assert.equal(r.aria.text, r.aria.now + '%', where + ' aria-valuetext mirrors aria-valuenow');
        assert.equal(r.range.value, r.aria.now, where + ' range value equals ARIA');
        assert.equal(Number(r.range.min), min, where + ' range min equals ARIA');
        assert.equal(r.range.max, '45', where + ' range max equals ARIA');
        assert.equal(r.range.step, '0.01', where + ' range uses fine effective steps');
        assert.ok(r.range.label.includes(r.aria.now + '%'), where + ' visible percent label equals ARIA');
        const file = r.explorer.width;
        const expected = r.grid.width * now / 100;
        near(file, expected, 0.12, where + ' file width in px matches ARIA percent');
        assert.ok(file >= 204 - 0.02, where + ' file width keeps 204px floor');
        if (r.side === 'left') {
          near(r.explorer.left, r.grid.left, 0.02, where + ' explorer starts at grid left');
          near(r.splitter.left, r.explorer.right, 0.02, where + ' splitter touches explorer');
        } else {
          near(r.explorer.right, r.grid.right, 0.02, where + ' explorer ends at grid right');
          near(r.splitter.left + r.splitter.width, r.explorer.left, 0.02, where + ' splitter sits before right explorer');
          near(r.splitter.left, r.editor.right, 0.02, where + ' editor touches splitter on its right');
        }
        near(r.editor.width, r.grid.width - 10 - file, 0.12, where + ' editor gets the remaining width');
        if (r.state.width === r.p) {
          near(file, Math.max(204, r.grid.width * r.p / 100), 0.13,
            where + ' raw max(204px, width%) remains the model');
        }
      }
      // The formerly broken 22..30 plateau now reports one effective minimum and
      // every step that changes pixels also changes the reported effective value.
      for (const side of ['left', 'right']) {
        for (const outer of [641, 660, 680, 700, 720, 800, 880, 900, 1000]) {
          const group = visible.filter(r => r.outer === outer && r.side === side);
          if (!group.length) continue;
          for (let i = 1; i < group.length; i++) {
            const a = group[i - 1], b = group[i];
            const moved = Math.abs(b.explorer.width - a.explorer.width) > 0.02;
            const reported = Math.abs(Number(b.aria.now) - Number(a.aria.now)) > 0.0001;
            assert.equal(moved, reported, `${outer}/${side}: ${a.p}->${b.p} pixel and ARIA changes agree`);
          }
          const plateau = group.filter(r => r.p <= Math.floor(20400 / r.grid.width));
          for (const r of plateau) {
            assert.equal(Number(r.aria.now), Number(plateau.at(-1).aria.now), `${outer}/${side}: floor plateau identical`);
          }
        }
      }
    });

    await t.test('real pointer drags follow 40px, clamp at both limits and reverse without dead travel', async () => {
      await page.evaluate(async () => {
        window.__dshomeWidth.setOuter(680);
        await window.__dshomeWidth.frames(3);
        window.__dshomeWidth.setLayout({ side: 'left', width: 29 });
      });
      let before = await page.evaluate(() => window.__dshomeWidth.read());
      let target = await page.locator('.ws-splitter').boundingBox();
      const y = target.y + target.height / 2;
      let x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y);
      await page.mouse.up();
      let after = await page.evaluate(() => window.__dshomeWidth.read());
      const leftDrag = after.splitter.left - before.splitter.left;
      evidence.drag.left40 = { start: dragSnap(before), end: dragSnap(after), edgeDelta: leftDrag };
      near(leftDrag, 40, 0.25, 'left-side +40px pointer drag moves the splitter edge 40px');
      near(after.explorer.width - before.explorer.width, 40, 0.25, 'left-side file pane grows by 40px');
      assert.equal(after.state.width, 37, 'nearest persisted integer config after drag');
      near(Number(after.aria.now), 36.97, 0.001, 'ARIA reports effective 36.97% after drag');
      near(after.explorer.width, after.grid.width * Number(after.aria.now) / 100, 0.05, 'post-drag px and ARIA agree');

      // A small drag starting exactly on the clamped floor must move immediately.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 29 }));
      before = await page.evaluate(() => window.__dshomeWidth.read());
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 2, y);
      await page.mouse.up();
      after = await page.evaluate(() => window.__dshomeWidth.read());
      evidence.drag.leftFloor2 = { start: dragSnap(before), end: dragSnap(after),
        edgeDelta: after.splitter.left - before.splitter.left };
      near(after.splitter.left - before.splitter.left, 2, 0.2, 'floor: a +2px drag is not swallowed');
      near(Number(after.aria.now), 31.21, 0.001, 'floor: tiny drag reports new effective percentage');
      near(after.explorer.width, after.grid.width * Number(after.aria.now) / 100, 0.05, 'floor: geometry matches new ARIA');
      assert.equal(after.state.width, 31);

      // Hit the maximum, hold the pointer beyond it, then reverse by 20px.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 29 }));
      before = await page.evaluate(() => window.__dshomeWidth.read());
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 300, y);
      const atMax = await page.evaluate(() => window.__dshomeWidth.read());
      near(atMax.explorer.width, 660 * 0.45, 0.08, 'left-side drag clamps to 45% / 297px');
      near(Number(atMax.aria.now), 45, 0.001, 'left-side maximum ARIA is 45');
      await page.mouse.move(x + 280, y);
      const reversed = await page.evaluate(() => window.__dshomeWidth.read());
      evidence.drag.leftMaxReverse = { atMax: dragSnap(atMax), reversed: dragSnap(reversed),
        edgeDelta: reversed.splitter.left - atMax.splitter.left };
      near(atMax.splitter.left - reversed.splitter.left, 20, 0.25, 'after overshoot at max, reversing 20px moves immediately');
      near(reversed.explorer.width, atMax.explorer.width - 20, 0.25, 'max reversal shrinks pane 20px');
      near(Number(reversed.aria.now), 41.97, 0.001, 'max reversal reports 41.97%');
      await page.mouse.up();
      // Hold past the minimum instead: never below 204px, then reverse immediately.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 41 }));
      before = await page.evaluate(() => window.__dshomeWidth.read());
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 300, y);
      const atMin = await page.evaluate(() => window.__dshomeWidth.read());
      near(atMin.explorer.width, 204.006, 0.08, 'left-side drag clamps at effective min / 204px floor');
      near(Number(atMin.aria.now), 30.91, 0.001, 'left-side minimum ARIA is effective 30.91, not 22 or 41');
      await page.mouse.move(x - 280, y);
      const minReversed = await page.evaluate(() => window.__dshomeWidth.read());
      evidence.drag.leftMinReverse = { atMin: dragSnap(atMin), reversed: dragSnap(minReversed),
        edgeDelta: minReversed.splitter.left - atMin.splitter.left };
      near(minReversed.splitter.left - atMin.splitter.left, 20, 0.25, 'after overshoot at min, reversing 20px moves immediately');
      near(minReversed.explorer.width - atMin.explorer.width, 20, 0.25, 'min reversal grows pane 20px');
      await page.mouse.up();

      // Right side: direction is mirrored; expanding drags left.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'right', width: 29 }));
      before = await page.evaluate(() => window.__dshomeWidth.read());
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 40, y);
      await page.mouse.up();
      after = await page.evaluate(() => window.__dshomeWidth.read());
      near(after.splitter.left - before.splitter.left, -40, 0.25, 'right-side -40px pointer drag moves edge left 40px');
      near(after.explorer.width - before.explorer.width, 40, 0.25, 'right-side file pane grows 40px');
      near(Number(after.aria.now), 36.97, 0.001, 'right-side drag reports effective 36.97%');
      near(after.explorer.width, after.grid.width * Number(after.aria.now) / 100, 0.05, 'right-side px matches ARIA');
      assert.equal(after.state.width, 37);
      evidence.drag.right40 = { start: dragSnap(before), end: dragSnap(after),
        edgeDelta: after.splitter.left - before.splitter.left };

      await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'right', width: 29 }));
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 2, y);
      await page.mouse.up();
      after = await page.evaluate(() => window.__dshomeWidth.read());
      near(after.splitter.left - target.x, -2, 0.2, 'right-side floor drag of -2px moves immediately');
      near(after.explorer.width, 204.006 + 1.98, 0.08, 'right-side floor tiny drag grows pane ~2px');

      await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'right', width: 29 }));
      target = await page.locator('.ws-splitter').boundingBox();
      x = target.x + target.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 300, y);
      const rightMax = await page.evaluate(() => window.__dshomeWidth.read());
      near(rightMax.explorer.width, 297, 0.08, 'right-side max drag clamps at 297px');
      await page.mouse.move(x - 280, y);
      const rightReversed = await page.evaluate(() => window.__dshomeWidth.read());
      near(rightReversed.splitter.left - rightMax.splitter.left, 20, 0.25, 'right-side max overshoot reversal moves 20px immediately');
      await page.mouse.up();
    });

    await t.test('range input, separator keyboard, Home/End, double-click and persistence', async () => {
      await page.evaluate(async () => {
        window.__dshomeWidth.setOuter(680);
        await window.__dshomeWidth.frames(3);
        window.__dshomeWidth.setLayout({ side: 'left', width: 29, wrap: false });
      });
      // Open the real layout drawer and operate its range like React onChange (input event).
      if (!(await page.locator('.ws-layout input[type=range]').count())) {
        await page.locator('.ws-layout-tools button[aria-expanded]').click();
      }
      await page.locator('.ws-layout input[type=range]').evaluate(input => {
        input.value = '35.5';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      let r = await page.evaluate(() => window.__dshomeWidth.read());
      near(Number(r.aria.now), 35.5, 0.001, 'range input drives ARIA');
      near(r.explorer.width, 234.3, 0.08, 'range input drives rendered width');
      assert.equal(r.state.width, 36, 'range change persists nearest integer');
      assert.equal(r.range.value, '35.5');

      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 29 }));
      const splitter = page.locator('.ws-splitter');
      await splitter.focus();
      assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.ws-splitter')), true);
      const press = async key => { await page.keyboard.press(key); return page.evaluate(() => window.__dshomeWidth.read()); };

      let before = await page.evaluate(() => window.__dshomeWidth.read());
      let after = await press('ArrowRight');
      near(Number(after.aria.now), 31.91, 0.001, 'left ArrowRight expands by 1% effective');
      near(after.explorer.width - before.explorer.width, 6.6, 0.08, 'left ArrowRight expands file pane 1% (6.6px)');
      near(after.explorer.width, after.grid.width * Number(after.aria.now) / 100, 0.05, 'keyboard px matches ARIA');
      after = await press('ArrowLeft');
      near(Number(after.aria.now), 30.91, 0.001, 'left ArrowLeft returns to effective minimum');
      near(after.explorer.width, 204.006, 0.08, 'left ArrowLeft px matches ARIA');
      after = await press('End');
      near(Number(after.aria.now), 45, 0.001, 'End expands to 45%');
      near(after.explorer.width, 297, 0.08, 'End moves real pane to 297px');
      after = await press('Home');
      near(Number(after.aria.now), 30.91, 0.001, 'Home returns to effective min');
      near(after.explorer.width, 204.006, 0.08, 'Home px matches effective min');
      after = await press('ArrowLeft');
      near(Number(after.aria.now), 30.91, 0.001, 'ArrowLeft at min clamps without changing ARIA');
      near(after.explorer.width, 204.006, 0.08, 'ArrowLeft at min does not shrink below floor');

      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 38 }));
      before = await page.evaluate(() => window.__dshomeWidth.read());
      await splitter.dblclick();
      after = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(after.state.width, 29, 'double-click restores persisted default presets.split.width=29');
      near(Number(after.aria.now), 30.91, 0.001, 'at 660px the restored 29% default renders/announces effective 30.91%');
      near(after.explorer.width, 204.006, 0.08, 'double-click reset rendered px matches its effective ARIA');
      assert.ok(after.explorer.width < before.explorer.width);

      // Right side mirrors arrow direction; Home/End and reset stay side-independent.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'right', width: 29 }));
      await splitter.focus();
      before = await page.evaluate(() => window.__dshomeWidth.read());
      after = await press('ArrowLeft');
      near(Number(after.aria.now), 31.91, 0.001, 'right ArrowLeft expands file pane');
      near(after.splitter.left - before.splitter.left, -6.6, 0.08, 'right ArrowLeft moves splitter left 6.6px');
      after = await press('ArrowRight');
      near(Number(after.aria.now), 30.91, 0.001, 'right ArrowRight shrinks to effective min');
      near(after.splitter.left - before.splitter.left, 0, 0.08, 'right side returns to same edge');
      after = await press('End');
      near(Number(after.aria.now), 45, 0.001, 'right End is max');
      near(after.explorer.width, 297, 0.08, 'right End px');
      after = await press('Home');
      near(Number(after.aria.now), 30.91, 0.001, 'right Home is effective min');
      near(after.explorer.width, 204.006, 0.08, 'right Home px');
      await splitter.dblclick();
      after = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(after.state.width, 29);
      assert.equal(after.state.side, 'right');
      near(after.explorer.width, 204.006, 0.08, 'right double-click reset renders effective default');
      near(after.explorer.right, after.grid.right, 0.02, 'right reset stays docked right');

      // Saved JSON stays version 1 with an integer 22..45, while the live fit may
      // be fractional. Restore drops the fractional fit and recomputes from config.
      await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'left', width: 29 }));
      const target = await page.locator('.ws-splitter').boundingBox();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2 + 40, target.y + target.height / 2);
      await page.mouse.up();
      r = await page.evaluate(() => window.__dshomeWidth.layout('save'));
      const key = 'dshome-plugin.workspace.layout.v1:A';
      const saved = JSON.parse(r.storage[key]);
      assert.deepEqual(Object.keys(saved).sort(), ['side', 'version', 'width', 'wrap']);
      assert.equal(saved.version, 1);
      assert.ok(Number.isInteger(saved.width) && saved.width >= 22 && saved.width <= 45);
      assert.equal(saved.width, 37);
      assert.equal(r.state.widthFit, 36.97, 'live effective percentage remains exact after save');
      await page.evaluate(() => window.__dshomeWidth.setLayout({ width: 40 }));
      const restored = await page.evaluate(() => window.__dshomeWidth.layout('restore'));
      assert.equal(restored.state.width, 37);
      assert.equal(restored.state.widthFit, null, 'restore uses the persisted integer config');
      near(Number(restored.aria.now), 37, 0.001, 'restored effective percent is the saved integer');
      near(restored.explorer.width, 244.2, 0.12, 'restored pane matches 37%');
      const reset = await page.evaluate(() => window.__dshomeWidth.layout('reset'));
      assert.equal(reset.state.width, 29);
      assert.equal(reset.state.widthFit, null);
      near(Number(reset.aria.now), 30.91, 0.001, 'reset recomputes effective min from default 29');
      near(reset.explorer.width, 204.006, 0.08, 'reset px matches effective default');
    });

    await t.test('narrow single-pane and hidden modes keep their original behavior', async () => {
      await page.evaluate(async () => {
        window.__dshomeWidth.setOuter(640);
        await window.__dshomeWidth.frames(3);
      });
      let r = await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'left', width: 29, wrap: false }));
      near(r.grid.width, 620, 0.01, 'outer 640 gives 620px content');
      assert.equal(r.splitterDisplay, 'none', '620px container hides splitter');
      assert.equal(r.aria.now, '29', 'hidden splitter keeps the configured ARIA value');
      assert.equal(r.aria.min, '22');
      assert.equal(r.aria.max, '45');
      assert.equal(r.state.width, 29);
      assert.equal(r.range.value, '29');
      assert.equal(r.range.step, '1');
      // Drag/read APIs are no-op or discrete in single-pane mode; config can still be changed.
      r = await page.evaluate(() => window.__dshomeWidth.resizeWidth(31.5));
      assert.equal(r.state.width, 32);
      assert.equal(r.state.widthFit, null, 'single-pane slider stays integer');
      await page.evaluate(async () => { window.__dshomeWidth.setOuter(680); await window.__dshomeWidth.frames(3); });
      r = await page.evaluate(() => window.__dshomeWidth.read());
      near(Number(r.aria.now), 32, 0.001, 'widening back applies the saved integer preference');
      near(r.explorer.width, 211.2, 0.08, 'widened pane matches 32%');

      // Hidden side retires the tree and keeps the layout preference readable.
      r = await page.evaluate(() => window.__dshomeWidth.setLayout({ side: 'hidden', width: 29 }));
      assert.equal(r.state.side, 'hidden');
      assert.equal(r.state.tree, false);
      assert.equal(r.splitterDisplay, null, 'no splitter when files are hidden');
      assert.equal(r.range.disabled, true, 'range disabled for hidden side');
      assert.equal(r.range.value, '29', 'hidden mode shows integer config, not a floor-clamped value');
      assert.equal(r.state.width, 29);
    });

    await t.test('preset aria-pressed follows the effective state: fractional fits never highlight, clicking resets and clears fit', async () => {
      const drawerPreset = label => page.locator(`.ws-drawer > .ws-row:first-child > button[aria-label="${label}"]`);
      const range = page.locator('.ws-layout input[type=range]');
      const slideTo = async value => {
        await range.evaluate((input, next) => {
          input.value = String(next);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
        return page.evaluate(() => window.__dshomeWidth.read());
      };
      const dragBy = async dx => {
        const target = await page.locator('.ws-splitter').boundingBox();
        const x = target.x + target.width / 2, y = target.y + target.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y);
        await page.mouse.up();
        return page.evaluate(() => window.__dshomeWidth.read());
      };
      evidence.presets = {};
      await page.evaluate(async () => {
        window.__dshomeWidth.setOuter(900);
        await window.__dshomeWidth.frames(3);
        const store = window.__dshomeWidth.store();
        store.layout('set', { side: 'left', width: 29, wrap: false });
        store.revealFiles();
        await window.__dshomeWidth.frames(3);
        await window.__dshomeWidth.openDrawer();
      });
      let r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.grid.width, 880, 'outer 900px gives an 880px grid / stage');
      assert.equal(r.state.tree, true);
      assert.equal(r.state.side, 'left');
      assert.equal(r.state.wrap, false);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.widthFit, null);
      near(Number(r.aria.now), 29, 0.001, 'W900: exact split config renders 29%');
      assert.equal(r.range.value, '29');
      assert.deepEqual(Object.keys(r.presets).sort(), ['审阅', '专注', '开发'].sort(), 'three preset buttons are measured');
      expectOnlyPressed(r, 'split', 'exact split config');
      evidence.presets.baseline = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };

      // Slider: 28.6% rounds to stored width 29, but the live state is 28.6%.
      r = await slideTo(28.6);
      assert.equal(r.state.side, 'left');
      assert.equal(r.state.wrap, false);
      assert.equal(r.range.value, '28.6');
      assertFractionalFitNotPreset(r, 29, 'slider fit 28.6% at W900');
      evidence.presets.slider286 = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };

      // Clicking the split preset restores the exact integer and clears fit.
      await drawerPreset(PRESET_LABELS.split).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.widthFit, null);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.side, 'left');
      assert.equal(r.state.wrap, false);
      assert.equal(r.aria.now, '29');
      assert.equal(r.range.value, '29');
      expectOnlyPressed(r, 'split', 'after clicking split preset');
      evidence.presets.splitReset = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };

      // Real pointer drag: +3px on an 880px stage adds 0.34% -> fit 29.34, stored 29.
      r = await dragBy(3);
      assert.ok(Math.abs(r.state.widthFit - 29.34) <= 0.03, `left drag +3px fit is 29.34, got ${r.state.widthFit}`);
      assertFractionalFitNotPreset(r, 29, 'pointer drag fit 29.34% at W900');
      evidence.presets.drag2934 = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };
      await drawerPreset(PRESET_LABELS.split).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.widthFit, null);
      assert.equal(r.state.width, 29);
      assert.equal(r.aria.now, '29');
      expectOnlyPressed(r, 'split', 'after clicking split preset following drag');

      // review preset (right / wrap / 34) follows the same rule.
      await drawerPreset(PRESET_LABELS.review).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.side, 'right');
      assert.equal(r.state.wrap, true);
      assert.equal(r.state.width, 34);
      assert.equal(r.state.widthFit, null);
      near(Number(r.aria.now), 34, 0.001, 'exact review config renders 34%');
      assert.equal(r.range.value, '34');
      expectOnlyPressed(r, 'review', 'exact review config');

      r = await slideTo(33.6);
      assert.equal(r.state.side, 'right');
      assert.equal(r.state.wrap, true);
      assert.equal(r.range.value, '33.6');
      assertFractionalFitNotPreset(r, 34, 'slider fit 33.6% on review');
      evidence.presets.reviewSlider336 = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };
      await drawerPreset(PRESET_LABELS.review).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.widthFit, null);
      assert.equal(r.state.width, 34);
      assert.equal(r.aria.now, '34');
      assert.equal(r.range.value, '34');
      expectOnlyPressed(r, 'review', 'after clicking review preset');

      // Right-side drag expands leftwards: -3px -> fit 34.34, stored 34.
      r = await dragBy(-3);
      assert.ok(Math.abs(r.state.widthFit - 34.34) <= 0.03, `right drag -3px fit is 34.34, got ${r.state.widthFit}`);
      assert.equal(r.state.side, 'right');
      assert.equal(r.state.wrap, true);
      assertFractionalFitNotPreset(r, 34, 'pointer drag fit 34.34% on review');
      evidence.presets.reviewDrag3434 = { state: r.state, pressed: pressedState(r), ariaNow: r.aria.now };
      await drawerPreset(PRESET_LABELS.review).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.widthFit, null);
      assert.equal(r.state.width, 34);
      assert.equal(r.aria.now, '34');
      expectOnlyPressed(r, 'review', 'after clicking review preset following drag');

      // focus preset: click resets to exact integers and clears fit.
      await drawerPreset(PRESET_LABELS.focus).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.side, 'hidden');
      assert.equal(r.state.wrap, true);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.widthFit, null);
      expectOnlyPressed(r, 'focus', 'exact focus config');

      // Strict rule: a latent fractional fit left behind while hidden keeps
      // focus unlit; clicking focus is what clears it.
      await page.evaluate(async () => {
        const store = window.__dshomeWidth.store();
        store.layout('set', { side: 'left', width: 29, wrap: false });
        store.revealFiles();
        await window.__dshomeWidth.frames(3);
        await window.__dshomeWidth.openDrawer();
      });
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.tree, true);
      r = await slideTo(28.6);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.widthFit, 28.6);
      assert.equal(pressedState(r).split, 'false');
      await page.evaluate(() => {
        const store = window.__dshomeWidth.store();
        store.layout('set', { wrap: true });
        store.layout('set', { side: 'hidden' });
      });
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.side, 'hidden');
      assert.equal(r.state.wrap, true);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.widthFit, 28.6, 'side/wrap edits keep the latent fractional fit');
      expectOnlyPressed(r, null, 'focus-shaped config with latent fractional fit 28.6%');
      evidence.presets.latentFit = { state: r.state, pressed: pressedState(r) };
      await drawerPreset(PRESET_LABELS.focus).click();
      r = await page.evaluate(() => window.__dshomeWidth.read());
      assert.equal(r.state.widthFit, null);
      assert.equal(r.state.width, 29);
      assert.equal(r.state.side, 'hidden');
      assert.equal(r.state.wrap, true);
      expectOnlyPressed(r, 'focus', 'after clicking focus preset');
      evidence.presets.focusReset = { state: r.state, pressed: pressedState(r) };

      // Leave the shared workspace in its exact split default at the original width.
      await page.evaluate(async () => {
        const store = window.__dshomeWidth.store();
        store.layout('set', { side: 'left', width: 29, wrap: false });
        store.revealFiles();
        window.__dshomeWidth.setOuter(680);
        await window.__dshomeWidth.frames(3);
      });
    });

    await t.test('mutation negative control: the old aria-pressed predicate lights split during a fractional fit', async () => {
      const source = readFileSync(new URL('../../../src/dshome/workspace/index.mjs', import.meta.url), 'utf8');
      const needle = 'presetPressed(preset, value, fitted)';
      assert.ok(source.includes(needle), 'mutation targets the production preset predicate call');
      const mutated = source.replace(needle, 'Object.keys(preset).every(k => preset[k] === value[k])');
      assert.notEqual(mutated, source);
      const builtMutant = await build({
        stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'js' }, bundle: true, write: false,
        format: 'iife', platform: 'browser', target: ['chrome120'], logLevel: 'silent',
        plugins: [{
          name: 'old-preset-predicate',
          setup(buildApi) {
            buildApi.onLoad({ filter: /dshome[\\/]workspace[\\/]index\.mjs$/ }, () => ({ contents: mutated, loader: 'js' }));
          },
        }],
      });
      const mutant = await browser.newPage({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 1 });
      try {
        await mutant.route('http://dshome-width.test/', route => route.fulfill({
          status: 200, contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><style>:root{--dh-ink:#1a2233;--dh-muted:#4a5a78;--dh-accent:#4d6bfe;--dh-hover:#eef;--dh-base:#fff;--dh-surface:#fff;--dh-line:#e3e9f3;--dh-edge:#d3dcea;--dh-strong:#3649a1;--dh-keyline:#9aa;--dh-wash:#eef;--dh-canvas:#fbfcff;--dh-radius:12px;--dh-shadow:none}html,body{margin:0;padding:0}#harness-host{margin:0}</style><body></body>',
        }));
        await mutant.goto('http://dshome-width.test/');
        await mutant.addScriptTag({ content: builtMutant.outputFiles[0].text });
        await mutant.evaluate(async () => {
          window.__dshomeWidth.boot({}, 900);
          await window.__dshomeWidth.open();
          const store = window.__dshomeWidth.store();
          store.layout('set', { side: 'left', width: 29, wrap: false });
          store.revealFiles();
          await window.__dshomeWidth.frames(3);
          await window.__dshomeWidth.openDrawer();
        });
        const mutantReading = await mutant.evaluate(() => window.__dshomeWidth.resizeWidth(28.6));
        assert.equal(mutantReading.state.width, 29);
        assert.equal(mutantReading.state.widthFit, 28.6);
        assert.equal(pressedState(mutantReading).split, 'true', 'the old predicate lights split although fit is 28.6%');
        let caught;
        try { assertFractionalFitNotPreset(mutantReading, 29, 'old predicate mutant'); } catch (error) { caught = error; }
        assert.ok(caught, 'the same fractional-fit assertion must fail on the old aria-pressed predicate');
        evidence.presetNegativeControl = {
          mutation: 'aria-pressed: presetPressed(preset, value, fitted) -> Object.keys(preset).every(k => preset[k] === value[k])',
          mutantState: mutantReading.state, mutantPressed: pressedState(mutantReading), mutantAriaNow: mutantReading.aria.now,
          caught: String(caught.message).slice(0, 240),
        };
      } finally {
        await mutant.close();
      }
    });
    assert.deepEqual(pageErrors, [], 'no page errors');
  } finally {
    if (process.env.DSHOME_WIDTH_EVIDENCE) {
      try { writeFileSync(process.env.DSHOME_WIDTH_EVIDENCE, JSON.stringify(evidence, null, 2)); } catch {}
    }
    await browser?.close().catch(() => {});
    browser = undefined;
  }
});
