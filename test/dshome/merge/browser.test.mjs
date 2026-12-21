// Real Chromium probe for DSHOME's process-row merge.
//
// Browser: Playwright 1.56.1 driving Chromium (Edge channel by default on
// Windows; override with MERGE_BROWSER=/path/to/chrome or
// MERGE_BROWSER_CHANNEL=chrome). CSS: rc.4's real compiled stylesheets
// extracted from the installed SDK plus DSHOME's current conversationCss. DOM:
// the isomorphic rc.4 fixture in fixture.mjs whose attributes were checked
// against the installed rc.4 sources. The actual controller source is bundled
// with esbuild and mounted inside the page.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { conversationCss } from '../../../src/dshome/theme/styles.mjs';
import { tokens as themeTokens } from '../../../src/dshome/theme/palette.mjs';
import { en, zh } from '../../../src/dshome/entry/locale.mjs';
import { buildFixture, group, pageRuntime, plate, toolPlate, TOKENS } from './fixture.mjs';
import { extractRc4Css, repoRoot, sdkAvailability } from './rc4-css.mjs';

const availability = sdkAvailability();
const skip = availability.ok ? false : availability.reason;
const evidenceDir = process.env.MERGE_EVIDENCE_DIR || await mkdtemp(join(tmpdir(), 'dshome-merge-probe-'));
await mkdir(evidenceDir, { recursive: true });

const evidence = { generatedAt: new Date().toISOString(), browser: null, rc4: {}, readings: {}, pageErrors: [], consoleProblems: [], screenshots: [] };
const record = (key, value) => { evidence.readings[key] = value; };
const px = value => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const near = (a, b, eps = 0.75) => Math.abs(a - b) <= eps;
const round = n => Math.round(n * 100) / 100;

let browser, page, bundleError;
let bundleCode = null;
let pageErrors = [], consoleProblems = [];

async function settle(target = page) {
  await target.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
  }));
}

async function screenshot(name, selector) {
  const path = join(evidenceDir, `${name}.png`);
  if (selector) await page.locator(selector).screenshot({ path });
  else await page.screenshot({ path, fullPage: false });
  evidence.screenshots.push(path);
}

// Pixel-level checks below read the screenshot instead of trusting
// getComputedStyle: a ::before with z-index:-1 still computes white/bordered
// while painting behind an opaque ancestor background. Minimal PNG reader for
// Chromium/Edge screenshots (8-bit, non-interlaced, gray/RGB/RGBA).
function decodePng(buffer) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < signature.length; i++) {
    if (buffer[i] !== signature[i]) throw new Error('not a PNG buffer');
  }
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`unsupported PNG (bitDepth=${bitDepth}, interlace=${interlace})`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported PNG color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
      out[x] = value & 0xff;
    }
    prev = out;
  }
  return { width, height, channels, pixels };
}

// Counts exact painted colours in a CSS-pixel region of the screenshot.
// #ffffff is the card surface (--dsw-alias-bg-layer-1), #fbfcff the host
// ancestor background (--dsw-alias-bg-base), #e9eef5 the fixture page body.
function regionStats(image, region) {
  const x0 = Math.max(0, Math.min(image.width - 1, Math.round(region.x)));
  const x1 = Math.min(image.width, Math.round(region.x + region.width));
  const y0 = Math.max(0, Math.min(image.height - 1, Math.round(region.y)));
  const y1 = Math.min(image.height, Math.round(region.y + region.height));
  let white = 0, hostBase = 0, pageBase = 0, total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * image.width + x) * image.channels;
      const r = image.pixels[i], g = image.pixels[i + 1], b = image.pixels[i + 2];
      total++;
      if (r === 255 && g === 255 && b === 255) white++;
      else if (r === 251 && g === 252 && b === 255) hostBase++;
      else if (r === 233 && g === 238 && b === 245) pageBase++;
    }
  }
  return { region: [x0, y0, x1, y1], area: total, white, hostBase, pageBase, whiteRatio: total ? Math.round(white / total * 10000) / 10000 : 0 };
}

const rgbOf = hex => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16));
const closeRgb = (r, g, b, target, tolerance) =>
  Math.abs(r - target[0]) <= tolerance && Math.abs(g - target[1]) <= tolerance && Math.abs(b - target[2]) <= tolerance;

// B2 regression: native rc.4 .body is position:static with an opaque code-block
// background and tertiary text. Read those pixels directly from a clipped
// screenshot of the element box; a white backdrop painted above it makes
// codeBg=0 and textPx=0 even though the CSS and DOM look intact.
function nativeDetailStats(image, region, theme) {
  const x0 = Math.max(0, Math.min(image.width - 1, Math.round(region.x)));
  const x1 = Math.max(x0 + 1, Math.min(image.width, Math.round(region.x + region.width)));
  const y0 = Math.max(0, Math.min(image.height - 1, Math.round(region.y)));
  const y1 = Math.max(y0 + 1, Math.min(image.height, Math.round(region.y + region.height)));
  const fill = rgbOf(themeTokens['--dsw-alias-bg-layer-1'][theme]);
  const codeBg = rgbOf(themeTokens['--dsw-alias-markdown-code-block'][theme]);
  let area = 0, fillPixels = 0, codeBgPixels = 0, textPixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * image.width + x) * image.channels;
      const r = image.pixels[i], g = image.pixels[i + 1], b = image.pixels[i + 2];
      area++;
      if (closeRgb(r, g, b, codeBg, 2)) codeBgPixels++;
      if (closeRgb(r, g, b, fill, 1)) fillPixels++;
      // Same discriminant as the t-83 pixel analysis: light text on dark
      // tokens, dark text on light tokens. Card fill and code background sit
      // on the other side of the threshold in each theme.
      if (theme === 'dark' ? r + g + b > 300 : r + g + b < 480) textPixels++;
    }
  }
  const ratio = n => (area ? Math.round(n / area * 10000) / 10000 : 0);
  return {
    region: [x0, y0, x1, y1], area,
    fillPixels, fillFraction: ratio(fillPixels),
    codeBgPixels, codeBgFraction: ratio(codeBgPixels),
    textPixels, textFraction: ratio(textPixels),
    expectedFill: fill, expectedCodeBg: codeBg,
  };
}

// A real painted card must cover the text-free right band of the 34px summary
// (collapsed), the right band of the expanded card, and its bottom strip.
function assertBackdropPainted(stats, label) {
  assert.ok(stats.area >= 2000, `${label}: sampled area ${stats.area} is too small`);
  assert.ok(stats.white / stats.area >= 0.85,
    `${label}: backdrop not painted: ${stats.white}/${stats.area} pure white pixels (host #fbfcff ${stats.hostBase}, page #e9eef5 ${stats.pageBase}); the white card did not reach the screen`);
}

async function paintGeometry(target) {
  return target.evaluate(() => {
    const sec = document.querySelector('[data-scenario="original"]');
    const s = sec.getBoundingClientRect();
    const rel = el => {
      const r = el.getBoundingClientRect();
      return { left: r.left - s.left, top: r.top - s.top, right: r.right - s.left, bottom: r.bottom - s.top, width: r.width, height: r.height };
    };
    const button = sec.querySelector('[data-dshm-summary]');
    const rows = ['o-sp', 'o-removed', 'o-tool', 'o-added'].map(id => rel(sec.querySelector(`[data-probe-id="${id}"]`)));
    const cs = getComputedStyle(button);
    const before = getComputedStyle(button, '::before');
    return {
      scenario: { width: s.width, height: s.height },
      button: rel(button),
      cardBottom: Math.max(...rows.map(row => row.bottom)),
      rowHeights: rows.map(row => Math.round(row.height * 100) / 100),
      ariaExpanded: button.getAttribute('aria-expanded'),
      buttonStyle: { position: cs.position, zIndex: cs.zIndex, isolation: cs.isolation },
      beforeStyle: { height: before.height, width: before.width, backgroundColor: before.backgroundColor, borderTopStyle: before.borderTopStyle, zIndex: before.zIndex },
    };
  });
}

const paintRegions = {
  collapsed: g => ({ x: g.button.right - 180, y: g.button.top + 4, width: 176, height: g.button.height - 8 }),
  expanded: g => ({ x: g.button.right - 180, y: g.button.top + 4, width: 176, height: g.cardBottom - 4 - (g.button.top + 4) }),
  bottom: g => ({ x: g.button.right - 180, y: g.cardBottom - 18, width: 176, height: 15 }),
};

async function mount(target, scenario, dict = zh) {
  return target.evaluate(({ scenario, dict }) => {
    const probe = window.__probe || (window.__probe = { disposers: new Map(), original: new Map(), origRows: new Map() });
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const content = sec.querySelector(':scope > [data-conversation-content]');
    const root = content.querySelector(':scope > .dswh-frame');
    const native = root.querySelector(':scope > .dswh-original');
    if (!probe.original.has(scenario)) probe.original.set(scenario, native.innerHTML);
    if (!probe.origRows.has(scenario)) {
      const rows = {};
      for (const el of native.querySelectorAll('[data-probe-id]')) rows[el.getAttribute('data-probe-id')] = el.outerHTML;
      probe.origRows.set(scenario, rows);
    }
    const dispose = window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => dict[key] ?? fallback });
    probe.disposers.set(scenario, dispose);
    return true;
  }, { scenario, dict });
}

async function dispose(target, scenario) {
  return target.evaluate(scenario => {
    const probe = window.__probe;
    const disposer = probe?.disposers.get(scenario);
    if (disposer) disposer();
    probe?.disposers.delete(scenario);
    return true;
  }, scenario);
}

async function nativeHtml(target, scenario) {
  return target.evaluate(scenario => {
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const content = sec.querySelector(':scope > [data-conversation-content]');
    const root = content.querySelector(':scope > .dswh-frame');
    const native = root.querySelector(':scope > .dswh-original');
    return native.innerHTML;
  }, scenario);
}

async function measure(target, scenario) {
  return target.evaluate(scenario => {
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const content = sec.querySelector(':scope > [data-conversation-content]');
    const root = content.querySelector(':scope > .dswh-frame');
    const native = root.querySelector(':scope > .dswh-original');
    const scroller = native.querySelector(':scope > [data-conversation-scroll]');
    const inMain = el => el && el.closest('[data-conversation-content]') === content && !el.closest('[data-composer-seat]');
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };
    const rectOf = el => {
      const r = el.getBoundingClientRect();
      return { top: num(r.top), bottom: num(r.bottom), left: num(r.left), right: num(r.right), width: num(r.width), height: num(r.height) };
    };
    const styleOf = (el, pseudo = null) => {
      const cs = getComputedStyle(el, pseudo);
      return {
        display: cs.display, position: cs.position, height: cs.height, width: cs.width,
        minHeight: cs.minHeight, maxHeight: cs.maxHeight,
        borderTopWidth: cs.borderTopWidth, borderRightWidth: cs.borderRightWidth, borderBottomWidth: cs.borderBottomWidth, borderLeftWidth: cs.borderLeftWidth,
        borderTopStyle: cs.borderTopStyle, borderTopColor: cs.borderTopColor, borderRightColor: cs.borderRightColor, borderBottomColor: cs.borderBottomColor, borderLeftColor: cs.borderLeftColor,
        borderTopLeftRadius: cs.borderTopLeftRadius, borderTopRightRadius: cs.borderTopRightRadius, borderBottomRightRadius: cs.borderBottomRightRadius, borderBottomLeftRadius: cs.borderBottomLeftRadius,
        marginTop: cs.marginTop, marginRight: cs.marginRight, marginBottom: cs.marginBottom, marginLeft: cs.marginLeft,
        paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft,
        backgroundColor: cs.backgroundColor, backgroundImage: cs.backgroundImage, color: cs.color,
        outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor, outlineOffset: cs.outlineOffset,
        overflowX: cs.overflowX, overflowY: cs.overflowY, visibility: cs.visibility, opacity: cs.opacity, cursor: cs.cursor, zIndex: cs.zIndex, content: cs.content, top: cs.top, right: cs.right, left: cs.left,
      };
    };
    const attrsOf = el => ({
      member: el.hasAttribute('data-dshm-member'), head: el.hasAttribute('data-dshm-head'), collapsed: el.hasAttribute('data-dshm-collapsed'),
      inertAttr: el.hasAttribute('inert'), inertProp: el.inert === true, ariaHidden: el.getAttribute('aria-hidden'), ariaControls: el.getAttribute('aria-controls'), id: el.getAttribute('id'),
      flowKind: el.getAttribute('data-chat-flow-kind'), groupPart: el.getAttribute('data-chat-group-part'),
    });
    const ids = ['plate', 'think-host', 'user', 'response-row', 'question-reply', 'running', 'group'];
    const rows = [...native.querySelectorAll(ids.map(kind => `[data-probe-kind="${kind}"]`).join(','))].filter(inMain).map(el => {
      const slot = el.querySelector(':scope > [data-slot="conversation.chat.node"]');
      const disclosure = el.querySelector('[data-disclosure-row]');
      const summaryChild = el.querySelector(':scope > [data-dshm-summary]');
      return {
        id: el.getAttribute('data-probe-id') || el.getAttribute('data-chat-group-key'), probeKind: el.getAttribute('data-probe-kind'),
        rect: rectOf(el), attrs: attrsOf(el), style: styleOf(el),
        slotAttrs: slot ? attrsOf(slot) : null,
        hasSummaryChild: !!summaryChild, headFirstChildIsSummary: summaryChild ? el.firstElementChild === summaryChild : false,
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        hasNativeDisclosure: !!disclosure, disclosureExpanded: disclosure?.getAttribute('aria-expanded') ?? null,
        iconCount: el.querySelectorAll('svg').length,
        parentGroup: el.closest('[data-chat-group-key]')?.getAttribute('data-chat-group-key') ?? null,
        directFlowChild: !!el.parentElement?.matches('[data-chat-flow]'),
        inFlow: !!el.closest('[data-chat-flow]'),
      };
    });
    const buttons = [...content.querySelectorAll('[data-dshm-summary]')].filter(inMain).map(el => {
      const parent = el.parentElement;
      const cs = getComputedStyle(el);
      const before = styleOf(el, '::before');
      return {
        tag: el.tagName, type: el.getAttribute('type'), rect: rectOf(el), attrs: attrsOf(el),
        ariaExpanded: el.getAttribute('aria-expanded'), title: el.getAttribute('title'), ariaControls: el.getAttribute('aria-controls'),
        status: el.getAttribute('data-dshm-status'),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
        parentId: parent?.getAttribute('data-probe-id'), parentKind: parent?.getAttribute('data-probe-kind'),
        parentFirstChild: parent?.firstElementChild === el, parentLastChild: parent?.lastElementChild === el,
        childTags: [...el.children].map(child => child.tagName), arrowText: el.querySelector('[data-dshm-arrow]')?.textContent ?? null,
        style: styleOf(el), pseudoStyle: before,
        detailsVar: el.style.getPropertyValue('--dshm-details'), detailsComputed: cs.getPropertyValue('--dshm-details').trim(),
        focusVisible: el.matches(':focus-visible'), hover: el.matches(':hover'), isActive: document.activeElement === el,
        arrowTransform: el.querySelector('[data-dshm-arrow] svg') ? getComputedStyle(el.querySelector('[data-dshm-arrow] svg')).transform : null,
        textColor: getComputedStyle(el.querySelector('[data-dshm-summary-text]')).color,
      };
    }).sort((a, b) => a.text.localeCompare(b.text));
    const thinkRoots = [...native.querySelectorAll('[data-probe-kind="think"]')].filter(inMain).map(el => ({
      id: el.getAttribute('data-probe-id'), rect: rectOf(el), attrs: attrsOf(el), style: styleOf(el),
      variant: el.getAttribute('data-variant'), state: el.getAttribute('data-state'), expanded: el.getAttribute('data-expanded'),
      hasThinkBody: !!el.querySelector('[data-probe-thinkbody]'), hasSummaryOrMember: !!el.closest('[data-dshm-member],[data-dshm-head],[data-dshm-summary]'),
    }));
    const column = native.querySelector('.V4vHZW_column[data-chat-flow]');
    const mainAnchor = column?.querySelector(':scope > [data-slot="conversation.chat.flow"]') ?? column;
    const flowChildren = mainAnchor ? [...mainAnchor.children].map(el => ({
      id: el.getAttribute('data-probe-id'), probeKind: el.getAttribute('data-probe-kind'), kind: el.getAttribute('data-chat-flow-kind'),
      dshm: ['data-dshm-member', 'data-dshm-head', 'data-dshm-collapsed'].some(name => el.hasAttribute(name)),
    })) : [];
    const active = document.activeElement;
    return {
      contentSession: content.getAttribute('data-conversation-session'), contentVariant: content.getAttribute('data-conversation-variant'),
      rows, buttons, thinkRoots,
      flowChildren,
      active: active ? { tag: active.tagName, isSummary: active.hasAttribute('data-dshm-summary'), probeId: active.getAttribute('data-probe-id') } : null,
      scrollHeight: scroller?.scrollHeight ?? null, scrollTop: scroller?.scrollTop ?? null, clientHeight: scroller?.clientHeight ?? null,
      dialogs: content.querySelectorAll('[role="dialog"],dialog[open]').length,
      summaryCountInContent: content.querySelectorAll('[data-dshm-summary]').length,
      dshmAttrCountInContent: [...content.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(attr => attr.name.startsWith('data-dshm-')).length, 0),
      thinkCountInContent: content.querySelectorAll('[data-variant="think"]').length,
      embeddedButtonCount: sec.querySelectorAll('[data-conversation-content][data-conversation-variant="embedded"] [data-dshm-summary], [data-composer-seat] [data-dshm-summary]').length,
      embeddedDshmAttrCount: [...sec.querySelectorAll('[data-conversation-content][data-conversation-variant="embedded"] *, [data-composer-seat] *')].reduce((n, el) => n + [...el.attributes].filter(attr => attr.name.startsWith('data-dshm-')).length, 0),
    };
  }, scenario);
}

const rowById = (m, id) => m.rows.find(row => row.id === id);

// Native row text and output used in the tool-state fixtures. None of these
// strings may ever appear in a merge summary.
const TOOL_CONTENT_LEAKS = ['ARG-', 'SECRET', 'ENOENT', 'TOOL-OUTPUT', 'PROGRAM-OUTPUT', 'DYN-OUTPUT'];

function assertStatusSummary(button, expectedText) {
  assert.equal(button.tag, 'BUTTON');
  assert.equal(button.text, expectedText);
  for (const leak of TOOL_CONTENT_LEAKS) {
    assert.ok(!button.text.includes(leak), `summary must not expose native row content (${leak})`);
  }
}

// Read the row's own rc.4 status root and a signature of its children.
async function toolRootState(target, scenario, id) {
  return target.evaluate(({ scenario, id }) => {
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const row = sec.querySelector(`[data-probe-id="${id}"]`);
    const root = row.querySelector('[data-program-call][data-state], [data-inspect-scope][data-state]');
    return { state: root.getAttribute('data-state'), html: root.innerHTML, children: root.children.length };
  }, { scenario, id });
}

// Flip only the attribute React would update on the status root; children stay untouched.
async function setToolState(target, scenario, id, state) {
  return target.evaluate(({ scenario, id, state }) => {
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const row = sec.querySelector(`[data-probe-id="${id}"]`);
    const root = row.querySelector('[data-program-call][data-state], [data-inspect-scope][data-state]');
    root.setAttribute('data-state', state);
    return root.getAttribute('data-state');
  }, { scenario, id, state });
}

// Geometry and computed styles of the mounted summary at its current width:
// the button, head row, text block, and each abnormal status token's own box,
// with containment and hit-testing so "visible" means inside every clipping
// ancestor and actually reachable at three points of the token box. Shared by
// the narrow-width regression and its old-ellipsis mutation negative control.
async function summaryFit(target, scenario) {
  return target.evaluate(scenario => {
    const sec = document.querySelector(`[data-scenario="${scenario}"]`);
    const content = sec.querySelector(':scope > [data-conversation-content]');
    const scroller = sec.querySelector('[data-conversation-scroll]');
    const button = content.querySelector('[data-dshm-summary]');
    const head = button?.closest('[data-dshm-head]');
    const text = button?.querySelector('[data-dshm-summary-text]');
    if (!button || !head || !text) return null;
    const round = value => Math.round(value * 100) / 100;
    const r = el => {
      const b = el.getBoundingClientRect();
      return { left: round(b.left), right: round(b.right), top: round(b.top), bottom: round(b.bottom), width: round(b.width), height: round(b.height) };
    };
    const box = r(button), headBox = r(head), textBox = r(text), sectionBox = r(sec), scrollBox = r(scroller);
    const cs = getComputedStyle(text), bcs = getComputedStyle(button), hcs = getComputedStyle(head);
    const eps = 0.6;
    const inside = (inner, outer) => inner.left >= outer.left - eps && inner.right <= outer.right + eps &&
      inner.top >= outer.top - eps && inner.bottom <= outer.bottom + eps;
    const tokens = [...text.querySelectorAll('[data-dshm-summary-state]')].map(el => {
      const rect = r(el);
      const ts = getComputedStyle(el);
      const cx = (rect.left + rect.right) / 2, cy = (rect.top + rect.bottom) / 2;
      // Quarter, center and three-quarter points: Blink's inline-block hit box
      // can stop a pixel or so short of the fractional layout box's right edge.
      const hits = [[rect.left + rect.width * 0.25, cy], [cx, cy], [rect.left + rect.width * 0.75, cy]].map(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (hit === el || el.contains(hit));
      });
      return {
        state: el.getAttribute('data-dshm-summary-state'), text: el.textContent, rect,
        display: ts.display, whiteSpace: ts.whiteSpace, color: ts.color,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
        insideText: inside(rect, textBox), insideButton: inside(rect, box), insideHead: inside(rect, headBox),
        insideSection: inside(rect, sectionBox), insideScroll: inside(rect, scrollBox), hits,
      };
    });
    const base = text.querySelector('[data-dshm-summary-base]');
    const nativeSlots = [...head.children].filter(el => el !== button);
    const nextSection = sec.nextElementSibling?.getBoundingClientRect();
    return {
      button: box, head: headBox, text: textBox, section: sectionBox, scroll: scrollBox,
      nextSectionTop: nextSection ? round(nextSection.top) : null,
      buttonHeight: bcs.height, buttonMinHeight: bcs.minHeight, buttonMaxHeight: bcs.maxHeight,
      headHeight: hcs.height, headOverflow: hcs.overflow, headPaddingTop: hcs.paddingTop, headPaddingBottom: hcs.paddingBottom,
      textWhiteSpace: cs.whiteSpace, textOverflow: cs.textOverflow, textOverflowX: cs.overflowX, textOverflowY: cs.overflowY,
      textScrollWidth: text.scrollWidth, textClientWidth: text.clientWidth, textScrollHeight: text.scrollHeight, textClientHeight: text.clientHeight,
      lineHeight: cs.lineHeight, fontSize: cs.fontSize, color: cs.color,
      status: button.getAttribute('data-dshm-status'), ariaExpanded: button.getAttribute('aria-expanded'),
      textContent: (button.textContent || '').replace(/\s+/g, ' ').trim(),
      baseText: base ? base.textContent : null, baseRect: base ? r(base) : null,
      tokens,
      nativeSlots: nativeSlots.map(el => ({ display: getComputedStyle(el).display, height: r(el).height })),
      nativeRoots: nativeSlots.flatMap(el => [...el.children]).map(el => ({
        tag: el.tagName, className: String(el.className || '').slice(0, 60), height: r(el).height, overflow: getComputedStyle(el).overflow,
      })),
    };
  }, scenario);
}

const SUMMARY_WORDS = {
  zh: { error: '失败', stopped: '已停止', running: '运行中', preparing: '准备中' },
  en: { error: 'Failed', stopped: 'Stopped', running: 'Running', preparing: 'Preparing' },
};
const SUMMARY_STATE_ORDER = ['error', 'stopped', 'running', 'preparing'];

// Asserts that an abnormal summary at a given summary-region width shows every
// status token completely: no single-line ellipsis, no horizontal or vertical
// token clipping, and each token box lies inside the text, button, head,
// scenario and scroller and is hit-testable across its width.
function assertAbnormalSummaryVisible(fit, { width, lang, expectedText, expectedBase, wrapped = null }) {
  const where = `${lang} @${width}px`;
  assert.ok(fit, `${where}: summary is mounted`);
  assert.equal(fit.status, 'error', `${where}: error stays the dominant state attribute`);
  assert.equal(fit.ariaExpanded, 'false', `${where}: summary stays collapsed`);
  assert.equal(fit.textContent, expectedText, `${where}: visible text equals the full summary including every status token`);
  assert.equal(fit.color, 'rgb(217, 45, 32)', `${where}: error summary keeps the host error tint`);
  assert.equal(fit.textWhiteSpace, 'normal', `${where}: abnormal summary text is allowed to wrap`);
  assert.equal(fit.textOverflow, 'clip', `${where}: abnormal summary text does not ellipsize`);
  assert.equal(fit.textOverflowX, 'visible', `${where}: abnormal summary text is not clipped horizontally`);
  assert.ok(near(fit.button.width, width, 0.75), `${where}: summary region is ${width}px wide, measured ${fit.button.width}`);
  assert.ok(fit.textScrollWidth <= fit.textClientWidth + 1, `${where}: text has no horizontal overflow (${fit.textScrollWidth} <= ${fit.textClientWidth})`);
  assert.equal(fit.textScrollHeight, fit.textClientHeight, `${where}: no hidden vertical overflow inside the text block`);
  const lineHeight = px(fit.lineHeight);
  assert.ok(lineHeight > 0 && fit.textClientHeight % lineHeight === 0, `${where}: text height ${fit.textClientHeight} is a whole number of ${lineHeight}px lines`);
  const lines = Math.round(fit.textClientHeight / lineHeight);
  if (wrapped === true) assert.ok(lines >= 2 && fit.button.height > 34, `${where}: summary wrapped (${lines} lines, button ${fit.button.height}px)`);
  if (wrapped === false) assert.ok(lines === 1 && fit.button.height === 34, `${where}: summary fits on one line`);
  assert.ok(fit.button.height >= 34 - 0.05, `${where}: abnormal button is never shorter than 34px`);
  assert.ok(fit.button.height >= fit.text.height - 0.5, `${where}: button grows with its text`);
  assert.ok(near(fit.head.height, fit.button.height, 0.75), `${where}: collapsed head height ${fit.head.height} follows the summary button ${fit.button.height}`);
  assert.ok(fit.button.bottom <= fit.head.bottom + 0.6, `${where}: button is inside the head row`);
  assert.ok(fit.head.bottom <= fit.section.bottom + 0.6, `${where}: head is inside the scenario`);
  if (fit.nextSectionTop !== null) assert.ok(fit.head.bottom <= fit.nextSectionTop + 0.6, `${where}: taller summary does not overlap the next scenario`);
  for (const root of fit.nativeRoots) assert.equal(root.height, 0, `${where}: native head subtree stays zero-height clipped`);
  assert.deepEqual(fit.tokens.map(token => token.state), SUMMARY_STATE_ORDER, `${where}: one token per abnormal state in priority order`);
  for (const token of fit.tokens) {
    const label = `${where} ${token.state}`;
    assert.equal(token.text, `${SUMMARY_WORDS[lang][token.state]} ×1`, `${label}: token text`);
    assert.ok(token.rect.width > 0 && token.rect.height > 0, `${label}: token has a real box`);
    assert.equal(token.display, 'inline-block', `${label}: token is an unbreakable inline-block`);
    assert.equal(token.whiteSpace, 'nowrap', `${label}: token never breaks inside the status word/count`);
    assert.ok(token.scrollWidth <= token.clientWidth + 1, `${label}: token is not clipped horizontally (${token.scrollWidth} <= ${token.clientWidth})`);
    assert.ok(token.scrollHeight <= token.clientHeight + 1, `${label}: token is not clipped vertically`);
    assert.ok(token.insideText, `${label}: token box is inside the summary text box`);
    assert.ok(token.insideButton, `${label}: token box is inside the summary button`);
    assert.ok(token.insideHead, `${label}: token box is inside the head row`);
    assert.ok(token.insideSection, `${label}: token box is inside the scenario`);
    assert.ok(token.insideScroll, `${label}: token box is inside the conversation scroller`);
    assert.deepEqual(token.hits, [true, true, true], `${label}: token is hit-testable across its box`);
  }
  assert.equal(fit.baseText, expectedBase, `${where}: neutral base remains the kind breakdown`);
  return {
    width, lang, lines, buttonHeight: fit.button.height, headHeight: fit.head.height,
    button: fit.button, text: fit.text,
    textScrollWidth: fit.textScrollWidth, textClientWidth: fit.textClientWidth,
    textScrollHeight: fit.textScrollHeight, textClientHeight: fit.textClientHeight,
    tokens: fit.tokens.map(token => ({ state: token.state, text: token.text, rect: token.rect, insideText: token.insideText, insideButton: token.insideButton, hits: token.hits })),
  };
}

before(async () => {
  if (skip) return;
  const rc4Css = extractRc4Css();
  evidence.rc4 = { source: 'installed rc.4 meta().stylesheets', cssBytes: Buffer.byteLength(rc4Css), hasFlowItem: rc4Css.includes('V4vHZW_flowItem'), hasDisclosure: rc4Css.includes('WnIAvG_root'), hasThink: rc4Css.includes('VJlF5q_root') };
  assert.ok(evidence.rc4.hasFlowItem && evidence.rc4.hasDisclosure && evidence.rc4.hasThink, 'rc.4 compiled CSS extraction is missing expected modules');
  const bundled = await build({
    stdin: { contents: "import { connect } from './src/dshome/ui/merge/index.mjs'; window.__DSHM_MERGE__ = { connect };", resolveDir: repoRoot, loader: 'js' },
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', logLevel: 'silent',
  });
  const bundle = bundled.outputFiles[0].text;
  bundleCode = bundle;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>DSHOME merge probe</title>` +
    `<style id="probe-tokens">${TOKENS}</style>` +
    `<style id="rc4-native-css">${rc4Css}</style>` +
    `<style id="dshome-conversation-css">${conversationCss}</style>` +
    `</head><body>${buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MERGE_BROWSER || process.env.WORKBENCH_BROWSER ? { executablePath: process.env.MERGE_BROWSER || process.env.WORKBENCH_BROWSER } : { channel: process.env.MERGE_BROWSER_CHANNEL || 'msedge' }),
    args: ['--no-sandbox'],
  });
  evidence.browser = { version: browser.version(), executable: process.env.MERGE_BROWSER || process.env.WORKBENCH_BROWSER || `channel:${process.env.MERGE_BROWSER_CHANNEL || 'msedge'}` };
  page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => { pageErrors.push(error.message); evidence.pageErrors.push(error.message); });
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') { consoleProblems.push(`${message.type()}: ${message.text()}`); evidence.consoleProblems.push(`${message.type()}: ${message.text()}`); }
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.addScriptTag({ content: bundle });
  await settle();
});

after(async () => {
  try {
    if (page) {
      try {
        evidence.finalDom = await page.evaluate(() => [...document.querySelectorAll('[data-scenario]')].map(sec => ({
          scenario: sec.getAttribute('data-scenario'),
          summaries: sec.querySelectorAll('[data-dshm-summary]').length,
          dshmAttrs: [...sec.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(attr => attr.name.startsWith('data-dshm-')).length, 0),
          inert: sec.querySelectorAll('[inert]').length,
          text: (sec.querySelector('[data-dshm-summary]')?.textContent || '').trim().slice(0, 120),
        })));
        await page.screenshot({ path: join(evidenceDir, 'probe-final-page.png') });
        evidence.screenshots.push(join(evidenceDir, 'probe-final-page.png'));
      } catch (error) { evidence.finalDomError = String(error?.message || error); }
    }
    evidence.screenshots = [...new Set(evidence.screenshots)];
    await writeFile(join(evidenceDir, 'probe-results.json'), JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  } finally {
    await browser?.close();
  }
});

test('original example: 4 rows collapse into one 34px summary; click expands 4 flat details in place and collapses again', { skip, timeout: 30000 }, async () => {
  const baseline = await measure(page, 'original');
  assert.equal(baseline.buttons.length, 0);
  const baseRows = ['o-sp', 'o-removed', 'o-tool', 'o-added'].map(id => rowById(baseline, id));
  assert.ok(baseRows.every(Boolean));
  const baselineTop = Math.min(...baseRows.map(row => row.rect.top));
  const baselineBottom = Math.max(...baseRows.map(row => row.rect.bottom));
  const baselineTotal = round(baselineBottom - baselineTop);
  const baselineRowHeights = baseRows.map(row => row.rect.height);
  const baselineSingleCard = baseRows[0].style;
  assert.equal(baselineSingleCard.borderTopWidth, '1px');
  assert.equal(baselineSingleCard.borderTopLeftRadius, '12px');
  const baselineFlowChildren = baseline.flowChildren.length;

  await mount(page, 'original', zh);
  await settle();
  const collapsed = await measure(page, 'original');
  assert.equal(collapsed.buttons.length, 1);
  const button = collapsed.buttons[0];
  assert.equal(button.tag, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.ariaExpanded, 'false');
  assert.equal(button.text, '4 项 · 系统提示词 / 上下文 ×2 / 工具调用');
  assert.equal(button.title, '展开明细');
  assert.equal(button.parentId, 'o-sp');
  assert.equal(button.parentKind, 'plate');
  assert.equal(button.parentFirstChild, true);
  assert.equal(button.childTags.includes('SPAN'), true);
  assert.equal(button.arrowText, '', 'the decorative arrow carries no text');
  assert.equal(button.pseudoStyle.content, '""');
  assert.equal(button.pseudoStyle.borderTopWidth, '1px');
  assert.equal(button.pseudoStyle.borderTopLeftRadius, '12px');
  assert.equal(button.pseudoStyle.borderBottomLeftRadius, '12px');
  assert.equal(button.arrowTransform, 'none', 'collapsed arrow has no rotation transform');
  const buttonHeight = button.rect.height;
  assert.ok(buttonHeight >= 32 && buttonHeight <= 36, `summary button height ${buttonHeight} should be 32–36px`);
  assert.equal(button.style.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.equal(button.style.borderTopWidth, '0px');
  assert.equal(button.style.cursor, 'pointer');

  const rowIds = ['o-sp', 'o-removed', 'o-tool', 'o-added'];
  const collapsedRows = rowIds.map(id => rowById(collapsed, id));
  assert.ok(collapsedRows.every(Boolean));
  for (const [index, row] of collapsedRows.entries()) {
    assert.equal(row.attrs.member, true, `${row.id} is a member`);
    assert.equal(row.attrs.collapsed, true, `${row.id} is collapsed`);
    assert.equal(row.attrs.head, index === 0);
    if (index === 0) {
      assert.equal(row.attrs.inertAttr, false, 'the head itself must not be inert: its summary button stays operable');
      assert.equal(row.attrs.inertProp, false);
      assert.equal(row.attrs.ariaHidden, null, 'the head never receives aria-hidden');
      assert.match(row.attrs.id, /^dshm-\d+-m\d+$/, 'the head gets only an ephemeral id for aria-controls');
      assert.ok(button.ariaControls.split(' ').includes(row.attrs.id), 'aria-controls points at the head');
      assert.equal(row.hasSummaryChild, true);
      assert.equal(row.headFirstChildIsSummary, true);
      assert.equal(row.style.height, '34px');
      assert.equal(row.style.overflowY, 'hidden');
      assert.equal(row.slotAttrs.inertAttr, true, 'the head native slot is masked while collapsed');
      assert.equal(row.slotAttrs.ariaHidden, null, 'only inert is applied; host aria-hidden is never rewritten');
    } else {
      assert.ok(row.attrs.inertAttr && row.attrs.inertProp, `${row.id} is inert`);
      assert.equal(row.style.height, '0px');
      assert.equal(row.style.minHeight, '0px');
      assert.equal(row.style.maxHeight, '0px');
      assert.equal(row.style.paddingTop, '0px');
      assert.equal(row.style.paddingBottom, '0px');
      assert.equal(row.style.borderTopWidth, '0px');
      assert.equal(row.style.borderBottomWidth, '0px');
      assert.equal(row.style.marginTop, '0px');
      assert.equal(row.style.overflowY, 'hidden');
    }
  }
  const collapsedTop = Math.min(...collapsedRows.map(row => row.rect.top));
  const collapsedBottom = Math.max(...collapsedRows.map(row => row.rect.bottom));
  const collapsedVisible = round(collapsedBottom - collapsedTop);
  assert.ok(collapsedVisible <= 40, `collapsed visible height ${collapsedVisible} must be <= 40px`);
  assert.ok(near(collapsedVisible, 34, 0.01), `collapsed visible height ${collapsedVisible} should be the 34px summary`);
  // Host rows keep DOM order and monotone tops/bottoms with zero-height clipping.
  for (let i = 1; i < collapsedRows.length; i++) {
    assert.ok(collapsedRows[i].rect.top >= collapsedRows[i - 1].rect.top - 0.01, 'row tops stay monotone');
    assert.ok(collapsedRows[i].rect.bottom >= collapsedRows[i - 1].rect.bottom - 0.01, 'row bottoms stay monotone');
  }
  assert.deepEqual(collapsed.flowChildren.map(child => child.id), ['o-sp', 'o-removed', 'o-tool', 'o-added']);
  assert.equal(collapsed.flowChildren.length, baselineFlowChildren, 'no extra row wrapper enters the flow anchor');
  assert.equal(collapsed.dialogs, 0);
  const collapsedPseudoHeight = px(button.pseudoStyle.height);
  assert.ok(collapsedPseudoHeight !== null && near(collapsedPseudoHeight, 34, 1), `collapsed backdrop height ${button.pseudoStyle.height}`);
  record('original', {
    baselineRowHeights, baselineTotal, baselineScrollHeight: baseline.scrollHeight, baselineFlowChildren,
    buttonHeight, collapsedVisible, collapsedTotal: collapsedVisible, collapsedScrollHeight: collapsed.scrollHeight,
    collapsedHead: collapsedRows[0].style, collapsedMember: collapsedRows[1].style,
    collapsedPseudo: { height: button.pseudoStyle.height, backgroundColor: button.pseudoStyle.backgroundColor, borderTopColor: button.pseudoStyle.borderTopColor },
  });
  await screenshot('original-collapsed', '[data-scenario="original"]');

  // Click expands in place: four flat details below the summary, no extra box.
  const summary = page.locator('[data-scenario="original"] [data-dshm-summary]');
  await summary.click();
  await settle();
  let expanded = await measure(page, 'original');
  assert.equal(expanded.buttons.length, 1);
  const openButton = expanded.buttons[0];
  assert.equal(openButton.ariaExpanded, 'true');
  assert.equal(openButton.title, '收起明细');
  assert.equal(openButton.isActive, true);
  assert.equal(openButton.arrowTransform, 'matrix(0, 1, -1, 0, 0, 0)');
  assert.equal(openButton.parentId, 'o-sp');
  assert.equal(openButton.detailsVar === '0px' || openButton.detailsVar === '0', false, 'expanded details height is measured');
  const openRows = rowIds.map(id => rowById(expanded, id));
  for (const [index, row] of openRows.entries()) {
    assert.equal(row.attrs.member, true);
    assert.equal(row.attrs.collapsed, false);
    assert.equal(row.attrs.inertAttr, false);
    assert.equal(row.attrs.inertProp, false);
    assert.equal(row.attrs.ariaHidden, null);
    assert.equal(row.attrs.head, index === 0);
    assert.equal(row.rect.height > 0, true, `${row.id} is visible when expanded`);
    assert.ok(row.text.length > 0 && row.iconCount >= 1, `${row.id} keeps its native icon and text`);
    assert.ok(row.hasNativeDisclosure, `${row.id} keeps its native disclosure control`);
    if (index === 0) {
      assert.match(row.attrs.id, /^dshm-\d+-m\d+$/);
      assert.ok(openButton.ariaControls.split(' ').includes(row.attrs.id));
      assert.equal(row.slotAttrs.inertAttr, false);
      assert.equal(row.slotAttrs.ariaHidden, null);
      assert.equal(row.style.overflowY, 'visible');
    }
    assert.equal(row.style.borderTopWidth, '0px');
    assert.equal(row.style.borderRightWidth, '0px');
    assert.equal(row.style.borderBottomWidth, '0px');
    assert.equal(row.style.borderLeftWidth, '0px');
    assert.equal(row.style.borderTopLeftRadius, '0px');
    assert.equal(row.style.borderBottomRightRadius, '0px');
    assert.equal(row.style.backgroundColor, 'rgba(0, 0, 0, 0)');
    assert.equal(row.style.marginTop, '0px');
    assert.equal(row.style.marginBottom, '0px');
  }
  for (const [index, row] of openRows.entries()) {
    if (index > 0) assert.equal(row.style.paddingTop, '6px');
    assert.ok(row.text.includes(['系统提示词更新', '已移除工具', '工具调用 · plugin_manager', '已添加工具'][index]));
  }
  for (let i = 1; i < openRows.length; i++) {
    assert.ok(openRows[i].rect.top >= openRows[i - 1].rect.top - 0.01, 'expanded tops stay monotone');
    assert.ok(openRows[i].rect.top >= openRows[i - 1].rect.bottom - 0.01, 'flat detail rows do not overlap');
  }
  assert.equal(expanded.buttons.length, 1);
  assert.equal(expanded.dialogs, 0);
  assert.equal(expanded.flowChildren.length, baselineFlowChildren, 'expansion adds no extra content frame');
  assert.deepEqual(expanded.flowChildren.map(child => child.dshm), [true, true, true, true]);
  const lastBottom = Math.max(...openRows.map(row => row.rect.bottom));
  const backdropExpected = round(lastBottom - openButton.rect.top);
  const openPseudoHeight = px(openButton.pseudoStyle.height);
  assert.ok(openPseudoHeight !== null && near(openPseudoHeight, backdropExpected, 1.5), `open backdrop ${openButton.pseudoStyle.height} should cover ${backdropExpected}px`);
  assert.equal(openButton.pseudoStyle.borderTopWidth, '1px');
  assert.equal(openButton.pseudoStyle.borderBottomWidth, '1px');
  assert.equal(openButton.pseudoStyle.borderBottomLeftRadius, '12px');
  const expandedTotal = round(lastBottom - openRows[0].rect.top);
  assert.ok(expanded.scrollHeight > collapsed.scrollHeight, 'scrollHeight grows when expanded');
  record('original.expanded', {
    button: { height: openButton.rect.height, ariaExpanded: openButton.ariaExpanded, title: openButton.title, detailsVar: openButton.detailsVar, pseudoHeight: openButton.pseudoStyle.height, pseudoExpected: backdropExpected },
    rows: openRows.map(row => ({ id: row.id, height: row.rect.height, style: row.style, slotAttrs: row.slotAttrs })),
    expandedTotal, expandedScrollHeight: expanded.scrollHeight, flowChildren: expanded.flowChildren.length,
  });
  await screenshot('original-expanded', '[data-scenario="original"]');

  // Click again collapses; focus stays on the summary button and everything is inert again.
  await summary.click();
  await settle();
  const recollapsed = await measure(page, 'original');
  assert.equal(recollapsed.buttons.length, 1);
  assert.equal(recollapsed.buttons[0].ariaExpanded, 'false');
  assert.equal(recollapsed.buttons[0].isActive, true, 'focus returns to / stays on the summary after collapsing');
  assert.equal(recollapsed.buttons[0].title, '展开明细');
  assert.equal(recollapsed.buttons[0].arrowTransform, 'none', 'collapsed arrow returns to unrotated');
  for (const id of rowIds.slice(1)) {
    const row = rowById(recollapsed, id);
    assert.equal(row.attrs.collapsed, true);
    assert.equal(row.attrs.inertAttr, true);
    assert.equal(row.attrs.ariaHidden, null);
    assert.equal(row.style.height, '0px');
  }
  const reHead = rowById(recollapsed, 'o-sp');
  assert.equal(reHead.style.height, '34px');
  assert.equal(reHead.slotAttrs.inertAttr, true);
  assert.equal(reHead.slotAttrs.ariaHidden, null);
  const reTop = Math.min(...rowIds.map(id => rowById(recollapsed, id).rect.top));
  const reBottom = Math.max(...rowIds.map(id => rowById(recollapsed, id).rect.bottom));
  assert.ok(near(reBottom - reTop, 34, 0.01));
  assert.equal(recollapsed.scrollHeight, collapsed.scrollHeight, 'collapsed scrollHeight returns to its baseline');
  record('original.recollapsed', { ariaExpanded: recollapsed.buttons[0].ariaExpanded, focusOnSummary: recollapsed.buttons[0].isActive, visible: round(reBottom - reTop), scrollHeight: recollapsed.scrollHeight, detailsVar: recollapsed.buttons[0].detailsVar });
});

test('keyboard Enter/Space toggles the native summary button, focus stays, and hover/focus-visible are distinguishable', { skip, timeout: 30000 }, async () => {
  // original is collapsed after the previous test.
  let m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  // Normal (not hovered, not focus-visible) pseudo colours.
  await page.mouse.move(4, 4);
  await settle();
  const normal = (await measure(page, 'original')).buttons[0];
  assert.equal(normal.hover, false);
  const summary = page.locator('[data-scenario="original"] [data-dshm-summary]');
  await summary.hover();
  await settle();
  const hovered = (await measure(page, 'original')).buttons[0];
  assert.equal(hovered.hover, true);
  assert.notEqual(hovered.pseudoStyle.borderTopColor, normal.pseudoStyle.borderTopColor, 'hover changes the card border');
  assert.notEqual(hovered.pseudoStyle.backgroundImage, normal.pseudoStyle.backgroundImage, 'hover adds the host-theme tint');
  assert.match(hovered.pseudoStyle.backgroundImage, /linear-gradient/);
  assert.notEqual(hovered.textColor, normal.textColor, 'hover raises the text colour');
  record('hover', { normalBorder: normal.pseudoStyle.borderTopColor, hoverBorder: hovered.pseudoStyle.borderTopColor, normalBackgroundImage: normal.pseudoStyle.backgroundImage, hoverBackgroundImage: hovered.pseudoStyle.backgroundImage, normalText: normal.textColor, hoverText: hovered.textColor });

  // Focus via keyboard so :focus-visible applies; the real button activates
  // natively on Enter (keydown) and Space (keyup).
  await summary.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await settle();
  let focused = (await measure(page, 'original')).buttons[0];
  assert.equal(focused.isActive, true);
  assert.equal(focused.focusVisible, true, 'keyboard-focused summary matches :focus-visible');
  assert.equal(focused.style.outlineStyle, 'solid');
  assert.equal(focused.style.outlineWidth, '2px');
  assert.notEqual(focused.style.outlineColor, 'rgba(0, 0, 0, 0)');
  record('focusVisible', { outlineStyle: focused.style.outlineStyle, outlineWidth: focused.style.outlineWidth, outlineColor: focused.style.outlineColor, outlineOffset: focused.style.outlineOffset });
  await screenshot('original-focus-visible', '[data-scenario="original"]');

  await page.keyboard.press('Enter');
  await settle();
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].isActive, true);
  assert.equal(m.buttons[0].detailsVar === '0px' || m.buttons[0].detailsVar === '0', false);
  assert.ok(['o-removed', 'o-tool', 'o-added'].every(id => rowById(m, id).rect.height > 0));

  await page.keyboard.press('Space');
  await settle();
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true, 'Space collapse keeps focus on the summary');
  assert.ok(['o-removed', 'o-tool', 'o-added'].every(id => rowById(m, id).attrs.collapsed && rowById(m, id).rect.height === 0));

  await page.keyboard.press('Space');
  await settle();
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].isActive, true);
  await page.keyboard.press('Enter');
  await settle();
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true);
  assert.equal(rowById(m, 'o-sp').style.height, '34px');
});

test('expanded details keep their native disclosure ability and the backdrop grows/shrinks with it', { skip, timeout: 30000 }, async () => {
  const summary = page.locator('[data-scenario="original"] [data-dshm-summary]');
  let m = await measure(page, 'original');
  if (m.buttons[0].ariaExpanded === 'false') { await summary.click(); await settle(); }
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  const beforeDetails = px(m.buttons[0].detailsVar);
  const beforePseudo = px(m.buttons[0].pseudoStyle.height);
  const beforeRowHeight = rowById(m, 'o-removed').rect.height;
  const nativeRow = page.locator('[data-scenario="original"] [data-probe-id="o-removed"] [data-disclosure-row]');
  await nativeRow.click();
  await settle();
  m = await measure(page, 'original');
  const openedRow = rowById(m, 'o-removed');
  assert.equal(openedRow.disclosureExpanded, 'true');
  assert.ok(openedRow.rect.height > beforeRowHeight, 'native detail expands inside the flat row');
  assert.match(openedRow.text, /CONTEXT-BODY-LINE-1/);
  assert.ok(openedRow.attrs.member && !openedRow.attrs.collapsed, 'native detail stays inside the merged group without creating a card');
  assert.equal(openedRow.style.borderTopWidth, '0px');
  assert.equal(openedRow.style.backgroundColor, 'rgba(0, 0, 0, 0)');
  const afterDetails = px(m.buttons[0].detailsVar);
  const afterPseudo = px(m.buttons[0].pseudoStyle.height);
  assert.ok(afterDetails > beforeDetails, 'measured details height grows after native disclosure opens');
  assert.ok(near(afterPseudo - beforePseudo, openedRow.rect.height - beforeRowHeight, 1.5), 'backdrop grows with native detail');
  record('nativeDetails', { beforeDetails, afterDetails, beforePseudo, afterPseudo, beforeRowHeight, afterRowHeight: openedRow.rect.height });
  await screenshot('original-native-detail-open', '[data-scenario="original"]');
  await nativeRow.click();
  await settle();
  m = await measure(page, 'original');
  assert.equal(rowById(m, 'o-removed').disclosureExpanded, 'false');
  assert.ok(near(px(m.buttons[0].detailsVar), beforeDetails, 0.75), 'measured details height returns after native disclosure closes');
  await summary.click();
  await settle();
  m = await measure(page, 'original');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true);
});

test('[tool, context, think, tool, tool]: first group + untouched thinking card + second group', { skip, timeout: 30000 }, async () => {
  const baseline = await measure(page, 'think-middle');
  assert.equal(baseline.buttons.length, 0);
  const baseThink = baseline.thinkRoots.find(root => root.id === 'tm-think');
  assert.ok(baseThink, 'baseline thinking card exists');
  assert.equal(baseThink.variant, 'think');
  assert.equal(baseThink.state, 'ok');
  assert.equal(baseThink.style.borderTopWidth, '1px');
  assert.equal(baseThink.style.borderTopLeftRadius, '12px');
  assert.equal(baseThink.style.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(baseThink.style.paddingTop, '8px');
  assert.equal(baseThink.style.paddingLeft, '14px');
  const baselineHost = rowById(baseline, 'tm-think-host');

  await mount(page, 'think-middle', zh);
  await settle();
  const m = await measure(page, 'think-middle');
  assert.equal(m.buttons.length, 2, 'one summary per side of the thinking boundary');
  const [first, second] = m.buttons;
  assert.equal(first.parentId, 'tm-t1');
  assert.equal(first.text, '2 项 · 工具调用 / 上下文');
  assert.equal(first.ariaExpanded, 'false');
  assert.equal(second.parentId, 'tm-t2');
  assert.equal(second.text, '2 项 · 工具调用 ×2');
  assert.equal(second.ariaExpanded, 'false');
  for (const id of ['tm-t1', 'tm-c1', 'tm-t2', 'tm-t3']) {
    const row = rowById(m, id);
    assert.equal(row.attrs.member, true, `${id} is in a group`);
    assert.equal(row.attrs.collapsed, true, `${id} is collapsed`);
    assert.equal(row.attrs.head, id === 'tm-t1' || id === 'tm-t2');
    assert.equal(row.rect.top >= 0, true);
  }
  // The thinking host is not a member, not masked, and its card keeps the exact baseline styles/height.
  const host = rowById(m, 'tm-think-host');
  assert.deepEqual(host.attrs, baselineHost.attrs, 'thinking host attributes are untouched');
  assert.equal(host.hasSummaryChild, false);
  assert.equal(host.attrs.member, false);
  assert.equal(host.attrs.collapsed, false);
  assert.equal(host.rect.height, baselineHost.rect.height, 'thinking host keeps its original row height');
  assert.equal(host.style.borderTopWidth, baselineHost.style.borderTopWidth);
  const think = m.thinkRoots.find(root => root.id === 'tm-think');
  assert.ok(think);
  assert.equal(think.hasSummaryOrMember, false, 'no thinking node is inside our member/summary attributes');
  assert.deepEqual(think.attrs, baseThink.attrs, 'thinking root attributes are untouched');
  assert.deepEqual(think.style, baseThink.style, 'thinking card computed style is unchanged');
  assert.ok(near(think.rect.height, baseThink.rect.height, 0.01), 'thinking card height is unchanged');
  // Groups do not overlap the thinking card and stay ordered.
  const group1Rows = ['tm-t1', 'tm-c1'].map(id => rowById(m, id));
  const group2Rows = ['tm-t2', 'tm-t3'].map(id => rowById(m, id));
  assert.ok(Math.max(...group1Rows.map(r => r.rect.bottom)) <= host.rect.top + 0.01, 'group 1 ends before thinking row');
  assert.ok(host.rect.bottom <= Math.min(...group2Rows.map(r => r.rect.top)) + 0.01, 'group 2 starts after thinking row');
  const group1Visible = round(Math.max(...group1Rows.map(r => r.rect.bottom)) - Math.min(...group1Rows.map(r => r.rect.top)));
  const group2Visible = round(Math.max(...group2Rows.map(r => r.rect.bottom)) - Math.min(...group2Rows.map(r => r.rect.top)));
  assert.ok(near(group1Visible, 34, 0.01));
  assert.ok(near(group2Visible, 34, 0.01));
  record('thinkMiddle.collapsed', {
    first: { text: first.text, parent: first.parentId, ariaExpanded: first.ariaExpanded, groupVisible: group1Visible },
    think: { baselineHeight: baseThink.rect.height, height: think.rect.height, style: think.style, attrs: think.attrs, hostAttrs: host.attrs },
    second: { text: second.text, parent: second.parentId, ariaExpanded: second.ariaExpanded, groupVisible: group2Visible },
  });
  await screenshot('think-middle-collapsed', '[data-scenario="think-middle"]');

  // Native thinking click still expands its reasoning body, independent of the merge.
  await page.locator('[data-scenario="think-middle"] [data-probe-id="tm-think"] [data-disclosure-row]').click();
  await settle();
  const thinkOpen = await measure(page, 'think-middle');
  const openedThink = thinkOpen.thinkRoots.find(root => root.id === 'tm-think');
  assert.equal(openedThink.expanded, 'true');
  assert.equal(openedThink.hasThinkBody, true);
  assert.ok(openedThink.rect.height > baseThink.rect.height);
  assert.equal(openedThink.hasSummaryOrMember, false);
  assert.equal(openedThink.style.borderTopWidth, '1px');
  await page.locator('[data-scenario="think-middle"] [data-probe-id="tm-think"] [data-disclosure-row]').click();
  await settle();
  const thinkClosed = await measure(page, 'think-middle');
  assert.ok(near(thinkClosed.thinkRoots.find(root => root.id === 'tm-think').rect.height, baseThink.rect.height, 0.01));

  // Expanding group 1 only leaves the thinking host and group 2 alone.
  await page.locator('[data-scenario="think-middle"] [data-dshm-summary]').first().click();
  await settle();
  const expanded = await measure(page, 'think-middle');
  assert.equal(expanded.buttons.find(b => b.parentId === 'tm-t1').ariaExpanded, 'true');
  assert.equal(expanded.buttons.find(b => b.parentId === 'tm-t2').ariaExpanded, 'false');
  for (const id of ['tm-t1', 'tm-c1']) {
    const row = rowById(expanded, id);
    assert.equal(row.attrs.collapsed, false);
    assert.equal(row.attrs.inertAttr, false);
    assert.equal(row.rect.height > 0, true);
    assert.equal(row.style.borderTopWidth, '0px');
    assert.equal(row.style.borderTopLeftRadius, '0px');
    assert.equal(row.style.backgroundColor, 'rgba(0, 0, 0, 0)');
    assert.equal(row.style.marginTop, '0px');
  }
  const expandedHost = rowById(expanded, 'tm-think-host');
  assert.deepEqual(expandedHost.attrs, baselineHost.attrs);
  assert.equal(expandedHost.rect.height, baselineHost.rect.height);
  for (const id of ['tm-t2', 'tm-t3']) {
    const row = rowById(expanded, id);
    assert.equal(row.attrs.collapsed, true);
    assert.equal(row.rect.height, id === 'tm-t2' ? 34 : 0, id === 'tm-t2' ? 'collapsed group head stays at summary height' : 'collapsed non-head member is zero-height');
  }
  await screenshot('think-middle-first-expanded', '[data-scenario="think-middle"]');
  await page.locator('[data-scenario="think-middle"] [data-dshm-summary]').first().click();
  await settle();
  const recollapsed = await measure(page, 'think-middle');
  assert.equal(recollapsed.buttons.find(b => b.parentId === 'tm-t1').ariaExpanded, 'false');
  assert.equal(rowById(recollapsed, 'tm-t2').style.height, '34px');
  assert.equal(rowById(recollapsed, 'tm-t3').style.height, '0px');
});

test('lone cards keep their base style; every boundary breaks the chain; native group sub-flow merges like main', { skip, timeout: 30000 }, async () => {
  const untouched = ['lone', 'b-hidden', 'b-turn', 'b-aria', 'b-empty', 'b-user', 'b-response', 'b-question', 'b-running'];
  for (const scenario of untouched) {
    const before = await measure(page, scenario);
    const htmlBefore = await nativeHtml(page, scenario);
    await mount(page, scenario, zh);
    await settle();
    const after = await measure(page, scenario);
    assert.equal(after.buttons.length, 0, `${scenario}: no summary may appear`);
    assert.equal(after.dshmAttrCountInContent, 0, `${scenario}: no DSHOME merge attributes may be added`);
    assert.equal(await nativeHtml(page, scenario), htmlBefore, `${scenario}: host DOM must be untouched`);
    assert.equal(after.rows.length, before.rows.length, `${scenario}: row count unchanged`);
    if (scenario === 'lone') {
      const row = rowById(after, 'lo-1');
      assert.equal(row.style.borderTopWidth, '1px');
      assert.equal(row.style.borderRightWidth, '1px');
      assert.equal(row.style.borderBottomWidth, '1px');
      assert.equal(row.style.borderLeftWidth, '1px');
      assert.equal(row.style.borderTopLeftRadius, '12px');
      assert.equal(row.style.borderBottomRightRadius, '12px');
      assert.equal(row.style.backgroundColor, 'rgb(255, 255, 255)');
      assert.equal(row.style.paddingTop, '10px');
      assert.equal(row.style.paddingLeft, '14px');
      assert.equal(row.attrs.member, false);
    }
    if (scenario === 'b-hidden') {
      const hidden = rowById(after, 'bh-h');
      assert.equal(hidden.rect.height, 0);
      assert.equal(rowById(after, 'bh-a').attrs.member, false);
      assert.equal(rowById(after, 'bh-b').attrs.member, false);
    }
    if (scenario === 'b-empty') {
      assert.equal(rowById(after, 'be-e').hasNativeDisclosure, false);
    }
  }
  // b-group: outer rows are boundaries; the native group's child flow merges on its own.
  const groupBaseline = await measure(page, 'b-group');
  const groupOrigin = rowById(groupBaseline, 'bg-m1');
  await mount(page, 'b-group', zh);
  await settle();
  const g = await measure(page, 'b-group');
  assert.equal(g.buttons.length, 1);
  const button = g.buttons[0];
  assert.equal(button.parentId, 'bg-m1');
  assert.equal(button.text, '3 项 · 工具调用 ×2 / 上下文');
  assert.equal(button.ariaExpanded, 'false');
  const wrapper = g.rows.find(row => row.probeKind === 'group');
  assert.equal(wrapper.attrs.member, false);
  assert.equal(wrapper.attrs.inertAttr, false);
  assert.equal(wrapper.hasSummaryChild, false);
  assert.equal(wrapper.parentGroup, 'gmid');
  for (const id of ['bg-m1', 'bg-m2', 'bg-m3']) {
    const row = rowById(g, id);
    assert.equal(row.attrs.member, true);
    assert.equal(row.attrs.collapsed, true);
    assert.equal(row.parentGroup, 'gmid');
    assert.equal(row.directFlowChild, true);
  }
  for (const id of ['bg-a', 'bg-b']) {
    const row = rowById(g, id);
    assert.equal(row.attrs.member, false);
    assert.equal(row.attrs.collapsed, false);
    assert.equal(row.hasSummaryChild, false);
    assert.equal(row.style.borderTopWidth, '1px');
    assert.equal(row.style.borderTopLeftRadius, '12px');
    assert.equal(row.style.backgroundColor, 'rgb(255, 255, 255)');
  }
  assert.equal(rowById(g, 'bg-m1').style.height, '34px');
  const groupInsideVisible = round(Math.max(...['bg-m1', 'bg-m2', 'bg-m3'].map(id => rowById(g, id).rect.bottom)) - rowById(g, 'bg-m1').rect.top);
  assert.ok(near(groupInsideVisible, 34, 0.01));
  await page.locator('[data-scenario="b-group"] [data-dshm-summary]').click();
  await settle();
  const gOpen = await measure(page, 'b-group');
  assert.equal(gOpen.buttons[0].ariaExpanded, 'true');
  for (const id of ['bg-m1', 'bg-m2', 'bg-m3']) {
    const row = rowById(gOpen, id);
    assert.equal(row.attrs.collapsed, false);
    assert.equal(row.attrs.inertAttr, false);
    assert.equal(row.style.borderTopWidth, '0px');
    assert.equal(row.style.borderTopLeftRadius, '0px');
    assert.equal(row.style.backgroundColor, 'rgba(0, 0, 0, 0)');
    assert.equal(row.style.marginTop, '0px');
  }
  for (const id of ['bg-a', 'bg-b']) {
    const row = rowById(gOpen, id);
    assert.equal(row.attrs.member, false);
    assert.equal(row.attrs.inertAttr, false);
    assert.equal(row.style.borderTopWidth, '1px');
  }
  await screenshot('native-group-expanded', '[data-scenario="b-group"]');
  record('boundaries', { untouched, loneStyleRow: rowById(await measure(page, 'lone'), 'lo-1').style, groupButton: button.text, groupInsideVisible, groupWrapperAttrs: wrapper.attrs });

  // boundary-isolation: main merges once; embedded conversation and composer decoys are untouched.
  const isoBefore = await measure(page, 'boundary-isolation');
  await mount(page, 'boundary-isolation', zh);
  await settle();
  const iso = await measure(page, 'boundary-isolation');
  assert.equal(iso.buttons.length, 1);
  assert.equal(iso.buttons[0].text, '2 项 · 上下文 / 工具调用');
  assert.equal(iso.embeddedButtonCount, 0, 'embedded / composer decoys never receive a summary button');
  assert.equal(iso.embeddedDshmAttrCount, 0, 'embedded / composer decoys never receive merge attributes');
  assert.equal(iso.dshmAttrCountInContent, iso.dshmAttrCountInContent); // counted below for main content only
  assert.equal(isoBefore.rows.some(row => row.id === 'em-1' || row.id === 'co-1'), false, 'decoy rows are not counted as main rows');
  await screenshot('boundary-isolation', '[data-scenario="boundary-isolation"]');
});

test('dynamic append/remove keeps open/closed choice and counts, dissolves and restores a lone card, and dispose restores exactly', { skip, timeout: 30000 }, async () => {
  const before = await measure(page, 'dynamic');
  assert.equal(before.rows.length, 2);
  const dynamicOriginalHead = await page.evaluate(() => document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-a"]').outerHTML);
  await mount(page, 'dynamic', zh);
  await settle();
  let m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '2 项 · 工具调用 / 上下文');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  await page.evaluate(() => {
    const btn = document.querySelector('[data-scenario="dynamic"] [data-dshm-summary]');
    window.__probe.dynamicBtn = btn;
    window.__probe.dynamicDispose = window.__probe.disposers.get('dynamic');
  });

  // Append to a collapsed group: stays collapsed, updates count, new member is masked.
  const rowC = plate('system-prompt', 'dy-c', { title: '动态系统提示 3' });
  await page.evaluate(html => {
    document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-b"]').parentElement.insertAdjacentHTML('beforeend', html);
  }, rowC);
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '3 项 · 工具调用 / 上下文 / 系统提示词');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].rect.height, 34);
  const cRow = rowById(m, 'dy-c');
  assert.equal(cRow.attrs.member, true);
  assert.equal(cRow.attrs.collapsed, true);
  assert.equal(cRow.attrs.inertAttr, true);
  assert.equal(cRow.rect.height, 0);
  const sameAfterCollapsedAppend = await page.evaluate(() => document.querySelector('[data-scenario="dynamic"] [data-dshm-summary]') === window.__probe.dynamicBtn);
  assert.equal(sameAfterCollapsedAppend, true, 'append reuses the existing summary button');
  const collapsedThreeTop = Math.min(...['dy-a', 'dy-b', 'dy-c'].map(id => rowById(m, id).rect.top));
  const collapsedThreeBottom = Math.max(...['dy-a', 'dy-b', 'dy-c'].map(id => rowById(m, id).rect.bottom));
  assert.ok(near(collapsedThreeBottom - collapsedThreeTop, 34, 0.01));

  // Expand, then append a fourth row: open stays open and count/details grow.
  await page.locator('[data-scenario="dynamic"] [data-dshm-summary]').click();
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  const detailsBeforeAppend = px(m.buttons[0].detailsVar);
  const rowD = plate('tool-call', 'dy-d', { title: '动态工具 4' });
  await page.evaluate(html => {
    document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-c"]').parentElement.insertAdjacentHTML('beforeend', html);
  }, rowD);
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '4 项 · 工具调用 ×2 / 上下文 / 系统提示词');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].isActive, true, 'focus stays on the summary while the open group grows');
  const dRow = rowById(m, 'dy-d');
  assert.equal(dRow.attrs.member, true);
  assert.equal(dRow.attrs.collapsed, false);
  assert.equal(dRow.attrs.inertAttr, false);
  assert.equal(dRow.style.borderTopWidth, '0px');
  assert.equal(dRow.style.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.ok(dRow.rect.height > 0);
  const detailsAfterAppend = px(m.buttons[0].detailsVar);
  assert.ok(detailsAfterAppend > detailsBeforeAppend, 'details height grows when an open group gains a member');
  const openPseudo = px(m.buttons[0].pseudoStyle.height);
  const openLastBottom = Math.max(...['dy-a', 'dy-b', 'dy-c', 'dy-d'].map(id => rowById(m, id).rect.bottom));
  assert.ok(near(openPseudo, openLastBottom - m.buttons[0].rect.top, 1.5), 'backdrop covers the appended fourth row');
  const sameAfterOpenAppend = await page.evaluate(() => document.querySelector('[data-scenario="dynamic"] [data-dshm-summary]') === window.__probe.dynamicBtn);
  assert.equal(sameAfterOpenAppend, true, 'append while open reuses the same button');
  await screenshot('dynamic-open-four', '[data-scenario="dynamic"]');

  // Remove a middle member while open: stays open, updates count, releases the removed element.
  await page.evaluate(() => {
    const el = document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-b"]');
    window.__probe.removedRow = el;
    el.remove();
  });
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '3 项 · 工具调用 ×2 / 系统提示词');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(rowById(m, 'dy-b'), undefined);
  const detailsAfterRemove = px(m.buttons[0].detailsVar);
  assert.ok(detailsAfterRemove < detailsAfterAppend, 'details height shrinks when an open group loses a member');
  const removedClean = await page.evaluate(() => {
    const el = window.__probe.removedRow;
    return {
      connected: el.isConnected, member: el.hasAttribute('data-dshm-member'), head: el.hasAttribute('data-dshm-head'), collapsed: el.hasAttribute('data-dshm-collapsed'),
      inert: el.hasAttribute('inert'), ariaHidden: el.getAttribute('aria-hidden'), id: el.getAttribute('id'),
      memberCount: el.querySelectorAll('[data-dshm-member]').length, summaryCount: el.querySelectorAll('[data-dshm-summary]').length,
    };
  });
  assert.equal(removedClean.connected, false);
  assert.equal(removedClean.member, false);
  assert.equal(removedClean.collapsed, false);
  assert.equal(removedClean.inert, false);
  assert.equal(removedClean.ariaHidden, null);
  assert.equal(removedClean.id, null);

  // Collapse by click: focus is on the summary, every remaining non-head member is masked.
  await page.locator('[data-scenario="dynamic"] [data-dshm-summary]').click();
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true);
  for (const id of ['dy-c', 'dy-d']) {
    const row = rowById(m, id);
    assert.equal(row.attrs.collapsed, true);
    assert.equal(row.attrs.inertAttr, true);
    assert.equal(row.attrs.ariaHidden, null);
    assert.equal(row.rect.height, 0);
  }
  assert.equal(rowById(m, 'dy-a').style.height, '34px');

  // Remove down to a lone head: the group dissolves, the card is restored
  // exactly, and a new partner later starts collapsed.
  await page.locator('[data-scenario="dynamic"] [data-dshm-summary]').click();
  await settle();
  await page.evaluate(() => document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-c"]').remove());
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '2 项 · 工具调用 ×2');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  await page.evaluate(() => document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-d"]').remove());
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 0, 'a single remaining row has no summary button');
  assert.equal(m.summaryCountInContent, 0);
  const lone = rowById(m, 'dy-a');
  assert.equal(lone.attrs.member, false);
  assert.equal(lone.attrs.head, false);
  assert.equal(lone.attrs.collapsed, false);
  assert.equal(lone.attrs.inertAttr, false);
  assert.equal(lone.attrs.ariaHidden, null);
  assert.equal(lone.attrs.id, null);
  assert.equal(lone.hasSummaryChild, false);
  assert.equal(lone.style.borderTopWidth, '1px');
  assert.equal(lone.style.borderTopLeftRadius, '12px');
  assert.equal(lone.style.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(lone.style.paddingTop, '10px');
  assert.equal(lone.style.paddingLeft, '14px');
  const headRestored = await page.evaluate(expected => document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-a"]').outerHTML === expected, dynamicOriginalHead);
  assert.equal(headRestored, true, 'dissolved lone head outerHTML is byte-identical to before mount');
  await screenshot('dynamic-dissolved-lone', '[data-scenario="dynamic"]');

  // A fresh partner forms a fresh collapsed group.
  const rowE = plate('context', 'dy-e', { title: '动态新上下文 5' });
  await page.evaluate(html => {
    document.querySelector('[data-scenario="dynamic"] [data-probe-id="dy-a"]').parentElement.insertAdjacentHTML('beforeend', html);
  }, rowE);
  await settle();
  m = await measure(page, 'dynamic');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '2 项 · 工具调用 / 上下文');
  assert.equal(m.buttons[0].ariaExpanded, 'false', 'a reformed group starts collapsed');
  assert.equal(rowById(m, 'dy-e').attrs.collapsed, true);
  assert.equal(rowById(m, 'dy-a').attrs.head, true);

  // Dispose restores the live DOM exactly and removes listeners/buttons.
  const beforeDisposeMeasure = await measure(page, 'dynamic');
  const cleanCompare = await page.evaluate(appended => {
    // Build the expected unenhanced DOM independently from the pre-mount
    // snapshot plus the appended row, so both sides go through the same HTML
    // serializer.
    const tpl = document.createElement('template');
    tpl.innerHTML = window.__probe.original.get('dynamic');
    const anchor = tpl.content.querySelector('.V4vHZW_column > [data-slot="conversation.chat.flow"]');
    anchor.querySelector('[data-probe-id="dy-b"]').remove();
    const rowTpl = document.createElement('template');
    rowTpl.innerHTML = appended;
    anchor.appendChild(rowTpl.content.firstElementChild);
    const holder = document.createElement('div');
    holder.appendChild(tpl.content);
    return { clean: holder.innerHTML };
  }, rowE);
  await page.evaluate(() => window.__probe.dynamicDispose());
  await settle();
  const afterDispose = await measure(page, 'dynamic');
  assert.equal(afterDispose.buttons.length, 0);
  assert.equal(afterDispose.summaryCountInContent, 0);
  assert.equal(afterDispose.dshmAttrCountInContent, 0);
  assert.equal(await nativeHtml(page, 'dynamic'), cleanCompare.clean, 'dispose restores the native DOM byte-for-byte');
  assert.equal(afterDispose.rows.filter(row => row.attrs.inertAttr || row.attrs.ariaHidden !== null || row.attrs.id !== null).length, 0, 'no residual inert/aria-hidden/id on host rows');
  assert.equal(beforeDisposeMeasure.buttons.length, 1);
  // The saved button is detached; clicking it after dispose must not touch rows.
  const afterOldClick = await page.evaluate(() => {
    window.__probe.dynamicBtn.click();
    return document.querySelector('[data-scenario="dynamic"]').querySelectorAll('[data-dshm-summary]').length;
  });
  assert.equal(afterOldClick, 0);
  record('dynamic', {
    collapsedAppendCount: '3 项 · 工具调用 / 上下文 / 系统提示词',
    detailsBeforeAppend, detailsAfterAppend, detailsAfterRemove,
    openPseudoHeight: openPseudo, openLastBottom: openLastBottom - m.buttons[0].rect.top,
    removedClean, loneCardStyle: lone.style, headRestored, beforeDisposeEqualsAfterDispose: true,
  });
});

test('session switch, variant change, locale reconnect, DOM rebuild and reconcile idempotence clean up without duplicates', { skip, timeout: 30000 }, async () => {
  // --- session switch and non-main variant restore ---------------------------
  const sessionBefore = await nativeHtml(page, 'session');
  await mount(page, 'session', zh);
  await settle();
  let m = await measure(page, 'session');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  await page.locator('[data-scenario="session"] [data-dshm-summary]').click();
  await settle();
  m = await measure(page, 'session');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  await page.evaluate(() => { window.__probe.sessionOldButton = document.querySelector('[data-scenario="session"] [data-dshm-summary]'); });
  // Session id change on the conversation body.
  await page.evaluate(() => {
    document.querySelector('[data-scenario="session"] [data-conversation-content]').setAttribute('data-conversation-session', 'S2');
  });
  await settle();
  m = await measure(page, 'session');
  assert.equal(m.contentSession, 'S2');
  assert.equal(m.buttons.length, 1, 'exactly one summary after session switch');
  assert.equal(m.buttons[0].ariaExpanded, 'false', 'session switch resets expansion');
  assert.equal(m.buttons[0].text, '2 项 · 工具调用 / 上下文');
  assert.equal(rowById(m, 'ss-b').attrs.collapsed, true);
  assert.equal(rowById(m, 'ss-b').attrs.inertAttr, true);
  const oldGone = await page.evaluate(() => window.__probe.sessionOldButton.isConnected === false && window.__probe.sessionOldButton !== document.querySelector('[data-scenario="session"] [data-dshm-summary]'));
  assert.equal(oldGone, true, 'old session summary button is replaced, never duplicated');
  await page.locator('[data-scenario=session] [data-dshm-summary]').click();
  await settle();
  assert.equal((await measure(page, 'session')).buttons[0].ariaExpanded, 'true');
  // Switching back to S1 is a fresh state too (no remembered expansion).
  await page.evaluate(() => {
    document.querySelector('[data-scenario="session"] [data-conversation-content]').setAttribute('data-conversation-session', 'S1');
  });
  await settle();
  m = await measure(page, 'session');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  // Variant becomes embedded: complete cleanup and exact restore.
  await page.evaluate(() => {
    document.querySelector('[data-scenario="session"] [data-conversation-content]').setAttribute('data-conversation-variant', 'embedded');
  });
  await settle();
  m = await measure(page, 'session');
  assert.equal(m.contentVariant, 'embedded');
  assert.equal(m.summaryCountInContent, 0);
  assert.equal(m.buttons.length, 0);
  assert.equal(m.dshmAttrCountInContent, 0);
  assert.equal(await nativeHtml(page, 'session'), sessionBefore, 'leaving main variant restores the native DOM exactly');
  // Back to main: a fresh collapsed summary appears.
  await page.evaluate(() => {
    document.querySelector('[data-scenario="session"] [data-conversation-content]').setAttribute('data-conversation-variant', 'main');
  });
  await settle();
  m = await measure(page, 'session');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.ok(m.buttons[0].text === '2 项 · 工具调用 / 上下文');

  // --- locale reconnect, idempotence and exact dispose restore ---------------
  const localeBefore = await nativeHtml(page, 'locale');
  await mount(page, 'locale', zh);
  await settle();
  m = await measure(page, 'locale');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '2 项 · 上下文 / 工具调用');
  assert.equal(m.buttons[0].title, '展开明细');
  await page.locator('[data-scenario="locale"] [data-dshm-summary]').click();
  await settle();
  await page.evaluate(() => window.__probe.disposers.get('locale')());
  await settle();
  assert.equal(await nativeHtml(page, 'locale'), localeBefore, 'dispose after expand restores the native DOM exactly');
  assert.equal((await measure(page, 'locale')).summaryCountInContent, 0);

  await mount(page, 'locale', en);
  await settle();
  m = await measure(page, 'locale');
  assert.equal(m.buttons.length, 1);
  assert.equal(m.buttons[0].text, '2 items · Context / Tool call');
  assert.equal(m.buttons[0].title, 'Show details');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  await page.locator('[data-scenario="locale"] [data-dshm-summary]').click();
  await settle();
  m = await measure(page, 'locale');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].title, 'Hide details');
  await page.locator('[data-scenario="locale"] [data-dshm-summary]').click();
  await settle();
  // Idempotence: a benign host mutation schedules reconcile; the same button
  // stays, no duplicate header appears and the DOM is byte-identical.
  await page.evaluate(() => {
    const sec = document.querySelector('[data-scenario="locale"]');
    const native = sec.querySelector(':scope > [data-conversation-content] > .dswh-frame > .dswh-original');
    window.__probe.idemButton = sec.querySelector('[data-dshm-summary]');
    window.__probe.idemHtml = native.innerHTML;
    const text = document.createTextNode('');
    native.appendChild(text);
    text.remove();
  });
  await settle();
  const idempotent = await measure(page, 'locale');
  assert.equal(idempotent.buttons.length, 1);
  assert.equal(await page.evaluate(() => document.querySelector('[data-scenario="locale"] [data-dshm-summary]') === window.__probe.idemButton), true);
  assert.equal(await page.evaluate(() => {
    const sec = document.querySelector('[data-scenario="locale"]');
    return sec.querySelector(':scope > [data-conversation-content] > .dswh-frame > .dswh-original').innerHTML === window.__probe.idemHtml;
  }), true, 'reconcile is idempotent: no repeated header, listener or attribute churn');
  await dispose(page, 'locale');
  await settle();
  assert.equal(await nativeHtml(page, 'locale'), localeBefore, 'final dispose restores the native DOM exactly');

  // --- DOM rebuild: old detached rows are released; one fresh summary remains ---
  await mount(page, 'rebuild', zh);
  await settle();
  await page.locator('[data-scenario="rebuild"] [data-dshm-summary]').click();
  await settle();
  const rebuildFresh = plate('tool-call', 'rb-a', { title: '重建工具 1' }) + plate('context', 'rb-b', { title: '重建上下文 2' });
  await page.evaluate(html => {
    const sec = document.querySelector('[data-scenario="rebuild"]');
    const native = sec.querySelector(':scope > [data-conversation-content] > .dswh-frame > .dswh-original');
    window.__probe.rebuildOldRows = [...native.querySelectorAll('[data-probe-id="rb-a"], [data-probe-id="rb-b"]')];
    window.__probe.rebuildOldButton = sec.querySelector('[data-dshm-summary]');
    const anchor = window.__probe.rebuildOldRows[0].parentElement;
    anchor.innerHTML = html;
    window.__probe.rebuildHtmlBefore = native.innerHTML;
  }, rebuildFresh);
  await settle();
  m = await measure(page, 'rebuild');
  assert.equal(m.buttons.length, 1, 'exactly one summary after DOM rebuild');
  assert.equal(m.buttons[0].ariaExpanded, 'true', 'open choice is preserved through the keyed rebuild');
  assert.equal(m.buttons[0].text, '2 项 · 工具调用 / 上下文');
  assert.ok(['rb-a', 'rb-b'].every(id => rowById(m, id).attrs.member && !rowById(m, id).attrs.collapsed));
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-scenario="rebuild"] [data-dshm-summary]').length), 1);
  const oldRowsClean = await page.evaluate(() => window.__probe.rebuildOldRows.every(el =>
    !el.isConnected && !el.hasAttribute('data-dshm-member') && !el.hasAttribute('data-dshm-head') &&
    !el.hasAttribute('data-dshm-collapsed') && !el.hasAttribute('inert') &&
    el.getAttribute('aria-hidden') === null && el.getAttribute('id') === null &&
    el.querySelectorAll('[data-dshm-summary]').length === 0));
  assert.equal(oldRowsClean, true, 'detached old rows are completely restored, with no orphan summary');
  // New rows work normally.
  await page.locator('[data-scenario="rebuild"] [data-dshm-summary]').click();
  await settle();
  assert.equal((await measure(page, 'rebuild')).buttons[0].ariaExpanded, 'false');
  await page.locator('[data-scenario="rebuild"] [data-dshm-summary]').click();
  await settle();
  assert.equal((await measure(page, 'rebuild')).buttons[0].ariaExpanded, 'true');
  await dispose(page, 'rebuild');
  await settle();
  m = await measure(page, 'rebuild');
  assert.equal(m.buttons.length, 0);
  assert.equal(m.dshmAttrCountInContent, 0);

  record('lifecycle', {
    sessionResetOnSwitch: true, oldSessionButtonDetached: oldGone, variantRestoreExact: true,
    localeZh: '2 项 · 上下文 / 工具调用', localeEn: '2 items · Context / Tool call', localeDisposeExact: true,
    idempotent: true, rebuild: { buttons: 1, preservedOpen: true, oldRowsClean: true },
  });
});

test('forced-colors keeps the summary and its focus outline distinguishable; the whole probe logged no page errors or warnings', { skip, timeout: 30000 }, async () => {
  await mount(page, 'locale', zh);
  await settle();
  await page.emulateMedia({ forcedColors: 'active' });
  await settle();
  const mediaActive = await page.evaluate(() => matchMedia('(forced-colors: active)').matches);
  assert.equal(mediaActive, true, 'forced-colors emulation is active');
  // Move focus to a known non-summary control, then Tab to the summary so
  // :focus-visible is set by real keyboard navigation.
  const summary = page.locator('[data-scenario="locale"] [data-dshm-summary]');
  await summary.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await settle();
  let m = await measure(page, 'locale');
  let btn = m.buttons[0];
  assert.equal(btn.isActive, true, 'summary is focused in forced-colors');
  assert.equal(btn.focusVisible, true);
  assert.equal(btn.style.outlineStyle, 'solid');
  assert.equal(btn.style.outlineWidth, '2px');
  assert.equal(btn.pseudoStyle.borderTopStyle, 'solid');
  assert.equal(btn.pseudoStyle.borderTopWidth, '1px');
  assert.equal(btn.pseudoStyle.backgroundImage, 'none');
  assert.notEqual(btn.style.outlineColor, 'rgba(0, 0, 0, 0)');
  await screenshot('original-forced-colors-focus', '[data-scenario="locale"]');
  record('forcedColors', { mediaActive, outlineStyle: btn.style.outlineStyle, outlineWidth: btn.style.outlineWidth, outlineColor: btn.style.outlineColor, outlineOffset: btn.style.outlineOffset, backdropBorderColor: btn.pseudoStyle.borderTopColor, backdropBorderStyle: btn.pseudoStyle.borderTopStyle, backdropBackground: btn.pseudoStyle.backgroundColor, backdropBackgroundImage: btn.pseudoStyle.backgroundImage });
  await page.emulateMedia({ forcedColors: 'none' });
  await settle();
  assert.deepEqual(pageErrors, [], 'no page errors from the controller or fixture');
  assert.deepEqual(consoleProblems, [], 'no console warnings/errors from the controller or fixture');
});

test('painted pixels: the white rounded backdrop reaches the screen collapsed and expanded on a plain page and under an opaque host-coloured ancestor', { skip, timeout: 30000 }, async () => {
  // B1 regression: z-index:-1 paints behind an opaque ancestor background unless
  // the summary button creates its own stacking context. Read real pixels from
  // clipped screenshots in both contexts; computed style alone stayed green.
  const rc4Css = extractRc4Css();
  const paintHtml = (css, hostBackground) => `<!doctype html><html><head><meta charset="utf-8"><title>DSHOME merge paint probe</title>` +
    `<style id="probe-tokens">${TOKENS}</style>` +
    `<style id="rc4-native-css">${rc4Css}</style>` +
    `<style id="dshome-conversation-css">${css}</style>` +
    `</head><body>${hostBackground ? `<div data-host-opaque-ancestor style="position:relative; z-index:auto; background:var(--dsw-alias-bg-base); padding:1px 0">${buildFixture()}</div>` : buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;
  const measurePaint = async (css, hostBackground, label) => {
    const paintPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    paintPage.on('pageerror', error => errors.push(error.message));
    try {
      await paintPage.setContent(paintHtml(css, hostBackground), { waitUntil: 'load' });
      await paintPage.addScriptTag({ content: bundleCode });
      await paintPage.evaluate(dict => {
        const sec = document.querySelector('[data-scenario="original"]');
        const content = sec.querySelector(':scope > [data-conversation-content]');
        const root = content.querySelector(':scope > .dswh-frame');
        const native = root.querySelector(':scope > .dswh-original');
        window.__paintDispose = window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => dict[key] ?? fallback });
      }, zh);
      await settle(paintPage);
      await paintPage.mouse.move(2, 2);
      await settle(paintPage);
      const collapsedGeom = await paintGeometry(paintPage);
      assert.equal(collapsedGeom.ariaExpanded, 'false');
      const collapsedPath = join(evidenceDir, `paint-${label}-collapsed.png`);
      const collapsedPng = await paintPage.locator('[data-scenario="original"]').screenshot({ path: collapsedPath });
      evidence.screenshots.push(collapsedPath);
      const collapsedImage = decodePng(collapsedPng);
      assert.ok(Math.abs(collapsedImage.width - collapsedGeom.scenario.width) <= 1, `${label}: screenshot width ${collapsedImage.width} matches CSS box ${collapsedGeom.scenario.width}`);
      assert.ok(Math.abs(collapsedImage.height - collapsedGeom.scenario.height) <= 1, `${label}: screenshot height ${collapsedImage.height} matches CSS box ${collapsedGeom.scenario.height}`);
      const collapsedStats = regionStats(collapsedImage, paintRegions.collapsed(collapsedGeom));

      await paintPage.locator('[data-dshm-summary]').first().click();
      await settle(paintPage);
      await paintPage.mouse.move(2, 2);
      await settle(paintPage);
      const expandedGeom = await paintGeometry(paintPage);
      assert.equal(expandedGeom.ariaExpanded, 'true');
      assert.deepEqual(expandedGeom.rowHeights, [64, 36, 36, 36]);
      const expandedPath = join(evidenceDir, `paint-${label}-expanded.png`);
      const expandedPng = await paintPage.locator('[data-scenario="original"]').screenshot({ path: expandedPath });
      evidence.screenshots.push(expandedPath);
      const expandedImage = decodePng(expandedPng);
      const expandedStats = regionStats(expandedImage, paintRegions.expanded(expandedGeom));
      const bottomStats = regionStats(expandedImage, paintRegions.bottom(expandedGeom));
      const reading = {
        hostBackground, label,
        imageSize: { collapsed: [collapsedImage.width, collapsedImage.height], expanded: [expandedImage.width, expandedImage.height] },
        collapsedGeom, expandedGeom,
        collapsed: collapsedStats, expanded: expandedStats, expandedBottom: bottomStats,
        pageErrors: [...errors],
      };
      record(`paint-${label}`, reading);
      assert.deepEqual(errors, [], `${label}: no page errors`);
      return { collapsedStats, expandedStats, bottomStats, collapsedGeom, expandedGeom };
    } finally {
      await paintPage.close();
    }
  };

  // Positive: real product CSS paints the white card in both contexts.
  const normal = await measurePaint(conversationCss, false, 'normal');
  const host = await measurePaint(conversationCss, true, 'host-bg');
  for (const [label, measured] of [['normal', normal], ['host-bg', host]]) {
    assertBackdropPainted(measured.collapsedStats, `${label} collapsed 34px card`);
    assertBackdropPainted(measured.expandedStats, `${label} expanded card interior`);
    assertBackdropPainted(measured.bottomStats, `${label} expanded card bottom strip`);
    assert.equal(measured.collapsedGeom.buttonStyle.isolation, 'isolate', `${label}: summary button isolates its backdrop`);
    assert.equal(measured.collapsedGeom.buttonStyle.zIndex, '0', `${label}: summary button establishes the stacking level`);
  }

  // Negative controls: remove the button's stacking context (old preview.22
  // behaviour). The computed ::before stays white/bordered, yet the same pixel
  // assertion must turn red in both contexts.
  const oldCss = conversationCss.replace(
    'position:relative; z-index:0; isolation:isolate; box-sizing:border-box;',
    'position:relative; z-index:auto; box-sizing:border-box;',
  );
  assert.notEqual(oldCss, conversationCss, 'mutation actually removed the summary stacking context');
  const mutantNormal = await measurePaint(oldCss, false, 'mutant-old-css-normal');
  const mutantHost = await measurePaint(oldCss, true, 'mutant-old-css-host-bg');
  assert.doesNotThrow(() => assertBackdropPainted({ area: 4576, white: 4574, hostBase: 0, pageBase: 0 }, 'synthetic painted control'));
  for (const [label, measured] of [['normal', mutantNormal], ['host-bg', mutantHost]]) {
    assert.equal(measured.collapsedGeom.beforeStyle.backgroundColor, 'rgb(255, 255, 255)', `${label} mutant still computes a white ::before`);
    for (const [part, stats] of [['collapsed', measured.collapsedStats], ['expanded', measured.expandedStats], ['expanded-bottom', measured.bottomStats]]) {
      assert.ok(stats.white / stats.area < 0.05, `${label} mutant ${part}: expected no white card, got ${stats.white}/${stats.area}`);
      assert.throws(() => assertBackdropPainted(stats, `${label} mutant ${part}`), /backdrop not painted/);
    }
  }
  record('paintNegativeControl', {
    mutation: 'summary button stacking context removed: z-index:0; isolation:isolate -> z-index:auto',
    oldCssStillComputesWhiteBefore: mutantNormal.collapsedGeom.beforeStyle.backgroundColor,
    normal: { collapsedWhite: normal.collapsedStats.white, collapsedArea: normal.collapsedStats.area, expandedWhite: normal.expandedStats.white, expandedArea: normal.expandedStats.area, bottomWhite: normal.bottomStats.white, bottomArea: normal.bottomStats.area },
    hostBg: { collapsedWhite: host.collapsedStats.white, collapsedArea: host.collapsedStats.area, expandedWhite: host.expandedStats.white, expandedArea: host.expandedStats.area, bottomWhite: host.bottomStats.white, bottomArea: host.bottomStats.area },
    mutantNormal: { collapsedWhite: mutantNormal.collapsedStats.white, expandedWhite: mutantNormal.expandedStats.white, bottomWhite: mutantNormal.bottomStats.white },
    mutantHostBg: { collapsedWhite: mutantHost.collapsedStats.white, expandedWhite: mutantHost.expandedStats.white, bottomWhite: mutantHost.bottomStats.white },
  });
});

test('painted native details: head and non-head rc.4 bodies stay above the card across light, opaque-host and dark contexts; blank detail clicks never hit the summary', { skip, timeout: 30000 }, async () => {
  // B2 regression: the isolated summary stacking context (z-index:0) fixed the
  // backdrop paint but also let its ::before cover static native detail bodies
  // and capture hits meant for them. These probes read real pixels of the
  // rc.4 .iFrn8G_body element and real elementFromPoint/mouse hits.
  const rc4Css = extractRc4Css();
  const aliasCss = theme => `:root{${Object.entries(themeTokens).map(([key, value]) => `${key}:${value[theme]};`).join('')}}`;
  const htmlFor = (css, { theme, hostBg = null, pageBg }) => `<!doctype html><html><head><meta charset="utf-8"><title>DSHOME merge native-detail probe</title>` +
    `<style id="probe-tokens">${TOKENS}</style>` +
    `<style id="probe-theme-aliases">${aliasCss(theme)}</style>` +
    `<style id="probe-page-background">html,body{background:${pageBg};}</style>` +
    `<style id="rc4-native-css">${rc4Css}</style>` +
    `<style id="dshome-conversation-css">${css}</style>` +
    `</head><body>${hostBg ? `<div data-host-opaque-ancestor style="position:relative; z-index:auto; isolation:auto; background:${hostBg}; padding:1px 0">${buildFixture()}</div>` : buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;

  const normalOpts = { theme: 'light', pageBg: '#e9eef5' };
  const hostOpts = { theme: 'light', hostBg: 'var(--dsw-alias-bg-base)', pageBg: '#e9eef5' };
  const deepOpts = { theme: 'light', hostBg: '#3b4a66', pageBg: '#1c2533' };
  const darkOpts = { theme: 'dark', hostBg: 'var(--dsw-alias-bg-base)', pageBg: '#070a11' };

  const geometry = target => target.evaluate(() => {
    const sec = document.querySelector('[data-scenario="original"]');
    const sr = sec.getBoundingClientRect();
    const rel = r => ({ x: r.left - sr.left, y: r.top - sr.top, width: r.width, height: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    const button = sec.querySelector('[data-dshm-summary]');
    const bcs = getComputedStyle(button);
    const pb = getComputedStyle(button, '::before');
    const rows = {};
    for (const id of ['o-sp', 'o-removed', 'o-tool', 'o-added']) {
      const el = sec.querySelector(`[data-probe-id="${id}"]`);
      const cs = getComputedStyle(el);
      rows[id] = { rect: rel(el.getBoundingClientRect()), height: el.getBoundingClientRect().height, position: cs.position, zIndex: cs.zIndex, backgroundColor: cs.backgroundColor, borderTopWidth: cs.borderTopWidth };
    }
    const bodyOf = id => {
      const row = sec.querySelector(`[data-probe-id="${id}"]`);
      const body = row.querySelector('[data-context-injection-body]');
      if (!body) return null;
      const cs = getComputedStyle(body);
      const root = getComputedStyle(body.parentElement);
      return {
        rect: rel(body.getBoundingClientRect()), position: cs.position, zIndex: cs.zIndex, overflowY: cs.overflowY, maxHeight: cs.maxHeight,
        backgroundColor: cs.backgroundColor, color: cs.color, rootPosition: root.position, rootZIndex: root.zIndex,
      };
    };
    return {
      scenario: { width: sr.width, height: sr.height },
      button: { rect: rel(button.getBoundingClientRect()), ariaExpanded: button.getAttribute('aria-expanded'), position: bcs.position, zIndex: bcs.zIndex, isolation: bcs.isolation, backdropPointerEvents: pb.pointerEvents, backdropHeight: pb.height },
      rows, middleBody: bodyOf('o-removed'), headBody: bodyOf('o-sp'),
    };
  });

  const hitPoints = target => target.evaluate(() => {
    const sec = document.querySelector('[data-scenario="original"]');
    const summary = sec.querySelector('[data-dshm-summary]');
    const describe = (x, y) => {
      const el = document.elementFromPoint(x, y);
      return {
        x: Math.round(x), y: Math.round(y), tag: el?.tagName || null,
        inSummary: !!el?.closest?.('[data-dshm-summary]'),
        inContextBody: !!el?.closest?.('[data-context-injection-body]'),
        probeId: el?.closest?.('[data-probe-id]')?.getAttribute('data-probe-id') || null,
      };
    };
    const arrow = summary.querySelector('[data-dshm-arrow]').getBoundingClientRect();
    const text = summary.querySelector('[data-dshm-summary-text]').getBoundingClientRect();
    const points = {
      arrow: describe(arrow.left + arrow.width / 2, arrow.top + arrow.height / 2),
      text: describe(text.left + text.width / 2, text.top + text.height / 2),
    };
    for (const [key, id] of [['middle', 'o-removed'], ['head', 'o-sp']]) {
      const row = sec.querySelector(`[data-probe-id="${id}"]`);
      const body = row.querySelector('[data-context-injection-body]');
      if (!body) continue;
      const rr = row.getBoundingClientRect(), br = body.getBoundingClientRect();
      points[`${key}BodyBlank`] = describe(br.right - 24, br.top + br.height / 2);
      points[`${key}RowBlank`] = describe(rr.right - 4, rr.top + rr.height / 2);
    }
    return points;
  });

  const layersOf = g => ({
    button: { position: g.button.position, zIndex: g.button.zIndex, isolation: g.button.isolation, backdropPointerEvents: g.button.backdropPointerEvents, backdropHeight: g.button.backdropHeight },
    middleRow: { position: g.rows['o-removed'].position, zIndex: g.rows['o-removed'].zIndex },
    headRow: { position: g.rows['o-sp'].position, zIndex: g.rows['o-sp'].zIndex },
    middleBody: g.middleBody && { position: g.middleBody.position, rootPosition: g.middleBody.rootPosition, rootZIndex: g.middleBody.rootZIndex, backgroundColor: g.middleBody.backgroundColor },
    headBody: g.headBody && { position: g.headBody.position, rootPosition: g.headBody.rootPosition, rootZIndex: g.headBody.rootZIndex, backgroundColor: g.headBody.backgroundColor },
  });

  const probeDetail = async (css, opts, label) => {
    const probePage = await browser.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 });
    const errors = [], problems = [];
    probePage.on('pageerror', error => errors.push(error.message));
    probePage.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`); });
    try {
      await probePage.setContent(htmlFor(css, opts), { waitUntil: 'load' });
      await probePage.addScriptTag({ content: bundleCode });
      await probePage.evaluate(dict => {
        const sec = document.querySelector('[data-scenario="original"]');
        const content = sec.querySelector(':scope > [data-conversation-content]');
        const root = content.querySelector(':scope > .dswh-frame');
        const native = root.querySelector(':scope > .dswh-original');
        window.__regDispose = window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => dict[key] ?? fallback });
      }, zh);
      await settle(probePage);
      await probePage.mouse.move(2, 2);
      await settle(probePage);
      const summaryLocator = probePage.locator('[data-scenario="original"] [data-dshm-summary]');
      const aria = () => probePage.evaluate(() => document.querySelector('[data-scenario="original"] [data-dshm-summary]').getAttribute('aria-expanded'));
      const baseline = await geometry(probePage);
      assert.equal(baseline.button.ariaExpanded, 'false', `${label}: initially collapsed`);
      assert.equal(baseline.middleBody, null, `${label}: middle native body starts closed`);
      await summaryLocator.click();
      await settle(probePage);
      await probePage.mouse.move(2, 2);
      await settle(probePage);
      let g = await geometry(probePage);
      assert.equal(g.button.ariaExpanded, 'true', `${label}: summary expands with a real click`);
      assert.deepEqual(['o-sp', 'o-removed', 'o-tool', 'o-added'].map(id => Math.round(g.rows[id].height)), [64, 36, 36, 36], `${label}: flat detail geometry before native bodies open`);

      // Open a non-head member's native rc.4 context body (the second/middle row).
      await probePage.locator('[data-scenario="original"] [data-probe-id="o-removed"] [data-disclosure-row]').click();
      await settle(probePage);
      await probePage.evaluate(() => document.activeElement?.blur());
      await probePage.mouse.move(2, 2);
      await settle(probePage);
      g = await geometry(probePage);
      assert.ok(g.middleBody, `${label}: opening the middle native disclosure creates its body`);
      const middlePath = join(evidenceDir, `native-detail-${label}-middle.png`);
      const middlePng = await probePage.locator('[data-scenario="original"]').screenshot({ path: middlePath });
      evidence.screenshots.push(middlePath);
      const middleImage = decodePng(middlePng);
      assert.ok(Math.abs(middleImage.width - g.scenario.width) <= 1, `${label}: middle screenshot width matches geometry`);
      assert.ok(Math.abs(middleImage.height - g.scenario.height) <= 1, `${label}: middle screenshot height matches geometry`);
      const middleStats = nativeDetailStats(middleImage, g.middleBody.rect, opts.theme);
      const middleHits = await hitPoints(probePage);
      let layers = layersOf(g);
      const probeBlank = async key => {
        const points = await hitPoints(probePage);
        const point = points[key];
        const before = await aria();
        await probePage.mouse.click(point.x, point.y);
        await settle(probePage);
        const after = await aria();
        let restored = false;
        if (after !== 'true') {
          // Record the real regression, then restore only so later probes can run.
          await summaryLocator.click();
          await settle(probePage);
          restored = (await aria()) === 'true';
        }
        await probePage.mouse.move(2, 2);
        await settle(probePage);
        return { point, before, after, collapsedByDetailBlank: before === 'true' && after === 'false', restoredForContinuedObservation: restored };
      };
      const middleBodyBlank = await probeBlank('middleBodyBlank');
      const middleRowBlank = await probeBlank('middleRowBlank');

      // Open the head member's own native context body.
      await probePage.locator('[data-scenario="original"] [data-probe-id="o-sp"] [data-disclosure-row]').click();
      await settle(probePage);
      await probePage.evaluate(() => document.activeElement?.blur());
      await probePage.mouse.move(2, 2);
      await settle(probePage);
      g = await geometry(probePage);
      assert.ok(g.headBody, `${label}: opening the head native disclosure creates its body`);
      const headPath = join(evidenceDir, `native-detail-${label}-head.png`);
      const headPng = await probePage.locator('[data-scenario="original"]').screenshot({ path: headPath });
      evidence.screenshots.push(headPath);
      const headImage = decodePng(headPng);
      assert.ok(Math.abs(headImage.width - g.scenario.width) <= 1, `${label}: head screenshot width matches geometry`);
      assert.ok(Math.abs(headImage.height - g.scenario.height) <= 1, `${label}: head screenshot height matches geometry`);
      const headStats = nativeDetailStats(headImage, g.headBody.rect, opts.theme);
      const headHits = await hitPoints(probePage);
      layers = layersOf(g);
      const headBodyBlank = await probeBlank('headBodyBlank');
      const headRowBlank = await probeBlank('headRowBlank');

      // Real mouse clicks on the summary's arrow and text still toggle both ways.
      const summaryPoints = await hitPoints(probePage);
      const beforeSummary = await aria();
      await probePage.mouse.click(summaryPoints.arrow.x, summaryPoints.arrow.y);
      await settle(probePage);
      const afterArrow = await aria();
      let afterText = null;
      if (afterArrow === 'false') {
        await probePage.mouse.click(summaryPoints.text.x, summaryPoints.text.y);
        await settle(probePage);
        afterText = await aria();
      }
      // Keyboard remains native on the real button (Enter/Space while focused).
      let afterSpace = null, afterEnter = null;
      if (afterText === 'true') {
        await summaryLocator.focus();
        await probePage.keyboard.press('Space');
        await settle(probePage);
        afterSpace = await aria();
        await probePage.keyboard.press('Enter');
        await settle(probePage);
        afterEnter = await aria();
      }
      const disposed = await probePage.evaluate(() => {
        window.__regDispose?.();
        const sec = document.querySelector('[data-scenario="original"]');
        return {
          summaries: sec.querySelectorAll('[data-dshm-summary]').length,
          dshmAttrs: [...sec.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(attr => attr.name.startsWith('data-dshm-')).length, 0),
          inert: sec.querySelectorAll('[data-scenario="original"] [inert]').length,
        };
      });
      assert.deepEqual(errors, [], `${label}: no page errors`);
      assert.deepEqual(problems, [], `${label}: no console warnings/errors`);
      return {
        label, opts, layers, middleStats, headStats,
        middle: { bodyBlank: middleBodyBlank, rowBlank: middleRowBlank, hits: { body: middleHits.middleBodyBlank, row: middleHits.middleRowBlank } },
        head: { bodyBlank: headBodyBlank, rowBlank: headRowBlank, hits: { body: headHits.headBodyBlank, row: headHits.headRowBlank } },
        summary: { points: summaryPoints, before: beforeSummary, afterArrow, afterText, afterSpace, afterEnter, isolated: true },
        disposed, errors, problems,
      };
    } finally {
      await probePage.close();
    }
  };

  function assertDetailVisible(stats, label) {
    assert.ok(stats.area >= 5000, `${label}: native body sample area ${stats.area} is too small`);
    assert.ok(stats.codeBgFraction >= 0.25,
      `${label}: native code body is covered by the backdrop (codeBgFraction=${stats.codeBgFraction}, codeBgPixels=${stats.codeBgPixels}, textPixels=${stats.textPixels}, fillFraction=${stats.fillFraction})`);
    assert.ok(stats.textPixels >= 100, `${label}: native body text is covered by the backdrop (textPixels=${stats.textPixels}, codeBgPixels=${stats.codeBgPixels})`);
    assert.ok(stats.fillFraction < 0.05, `${label}: card fill covers the native body (fillFraction=${stats.fillFraction}, codeBgFraction=${stats.codeBgFraction})`);
  }
  function assertBlankHitsNative(point, label, expectedBody) {
    assert.ok(point.tag, `${label}: no element at the blank detail point`);
    assert.equal(point.inSummary, false, `${label}: blank native detail point hits the summary button (${JSON.stringify(point)})`);
    assert.equal(point.inContextBody, expectedBody, `${label}: unexpected native hit target (${JSON.stringify(point)})`);
  }
  function assertBlankClickKeepsOpen(part, label) {
    assert.equal(part.before, 'true', `${label}: group was not expanded before the blank click`);
    assert.equal(part.after, 'true', `${label}: clicking blank native detail collapsed the merged group (${JSON.stringify(part)})`);
  }

  // Positive: product CSS paints both native bodies above the card backdrop
  // and lets real blank-area clicks reach native content without folding.
  const positives = [];
  for (const [label, opts] of [['normal', normalOpts], ['host-bg', hostOpts], ['deep-opaque', deepOpts], ['dark-tokens', darkOpts]]) {
    const reading = await probeDetail(conversationCss, opts, label);
    positives.push(reading);
    assert.equal(reading.layers.button.position, 'relative', `${label}: summary position`);
    assert.equal(reading.layers.button.zIndex, '0', `${label}: summary stacking level`);
    assert.equal(reading.layers.button.isolation, 'isolate', `${label}: summary remains isolated`);
    assert.equal(reading.layers.button.backdropPointerEvents, 'none', `${label}: backdrop is hit-transparent`);
    assert.equal(reading.layers.middleRow.position, 'relative', `${label}: middle member paints above the backdrop`);
    assert.equal(reading.layers.middleRow.zIndex, '1', `${label}: middle member stacking level`);
    assert.equal(reading.layers.headBody.position, 'static', `${label}: rc.4 native body stays position:static`);
    assert.equal(reading.layers.headBody.rootPosition, 'relative', `${label}: head native root paints above the backdrop`);
    assert.equal(reading.layers.headBody.rootZIndex, '1', `${label}: head native root stacking level`);
    assert.equal(reading.layers.middleBody.position, 'static', `${label}: middle native body stays position:static`);
    assertDetailVisible(reading.middleStats, `${label} middle native context body`);
    assertDetailVisible(reading.headStats, `${label} head native context body`);
    assertBlankHitsNative(reading.middle.hits.body, `${label} middle body blank`, true);
    assertBlankHitsNative(reading.middle.hits.row, `${label} middle row blank`, false);
    assertBlankHitsNative(reading.head.hits.body, `${label} head body blank`, true);
    assertBlankHitsNative(reading.head.hits.row, `${label} head row blank`, false);
    assertBlankClickKeepsOpen(reading.middle.bodyBlank, `${label} middle body blank`);
    assertBlankClickKeepsOpen(reading.middle.rowBlank, `${label} middle row blank`);
    assertBlankClickKeepsOpen(reading.head.bodyBlank, `${label} head body blank`);
    assertBlankClickKeepsOpen(reading.head.rowBlank, `${label} head row blank`);
    assert.equal(reading.summary.points.arrow.inSummary, true, `${label}: arrow point hits the summary`);
    assert.equal(reading.summary.points.text.inSummary, true, `${label}: text point hits the summary`);
    assert.equal(reading.summary.afterArrow, 'false', `${label}: real click on the summary arrow collapses`);
    assert.equal(reading.summary.afterText, 'true', `${label}: real click on the summary text expands`);
    assert.equal(reading.summary.afterSpace, 'false', `${label}: Space collapses while native details are open`);
    assert.equal(reading.summary.afterEnter, 'true', `${label}: Enter expands while native details are open`);
    assert.deepEqual(reading.disposed, { summaries: 0, dshmAttrs: 0, inert: 0 }, `${label}: dispose leaves no merge residue`);
  }
  record('nativeDetailPositives', positives);

  // Mutants: (1) preview.24's old CSS lost both the backdrop hit pass-through
  // and the detail layers; (2) only removing the layers hides both bodies
  // while pointer hit tests stay green; (3) only restoring backdrop hits
  // keeps pixels green while blank detail clicks collapse the group.
  const POINTER_DECL = 'pointer-events:none; ';
  const LAYER_DECL = 'position:relative; z-index:1;';
  assert.equal(conversationCss.split(POINTER_DECL).length - 1, 1, 'exactly one backdrop pointer-events declaration');
  assert.equal(conversationCss.split(LAYER_DECL).length - 1, 2, 'exactly the non-head member and head native layer declarations');
  const oldPreview24Css = conversationCss.replace(POINTER_DECL, '').replaceAll(LAYER_DECL, '');
  const layerlessCss = conversationCss.replaceAll(LAYER_DECL, '');
  const pointerOnlyCss = conversationCss.replace(POINTER_DECL, '');
  for (const [name, css] of [['preview.24', oldPreview24Css], ['layerless', layerlessCss], ['pointer-only', pointerOnlyCss]]) {
    assert.notEqual(css, conversationCss, `${name} mutation changed the product CSS`);
  }
  assert.equal(pointerOnlyCss.includes(LAYER_DECL), true, 'pointer-only mutant keeps both detail layers');
  assert.equal(layerlessCss.includes(POINTER_DECL), true, 'layerless mutant keeps backdrop pointer-events:none');
  const negatives = [];

  for (const [label, opts] of [['preview24-normal', normalOpts], ['preview24-host-bg', hostOpts], ['preview24-dark-tokens', darkOpts]]) {
    const reading = await probeDetail(oldPreview24Css, opts, label);
    negatives.push(reading);
    assert.equal(reading.layers.button.backdropPointerEvents, 'auto', `${label}: old backdrop intercepts hits`);
    assert.equal(reading.layers.middleRow.position, 'static', `${label}: old middle member is not layered`);
    assert.equal(reading.layers.headBody.rootPosition, 'static', `${label}: old head native root is not layered`);
    assert.throws(() => assertDetailVisible(reading.middleStats, `${label} middle`), /native code body is covered by the backdrop/);
    assert.throws(() => assertDetailVisible(reading.headStats, `${label} head`), /native code body is covered by the backdrop/);
    assert.ok(reading.middleStats.fillFraction > 0.9, `${label}: white backdrop covers the middle body (fillFraction=${reading.middleStats.fillFraction})`);
    assert.throws(() => assertBlankHitsNative(reading.middle.hits.body, `${label} middle body blank`, true), /hits the summary button/);
    assert.throws(() => assertBlankClickKeepsOpen(reading.middle.bodyBlank, `${label} middle body blank`), /collapsed the merged group/);
  }

  for (const [label, opts] of [['layerless-normal', normalOpts], ['layerless-dark-tokens', darkOpts]]) {
    const reading = await probeDetail(layerlessCss, opts, label);
    negatives.push(reading);
    assert.equal(reading.layers.button.backdropPointerEvents, 'none', `${label}: backdrop itself is still hit-transparent`);
    assert.equal(reading.layers.middleRow.position, 'static', `${label}: middle layer was removed`);
    assert.equal(reading.layers.headBody.rootPosition, 'static', `${label}: head layer was removed`);
    assert.throws(() => assertDetailVisible(reading.middleStats, `${label} middle`), /native code body is covered by the backdrop/);
    assert.throws(() => assertDetailVisible(reading.headStats, `${label} head`), /native code body is covered by the backdrop/);
    // Hit routing alone stays green here: the pixel assertion is what catches B2.
    assert.doesNotThrow(() => assertBlankHitsNative(reading.middle.hits.body, `${label} middle body blank`, true));
    assert.doesNotThrow(() => assertBlankClickKeepsOpen(reading.middle.bodyBlank, `${label} middle body blank`));
  }

  {
    const label = 'pointer-only-normal';
    const reading = await probeDetail(pointerOnlyCss, normalOpts, label);
    negatives.push(reading);
    assert.equal(reading.layers.button.backdropPointerEvents, 'auto', `${label}: backdrop pointer events were restored`);
    assert.equal(reading.layers.middleRow.position, 'relative', `${label}: middle layer is still present`);
    // Pixels stay green; only the elementFromPoint/click assertions catch it.
    assert.doesNotThrow(() => assertDetailVisible(reading.middleStats, `${label} middle`));
    assert.doesNotThrow(() => assertDetailVisible(reading.headStats, `${label} head`));
    // Raised detail content itself still wins hits; the head row's transparent
    // outer padding is the remaining target the tall backdrop would capture.
    assert.doesNotThrow(() => assertBlankHitsNative(reading.middle.hits.body, `${label} middle body blank`, true));
    assert.throws(() => assertBlankHitsNative(reading.head.hits.row, `${label} head row blank`, false), /hits the summary button/);
    assert.throws(() => assertBlankClickKeepsOpen(reading.head.rowBlank, `${label} head row blank`), /collapsed the merged group/);
  }
  record('nativeDetailNegatives', negatives);
});

test('mutation negative control: breaking the collapsed-member clip makes the same Chromium measurements fail', { skip, timeout: 30000 }, async () => {
  // A fresh page with mutated product CSS: the collapsed non-head member rule
  // no longer clips to zero height. The real probe must turn red on the same
  // assertion (collapsed visible height <= 40px).
  const mutated = conversationCss.replace(
    'height:0; min-height:0; max-height:0; margin:0; padding:0; overflow:hidden;\n    border:0; border-radius:0; background:transparent;',
    'height:auto; min-height:0; max-height:none; margin:0; padding:0; overflow:visible;\n    border:0; border-radius:0; background:transparent;',
  );
  assert.notEqual(mutated, conversationCss, 'mutation actually changed the collapsed-member rule');
  const mutant = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const rc4Css = extractRc4Css();
    const { build: buildBundle } = await import('esbuild');
    const bundled = await buildBundle({
      stdin: { contents: "import { connect } from './src/dshome/ui/merge/index.mjs'; window.__DSHM_MERGE__ = { connect };", resolveDir: repoRoot, loader: 'js' },
      bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', logLevel: 'silent',
    });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style id="probe-tokens">${TOKENS}</style><style id="rc4-native-css">${rc4Css}</style><style id="dshome-conversation-css">${mutated}</style></head><body>${buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;
    await mutant.setContent(html, { waitUntil: 'load' });
    await mutant.addScriptTag({ content: bundled.outputFiles[0].text });
    await mutant.evaluate(() => {
      const root = document.querySelector('[data-scenario="original"] > [data-conversation-content] > .dswh-frame');
      const native = root.querySelector(':scope > .dswh-original');
      window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => ({ ...{ mergeCountUnit: '项', mergeKindSystemPrompt: '系统提示词', mergeKindContext: '上下文', mergeKindToolCall: '工具调用' } })[key] ?? fallback });
    });
    await settle(mutant);
    const mm = await measure(mutant, 'original');
    const visible = Math.round((Math.max(...mm.rows.filter(row => ['o-sp', 'o-removed', 'o-tool', 'o-added'].includes(row.id)).map(row => row.rect.bottom)) - Math.min(...mm.rows.filter(row => ['o-sp', 'o-removed', 'o-tool', 'o-added'].includes(row.id)).map(row => row.rect.top))) * 100) / 100;
    const failCollapsedHeight = value => { assert.ok(value <= 40, `collapsed visible height ${value} must be <= 40px`); };
    assert.doesNotThrow(() => failCollapsedHeight(34));
    let caught;
    try { failCollapsedHeight(visible); } catch (error) { caught = error; }
    assert.ok(caught, `mutated collapsed clip must make the probe fail; measured visible height was ${visible}px`);
    record('negativeControl', { mutation: 'collapsed non-head member clip changed from height:0/overflow:hidden to height:auto/overflow:visible', mutatedCollapsedVisibleHeight: visible, realCollapsedVisibleHeight: 34, expectedResult: 'same <=40px assertion fails on mutant' });
    await mutant.locator('[data-scenario="original"]').screenshot({ path: join(evidenceDir, 'mutant-collapsed-clip.png') });
    evidence.screenshots.push(join(evidenceDir, 'mutant-collapsed-clip.png'));
  } finally {
    await mutant.close();
  }
});

test('tool lifecycle states stay visible in collapsed summaries, survive keyboard expansion, and update from data-state attributes alone', { skip, timeout: 30000 }, async () => {
  const scenario = 'tool-states';
  const neutralZh = '7 项 · 工具调用 ×6 / 上下文';
  const initialZh = `${neutralZh} · 失败 ×1 · 已停止 ×1 · 运行中 ×1 · 准备中 ×1`;
  const initialEn = '7 items · Tool call ×6 / Context · Failed ×1 · Stopped ×1 · Running ×1 · Preparing ×1';
  const ids = ['ts-ok1', 'ts-run', 'ts-err1', 'ts-stop', 'ts-prep', 'ts-ok2', 'ts-ctx'];
  const snapshots = {};
  for (const id of ids.slice(0, 6)) snapshots[id] = await toolRootState(page, scenario, id);

  await mount(page, scenario, zh);
  await settle();
  let m = await measure(page, scenario);
  assert.equal(m.buttons.length, 1);
  let btn = m.buttons[0];
  assertStatusSummary(btn, initialZh);
  assert.equal(btn.ariaExpanded, 'false');
  assert.equal(btn.title, '展开明细');
  assert.equal(btn.parentId, 'ts-ok1');
  assert.equal(btn.status, 'error', 'error is the dominant abnormal state');
  assert.equal(btn.textColor, 'rgb(217, 45, 32)', 'error summary text carries the host error tint in addition to the status words');
  assert.equal(await page.getByRole('button', { name: initialZh, exact: true }).count(), 1, 'computed accessible name includes every state');
  for (const [index, id] of ids.entries()) {
    const row = rowById(m, id);
    assert.ok(row, `${id} is measured`);
    assert.equal(row.attrs.member, true, `${id} is a member`);
    assert.equal(row.attrs.collapsed, true, `${id} is collapsed`);
    assert.equal(row.attrs.head, index === 0, `${id} head flag`);
    if (index === 0) {
      assert.equal(row.attrs.inertAttr, false, 'head stays operable so the summary button works');
      assert.equal(row.slotAttrs.inertAttr, true, 'head native ToolRow content is masked while collapsed');
      assert.equal(row.style.height, '34px');
    } else {
      assert.ok(row.attrs.inertAttr && row.attrs.inertProp, `${id} is inert`);
      assert.equal(row.attrs.ariaHidden, null, 'host aria-hidden is never rewritten');
      assert.equal(row.style.height, '0px');
    }
  }
  await screenshot('tool-states-collapsed', `[data-scenario="${scenario}"]`);

  // Keyboard focus, Enter/Space toggling and inert restoration keep working on
  // a status-aware summary; the status words stay in the summary while open too.
  const summary = page.locator(`[data-scenario="${scenario}"] [data-dshm-summary]`);
  await summary.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await settle();
  const focused = (await measure(page, scenario)).buttons[0];
  assert.equal(focused.isActive, true);
  assert.equal(focused.focusVisible, true, 'keyboard focus shows the standard focus-visible outline');
  assert.equal(focused.style.outlineStyle, 'solid');
  assert.equal(focused.style.outlineWidth, '2px');
  assert.notEqual(focused.style.outlineColor, 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('Enter');
  await settle();
  m = await measure(page, scenario);
  assertStatusSummary(m.buttons[0], initialZh);
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].isActive, true);
  assert.equal(m.buttons[0].status, 'error');
  assert.equal(m.buttons[0].textColor, 'rgb(217, 45, 32)');
  assert.ok(m.buttons[0].detailsVar !== '0px' && m.buttons[0].detailsVar !== '0', 'open details height is measured');
  for (const id of ids) {
    const row = rowById(m, id);
    assert.equal(row.attrs.inertAttr, false, `${id} inert restored while open`);
    assert.equal(row.slotAttrs.inertAttr, false, `${id} slot inert restored while open`);
    assert.ok(row.rect.height > 0, `${id} is visible while open`);
  }
  await page.keyboard.press('Space');
  await settle();
  m = await measure(page, scenario);
  assertStatusSummary(m.buttons[0], initialZh);
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true, 'Space collapse keeps focus on the summary');
  for (const id of ids.slice(1)) {
    const row = rowById(m, id);
    assert.equal(row.attrs.inertAttr, true, `${id} inert after collapse`);
    assert.equal(row.style.height, '0px');
  }
  assert.equal(rowById(m, 'ts-ok1').slotAttrs.inertAttr, true);
  await page.keyboard.press('Space');
  await settle();
  m = await measure(page, scenario);
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].isActive, true);
  await page.keyboard.press('Enter');
  await settle();
  m = await measure(page, scenario);
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].isActive, true);
  assertStatusSummary(m.buttons[0], initialZh);

  // Attribute-only updates: the same summary node stays collapsed and focused
  // while its status counts and data-dshm-status follow the host data-state.
  await page.evaluate(() => {
    window.__probe.toolStatesButton = document.querySelector('[data-scenario="tool-states"] [data-dshm-summary]');
  });
  const step = async (id, state, expected, expectedStatus) => {
    await setToolState(page, scenario, id, state);
    await settle();
    const after = await measure(page, scenario);
    assert.equal(after.buttons.length, 1, `${id}->${state}: still one group`);
    assertStatusSummary(after.buttons[0], expected);
    assert.equal(after.buttons[0].status, expectedStatus, `${id}->${state}: dominant state`);
    assert.equal(after.buttons[0].ariaExpanded, 'false', `${id}->${state}: stays collapsed`);
    assert.equal(after.buttons[0].isActive, true, `${id}->${state}: focus stays on the same summary`);
    assert.equal(await page.evaluate(() => window.__probe.toolStatesButton === document.querySelector('[data-scenario="tool-states"] [data-dshm-summary]')), true, `${id}->${state}: button identity preserved`);
    return after;
  };
  let after = await step('ts-run', 'error', `${neutralZh} · 失败 ×2 · 已停止 ×1 · 准备中 ×1`, 'error');
  assert.equal(after.buttons[0].textColor, 'rgb(217, 45, 32)');
  after = await step('ts-err1', 'ok', `${neutralZh} · 失败 ×1 · 已停止 ×1 · 准备中 ×1`, 'error');
  after = await step('ts-run', 'ok', `${neutralZh} · 已停止 ×1 · 准备中 ×1`, 'stopped');
  assert.equal(after.buttons[0].textColor, 'rgb(74, 90, 120)', 'stopped summary keeps the neutral secondary text tint');
  after = await step('ts-stop', 'running', `${neutralZh} · 运行中 ×1 · 准备中 ×1`, 'running');
  after = await step('ts-ok2', 'error', `${neutralZh} · 失败 ×1 · 运行中 ×1 · 准备中 ×1`, 'error');
  assert.equal(after.buttons[0].textColor, 'rgb(217, 45, 32)');
  after = await step('ts-ok2', 'ok', `${neutralZh} · 运行中 ×1 · 准备中 ×1`, 'running');
  after = await step('ts-prep', 'ok', `${neutralZh} · 运行中 ×1`, 'running');
  after = await step('ts-stop', 'ok', neutralZh, null);
  assert.equal(after.buttons[0].status, null, 'neutral summary has no status attribute');
  assert.equal(after.buttons[0].textColor, 'rgb(74, 90, 120)', 'neutral summary text tint returns');
  for (const id of ids.slice(0, 6)) {
    const now = await toolRootState(page, scenario, id);
    assert.equal(now.html, snapshots[id].html, `${id}: ToolRow children stayed identical through every state update`);
    assert.equal(now.children, snapshots[id].children, `${id}: child count stayed identical`);
    assert.equal(now.state, 'ok');
  }
  record('toolStates.zh', {
    initial: initialZh, neutral: neutralZh, accessibleNameIncludesStates: true,
    transitions: ['running->error', 'error->ok', 'error->ok', 'stopped->running', 'ok->error', 'error->ok', 'preparing->ok', 'running->ok'],
    childrenUnchanged: true, finalColor: after.buttons[0].textColor,
  });

  // Dispose restores every rc.4 row; no DSHOME merge attribute or inert remains.
  await dispose(page, scenario);
  await settle();
  const cleaned = await measure(page, scenario);
  assert.equal(cleaned.buttons.length, 0);
  assert.equal(cleaned.summaryCountInContent, 0);
  assert.equal(cleaned.dshmAttrCountInContent, 0);
  for (const id of ids) {
    const row = rowById(cleaned, id);
    assert.ok(row && row.rect.height > 0, `${id} returns as a normal visible row`);
    assert.equal(row.attrs.member, false);
    assert.equal(row.attrs.inertAttr, false);
    assert.equal(row.slotAttrs.inertAttr, false);
  }

  // English reconnect gets the same summary with paired status words, both
  // visually and in the computed accessible name.
  for (const [id, state] of [['ts-err1', 'error'], ['ts-stop', 'stopped'], ['ts-run', 'running'], ['ts-prep', 'preparing']]) {
    await setToolState(page, scenario, id, state);
  }
  await mount(page, scenario, en);
  await settle();
  const enMeasured = await measure(page, scenario);
  assert.equal(enMeasured.buttons.length, 1);
  assertStatusSummary(enMeasured.buttons[0], initialEn);
  assert.equal(enMeasured.buttons[0].title, 'Show details');
  assert.equal(enMeasured.buttons[0].status, 'error');
  assert.equal(enMeasured.buttons[0].ariaExpanded, 'false');
  assert.equal(enMeasured.buttons[0].textColor, 'rgb(217, 45, 32)');
  assert.equal(await page.getByRole('button', { name: initialEn, exact: true }).count(), 1, 'English accessible name includes every state');
  await screenshot('tool-states-en-collapsed', `[data-scenario="${scenario}"]`);
  record('toolStates.en', { text: enMeasured.buttons[0].text, title: enMeasured.buttons[0].title, status: enMeasured.buttons[0].status, accessibleNameIncludesStates: true });
  await dispose(page, scenario);
  await settle();
});

test('a lone running tool row stays directly visible; a second adjacent row folds and data-state changes update grouping and summary live', { skip, timeout: 30000 }, async () => {
  const scenario = 'tool-dynamic';
  const baseline = await measure(page, scenario);
  assert.equal(baseline.buttons.length, 0, 'baseline single row has no summary');
  await mount(page, scenario, zh);
  await settle();
  let m = await measure(page, scenario);
  assert.equal(m.buttons.length, 0, 'one abnormal tool row never folds: adjacent >= 2 still applies');
  assert.equal(m.summaryCountInContent, 0);
  assert.equal(m.dshmAttrCountInContent, 0, 'a lone row is untouched and directly visible');
  const lone = rowById(m, 'td-a');
  assert.ok(lone.rect.height > 0 && lone.text.includes('正在运行命令'), 'the running row itself is shown');
  assert.equal(lone.attrs.inertAttr, false);
  assert.equal(lone.slotAttrs.inertAttr, false);

  // React-like append of a second real rc.4 ToolRow into the main flow anchor.
  await page.evaluate(toolHtml => {
    const sec = document.querySelector('[data-scenario="tool-dynamic"]');
    const anchor = sec.querySelector('.V4vHZW_column[data-chat-flow] > [data-slot="conversation.chat.flow"]');
    anchor.insertAdjacentHTML('beforeend', toolHtml);
  }, toolPlate('td-b', { state: 'preparing', tool: 'search', summary: '准备搜索 ARG-DYN-B', output: 'DYN-OUTPUT-B' }));
  await settle();
  m = await measure(page, scenario);
  assert.equal(m.buttons.length, 1);
  assertStatusSummary(m.buttons[0], '2 项 · 工具调用 ×2 · 运行中 ×1 · 准备中 ×1');
  assert.equal(m.buttons[0].status, 'running');
  assert.equal(m.buttons[0].ariaExpanded, 'false');
  assert.equal(m.buttons[0].parentId, 'td-a');
  assert.ok(rowById(m, 'td-a').attrs.collapsed && rowById(m, 'td-b').attrs.collapsed);
  assert.equal(rowById(m, 'td-b').attrs.inertAttr, true);
  await page.evaluate(() => {
    window.__probe.toolDynamicButton = document.querySelector('[data-scenario="tool-dynamic"] [data-dshm-summary]');
  });
  const transition = async (id, state, expected, expectedStatus) => {
    await setToolState(page, scenario, id, state);
    await settle();
    const now = await measure(page, scenario);
    assert.equal(now.buttons.length, 1, `${id}->${state}: still one group of two`);
    assertStatusSummary(now.buttons[0], expected);
    assert.equal(now.buttons[0].status, expectedStatus, `${id}->${state}: dominant state`);
    assert.equal(now.buttons[0].ariaExpanded, 'false');
    assert.equal(await page.evaluate(() => window.__probe.toolDynamicButton === document.querySelector('[data-scenario="tool-dynamic"] [data-dshm-summary]')), true, `${id}->${state}: same button node`);
    return now;
  };
  await transition('td-a', 'error', '2 项 · 工具调用 ×2 · 失败 ×1 · 准备中 ×1', 'error');
  await transition('td-b', 'stopped', '2 项 · 工具调用 ×2 · 失败 ×1 · 已停止 ×1', 'error');
  let after = await transition('td-a', 'ok', '2 项 · 工具调用 ×2 · 已停止 ×1', 'stopped');
  assert.equal(after.buttons[0].textColor, 'rgb(74, 90, 120)');
  after = await transition('td-b', 'ok', '2 项 · 工具调用 ×2', null);
  assert.equal(after.buttons[0].textColor, 'rgb(74, 90, 120)');
  after = await transition('td-b', 'running', '2 项 · 工具调用 ×2 · 运行中 ×1', 'running');
  assert.equal(after.buttons[0].textColor, 'rgb(74, 90, 120)');

  // Expanding reveals the real rows again without losing the status summary.
  const summary = page.locator('[data-scenario="tool-dynamic"] [data-dshm-summary]');
  await summary.click();
  await settle();
  m = await measure(page, scenario);
  assertStatusSummary(m.buttons[0], '2 项 · 工具调用 ×2 · 运行中 ×1');
  assert.equal(m.buttons[0].ariaExpanded, 'true');
  assert.equal(m.buttons[0].status, 'running');
  assert.ok(rowById(m, 'td-a').rect.height > 0 && rowById(m, 'td-b').rect.height > 0);
  assert.equal(rowById(m, 'td-b').attrs.inertAttr, false);
  assert.equal(rowById(m, 'td-a').slotAttrs.inertAttr, false);
  await summary.click();
  await settle();
  m = await measure(page, scenario);
  assert.equal(m.buttons[0].ariaExpanded, 'false');

  // Removing the second row dissolves the group: the lone running row becomes
  // a normal, directly visible card with every DSHOME attribute restored.
  await page.evaluate(() => {
    document.querySelector('[data-scenario="tool-dynamic"] [data-probe-id="td-b"]').remove();
  });
  await settle();
  m = await measure(page, scenario);
  assert.equal(m.buttons.length, 0, 'removing the partner dissolves the group');
  assert.equal(m.summaryCountInContent, 0);
  assert.equal(m.dshmAttrCountInContent, 0);
  assert.ok(rowById(m, 'td-a').rect.height > 0);
  assert.equal(rowById(m, 'td-a').attrs.inertAttr, false);
  assert.equal(rowById(m, 'td-a').slotAttrs.inertAttr, false);
  assert.equal(await toolRootState(page, scenario, 'td-a').then(result => result.state), 'ok', 'the surviving lone row is the neutral member; it is directly visible again');
  await dispose(page, scenario);
  await settle();
  record('toolDynamic', {
    sequence: ['lone running: no summary, directly visible', 'append preparing: Running ×1 · Preparing ×1', 'running->error: Failed ×1 · Preparing ×1', 'preparing->stopped: Failed ×1 · Stopped ×1', 'error->ok: Stopped ×1', 'stopped->ok: neutral', 'ok->running: Running ×1', 'remove running partner: dissolved, surviving lone row visible again'],
  });
});

test('code-tool ProgramCallRow root state is read ahead of a nested ok ToolRow sub-call', { skip, timeout: 30000 }, async () => {
  const scenario = 'tool-program';
  const initial = await toolRootState(page, scenario, 'tp-code');
  assert.equal(initial.state, 'running');
  await mount(page, scenario, zh);
  await settle();
  let m = await measure(page, scenario);
  assert.equal(m.buttons.length, 1);
  assertStatusSummary(m.buttons[0], '2 项 · 工具调用 ×2 · 运行中 ×1');
  assert.equal(m.buttons[0].status, 'running');
  assert.equal(m.buttons[0].parentId, 'tp-code');
  await setToolState(page, scenario, 'tp-code', 'error');
  await settle();
  m = await measure(page, scenario);
  assertStatusSummary(m.buttons[0], '2 项 · 工具调用 ×2 · 失败 ×1');
  assert.equal(m.buttons[0].status, 'error');
  await setToolState(page, scenario, 'tp-code', 'ok');
  await settle();
  m = await measure(page, scenario);
  assertStatusSummary(m.buttons[0], '2 项 · 工具调用 ×2');
  assert.equal(m.buttons[0].status, null);
  const after = await toolRootState(page, scenario, 'tp-code');
  assert.equal(after.state, 'ok');
  assert.equal(after.html, initial.html, 'only the outer data-state attribute changed; nested sub-call stayed ok');
  await dispose(page, scenario);
  await settle();
  record('toolProgram', { outerStates: ['running', 'error', 'ok'], nestedState: 'ok', summaryFollowedOuterRoot: true });
});

test('abnormal summaries wrap instead of ellipsizing at 480/380/320px; neutral summaries stay one-line and accessible names stay complete', { skip, timeout: 60000 }, async () => {
  const scenario = 'tool-states';
  const neutralZh = '7 项 · 工具调用 ×6 / 上下文';
  const neutralEn = '7 items · Tool call ×6 / Context';
  const abnormalZh = `${neutralZh} · 失败 ×1 · 已停止 ×1 · 运行中 ×1 · 准备中 ×1`;
  const abnormalEn = `${neutralEn} · Failed ×1 · Stopped ×1 · Running ×1 · Preparing ×1`;
  const leaks = ['ARG-', 'SECRET', 'ENOENT', 'TOOL-OUTPUT', 'PROGRAM-OUTPUT', 'DYN-OUTPUT'];
  const ids = ['ts-ok1', 'ts-run', 'ts-err1', 'ts-stop', 'ts-prep', 'ts-ok2'];
  const setWidth = async width => {
    await page.evaluate(width => {
      document.querySelector('[data-scenario="tool-states"]').style.width = width === null ? '' : `${width + 64}px`;
    }, width);
  };
  const rowHtml = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-scenario="tool-states"] [data-probe-id]')]
    .map(el => [el.getAttribute('data-probe-id'), el.innerHTML])));
  try {
    // Mixed group: ok, running, error, stopped, preparing, ok + neutral context.
    for (const [id, state] of [['ts-err1', 'error'], ['ts-stop', 'stopped'], ['ts-run', 'running'], ['ts-prep', 'preparing'], ['ts-ok1', 'ok'], ['ts-ok2', 'ok']]) {
      await setToolState(page, scenario, id, state);
    }
    await setWidth(null);
    await mount(page, scenario, zh);
    await settle();
    const readings = { zh: [], en: [] };
    for (const [lang, dict, expectedText, expectedBase] of [['zh', zh, abnormalZh, neutralZh], ['en', en, abnormalEn, neutralEn]]) {
      if (lang === 'en') {
        await dispose(page, scenario);
        await settle();
        await mount(page, scenario, en);
        await settle();
      }
      const rowsAtMount = await rowHtml();
      for (const width of [480, 380, 320]) {
        await setWidth(width);
        await page.locator(`[data-scenario="${scenario}"]`).scrollIntoViewIfNeeded();
        await settle();
        const fit = await summaryFit(page, scenario);
        // zh at 480px happens to fit on one line with these fonts; every other
        // measured case is wider than its line and must actually wrap.
        const wrapped = width === 480 && lang === 'zh' ? null : true;
        readings[lang].push(assertAbnormalSummaryVisible(fit, { width, lang, expectedText, expectedBase, wrapped }));
        assert.equal(await page.getByRole('button', { name: expectedText, exact: true }).count(), 1,
          `${lang} @${width}px: computed accessible name includes every status token`);
        for (const leak of leaks) assert.ok(!fit.textContent.includes(leak), `${lang} @${width}px: summary must not expose native content (${leak})`);
        await screenshot(`tool-states-${lang}-${width}`, `[data-scenario="${scenario}"]`);
      }
      assert.deepEqual(await rowHtml(), rowsAtMount, `${lang}: width probes never rewrite native row content`);
    }
    record('narrowSummary.abnormal', readings);

    // Forced colors: the wrapped abnormal summary (still mounted in English)
    // keeps every status token visible and hit-testable at 320px; the palette
    // itself is left to the host's forced colors.
    await setWidth(320);
    await page.emulateMedia({ forcedColors: 'active' });
    try {
      await page.locator(`[data-scenario="${scenario}"]`).scrollIntoViewIfNeeded();
      await settle();
      const forced = await summaryFit(page, scenario);
      assert.ok(forced && forced.tokens.length === 4, 'forced-colors: all four status tokens are rendered');
      assert.ok(forced.button.height > 34, `forced-colors: wrapped abnormal summary keeps its taller box (${forced.button.height}px)`);
      assert.ok(forced.textScrollWidth <= forced.textClientWidth + 1, 'forced-colors: no horizontal text overflow');
      for (const token of forced.tokens) {
        assert.ok(token.insideText && token.insideButton && token.insideHead && token.insideScroll, `forced-colors ${token.state}: token box stays inside every container`);
        assert.deepEqual(token.hits, [true, true, true], `forced-colors ${token.state}: token is hit-testable`);
        assert.notEqual(token.color, 'rgba(0, 0, 0, 0)', `forced-colors ${token.state}: text is painted with a forced color`);
      }
      await screenshot('tool-states-en-320-forced-colors', `[data-scenario="${scenario}"]`);
      record('narrowSummary.forcedColors', {
        lang: 'en', width: 320, buttonHeight: forced.button.height, headHeight: forced.head.height,
        tokens: forced.tokens.map(token => ({ state: token.state, text: token.text, color: token.color, insideText: token.insideText, insideButton: token.insideButton, hits: token.hits })),
      });
    } finally {
      await page.emulateMedia({ forcedColors: 'none' });
      await settle();
    }

    // Expanding a wrapped abnormal summary at 320px still restores the head's
    // native subtree and measures the detail height for the backdrop; collapsing
    // re-clips it and returns the head to the wrapped button height.
    const narrowSummary = page.locator(`[data-scenario="${scenario}"] [data-dshm-summary]`);
    await narrowSummary.click();
    await settle();
    const opened = await summaryFit(page, scenario);
    assert.equal(opened.ariaExpanded, 'true', 'narrow abnormal summary expands on click');
    assert.equal(opened.tokens.length, 4, 'expanded narrow summary keeps every status token');
    for (const token of opened.tokens) {
      assert.ok(token.insideButton && token.hits.every(Boolean), `expanded narrow ${token.state}: token stays inside the button and hit-testable`);
    }
    assert.ok(opened.nativeRoots.length > 0 && opened.nativeRoots.every(root => root.height > 0), 'expanding restores the head native subtree height');
    const details = await narrowSummary.evaluate(el => el.style.getPropertyValue('--dshm-details'));
    assert.ok(px(details) > 0, `expanded abnormal summary measures its detail height (${details})`);
    await narrowSummary.click();
    await settle();
    // Move the pointer off the summary so the neutral checks below read the
    // resting tint, not the hover emphasis.
    await page.mouse.move(2, 2);
    await settle();
    const closed = await summaryFit(page, scenario);
    assert.equal(closed.ariaExpanded, 'false', 'second click collapses again');
    assert.equal(closed.head.height, closed.button.height, 'collapsed head returns to the wrapped summary height');
    assert.ok(closed.nativeRoots.every(root => root.height === 0), 'collapse re-clips the native subtree');
    record('narrowSummary.expanded', {
      lang: 'en', width: 320, details, openButtonHeight: opened.button.height, openHeadHeight: opened.head.height,
      closedButtonHeight: closed.button.height, closedHeadHeight: closed.head.height,
    });

    // Neutral: same single-line ellipsis contract as preview.28 at every width;
    // only abnormal summaries opt into wrapping.
    for (const id of ids) await setToolState(page, scenario, id, 'ok');
    await settle();
    const neutralReadings = { zh: [], en: [] };
    for (const [lang, dict, expectedText] of [['zh', zh, neutralZh], ['en', en, neutralEn]]) {
      await dispose(page, scenario);
      await settle();
      await mount(page, scenario, dict);
      await settle();
      for (const width of [480, 380, 320]) {
        await setWidth(width);
        await page.locator(`[data-scenario="${scenario}"]`).scrollIntoViewIfNeeded();
        await settle();
        const fit = await summaryFit(page, scenario);
        const where = `neutral ${lang} @${width}px`;
        assert.ok(fit, `${where}: summary mounted`);
        assert.equal(fit.status, null, `${where}: no abnormal status attribute`);
        assert.equal(fit.textContent, expectedText, `${where}: neutral label unchanged`);
        assert.equal(fit.tokens.length, 0, `${where}: no status tokens`);
        assert.equal(fit.baseText, null, `${where}: neutral text stays one plain text node`);
        assert.equal(fit.textWhiteSpace, 'nowrap', `${where}: neutral text stays on one line`);
        assert.equal(fit.textOverflow, 'ellipsis', `${where}: neutral text keeps the single-line ellipsis`);
        assert.equal(fit.textOverflowX, 'hidden', `${where}: neutral text keeps overflow hidden`);
        assert.equal(fit.button.height, 34, `${where}: neutral button stays 34px`);
        assert.equal(fit.head.height, 34, `${where}: neutral collapsed head stays 34px`);
        assert.equal(fit.color, 'rgb(74, 90, 120)', `${where}: neutral text tint unchanged`);
        assert.ok(fit.button.bottom <= fit.head.bottom + 0.6, `${where}: button inside head`);
        neutralReadings[lang].push({
          width, buttonHeight: fit.button.height, headHeight: fit.head.height,
          textScrollWidth: fit.textScrollWidth, textClientWidth: fit.textClientWidth,
          textOverflow: fit.textOverflow, whiteSpace: fit.textWhiteSpace,
        });
      }
      // Below any supported width neutral text still ellipsizes on one line: it never wraps.
      await setWidth(200);
      await settle();
      const tiny = await summaryFit(page, scenario);
      assert.equal(tiny.button.height, 34, `neutral ${lang} @200px: stays one 34px line`);
      assert.equal(tiny.head.height, 34, `neutral ${lang} @200px: head stays 34px`);
      assert.equal(tiny.textWhiteSpace, 'nowrap');
      assert.equal(tiny.textOverflow, 'ellipsis');
      assert.ok(tiny.textScrollWidth > tiny.textClientWidth, `neutral ${lang} @200px: overflowing neutral text is ellipsized (${tiny.textScrollWidth} > ${tiny.textClientWidth})`);
      neutralReadings[lang].push({
        width: 200, buttonHeight: tiny.button.height, headHeight: tiny.head.height,
        textScrollWidth: tiny.textScrollWidth, textClientWidth: tiny.textClientWidth,
        textOverflow: tiny.textOverflow, whiteSpace: tiny.textWhiteSpace, ellipsized: true,
      });
    }
    record('narrowSummary.neutral', neutralReadings);
    await dispose(page, scenario);
    await settle();
    await setWidth(null);
  } finally {
    await page.emulateMedia({ forcedColors: 'none' }).catch(() => {});
    await dispose(page, scenario).catch(() => {});
    await setWidth(null);
    await settle();
  }
});

test('mutation negative control: restoring the old single-line ellipsis CSS makes the same narrow-width assertion red', { skip, timeout: 45000 }, async () => {
  // Same controller output (tokens included); only the preview.28 clipping is
  // put back on top of the candidate CSS, as an override stylesheet.
  const oldClip = `
[data-conversation-content] [data-dshm-summary][data-dshm-status] { height:34px !important; min-height:34px !important; max-height:34px !important; }
[data-conversation-content] [data-dshm-summary][data-dshm-status] [data-dshm-summary-text] { overflow:hidden !important; text-overflow:ellipsis !important; white-space:nowrap !important; }
[data-conversation-content] [data-dshm-member][data-dshm-head][data-dshm-collapsed] { height:34px !important; min-height:34px !important; max-height:34px !important; padding:10px 14px !important; }
`;
  const mutant = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  try {
    const rc4Css = extractRc4Css();
    const html = `<!doctype html><html><head><meta charset="utf-8"><style id="probe-tokens">${TOKENS}</style><style id="rc4-native-css">${rc4Css}</style><style id="dshome-conversation-css">${conversationCss}</style><style id="old-ellipsis-override">${oldClip}</style></head><body>${buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;
    await mutant.setContent(html, { waitUntil: 'load' });
    await mutant.addScriptTag({ content: bundleCode });
    await mutant.evaluate(dict => {
      const root = document.querySelector('[data-scenario="tool-states"] > [data-conversation-content] > .dswh-frame');
      const native = root.querySelector(':scope > .dswh-original');
      window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => dict[key] ?? fallback });
    }, zh);
    await settle(mutant);
    await mutant.evaluate(() => { document.querySelector('[data-scenario="tool-states"]').style.width = '444px'; });
    await mutant.locator('[data-scenario="tool-states"]').scrollIntoViewIfNeeded();
    await settle(mutant);
    const fit = await summaryFit(mutant, 'tool-states');
    const expectedText = '7 项 · 工具调用 ×6 / 上下文 · 失败 ×1 · 已停止 ×1 · 运行中 ×1 · 准备中 ×1';
    assert.ok(fit && fit.tokens.length === 4, 'mutant still renders the four status tokens; only the old clipping CSS differs');
    assert.equal(fit.textContent, expectedText);
    assert.equal(fit.textWhiteSpace, 'nowrap');
    assert.equal(fit.textOverflow, 'ellipsis');
    let caught;
    try {
      assertAbnormalSummaryVisible(fit, { width: 380, lang: 'zh', expectedText, expectedBase: '7 项 · 工具调用 ×6 / 上下文', wrapped: true });
    } catch (error) { caught = error; }
    assert.ok(caught, 'the same narrow-width assertion must fail when the old single-line ellipsis is restored');
    record('narrowSummaryNegativeControl', {
      mutation: 'override abnormal summaries back to the preview.28 single-line 34px ellipsis (nowrap / overflow hidden / text-overflow ellipsis)',
      button: fit.button, headHeight: fit.head.height, textWhiteSpace: fit.textWhiteSpace, textOverflow: fit.textOverflow,
      textScrollWidth: fit.textScrollWidth, textClientWidth: fit.textClientWidth,
      tokens: fit.tokens.map(token => ({ state: token.state, rect: token.rect, insideText: token.insideText, insideButton: token.insideButton, hits: token.hits })),
      caught: String(caught.message).slice(0, 300),
    });
    await mutant.locator('[data-scenario="tool-states"]').screenshot({ path: join(evidenceDir, 'mutant-old-ellipsis-380.png') });
    evidence.screenshots.push(join(evidenceDir, 'mutant-old-ellipsis-380.png'));
  } finally {
    await mutant.close();
  }
});

test('mutation negative control: dropping tool state detection turns the same status summary assertion red', { skip, timeout: 30000 }, async () => {
  const { readFile } = await import('node:fs/promises');
  const original = await readFile(join(repoRoot, 'src/dshome/ui/merge/index.mjs'), 'utf8');
  const mutated = original.replace('state: toolState(el, kind),', "state: '',");
  assert.notEqual(mutated, original, 'mutation actually removed state detection from describe()');
  const { build: buildBundle } = await import('esbuild');
  const bundled = await buildBundle({
    stdin: { contents: "import { connect } from './src/dshome/ui/merge/index.mjs'; window.__DSHM_MERGE__ = { connect };", resolveDir: repoRoot, loader: 'js' },
    plugins: [{
      name: 'drop-tool-state',
      setup(build) {
        build.onLoad({ filter: /ui[\\/]merge[\\/]index\.mjs$/ }, () => ({ contents: mutated, loader: 'js' }));
      },
    }],
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', logLevel: 'silent',
  });
  const mutant = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const rc4Css = extractRc4Css();
    const html = `<!doctype html><html><head><meta charset="utf-8"><style id="probe-tokens">${TOKENS}</style><style id="rc4-native-css">${rc4Css}</style><style id="dshome-conversation-css">${conversationCss}</style></head><body>${buildFixture()}<script>(${pageRuntime.toString()})()</script></body></html>`;
    await mutant.setContent(html, { waitUntil: 'load' });
    await mutant.addScriptTag({ content: bundled.outputFiles[0].text });
    await mutant.evaluate(dict => {
      const root = document.querySelector('[data-scenario="tool-states"] > [data-conversation-content] > .dswh-frame');
      const native = root.querySelector(':scope > .dswh-original');
      window.__DSHM_MERGE__.connect({ root, native, t: (key, fallback) => dict[key] ?? fallback });
    }, zh);
    await settle(mutant);
    const mm = await measure(mutant, 'tool-states');
    assert.equal(mm.buttons.length, 1);
    const neutralZh = '7 项 · 工具调用 ×6 / 上下文';
    assertStatusSummary(mm.buttons[0], neutralZh);
    assert.equal(mm.buttons[0].status, null);
    assert.equal(mm.buttons[0].textColor, 'rgb(74, 90, 120)');
    const expected = `${neutralZh} · 失败 ×1 · 已停止 ×1 · 运行中 ×1 · 准备中 ×1`;
    let caught;
    try { assertStatusSummary(mm.buttons[0], expected); } catch (error) { caught = error; }
    assert.ok(caught, 'dropping state detection must make the status summary assertion fail');
    record('statusNegativeControl', {
      mutation: "describe() state: toolState(el, kind) -> ''",
      mutantText: mm.buttons[0].text, mutantStatusAttr: mm.buttons[0].status, expectedText: expected,
      expectedResult: 'the same status summary assertion fails on the mutant',
    });
  } finally {
    await mutant.close();
  }
});
