import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isDarkSurface, playModeTransition, mountStartupSplash, createModeTransitionWatcher,
} from '../../src/dshome/platform/motion/effects.mjs';

class FakeEl {
  constructor(tag, doc) {
    this.tagName = tag; this.ownerDocument = doc;
    this.children = []; this.parent = null; this.style = {}; this.attrs = {};
    this.listeners = {}; this._classes = new Set(); this._html = ''; this._text = '';
    this.className = '';
    this.classList = {
      add: (...cs) => { cs.forEach(c => this._classes.add(c)); this.className = [...this._classes].join(' '); },
      remove: (...cs) => { cs.forEach(c => this._classes.delete(c)); this.className = [...this._classes].join(' '); },
      contains: c => this._classes.has(c),
    };
  }
  set innerHTML(v) {
    this._html = String(v || '');
    this.children = this._html ? [new FakeEl('div', this.ownerDocument)] : [];
    if (this.children[0]) this.children[0].parent = this;
    this._text = this._html.replace(/<[^>]+>/g, ' ');
  }
  get innerHTML() { return this._html; }
  get textContent() { return (this._text || '') + ' ' + this.children.map(c => c.textContent).join(' '); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get firstChild() { return this.children[0] || null; }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) return true;
      cur = cur.parent;
    }
    return false;
  }
  append(child) {
    if (child.parent) child.parent.children = child.parent.children.filter(c => c !== child);
    child.parent = this;
    this.children.push(child);
  }
  appendChild(child) { this.append(child); return child; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 800 }; }
  closest() { return null; }
}

function fakeDoc({ bgToken = '#f5f8fd', bgColor = 'rgb(245, 248, 253)', darkMedia = false, lang = 'zh-CN' } = {}) {
  const doc = { vars: { '--dsw-alias-bg-base': bgToken } };
  const root = new FakeEl('html', doc);
  root.attrs['data-theme'] = darkMedia ? 'dark' : 'light';
  root.lang = lang;
  const body = new FakeEl('body', doc);
  doc.documentElement = root;
  doc.body = body;
  const win = {
    innerWidth: 1280, innerHeight: 800,
    navigator: { language: lang },
    getComputedStyle: el => ({
      getPropertyValue: k => doc.vars[k] || '',
      backgroundColor: el === body ? bgColor : bgToken,
    }),
    matchMedia: q => ({ matches: /prefers-color-scheme:\s*dark/.test(q) ? darkMedia : false }),
    addEventListener() {}, removeEventListener() {},
  };
  doc.defaultView = win;
  doc.createElement = tag => new FakeEl(tag, doc);
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];
  return doc;
}

test('brand motion theme detection follows host surface luminance, not guesswork', () => {
  assert.equal(isDarkSurface(fakeDoc({ bgToken: '#f5f8fd' })), false);
  assert.equal(isDarkSurface(fakeDoc({ bgToken: '#0e1628' })), true);
  assert.equal(isDarkSurface(fakeDoc({ bgToken: '', bgColor: 'rgba(0,0,0,0)', darkMedia: true })), true);
  assert.equal(isDarkSurface(fakeDoc({ bgToken: '', bgColor: 'rgb(255,255,255)', darkMedia: true })), false);
});

test('mode transition layer is non-interactive, theme aware, and dismisses idempotently', () => {
  const doc = fakeDoc({ bgToken: '#f5f8fd' });
  const h = playModeTransition({ direction: 'toDesk', doc });
  assert.equal(h.el.parent, doc.body);
  assert.equal(h.el.getAttribute('data-dhm-motion'), 'toDesk');
  assert.equal(h.el.getAttribute('data-mtheme'), 'light');
  assert.equal(h.el.getAttribute('aria-hidden'), 'true');
  assert.match(h.el.style.zIndex, /^\d+$/);
  assert.equal(h.el.children.some(c => c.tagName === 'style'), true);

  const dark = playModeTransition({ direction: 'toChat', doc: fakeDoc({ bgToken: '#101b30' }) });
  assert.equal(dark.el.getAttribute('data-mtheme'), 'dark');
  assert.equal(dark.el.getAttribute('data-direction'), 'toChat');
  dark.dismiss(); dark.dismiss();
  assert.equal(dark.el.parent, null);

  h.dismiss();
  assert.equal(h.el.parent, null);
});

test('startup splash mounts once per page lifecycle, skips cleanly and reports done', async () => {
  const doc = fakeDoc({ bgToken: '#ffffff' });
  assert.doesNotThrow(() => mountStartupSplash({ doc: undefined }).dismiss());

  const h1 = mountStartupSplash({ doc, minMs: 60000 });
  assert.equal(h1.el.getAttribute('data-dhm-motion'), 'startup');
  assert.match(h1.el.textContent, /鲸鱼工作台/);
  assert.match(h1.el.textContent, /DSHOME · WHALE WORKBENCH/);

  const h2 = mountStartupSplash({ doc, minMs: 60000 });
  assert.equal(h2.el, h1.el, 'second mount reuses existing splash instead of stacking');

  h1.dismiss();
  assert.equal(h1.el.classList.contains('dhm-splash-leaving'), true);
  assert.equal(doc.defaultView.__dhmSplashDone, undefined, 'dismiss animates before removal');
  h1.removeNow();
  assert.equal(h1.el.parent, null);
  assert.equal(doc.defaultView.__dhmSplashDone, true);
  assert.equal(doc.defaultView.__dhmSplash, null);

  const h3 = mountStartupSplash({ doc, minMs: 60000 });
  assert.equal(h3.el, undefined, 'same-document hot reload does not replay startup splash');
});

test('mode transition watcher animates only chat↔workbench swaps and disposes cleanly', () => {
  const doc = fakeDoc();
  let activeId = null;
  const listeners = new Set();
  const ctx = { layout: { panelInfo: { getSnapshot: () => ({ activePanelId: activeId }), subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } } } };
  const panel = 'dshome-whale-platform';
  const w = createModeTransitionWatcher({ ctx, panel, doc });
  assert.equal(listeners.size, 1);

  const stages = () => doc.body.children.filter(n => n.getAttribute?.('data-dhm-motion'));
  const setMode = id => { activeId = id; for (const fn of [...listeners]) fn(); };

  setMode(panel);
  assert.equal(stages().length, 1);
  assert.equal(stages()[0].getAttribute('data-dhm-motion'), 'toDesk');

  setMode(null);
  assert.equal(stages().length, 1, 'previous layer is dismissed when a new one starts');
  assert.equal(stages()[0].getAttribute('data-dhm-motion'), 'toChat');

  setMode('other-plugin-panel');
  assert.equal(stages().some(n => n.getAttribute('data-dhm-motion') === 'toChat'), true, 'switching to third panel does not spawn a new chat transition');

  setMode(panel);
  const countAfterDesk = stages().length;
  w.dispose();
  assert.equal(listeners.size, 0);
  assert.equal(stages().length, 0);
  assert.ok(countAfterDesk >= 1);
});

test('two-stage transition holds opaque prelude until main thread paints twice after mode commit', () => {
  const doc = fakeDoc({ bgToken: '#ffffff' });
  let mode = 'desk';
  const rafQueue = new Map();
  let rafSeq = 0;
  doc.defaultView.requestAnimationFrame = cb => { const id = ++rafSeq; rafQueue.set(id, cb); return id; };
  doc.defaultView.cancelAnimationFrame = id => { rafQueue.delete(id); };
  doc.querySelector = sel => sel === '.dh-mode-button' ? { dataset: { mode } } : null;
  const flushRaf = () => {
    const batch = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of batch) cb(performance.now());
  };

  const h = playModeTransition({ direction: 'toDesk', doc });
  assert.equal(h.el.getAttribute('data-phase'), 'prelude');
  assert.ok(String(h.el.style.background).includes('radial-gradient'));

  flushRaf();
  assert.equal(h.el.getAttribute('data-phase'), 'prelude', 'first painted frame still shows prelude');
  flushRaf();
  assert.equal(h.el.getAttribute('data-phase'), 'play', 'second rAF after mode commit starts phase-2 timeline');
  assert.equal(h.el.style.background, 'none');

  const h2 = playModeTransition({ direction: 'toChat', doc });
  assert.equal(h2.el.getAttribute('data-phase'), 'prelude');
  h2.dismiss();
  const queued = rafQueue.size;
  flushRaf();
  assert.equal(h2.el.parent, null);
  assert.ok(rafQueue.size <= queued, 'dismissed transition never schedules new work');
  h.dismiss();
});

test('mode transition stage covers sidebars and main area below the top bar only', () => {
  const doc = fakeDoc({ bgToken: '#f5f8fd' });
  doc.defaultView.innerWidth = 1282;
  doc.defaultView.innerHeight = 822;
  const mainDiv = { className: 'mP3x-q_mainPanel', getBoundingClientRect: () => ({ left: 280, top: 40, width: 452, height: 782 }) };
  doc.querySelectorAll = sel => (sel === 'div' ? [mainDiv] : []);
  const h = playModeTransition({ direction: 'toDesk', doc });
  assert.equal(h.el.style.left, '0px');
  assert.equal(h.el.style.top, '40px');
  assert.equal(h.el.style.width, '1282px');
  assert.equal(h.el.style.height, '782px');
  h.dismiss();
});
