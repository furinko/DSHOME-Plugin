import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeLayout, effectiveWidth, encodeLayout, formatPercent, layoutLimit, layoutStore,
  maxWidth, minWidth, paneMinWidth, presetPressed, presets, splitBreakpoint, widthRange, widthView,
} from '../../../src/dshome/workspace/layout.mjs';
import { createSessions } from '../../../src/dshome/workspace/model.mjs';
import { css } from '../../../src/dshome/workspace/styles.mjs';

const near = (actual, expected, tolerance, message) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected} ±${tolerance}, got ${actual}`);
};

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  const storage = {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
  };
  return storage;
}

async function workspace({ storage = memoryStorage(), width = 660, open = true } = {}) {
  const manager = createSessions(() => ({
    async list(path) { return { path, root: '/project', entries: [] }; },
    suspend() {}, dispose() {},
  }), () => storage);
  const store = manager.session('A');
  store.start();
  if (open) {
    await store.revealFiles();
    store.newNote();
  }
  store.measureStage(width);
  return { manager, store, storage, key: 'dshome-plugin.workspace.layout.v1:A' };
}

test('width floor is derived per visible split and never creates a silent ARIA plateau', () => {
  assert.equal(paneMinWidth, 204);
  assert.equal(splitBreakpoint, 620);
  assert.equal(minWidth, 22);
  assert.equal(maxWidth, 45);
  for (const unknown of [0, -1, NaN, 300, 620]) {
    assert.deepEqual(widthRange(unknown), { min: 22, max: 45 });
    assert.equal(effectiveWidth(22, unknown), 22, `no floor is applied outside a visible split (${unknown})`);
  }
  const expected = new Map([
    [621, 32.86], [640, 31.88], [660, 30.91], [680, 30], [700, 29.15], [720, 28.34],
    [800, 25.5], [880, 23.19], [900, 22.67], [1000, 22],
  ]);
  for (const [container, floor] of expected) {
    const range = widthRange(container);
    assert.equal(range.min, floor, `effective min at ${container}px`);
    assert.equal(range.max, 45);
    let previous = null;
    for (let p = 22; p <= 45; p++) {
      const value = effectiveWidth(p, container);
      const rendered = container * value / 100;
      assert.equal(value, Math.max(floor, p), `configured ${p} at ${container}px`);
      assert.ok(rendered >= paneMinWidth - 1e-9, `effective ${value}% keeps 204px at ${container}px`);
      // Equivalent to the retained CSS max(204px, width%), but reported as the
      // value that actually wins instead of the swallowed configured integer.
      near(rendered, Math.max(paneMinWidth, container * p / 100), 0.1, `${p}% at ${container}px`);
      if (previous) {
        assert.equal(rendered > previous.rendered + 0.01, value > previous.value,
          `pixel change and ARIA change agree for ${previous.p}->${p} at ${container}px`);
      }
      previous = { p, value, rendered };
    }
    const shared = Array.from({ length: Math.floor(Math.min(floor, 45)) - 22 + 1 }, (_, i) => effectiveWidth(22 + i, container));
    assert.ok(shared.every(value => value === floor), `all floor-clamped tiers report ${floor}`);
    const firstAbove = Math.floor(floor) + 1;
    if (firstAbove <= 45) assert.ok(effectiveWidth(firstAbove, container) > effectiveWidth(firstAbove - 1, container));
    // At 660px the old bug was 22..30 all rendering 204px while ARIA changed on every step.
    if (container === 660) {
      assert.deepEqual([22, 25, 29, 30].map(p => effectiveWidth(p, container)), [30.91, 30.91, 30.91, 30.91]);
      assert.equal(effectiveWidth(31, container), 31);
      near(container * 30.91 / 100, 204.006, 0.001, 'rounded effective floor still clears 204px');
    }
  }
  assert.equal(formatPercent(30.91000000001), '30.91');
  assert.equal(formatPercent(30), '30');
  // Real Chromium checks the layout; this guards against someone deleting the CSS floor
  // while only making JS unit tests pass.
  assert.match(css, /\.dshome-ws \.ws-grid \{[^}]*grid-template-columns:max\(204px,var\(--ws-width\)\)/);
  assert.match(css, /\.ws-grid\[data-side=right\] \{ grid-template-columns:[^}]*max\(204px,var\(--ws-width\)\)/);
  assert.match(css, /@container dshome-ws \(max-width:620px\)/);
});

test('widthView applies a fit only to a visible left/right split', () => {
  const layout = { ...presets.split, width: 29 };
  const args = { tree: true, selected: 1, stageWidth: 660, fitted: 36.97 };
  assert.deepEqual(widthView(layout, args), { split: true, min: 30.91, max: 45, value: 36.97 });
  assert.equal(widthView(layout, args).value, 36.97, 'a fitted effective percentage wins while split');
  for (const patch of [{ tree: false }, { selected: null }, { selected: '' }, { stageWidth: 620 }]) {
    assert.deepEqual(widthView(layout, { ...args, ...patch }), { split: false, min: 22, max: 45, value: 29 });
  }
  for (const [fitted, value] of [[null, 30.91], [10, 30.91], [99, 45]]) {
    assert.deepEqual(widthView(layout, { ...args, fitted }), { split: true, min: 30.91, max: 45, value });
  }
  for (const side of ['hidden', 'editor', 'files']) {
    const view = widthView({ ...layout, side }, args);
    assert.deepEqual(view, { split: false, min: 22, max: 45, value: 29 }, `${side} ignores fit and floor`);
  }
  const right = widthView({ ...presets.split, side: 'right', width: 34 }, { ...args, stageWidth: 621, fitted: null });
  assert.deepEqual(right, { split: true, min: 32.86, max: 45, value: 34 });
});

test('version-1 integer JSON remains strict, round-trips and loads old saved percentages', () => {
  for (const layout of Object.values(presets)) {
    const raw = encodeLayout(layout);
    assert.equal(JSON.parse(raw).version, 1);
    assert.ok(Number.isInteger(JSON.parse(raw).width));
    assert.deepEqual(decodeLayout(raw), layout);
  }
  assert.ok(encodeLayout(presets.split).length < layoutLimit);
  const invalid = [
    { ...presets.split, width: 30.91 }, { ...presets.split, width: '29' },
    { ...presets.split, width: 21 }, { ...presets.split, width: 46 },
    { ...presets.split, version: 2 }, { ...presets.split, extra: true },
    { ...presets.split, side: 'docked' }, { ...presets.split, wrap: 'false' },
    { ...presets.split, path: '/project/a' },
  ];
  for (const value of invalid) {
    assert.throws(() => encodeLayout(value), /INVALID_LAYOUT/);
    assert.throws(() => decodeLayout(JSON.stringify(value)), /INVALID_LAYOUT/);
  }
  assert.throws(() => decodeLayout('not json'), SyntaxError);
  const storage = memoryStorage();
  const codec = layoutStore('A', () => storage);
  assert.equal(codec.load(), null);
  codec.save({ ...presets.split, width: 29 });
  assert.equal(JSON.parse(storage.getItem('dshome-plugin.workspace.layout.v1:A')).width, 29);
  assert.deepEqual(codec.load(), { ...presets.split, width: 29 });
  // A value written by the old build is still the exact same version-1 schema.
  storage.setItem('dshome-plugin.workspace.layout.v1:A', JSON.stringify({ version: 1, side: 'left', width: 29, wrap: false }));
  assert.equal(codec.load().width, 29);
});

test('store persists integer preference separately from fractional effective fit', async () => {
  const { manager, store, storage, key } = await workspace();
  let state = store.snapshot();
  assert.deepEqual(state.layout, presets.split);
  assert.equal(state.widthFit, null);
  assert.equal(state.stageWidth, 660);
  const view = () => widthView(store.snapshot().layout, {
    tree: store.snapshot().tree, selected: store.snapshot().selected,
    stageWidth: store.snapshot().stageWidth, fitted: store.snapshot().widthFit,
  });
  assert.equal(view().value, 30.91);

  // Clamped no-ops neither change the fit nor normalise old config 29 to 31.
  store.resizeWidth(30.7);
  state = store.snapshot();
  assert.equal(state.layout.width, 29);
  assert.equal(state.widthFit, null);
  assert.equal(view().value, 30.91);

  store.resizeWidth(31.0615);
  state = store.snapshot();
  assert.equal(state.layout.width, 31);
  assert.equal(state.widthFit, 31.06);
  assert.equal(view().value, 31.06);

  store.resizeWidth(36.9706);
  state = store.snapshot();
  assert.equal(state.layout.width, 37);
  assert.equal(state.widthFit, 36.97);
  assert.equal(view().value, 36.97);
  store.layout('save');
  const saved = JSON.parse(storage.getItem(key));
  assert.deepEqual(saved, { version: 1, side: 'left', width: 37, wrap: false });
  assert.deepEqual(decodeLayout(storage.getItem(key)), saved);
  assert.equal(store.snapshot().widthFit, 36.97, 'saving does not discard the live fractional fit');

  // Upper/lower clamps are exact, and the next movement works from the limit.
  store.resizeWidth(999);
  assert.equal(store.snapshot().widthFit, 45);
  assert.equal(store.snapshot().layout.width, 45);
  store.resizeWidth(10);
  assert.equal(store.snapshot().widthFit, 30.91);
  assert.equal(store.snapshot().layout.width, 31);
  store.resizeWidth(31.21);
  assert.equal(store.snapshot().widthFit, 31.21);

  store.layout('restore');
  state = store.snapshot();
  assert.equal(state.layout.width, 37);
  assert.equal(state.widthFit, null);
  assert.equal(view().value, 37);
  store.layout('reset');
  state = store.snapshot();
  assert.deepEqual(state.layout, presets.split);
  assert.equal(state.widthFit, null);
  assert.equal(view().value, 30.91);

  // A loser width that is still valid on its own fails strict integer validation.
  store.layout('set', { width: 30.5 });
  assert.equal(store.snapshot().feedback.word, 'layoutUnavailable');
  assert.deepEqual(store.snapshot().layout, presets.split);
  manager.dispose();
});

test('side/wrap edits keep a fraction; presets, imports and saved layouts reset to config', async () => {
  const { manager, store, storage, key } = await workspace();
  store.resizeWidth(36.9706);
  store.layout('set', { wrap: true });
  assert.equal(store.snapshot().layout.width, 37);
  assert.equal(store.snapshot().layout.wrap, true);
  assert.equal(store.snapshot().widthFit, 36.97);
  store.layout('set', { side: 'right' });
  assert.equal(store.snapshot().layout.side, 'right');
  assert.equal(store.snapshot().widthFit, 36.97);
  store.layout('set', { width: 29 });
  assert.equal(store.snapshot().layout.width, 29);
  assert.equal(store.snapshot().widthFit, null);
  assert.equal(widthView(store.snapshot().layout, { tree: true, selected: 1, stageWidth: 660 }).value, 30.91);
  store.layout('set', presets.review);
  assert.deepEqual(store.snapshot().layout, presets.review);
  assert.equal(store.snapshot().widthFit, null);

  const oldSaved = encodeLayout({ ...presets.review, width: 29, wrap: false });
  await store.importLayout({ size: oldSaved.length, text: async () => oldSaved });
  assert.deepEqual(store.snapshot().layout, { ...presets.review, width: 29, wrap: false });
  assert.equal(store.snapshot().widthFit, null);
  assert.equal(store.snapshot().layout.side, 'right');
  assert.equal(widthView(store.snapshot().layout, { tree: true, selected: 1, stageWidth: 660 }).value, 30.91);
  assert.equal(storage.getItem(key), null, 'import does not write saved storage before explicit save');
  manager.dispose();
});

test('single-pane and non-split layouts keep discrete config steps', async () => {
  const { manager, store } = await workspace({ width: 620 });
  let state = store.snapshot();
  assert.equal(widthView(state.layout, { tree: state.tree, selected: state.selected, stageWidth: state.stageWidth }).split, false);
  store.resizeWidth(31.5);
  state = store.snapshot();
  assert.equal(state.layout.width, 32);
  assert.equal(state.widthFit, null);
  assert.equal(effectiveWidth(state.layout.width, 620), 32);

  store.measureStage(660);
  store.layout('set', { width: 29 });
  assert.equal(widthView(store.snapshot().layout, { tree: true, selected: store.snapshot().selected, stageWidth: 660 }).value, 30.91);
  store.layout('set', { side: 'hidden' });
  state = store.snapshot();
  assert.equal(state.layout.side, 'hidden');
  assert.equal(state.tree, false, 'hidden side retires the tree');
  assert.deepEqual(widthView(state.layout, { tree: state.tree, selected: state.selected, stageWidth: 660 }),
    { split: false, min: 22, max: 45, value: 29 });
  store.resizeWidth(29.6);
  assert.equal(store.snapshot().layout.width, 30, 'non-split slider rounds to integer config');
  assert.equal(store.snapshot().widthFit, null);
  manager.dispose();

  // Editor-only (no tree) also shows config 29 rather than an irrelevant floor value.
  const editorOnly = await workspace({ open: false, width: 660 });
  editorOnly.store.newNote();
  const e = editorOnly.store.snapshot();
  assert.equal(e.tree, false);
  assert.deepEqual(widthView(e.layout, { tree: e.tree, selected: e.selected, stageWidth: e.stageWidth }),
    { split: false, min: 22, max: 45, value: 29 });
  editorOnly.manager.dispose();
});

test('presetPressed is true only while the effective state is exactly that preset', async () => {
  // Exact preset configs with no fractional fit light only themselves.
  for (const [name, preset] of Object.entries(presets)) {
    for (const [other, candidate] of Object.entries(presets)) {
      assert.equal(presetPressed(candidate, preset, null), name === other, `${name} config highlights only ${other}`);
      assert.equal(presetPressed(candidate, preset), name === other, `${name} config defaults fitted to null`);
    }
  }
  // A fractional fit that rounds to the preset integer is not the preset.
  const splitFit = { ...presets.split, width: 29 };
  assert.equal(presetPressed(presets.split, splitFit, 28.6), false, 'W900 fit 28.6% stored as 29 is not split');
  assert.equal(presetPressed(presets.split, splitFit, 29.34), false, 'fit 29.34% stored as 29 is not split');
  assert.equal(presetPressed(presets.split, splitFit, 28.66), false);
  assert.equal(presetPressed(presets.split, splitFit, 30.91), false, 'a floor-clamped fit is not the preset integer');
  assert.equal(presetPressed(presets.split, splitFit, 29), true, 'a fit equal to the preset integer is exact');
  assert.equal(presetPressed(presets.split, splitFit, 29.0), true);
  // review (right / wrap / 34) follows the same strict rule.
  const reviewFit = { ...presets.review, width: 34 };
  assert.equal(presetPressed(presets.review, reviewFit, 34.4), false, 'fit 34.4% stored as 34 is not review');
  assert.equal(presetPressed(presets.review, reviewFit, 33.6), false, 'fit 33.6% stored as 34 is not review');
  assert.equal(presetPressed(presets.review, reviewFit, 34), true);
  assert.equal(presetPressed(presets.review, reviewFit, null), true);
  assert.equal(presetPressed(presets.split, reviewFit, 34), false, 'a review-shaped fit never lights split');
  // side, wrap and width must all match.
  assert.equal(presetPressed(presets.review, { ...presets.review, wrap: false }, 34), false);
  assert.equal(presetPressed(presets.review, { ...presets.review, side: 'left' }, 34), false);
  assert.equal(presetPressed(presets.split, { ...presets.split, side: 'right' }, 29), false);
  assert.equal(presetPressed(presets.split, { ...presets.split, wrap: true }, 29), false);
  assert.equal(presetPressed(presets.split, { ...presets.split, width: 30 }, 29), false);
  // A stale fractional fit left while the side is hidden keeps focus unlit
  // until the preset is clicked and clears it.
  assert.equal(presetPressed(presets.focus, presets.focus, 28.6), false, 'hidden side with a latent fractional fit is not exact focus');
  assert.equal(presetPressed(presets.focus, presets.focus, null), true);
  assert.equal(presetPressed(null, presets.split, null), false);
  assert.equal(presetPressed(presets.split, null, null), false);

  // The real width store produces exactly the reported W900 state:
  // fit 28.6% with rounded config 29; presets reset the integer and clear fit.
  const { manager, store } = await workspace({ width: 900 });
  store.resizeWidth(28.6);
  let state = store.snapshot();
  assert.equal(state.layout.width, 29);
  assert.equal(state.widthFit, 28.6);
  assert.equal(widthView(state.layout, { tree: state.tree, selected: state.selected, stageWidth: state.stageWidth, fitted: state.widthFit }).value, 28.6);
  assert.equal(presetPressed(presets.split, state.layout, state.widthFit), false, 'store fit 28.6 / width 29 is not split');
  store.layout('set', presets.split);
  state = store.snapshot();
  assert.deepEqual(state.layout, presets.split);
  assert.equal(state.widthFit, null);
  assert.equal(presetPressed(presets.split, state.layout, state.widthFit), true);
  store.layout('set', presets.review);
  store.resizeWidth(33.6);
  state = store.snapshot();
  assert.equal(state.layout.width, 34);
  assert.equal(state.widthFit, 33.6);
  assert.equal(presetPressed(presets.review, state.layout, state.widthFit), false, 'store fit 33.6 / width 34 is not review');
  store.layout('set', presets.review);
  state = store.snapshot();
  assert.deepEqual(state.layout, presets.review);
  assert.equal(state.widthFit, null);
  assert.equal(presetPressed(presets.review, state.layout, state.widthFit), true);
  manager.dispose();
});
