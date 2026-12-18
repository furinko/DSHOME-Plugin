import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';
import { installTheme } from '../../../src/dshome/theme/index.mjs';
import { tokens } from '../../../src/dshome/theme/palette.mjs';
import { fishPath } from '../../../src/dshome/theme/fish.mjs';
import { brandCss, conversationCss, themeCss } from '../../../src/dshome/theme/styles.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const paletteHash = palette => sha(JSON.stringify(Object.entries(palette).sort()));

// Computed independently from both original legacy-client.js TOKENS blocks,
// resolving BRAND_LIGHT/DARK and sorting by key. No dependency on an old tree.
test('all 21 host aliases and the minimap pair retain the original day/night values', () => {
  assert.equal(Object.keys(tokens).length, 22);
  for (const modes of Object.values(tokens)) {
    assert.deepEqual(Object.keys(modes), ['light', 'dark']);
    assert.ok(modes.light && modes.dark);
  }
  assert.deepEqual(tokens['--dsw-alias-brand-primary'], { light: '#4D6BFE', dark: '#6B84FF' });
  assert.deepEqual(tokens['--dsw-alias-bg-base'], { light: '#fbfcff', dark: '#0f1420' });
  assert.equal(tokens['--dsw-alias-markdown-inline-code'].dark, '#1c2740');
  assert.equal(tokens['--dshome-minimap-bar-quiet'].light, '#8b96a8');
  const expected = '35c5d00271b9b0afcddeb37270ef30b852077c85f5cb7dac705301d470c81159';
  assert.equal(paletteHash(tokens), expected);
  assert.notEqual(paletteHash({ ...tokens, '--dsw-alias-brand-primary': { ...tokens['--dsw-alias-brand-primary'], dark: '#4D6BFE' } }), expected);
  assert.equal(sha(fishPath), '5bee701f39229e6dbb3950e8ed7fe69aedc6de462df916ace5e84563715abc47');
});

test('both faces fade in the same grid cell; reduced motion has no transition', () => {
  assert.doesNotMatch(brandCss, /@starting-style|transition-delay/);
  assert.match(brandCss, /\.dh-home-word \{[^}]*display:grid;[^}]*width:74px;[^}]*font-size:14px;/);
  assert.match(brandCss, /\.dh-home-face \{[^}]*grid-area:1\/1;[^}]*opacity:1; filter:opacity\(1\)/);
  assert.match(brandCss, /\.dh-home-face\[aria-hidden=true\] \{opacity:0; filter:opacity\(0\)/);
  assert.match(brandCss, /@media \(prefers-reduced-motion:no-preference\) \{\s*\.dh-home-word > \.dh-home-face \{transition:opacity 180ms ease-in-out, filter 180ms ease-in-out\}/);
  assert.match(brandCss, /\.dh-home-face\[data-compact=true\] \{font-size:12px\}/);
});

test('brand sweep runs once on hover and moves one period, with a legible static fallback', () => {
  assert.match(brandCss, /prefers-reduced-motion:no-preference\) and \(forced-colors:none\)/);
  assert.match(brandCss, /@media \(hover:hover\)[^{}]+\{\s*@supports [^{}]+\{\s*\.dh-home-signature:hover \.dh-home-face \{[^}]+animation:dh-home-sweep [\d.]+s ease-out 1;/);
  assert.doesNotMatch(brandCss, /infinite|rgba?\(|#[\da-f]{3,8}/i);
  const [, width] = /background-size:(\d+)%/.exec(brandCss);
  const [, start, end] = /from \{background-position:([\d.]+)%.*to \{background-position:([\d.]+)%/.exec(brandCss);
  assert.equal((start - end) * (width - 100), width * 100);
  assert.match(brandCss, /\[data-slot="sidebar"\]:has\(\.dh-home-signature\).*sidebar\.footer\.action/);
  assert.doesNotMatch(brandCss, /position:fixed|!important|display:none/);
  const [, bg, fg] = /\.dh-home-version\s*\{[^}]*background:var\((--[\w-]+)\); color:var\((--[\w-]+)\)/.exec(brandCss);
  function luminance(hex) {
    const rgb = hex.slice(1).match(/../g).map(byte => parseInt(byte, 16) / 255);
    const [r, g, b] = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const mode of ['light', 'dark']) {
    const a = luminance(tokens[bg][mode]), b = luminance(tokens[fg][mode]);
    assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `small version badge: ${mode}`);
  }
});

test('the main frame styles only non-empty cards and a manually expanded twelve-line reasoning body', () => {
  assert.match(conversationCss, /@scope \(\[data-conversation-content\]\[data-conversation-variant="main"\]\)/);
  assert.match(conversationCss, /\.dswh-frame > \.dswh-original \[data-conversation-scroll\]/);
  assert.match(conversationCss, /to \(\[data-conversation-content\],\[data-composer-seat\]\)/);
  const legacy = ['tool-call', 'context', 'system-prompt', 'command', 'manual-compaction', 'compaction', 'turn-process'];
  const kinds = [...conversationCss.matchAll(/\[data-chat-flow-kind="([\w-]+)"\]/g)].map(m => m[1]);
  assert.deepEqual([...new Set(kinds)].sort(), [...legacy, 'assistant-step'].sort());
  assert.match(conversationCss, /\[data-chat-flow-kind="turn-process"\]\):not\(\[data-chat-flow-kind\] \[data-chat-flow-kind\]\):not\(\[hidden\]/);
  assert.match(conversationCss, /:empty\)\) \{padding:10px 14px\}/);
  assert.match(conversationCss, /\[data-variant="think"\]\[data-state\] \{padding:8px 14px\}/);
  assert.match(conversationCss, /:not\(\[hidden\],\[data-turn-process-hidden\],:empty,:has\(> \[data-slot="conversation.chat.node"\]:empty\)\)/);
  assert.match(conversationCss, /\[data-expanded\] > \[data-open\] > \[data-disclosure-header\] \+ :has\(> \[data-slot="conversation.chat.reasoning.body"\]\)/);
  assert.match(conversationCss, /12 \* \(20px \+ var\(--dsh-content-font-delta-secondary,0px\)\)/);
  assert.match(conversationCss, /overflow-y:auto/);
  assert.match(conversationCss, /:hover,:focus-within/);
  assert.match(conversationCss, /:focus-within \{\s*border-color:color-mix/);
  assert.match(conversationCss, /forced-colors:active/);
  assert.doesNotMatch(conversationCss + themeCss, /box-shadow:|--dsw-elevation|animation:/);
  assert.doesNotMatch(conversationCss, /display:none|position:fixed|!important|\[class[*^$]|data-chat-flow-kind="user"/);
  assert.match(themeCss, /\.dh-studio \.dshome-ws \.ws-card/);
  assert.match(themeCss, /\.dh-studio \.dswh-stage \.dswh-block/);
  assert.doesNotMatch(themeCss, /--dsw-[\w-]+:|#[\da-f]{3,8}|!important|display:none/i);
});

// Run with the installed SDK's own Node/ASAR runtime. This exercises real
// SlotCore arbitration and React elements, not a browser or a rendered page.
const sdkRoot = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
const skip = !sdkRoot || !existsSync(join(sdkRoot, 'package.json')) ? 'Needs a readable rc.4 SDK (Desktop: ELECTRON_RUN_AS_NODE=1)' : false;
function loadSdk() {
  const sdk = createRequire(join(sdkRoot, 'package.json'));
  const load = path => {
    const modules = [];
    compileFunction(readFileSync(path, 'utf8'), ['window'], { filename: path })({ __ModuleLoader__: { load: module => modules.push(module) } });
    assert.equal(modules.length, 1);
    return modules[0];
  };
  const reactPath = sdk.resolve('@deepseek-ai/dsh-client-ui-react/client');
  const chunk = id => load(resolve(dirname(reactPath), id)).factory(chunk);
  const React = load(reactPath).provides.react(chunk);
  const { SlotCore } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-slots/client')).factory();
  return { React, SlotCore };
}

test('rc.4 single-cell arbitration works in both load orders, and unloading reveals the official occupants', { skip }, t => {
  const { React, SlotCore } = loadSdk();
  const warn = t.mock.method(console, 'warn', () => {});
  const mark = 'sidebar.brand.mark', name = 'sidebar.brand.name', hero = 'conversation.hero.brand.mark';
  const frame = 'conversation.hero.frame';
  for (const first of [true, false]) {
    const core = new SlotCore();
    const single = { kind: 'single', scope: 'root' };
    const children = { [mark]: single, [name]: single, [hero]: single, [frame]: { kind: 'hoc', scope: 'root' } };
    const release = core.register({ name: 'root', children }, () => null);
    const original = () => null;
    core.register({ name: frame, id: 'pixel-whale' }, original);
    const official = () => [mark, name].forEach(key => core.register({ name: key }, original));
    const layers = new Map();
    const ctx = {
      slots: { register: core.register.bind(core), inject(key, fn) { assert.ok(children[key]); return fn(); } },
      theme: { overrideTokens(id, value) { layers.set(id, value); return () => { assert.ok(layers.delete(id)); }; } },
    };
    let english = false;
    const options = { React, Mode: React.Fragment, t: (key, fallback) => english && key === 'whaleStudioName' ? 'Whale Desk' : fallback, version: '0.5.0-preview.8' };
    if (first) official();
    const dispose = installTheme(ctx, options);
    if (!first) official();
    assert.equal(layers.get('dshome-plugin'), tokens);
    assert.throws(() => core.register({ name }, original), /already has a registration/);
    const active = key => core.entriesOfSlot(key)[0];
    for (const key of [mark, name, hero]) {
      assert.equal(core.entriesOfSlot(key).length, 1);
      assert.equal(active(key).options.priority, -1);
      assert.notEqual(active(key).component, original);
    }
    for (const size of [24, 48]) {
      const item = active(size === 24 ? mark : hero).component({ size });
      assert.ok(React.isValidElement(item));
      assert.equal(item.props.children.props.width, size);
      assert.equal(item.props.children.props.children.props.d, fishPath);
    }
    const signature = active(name).component({}).props.children;
    const [sheet, word, badge] = signature(false).props.children;
    for (const desk of [false, true, false, true]) {
      const root = signature(desk), slot = root.props.children[1];
      assert.equal(root.key, null); assert.equal(slot.key, null);
      assert.equal(slot.props.className, 'dh-home-word');
      const faces = slot.props.children;
      assert.deepEqual(faces.map(f => [f.type, f.key, f.props.className, f.props.children, f.props['aria-hidden']]), [
        ['span', null, 'dh-home-face', 'DSHOME', desk], ['span', null, 'dh-home-face', '鲸鱼工作台', !desk],
      ]);
      assert.ok(!faces[1].props['data-compact']);
    }
    for (english of [true, false]) {
      const studio = signature(true).props.children[1].props.children[1];
      assert.equal(studio.props.children, english ? 'Whale Desk' : '鲸鱼工作台');
      assert.equal(studio.props['data-compact'], english);
    }
    assert.equal(badge.props.children, 'v0.5.0');
    assert.match(brandCss, /anchor-name:--dh-home-switch/);
    assert.match(brandCss, /position-anchor:--dh-home-switch/);
    assert.equal(sheet.props.children, brandCss);
    assert.equal(word.type, 'span');
    assert.equal(badge.props.title, `v${options.version}`);
    assert.equal(active(frame).component, original);
    dispose(); dispose();
    for (const key of [mark, name, frame]) assert.equal(active(key).component, original);
    assert.equal(core.entries(hero).length, 0);
    assert.equal(layers.size, 0);
    const fail = { ...ctx.slots, inject(key, fn) { if (key === hero) throw Error('broken hero'); return fn(); } };
    assert.throws(() => installTheme({ ...ctx, slots: fail }, options), /broken hero/);
    assert.equal(layers.size, 0);
    assert.equal(active(mark).component, original);
    const other = () => null;
    core.register({ name, priority: -1 }, other);
    assert.equal(warn.mock.callCount(), 0);
    const stop = installTheme(ctx, options);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[1], /sidebar\.brand\.name.*priority -1/);
    warn.mock.resetCalls();
    assert.equal(active(name).component, other);
    assert.equal(active(mark).component, original, 'a conflict must not leave half a replacement');
    stop();
    assert.equal(layers.size, 0);
    release();
  }
});
