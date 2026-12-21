import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KIND_LABEL_KEYS, MERGE_KINDS, TOOL_STATE_LABEL_KEYS, TOOL_STATE_ORDER, isMergeable, planContainer, summarize, summarizeParts, summarizeSegments, summarizeStates } from '../../../src/dshome/ui/merge/plan.mjs';
import { createMergeState } from '../../../src/dshome/ui/merge/state.mjs';
import { en, zh } from '../../../src/dshome/entry/locale.mjs';

const row = (key, kind, extra = {}) => ({ key, kind, ...extra });
const tr = dictionary => (key, fallback) => dictionary[key] ?? fallback;

test('the merge kind list is exactly the seven outer process kinds and every kind has a bilingual label key', () => {
  assert.deepEqual(MERGE_KINDS, ['tool-call', 'context', 'system-prompt', 'command', 'manual-compaction', 'compaction', 'turn-process']);
  assert.deepEqual(Object.keys(KIND_LABEL_KEYS), [...MERGE_KINDS]);
  for (const kind of MERGE_KINDS) {
    const key = KIND_LABEL_KEYS[kind];
    assert.ok(key.startsWith('mergeKind'));
    assert.ok(zh[key] && en[key] && zh[key] !== en[key], `${kind} must be localized in both languages`);
  }
  for (const key of ['mergeCountUnit', 'mergeExpand', 'mergeCollapse']) {
    assert.ok(zh[key] && en[key] && zh[key] !== en[key], key);
  }
  assert.match(zh.mergeCountUnit, /项/);
  assert.match(en.mergeCountUnit, /items/);
});

test('runs of at least two adjacent mergeable rows become one group; lone rows stay lone', () => {
  assert.deepEqual(planContainer([row('a', 'tool-call')]), []);
  const pair = planContainer([row('a', 'tool-call'), row('b', 'context')]);
  assert.equal(pair.length, 1);
  assert.deepEqual(pair[0].keys, ['a', 'b']);
  assert.equal(pair[0].count, 2);
  assert.equal(pair[0].anchor, 'a');
  assert.equal(pair[0].scope, 'main');
  assert.deepEqual(pair[0].parts, [{ kind: 'tool-call', count: 1 }, { kind: 'context', count: 1 }]);
  // Consecutive runs separated by exactly one boundary row.
  const rows = [
    row('a', 'context'), row('b', 'tool-call'),
    row('u', 'user'),
    row('c', 'system-prompt'), row('d', 'command'), row('e', 'tool-call'),
    row('s', 'turn-tail'),
  ];
  const groups = planContainer(rows, 'group:g1');
  assert.deepEqual(groups.map(group => group.keys), [['a', 'b'], ['c', 'd', 'e']]);
  assert.ok(groups.every(group => group.scope === 'group:g1'));
  assert.deepEqual(groups[1].parts, [{ kind: 'system-prompt', count: 1 }, { kind: 'command', count: 1 }, { kind: 'tool-call', count: 1 }]);
});

test('every abnormal tool state has paired zh/en copy and is counted only on tool-call rows in priority order', () => {
  assert.deepEqual(TOOL_STATE_ORDER, ['error', 'stopped', 'running', 'preparing']);
  for (const state of TOOL_STATE_ORDER) {
    const key = TOOL_STATE_LABEL_KEYS[state];
    assert.ok(key && key.startsWith('mergeState'), state);
    assert.ok(zh[key] && en[key] && zh[key] !== en[key], `${state} must be localized in both languages`);
  }
  const rows = [
    row('a', 'tool-call', { state: 'preparing' }),
    row('b', 'tool-call', { state: 'running' }),
    row('c', 'context', { state: 'error' }), // other kinds never carry tool state into the summary
    row('d', 'tool-call', { state: 'error' }),
    row('e', 'tool-call', { state: 'ok' }),
    row('f', 'tool-call', { state: 'error' }),
    row('g', 'tool-call', { state: 'stopped' }),
    row('h', 'tool-call', { state: 'future-state' }), // unknown states stay neutral, never guessed as errors
    row('i', 'tool-call'),
  ];
  assert.deepEqual(summarizeStates(rows), [
    { state: 'error', count: 2 }, { state: 'stopped', count: 1 }, { state: 'running', count: 1 }, { state: 'preparing', count: 1 },
  ]);
  const groups = planContainer(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 9);
  assert.deepEqual(groups[0].states, summarizeStates(rows));
  // A lone abnormal row never becomes a group: adjacent >= 2 still applies.
  assert.deepEqual(planContainer([row('solo', 'tool-call', { state: 'error' })]), []);
  // State does not turn a boundary into a mergeable row or bridge across it.
  assert.deepEqual(planContainer([row('x', 'tool-call', { state: 'running' }), row('u', 'user'), row('y', 'tool-call', { state: 'error' })]), []);
});

test('summary text spells out abnormal tool states in zh/en without exposing row content', () => {
  const rows = [
    row('a', 'tool-call', { state: 'error', title: 'SECRET-ARG-1', output: 'SECRET-OUTPUT-1' }),
    row('b', 'tool-call', { state: 'error' }),
    row('c', 'tool-call', { state: 'stopped' }),
    row('d', 'tool-call', { state: 'running' }),
    row('e', 'tool-call', { state: 'preparing' }),
    row('f', 'context', { state: 'error' }),
  ];
  const [group] = planContainer(rows);
  assert.deepEqual(group.states, [
    { state: 'error', count: 2 }, { state: 'stopped', count: 1 }, { state: 'running', count: 1 }, { state: 'preparing', count: 1 },
  ]);
  const zhText = summarize(group.parts, tr(zh), group.states);
  const enText = summarize(group.parts, tr(en), group.states);
  assert.equal(zhText, '6 项 · 工具调用 ×5 / 上下文 · 失败 ×2 · 已停止 ×1 · 运行中 ×1 · 准备中 ×1');
  assert.equal(enText, '6 items · Tool call ×5 / Context · Failed ×2 · Stopped ×1 · Running ×1 · Preparing ×1');
  for (const text of [zhText, enText]) {
    for (const secret of ['SECRET-ARG', 'SECRET-OUTPUT']) assert.ok(!text.includes(secret), 'row content never enters the summary');
  }
  // The status-free call shape (and an all-ok/neutral group) keeps the old label.
  assert.equal(summarize(group.parts, tr(en)), '6 items · Tool call ×5 / Context');
  assert.equal(summarize(group.parts, tr(en), []), '6 items · Tool call ×5 / Context');
  const neutral = planContainer([row('ok1', 'tool-call', { state: 'ok' }), row('ok2', 'tool-call')]);
  assert.deepEqual(neutral[0].states, []);
  assert.equal(summarize(neutral[0].parts, tr(zh), neutral[0].states), '2 项 · 工具调用 ×2');
});

test('summary segments keep the base and each abnormal state token as one joined label', () => {
  const parts = [{ kind: 'tool-call', count: 5 }, { kind: 'context', count: 1 }];
  const states = [
    { state: 'error', count: 2 }, { state: 'stopped', count: 1 }, { state: 'running', count: 1 }, { state: 'preparing', count: 1 },
  ];
  const expected = [
    [zh, '6 项 · 工具调用 ×5 / 上下文', ['失败 ×2', '已停止 ×1', '运行中 ×1', '准备中 ×1']],
    [en, '6 items · Tool call ×5 / Context', ['Failed ×2', 'Stopped ×1', 'Running ×1', 'Preparing ×1']],
  ];
  for (const [dict, base, tokens] of expected) {
    const segments = summarizeSegments(parts, tr(dict), states);
    assert.equal(segments.base, base);
    assert.deepEqual(segments.states.map(token => token.state), ['error', 'stopped', 'running', 'preparing']);
    assert.deepEqual(segments.states.map(token => token.text), tokens);
    assert.equal(segments.text, summarize(parts, tr(dict), states), 'summarize joins the very same segments');
    assert.equal(segments.text, `${segments.base} · ${segments.states.map(token => token.text).join(' · ')}`);
    // A status token is one unbreakable unit: it never contains a space besides
    // the one between the localized word and its count, and carries no row data.
    for (const token of segments.states) {
      assert.equal(token.text.split(' ').length, 2, `${token.state} token is "word ×N"`);
      for (const secret of ['SECRET-ARG', 'SECRET-OUTPUT', 'ARG-', 'ENOENT']) assert.ok(!token.text.includes(secret));
    }
  }
  // Neutral groups have no status tokens and keep the exact old base label.
  const neutral = summarizeSegments(parts, tr(en), []);
  assert.deepEqual(neutral.states, []);
  assert.equal(neutral.base, '6 items · Tool call ×5 / Context');
  assert.equal(neutral.text, neutral.base);
  assert.equal(summarizeSegments(parts, tr(en)).text, neutral.base);
  // Missing translator / unknown states degrade to the same fallbacks as summarize().
  assert.equal(summarizeSegments(parts, null, states).text, summarize(parts, null, states));
  const unknown = summarizeSegments(parts, tr(en), [{ state: 'future-state', count: 3 }]);
  assert.equal(unknown.text, summarize(parts, tr(en), [{ state: 'future-state', count: 3 }]));
  assert.deepEqual(unknown.states, [{ state: 'future-state', text: 'future-state ×3' }]);
});

test('the user example counts categories in first-appearance order and appends keep counts exact', () => {
  const rows = [
    row('sp', 'system-prompt'),
    row('removed', 'context'),
    row('tool', 'tool-call'),
    row('added', 'context'),
  ];
  let groups = planContainer(rows);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].parts, [
    { kind: 'system-prompt', count: 1 }, { kind: 'context', count: 2 }, { kind: 'tool-call', count: 1 },
  ]);
  assert.equal(summarize(groups[0].parts, tr(zh)), '4 项 · 系统提示词 / 上下文 ×2 / 工具调用');
  assert.equal(summarize(groups[0].parts, tr(en)), '4 items · System prompt / Context ×2 / Tool call');
  // Tail append grows the same group and only bumps the appended category.
  groups = planContainer([...rows, row('tool2', 'tool-call')]);
  assert.deepEqual(groups[0].keys, ['sp', 'removed', 'tool', 'added', 'tool2']);
  assert.equal(summarize(groups[0].parts, tr(zh)), '5 项 · 系统提示词 / 上下文 ×2 / 工具调用 ×2');
  assert.equal(summarize(groups[0].parts, tr(en)), '5 items · System prompt / Context ×2 / Tool call ×2');
  // Tail removal shrinks it; removing any member leaves the rest contiguous.
  groups = planContainer(rows.slice(0, 3));
  assert.equal(groups[0].count, 3);
  assert.equal(summarize(groups[0].parts, tr(zh)), '3 项 · 系统提示词 / 上下文 / 工具调用');
  // Two-count breakdown keeps the multiplier.
  const doubled = summarizeParts([row('1', 'context'), row('2', 'tool-call'), row('3', 'context')]);
  assert.deepEqual(doubled, [{ kind: 'context', count: 2 }, { kind: 'tool-call', count: 1 }]);
  assert.equal(summarize(doubled, tr(en)), '3 items · Context ×2 / Tool call');
  // Unknown future kinds still read sensibly through their raw fallback.
  assert.equal(summarize([{ kind: 'future-kind', count: 1 }, { kind: 'context', count: 1 }], tr(en)), '2 items · future-kind / Context');
});

test('thinking hosts and every listed boundary break the chain; think can never be mergeable', () => {
  // Explicit think exclusion even if a future caller passes a process kind.
  assert.equal(isMergeable(row('t', 'tool-call', { think: true })), false);
  assert.equal(isMergeable(row('t', 'assistant-step', { think: true })), false);
  assert.equal(isMergeable(row('t', 'tool-call', { boundary: true })), false);
  assert.equal(isMergeable(row('t', 'assistant-step')), false);
  const thinkHost = row('think', 'assistant-step', { think: true });
  const boundaries = [
    row('u', 'user'), row('a', 'assistant-step'), row('q', 'question-reply'),
    row('r', 'running'), row('s', 'steering'), row('tt', 'turn-tail'), row('g', 'group'),
    row('h', 'tool-call', { hidden: true }),
    row('ah', 'context', { ariaHidden: true }),
    row('th', 'command', { turnProcessHidden: true }),
    row('e', 'context', { empty: true }),
    row('n', 'tool-call', { nested: true }),
    row('c', 'system-prompt', { concealed: true }),
  ];
  for (const boundary of boundaries) {
    assert.equal(isMergeable(boundary), false, `boundary ${boundary.key} must not merge`);
    assert.deepEqual(planContainer([row('l', 'tool-call'), boundary, row('r', 'context')]), [], `boundary ${boundary.key} must break the chain`);
  }
  // The assistant-step host that contains [data-variant="think"] is its own boundary.
  assert.deepEqual(planContainer([row('l', 'tool-call'), thinkHost, row('r', 'context')]), []);
  // [tool, context, think, tool, tool] gives group #1 + think boundary + group #2.
  const mixed = [row('a', 'tool-call'), row('b', 'context'), thinkHost, row('c', 'tool-call'), row('d', 'tool-call')];
  const groups = planContainer(mixed);
  assert.deepEqual(groups.map(group => group.keys), [['a', 'b'], ['c', 'd']]);
  assert.ok(groups.every(group => !group.keys.includes('think')));
  // Hidden/empty rows inside an otherwise long run do not get bridged over:
  // the run splits into two independently mergeable groups around the boundary.
  assert.deepEqual(planContainer([
    row('a', 'tool-call'), row('b', 'context'), row('h', 'tool-call', { hidden: true }), row('c', 'tool-call'), row('d', 'context'),
  ]).map(group => group.keys), [['a', 'b'], ['c', 'd']]);
});

test('state keeps open/closed across appends and removals, updates counts, and resets per session', () => {
  const state = createMergeState();
  const plan = (...rows) => planContainer(rows);
  let rows = [row('a', 'tool-call'), row('b', 'context')];
  let live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, false);
  assert.equal(live[0].count, 2);
  // A fresh group stays collapsed on next reconcile without a user gesture.
  live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, false);
  assert.deepEqual(state.snapshot(), { session: 'S1', open: [] });

  assert.equal(state.toggle(live[0]), true);
  live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, true);
  assert.deepEqual(state.snapshot().open, [{ scope: 'main', keys: ['a', 'b'] }]);

  // Append to an open group: stays open and updates count.
  rows = [...rows, row('c', 'system-prompt')];
  live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, true);
  assert.equal(live[0].count, 3);
  assert.deepEqual(state.snapshot().open, [{ scope: 'main', keys: ['a', 'b', 'c'] }]);

  // Remove the head and a middle member: still open, keys follow the survivors.
  rows = [row('b', 'context'), row('c', 'system-prompt'), row('d', 'command')];
  live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, true);
  assert.deepEqual(state.snapshot().open, [{ scope: 'main', keys: ['b', 'c', 'd'] }]);

  // Collapse by toggling: next append remains collapsed.
  assert.equal(state.toggle(live[0]), false);
  rows = [...rows, row('e', 'tool-call')];
  live = state.reconcile('S1', plan(...rows));
  assert.equal(live[0].open, false);
  assert.equal(live[0].count, 4);
  assert.deepEqual(state.snapshot().open, []);

  // Removing a member in a way that dissolves the group (only one left) drops
  // the expansion memory; adding a new partner starts collapsed.
  assert.equal(state.toggle(live[0]), true);
  live = state.reconcile('S1', plan(row('b', 'context')));
  assert.deepEqual(live, []);
  live = state.reconcile('S1', plan(row('b', 'context'), row('f', 'tool-call')));
  assert.equal(live[0].open, false);
  assert.equal(live[0].count, 2);

  // Session switch clears all expansion state and never leaks into the new id.
  assert.equal(state.toggle(live[0]), true);
  const other = state.reconcile('S2', plan(row('b', 'context'), row('f', 'tool-call')));
  assert.equal(other[0].open, false);
  assert.equal(state.isOpen(other[0]), false);
  assert.deepEqual(state.snapshot(), { session: 'S2', open: [] });

  // Scopes are independent: same keys in main vs a native group are distinct.
  const mainGroup = state.reconcile('S2', [{ scope: 'main', keys: ['x', 'y'], count: 2 }]);
  assert.equal(state.toggle(mainGroup[0]), true);
  const scoped = state.reconcile('S2', [
    { scope: 'main', keys: ['x', 'y'], count: 2 },
    { scope: 'group:g1', keys: ['x', 'y'], count: 2 },
  ]);
  assert.equal(scoped[0].open, true);
  assert.equal(scoped[1].open, false);

  // reset is idempotent and starts clean; dispose is terminal and idempotent.
  state.reset();
  assert.deepEqual(state.snapshot(), { session: null, open: [] });
  state.reset();
  state.dispose();
  state.dispose();
  assert.deepEqual(state.reconcile('S3', [{ scope: 'main', keys: ['a', 'b'], count: 2 }]), []);
  assert.equal(state.toggle({ scope: 'main', keys: ['a', 'b'] }), false);
});

test('planner and state reconcile are idempotent and keep planner data untouched', () => {
  const rows = Object.freeze([
    Object.freeze(row('a', 'tool-call')), Object.freeze(row('b', 'context')),
  ]);
  const first = planContainer(rows);
  const second = planContainer(rows);
  assert.deepEqual(second, first);
  assert.equal(rows[0].index, undefined, 'planner must not mutate descriptors');
  const state = createMergeState();
  const live1 = state.reconcile('S', first);
  const live2 = state.reconcile('S', first);
  assert.deepEqual(live1.map(({ open, keys, count }) => ({ open, keys, count })), live2.map(({ open, keys, count }) => ({ open, keys, count })));
  assert.deepEqual(first, second);
});

test('the Frame wires the merge controller inside its own layout effect and the controller never touches host registries', () => {
  const ui = readFileSync(new URL('../../../src/dshome/ui/index.mjs', import.meta.url), 'utf8');
  assert.match(ui, /import \{ connect as connectMerge \} from '\.\/merge\/index\.mjs'/);
  assert.match(ui, /return connectMerge\(\{ root: node, native: host, t, locale \}\)/);
  assert.match(ui, /\}, \[root, native, t, locale\]\)/);
  const controller = readFileSync(new URL('../../../src/dshome/ui/merge/index.mjs', import.meta.url), 'utf8');
  // No host registry, React, asar or module loader access; only standard DOM.
  for (const forbidden of ['__ModuleLoader__', 'app.asar', 'slots.register', 'require(', "from 'react'", 'React.createElement', 'insertAdjacentHTML', 'innerHTML']) {
    assert.ok(!controller.includes(forbidden), `controller must not contain ${forbidden}`);
  }
  // The one inserted element is our real button, created with createElement('button').
  assert.match(controller, /doc\.createElement\('button'\)/);
  assert.match(controller, /button\.type = 'button'/);
  // Host nodes are never moved or removed: the only insert/remove calls target
  // our own button or its own children.
  const mutations = controller.match(/\.(?:insertBefore|appendChild|append|removeChild|replaceChildren|replaceWith|remove)\(/g) ?? [];
  assert.ok(mutations.length > 0);
  const insertBefore = [...controller.matchAll(/^\s*([\w.]+)\.insertBefore\(|([\w.]+)\.insertBefore\(/gm)].map(match => match[1] ?? match[2]);
  assert.deepEqual([...new Set(insertBefore)].sort(), ['button', 'rec.head'].filter(name => insertBefore.includes(name)).sort());
  for (const line of controller.split('\n')) {
    if (/\.removeChild\(/.test(line)) assert.match(line, /rec\.button\.parentNode\.removeChild\(rec\.button\)|button\.parentNode\.removeChild/, line.trim());
    if (/\.remove\(\)/.test(line)) assert.match(line, /removeAttribute|removeEventListener|classList|\.masks\.delete|rec\.masks\.delete/, line.trim());
  }
  assert.ok(!controller.includes('moveBefore'), 'never reorder host React nodes');
});
