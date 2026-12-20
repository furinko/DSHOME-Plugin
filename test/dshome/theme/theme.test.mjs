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
// The hash covers the original 22 entries; the appended r4 mode pairs are
// checked separately so neither half can silently drift.
const r4ModeTokens = [
  '--dshome-mode-field', '--dshome-mode-border', '--dshome-mode-thumb', '--dshome-mode-ink', '--dshome-mode-on-ink',
  '--dshome-mode-hover-field', '--dshome-mode-hover-border', '--dshome-mode-hover-thumb',
  '--dshome-mode-active-field', '--dshome-mode-active-border', '--dshome-mode-active-thumb',
  '--dshome-mode-disabled-field', '--dshome-mode-disabled-border', '--dshome-mode-disabled-thumb',
  '--dshome-mode-disabled-ink', '--dshome-mode-disabled-fg', '--dshome-mode-focus',
];
test('all 21 host aliases and the minimap pair retain the original day/night values; 17 r4 mode pairs are appended', () => {
  assert.equal(Object.keys(tokens).length, 39);
  for (const modes of Object.values(tokens)) {
    assert.deepEqual(Object.keys(modes), ['light', 'dark']);
    assert.ok(modes.light && modes.dark);
  }
  assert.deepEqual(Object.keys(tokens).filter(name => name.startsWith('--dshome-seg-')), []);
  assert.deepEqual(tokens['--dsw-alias-brand-primary'], { light: '#4D6BFE', dark: '#6B84FF' });
  assert.deepEqual(tokens['--dsw-alias-bg-base'], { light: '#fbfcff', dark: '#0f1420' });
  assert.equal(tokens['--dsw-alias-markdown-inline-code'].dark, '#1c2740');
  assert.equal(tokens['--dshome-minimap-bar-quiet'].light, '#8b96a8');
  const expected = '35c5d00271b9b0afcddeb37270ef30b852077c85f5cb7dac705301d470c81159';
  const original = Object.fromEntries(Object.entries(tokens).filter(([name]) => !name.startsWith('--dshome-mode-')));
  assert.equal(Object.keys(original).length, 22);
  assert.equal(paletteHash(original), expected);
  assert.notEqual(paletteHash({ ...original, '--dsw-alias-brand-primary': { ...original['--dsw-alias-brand-primary'], dark: '#4D6BFE' } }), expected);
  const appended = Object.fromEntries(Object.entries(tokens).filter(([name]) => name.startsWith('--dshome-mode-')));
  assert.deepEqual(Object.keys(appended), r4ModeTokens);
  assert.deepEqual(tokens['--dshome-mode-field'], { light: '#E1E7F9', dark: '#161D33' });
  assert.deepEqual(tokens['--dshome-mode-thumb'], { light: '#FFFFFF', dark: '#232D50' });
  assert.deepEqual(tokens['--dshome-mode-ink'], { light: '#35489D', dark: '#A1B2F8' });
  assert.deepEqual(tokens['--dshome-mode-focus'], { light: '#35489D', dark: '#A1B2F8' });
  // The whale keeps its existing 86/14 formula untouched; the r4 mode ink is the separate 52/48 wordmark mix.
  const source = readFileSync(new URL('../../../src/dshome/theme/index.mjs', import.meta.url), 'utf8');
  assert.match(source, /color: 'color-mix\(in srgb,var\(--dsw-alias-brand-primary\) 86%,var\(--dsw-alias-label-primary\)\)'/);
  assert.equal(source.match(/color-mix\(in srgb,var\(--dsw-alias-brand-primary\) 86%,var\(--dsw-alias-label-primary\)\)/g).length, 1);
  assert.doesNotMatch(brandCss, /--dshome-mode-|--dshome-seg-|dh-mode-button|dh-mode-seat/);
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

test('the main frame keeps standalone cards, attribute-driven merge rules and the expanded twelve-line reasoning body', () => {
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

// --- attribute-driven merge rules -------------------------------------------
// Parse the generated sheet into innermost rule blocks so the checks below can
// address one rule at a time (selector + declarations) instead of grepping the
// whole sheet. At-rule preludes (@scope, @media) are skipped by construction.
function cssRules(sheet) {
  const rules = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (let match; (match = pattern.exec(sheet)) !== null;) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
    if (!selector || selector.startsWith('@')) continue;
    const declarations = {};
    for (const part of match[2].split(';')) {
      const at = part.indexOf(':');
      if (at > 0) declarations[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
    rules.push({ selector, declarations, raw: match[0], index: match.index });
  }
  return rules;
}

// The expected selector shapes mirror the public CSS contract, not the
// interpolation helpers of styles.mjs, so renaming or dropping a helper in the
// source changes the actual sheet and fails these assertions.
const mergeKinds = ['tool-call', 'context', 'system-prompt', 'command', 'manual-compaction', 'compaction', 'turn-process'];
const mergeKindAtoms = mergeKinds.map(kind => `[data-chat-flow-kind="${kind}"]`).join(',');
const mergeOuter = ':not([data-chat-flow-kind] [data-chat-flow-kind])';
const mergeNonEmpty = ':not([hidden],[data-turn-process-hidden],:empty,:has(> [data-slot="conversation.chat.node"]:empty))';
const mergeChat = '.dswh-frame > .dswh-original [data-conversation-scroll]';
const mergeScope = `${mergeChat} [data-chat-flow]`;
const mergeSummary = `${mergeScope} ${'[data-dshm-summary]'.repeat(6)}`;
const mergeMember = `${mergeScope} ${'[data-dshm-member]'.repeat(6)}`;
const mergeHeadNative = `${mergeMember}[data-dshm-head] > :not([data-dshm-summary]), ${mergeMember}[data-dshm-head] > :not([data-dshm-summary]) > *`;
const mergePlate = `:is(${mergeKindAtoms})${mergeOuter}${mergeNonEmpty}`;
const mergeThink = `[data-chat-flow-kind="assistant-step"]${mergeOuter} [data-variant="think"][data-state]`;
const mergeClamp = '[data-expanded] > [data-open] > [data-disclosure-header] + :has(> [data-slot="conversation.chat.reasoning.body"])';

function assertMergeCss(sheet) {
  const rules = cssRules(sheet);
  const one = (selector, label) => {
    const rule = rules.find(item => item.selector === selector);
    assert.ok(rule, `${label}: missing rule ${selector}`);
    return rule;
  };
  // preview.22's shared-card chain is gone: the only sibling '+' left is the
  // expanded reasoning-body clamp, which never joins cards.
  for (const rule of rules) {
    if (!rule.selector.includes('+')) continue;
    assert.match(rule.selector, /\[data-expanded\] > \[data-open\] > \[data-disclosure-header\] \+ :has\(/,
      `preview.22 shared-card chain still present: ${rule.selector}`);
  }
  assert.doesNotMatch(sheet, /data-chat-flow-kind="(?:user|question-reply|steering|running|turn-tail)"/);
  assert.doesNotMatch(sheet, /\[data-variant="think"\]\[data-state\]:not\(\[data-expanded\]\)[^{}]*\{[^{}]*(?:border-bottom-left-radius|border-top-left-radius)/);

  // Lone process rows and every reasoning row keep the base card untouched.
  const baseCard = one(`${mergeChat} :is(${mergePlate},${mergeThink})`, 'base card');
  assert.deepEqual(baseCard.declarations, {
    'box-sizing': 'border-box', 'border-radius': '12px',
    background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
  });
  assert.equal(one(`${mergeChat} ${mergePlate}`, 'plate padding').declarations.padding, '10px 14px');
  assert.equal(one(`${mergeChat} ${mergeThink}`, 'think padding').declarations.padding, '8px 14px');

  // The summary control is a compact real button (34px) only when our
  // controller marks it; its card chrome is the backdrop pseudo-element.
  const summary = one(mergeSummary, 'summary button');
  assert.equal(summary.declarations.position, 'relative');
  // B1: the button must establish an isolated stacking context, otherwise the
  // negative-z ::before backdrop paints behind opaque ancestor backgrounds.
  assert.equal(summary.declarations['z-index'], '0', 'summary button stacking level');
  assert.equal(summary.declarations.isolation, 'isolate', 'summary button stacking context');
  assert.equal(summary.declarations.height, '34px');
  assert.equal(summary.declarations['min-height'], '34px');
  assert.equal(summary.declarations['max-height'], '34px');
  assert.equal(summary.declarations.width, 'calc(100% + 28px)');
  assert.equal(summary.declarations.cursor, 'pointer');
  const backdrop = one(`${mergeSummary}::before`, 'summary backdrop');
  assert.equal(backdrop.declarations.height, 'calc(100% + var(--dshm-details,0px))', 'summary backdrop height');
  assert.equal(backdrop.declarations['z-index'], '-1', 'summary backdrop z-index');
  assert.equal(backdrop.declarations['pointer-events'], 'none', 'summary backdrop pointer-events');
  assert.equal(backdrop.declarations['border-radius'], '12px', 'summary backdrop radius');
  assert.equal(backdrop.declarations.background, 'var(--dsw-alias-bg-layer-1)', 'summary backdrop surface');
  const arrow = one(`${mergeSummary}[aria-expanded="true"] [data-dshm-arrow] svg`, 'expanded arrow');
  assert.equal(arrow.declarations.transform, 'rotate(90deg)');

  // Flat, gap-free details: only our member attribute removes card chrome.
  const member = one(`${mergeMember}:not([data-dshm-head])`, 'flat detail');
  assert.equal(member.declarations.position, 'relative', 'flat detail stacking position');
  assert.equal(member.declarations['z-index'], '1', 'flat detail stacking level');
  assert.deepEqual(member.declarations, {
    position: 'relative', 'z-index': '1',
    'box-sizing': 'border-box', margin: '0', border: '0', 'border-radius': '0',
    background: 'transparent', padding: '6px 14px',
  });
  const collapsed = one(`${mergeMember}[data-dshm-collapsed]:not([data-dshm-head])`, 'collapsed member');
  assert.equal(collapsed.declarations.height, '0');
  assert.equal(collapsed.declarations['min-height'], '0');
  assert.equal(collapsed.declarations['max-height'], '0');
  assert.equal(collapsed.declarations.overflow, 'hidden');
  assert.equal(collapsed.declarations.padding, '0');
  assert.equal(collapsed.declarations.border, '0');
  assert.equal(collapsed.declarations.background, 'transparent');
  const head = one(`${mergeMember}[data-dshm-head]`, 'head row');
  assert.equal(head.declarations.border, '0');
  assert.equal(head.declarations.background, 'transparent');
  assert.equal(head.declarations.overflow, 'visible');
  assert.ok(!('margin' in head.declarations), 'head must keep the host flow gap spacing');
  const headCollapsed = one(`${mergeMember}[data-dshm-head][data-dshm-collapsed]`, 'head collapse height');
  assert.equal(headCollapsed.declarations.height, '34px', 'head collapse height');
  assert.equal(headCollapsed.declarations['max-height'], '34px', 'head collapse max-height');
  assert.equal(headCollapsed.declarations.overflow, 'hidden', 'head collapse clip');
  // B2: native content inside the head (and every non-head member) must sit
  // above the summary button's isolated stacking context and painted backdrop.
  const headNative = one(mergeHeadNative, 'head native content layer');
  assert.equal(headNative.declarations.position, 'relative', 'head native stacking position');
  assert.equal(headNative.declarations['z-index'], '1', 'head native stacking level');
  assert.deepEqual(headNative.declarations, { position: 'relative', 'z-index': '1' });

  // Hover/focus-visible/forced-colors stay distinguishable without motion.
  const hover = one(`${mergeSummary}:hover::before`, 'hover tint');
  assert.equal(hover.declarations['border-color'], 'var(--dsw-alias-border-l2)');
  assert.equal(hover.declarations['background-color'], 'var(--dsw-alias-bg-layer-2)');
  const focus = one(`${mergeSummary}:focus-visible`, 'focus-visible outline');
  assert.match(focus.declarations.outline, /^2px solid color-mix\(in srgb,var\(--dsw-alias-brand-primary\)/);
  assert.equal(focus.declarations['outline-offset'], '-2px');
  assert.match(sheet, /@media \(forced-colors:active\) \{[^@]*?\[data-dshm-summary\]::before \{border:1px solid CanvasText; background:Canvas/);
  assert.match(sheet, /@media \(forced-colors:active\) \{[^@]*?\[data-dshm-summary\]:focus-visible \{outline:2px solid Highlight; outline-offset:-2px\}/);

  // Every merge rule is keyed by our own attributes; no host class sniffing.
  for (const rule of rules) {
    if (!rule.selector.includes('data-dshm-')) continue;
    assert.match(rule.selector, /\[data-dshm-(?:summary|member|arrow|summary-text)/, `unexpected merge selector: ${rule.selector}`);
  }

  // Existing interaction and readability rules are intact.
  const clamp = rules.find(rule => rule.selector.includes(mergeClamp));
  assert.ok(clamp, 'expanded reasoning body clamp rule is missing');
  assert.match(clamp.declarations['max-height'], /^calc\(12 \* \(20px \+ var\(--dsh-content-font-delta-secondary,0px\)\)\)$/);
  assert.equal(clamp.declarations['overflow-y'], 'auto');
  const masks = rules.filter(rule => rule.declarations.background === 'var(--dsw-alias-bg-layer-1)' && rule.selector.includes('[data-open] > [data-disclosure-header]'));
  assert.equal(masks.length, 1, 'expanded header mask rule');
  assert.match(masks[0].selector, /\[data-expanded\] \[data-open\] > \[data-disclosure-header\], .*\[data-open\] > \[data-disclosure-header\]/);

  // Only the painted backdrop is hit-transparent; native controls and detail
  // content must keep their pointer events. No hidden, elevated, animated or
  // class-sniffing rules are allowed.
  const pointerRules = rules.filter(rule => 'pointer-events' in rule.declarations);
  assert.deepEqual(pointerRules.map(rule => rule.selector), [`${mergeSummary}::before`], 'only the summary backdrop is pointer-events:none');
  assert.equal(pointerRules[0].declarations['pointer-events'], 'none');
  assert.doesNotMatch(sheet, /display\s*:\s*none|visibility\s*:\s*hidden|position\s*:\s*fixed|!important|\[class[*^$]|box-shadow\s*:|--dsw-elevation|animation\s*:|transition\s*:|@keyframes/);
  assert.match(brandCss, /@media \(prefers-reduced-motion:no-preference\) \{\s*\.dh-home-word > \.dh-home-face \{transition:opacity 180ms ease-in-out, filter 180ms ease-in-out\}/);
  return rules;
}

test('process rows merge only through controller attributes; think and lone cards keep their base styles', () => {
  assertMergeCss(conversationCss);
});

test('the merge CSS contract discriminates: breaking head collapse, the backdrop, its hits or detail layers turns it red', () => {
  assertMergeCss(conversationCss);
  const rules = cssRules(conversationCss);
  const headCollapsed = rules.find(rule => rule.selector === `${mergeMember}[data-dshm-head][data-dshm-collapsed]`);
  assert.ok(headCollapsed, 'head collapse rule not found for mutation');
  const brokenHeight = conversationCss.slice(0, headCollapsed.index)
    + headCollapsed.raw.replace('height:34px', 'height:auto')
    + conversationCss.slice(headCollapsed.index + headCollapsed.raw.length);
  assert.notEqual(brokenHeight, conversationCss);
  assert.throws(() => assertMergeCss(brokenHeight), /head collapse height/);
  const backdrop = rules.find(rule => rule.selector === `${mergeSummary}::before`);
  assert.ok(backdrop, 'summary backdrop not found for mutation');
  const brokenBackdrop = conversationCss.slice(0, backdrop.index)
    + backdrop.raw.replace('calc(100% + var(--dshm-details,0px))', '100%')
    + conversationCss.slice(backdrop.index + backdrop.raw.length);
  assert.notEqual(brokenBackdrop, conversationCss);
  assert.throws(() => assertMergeCss(brokenBackdrop), /summary backdrop/);
  const brokenHit = conversationCss.slice(0, backdrop.index)
    + backdrop.raw.replace('pointer-events:none;', '')
    + conversationCss.slice(backdrop.index + backdrop.raw.length);
  assert.notEqual(brokenHit, conversationCss);
  assert.throws(() => assertMergeCss(brokenHit), /summary backdrop pointer-events/);
  const summaryRule = rules.find(rule => rule.selector === mergeSummary);
  assert.ok(summaryRule, 'summary button rule not found for mutation');
  const brokenStacking = conversationCss.slice(0, summaryRule.index)
    + summaryRule.raw.replace('z-index:0; isolation:isolate;', 'z-index:auto;')
    + conversationCss.slice(summaryRule.index + summaryRule.raw.length);
  assert.notEqual(brokenStacking, conversationCss);
  assert.throws(() => assertMergeCss(brokenStacking), /summary button stacking/);
  const memberRule = rules.find(rule => rule.selector === `${mergeMember}:not([data-dshm-head])`);
  assert.ok(memberRule, 'flat detail rule not found for mutation');
  const brokenFlatLayer = conversationCss.slice(0, memberRule.index)
    + memberRule.raw.replace('position:relative; z-index:1;', '')
    + conversationCss.slice(memberRule.index + memberRule.raw.length);
  assert.notEqual(brokenFlatLayer, conversationCss);
  assert.throws(() => assertMergeCss(brokenFlatLayer), /flat detail stacking/);
  const headNativeRule = rules.find(rule => rule.selector === mergeHeadNative);
  assert.ok(headNativeRule, 'head native layer rule not found for mutation');
  const brokenHeadLayer = conversationCss.slice(0, headNativeRule.index)
    + headNativeRule.raw.replace('position:relative; z-index:1;', '')
    + conversationCss.slice(headNativeRule.index + headNativeRule.raw.length);
  assert.notEqual(brokenHeadLayer, conversationCss);
  assert.throws(() => assertMergeCss(brokenHeadLayer), /head native stacking/);
  const brokenB2All = brokenHit
    .replace(memberRule.raw, memberRule.raw.replace('position:relative; z-index:1;', ''))
    .replace(headNativeRule.raw, headNativeRule.raw.replace('position:relative; z-index:1;', ''));
  assert.notEqual(brokenB2All, conversationCss);
  assert.throws(() => assertMergeCss(brokenB2All), /summary backdrop pointer-events/);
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
    // Brand styling stays inside our signature; it never restyles the host
    // brand button, its focus ring, overflow or geometry.
    assert.doesNotMatch(brandCss, /button:has|span:has|:is\(button,span\):has|dh-home-anchor|anchor-name|position-anchor|position:absolute|dh-mode-seat|dh-mode-button|--dshome-mode-|--dshome-seg-|focus-visible/);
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
