import assert from 'node:assert/strict';
import test from 'node:test';
import { foldEn, foldZh, processKinds, reconcile, runs, summary } from '../../src/dshome/chat/fold/model.mjs';

const zh = key => foldZh[key];
const en = key => foldEn[key];
const seats = (...keys) => keys.map(key => ({ key, turn: 1, kind: 'tool-call' }));

test('only the seven outer process kinds participate, with bilingual labels in first-seen order', () => {
  assert.deepEqual(processKinds, ['tool-call', 'context', 'system-prompt', 'command',
    'manual-compaction', 'compaction', 'turn-process']);
  assert.deepEqual(Object.keys(foldEn).sort(), Object.keys(foldZh).sort());
  const rows = processKinds.map(kind => ({ kind }));
  assert.equal(summary(rows, zh).base, '7 项 · 工具调用 ×1 · 上下文 ×1 · 系统提示词 ×1 · 命令 ×1 · 手动压缩 ×1 · 压缩 ×1 · 回合过程 ×1');
  assert.equal(summary(rows, en).base,
    '7 items · Tool call ×1 · Context ×1 · System prompt ×1 · Command ×1 · Manual compaction ×1 · Compaction ×1 · Turn process ×1');
  const example = ['system-prompt', 'context', 'tool-call', 'context'].map(kind => ({ kind }));
  assert.deepEqual(summary(example, zh), { base: '4 项 · 系统提示词 ×1 · 上下文 ×2 · 工具调用 ×1', tokens: [] });
});

test('only abnormal tool states are counted, in severity order without native arguments or output', () => {
  const rows = ['running', 'ok', 'preparing', 'stopped', 'error', 'error', 'unknown', 'constructor', undefined]
    .map(state => ({ kind: 'tool-call', state, args: 'private', output: 'private' }));
  rows.push({ kind: 'context', state: 'error' });
  assert.deepEqual(summary(rows, zh), {
    base: '10 项 · 工具调用 ×9 · 上下文 ×1',
    tokens: [
      { key: 'error', text: '失败 ×2' }, { key: 'stopped', text: '已停止 ×1' },
      { key: 'running', text: '运行中 ×1' }, { key: 'preparing', text: '准备中 ×1' },
    ],
  });
  assert.deepEqual(summary(rows, en).tokens.map(item => item.text),
    ['Failed ×2', 'Stopped ×1', 'Running ×1', 'Preparing ×1']);
});

test('flow boundaries, turn changes and single seats split runs without consuming the next seat', () => {
  const [a, b, c, d, e] = seats('a', 'b', 'c', 'd', 'e');
  d.turn = e.turn = 2;
  assert.deepEqual(runs([a, null, b, null, c]), []);
  assert.deepEqual(runs([a, b, null, c, d, e]), [[a, b], [d, e]]);
  assert.deepEqual(runs([a, b, c, d, e]), [[a, b, c], [d, e]]);
  const context = { kind: 'context' };
  assert.deepEqual(runs([context, a, b, context, d, e]), [[context, a, b, context], [d, e]]);
  assert.deepEqual(runs([a, null, context, e]), [[context, e]]);
});

test('appending, removing or remounting seats preserves the button and openness only in the owning session', () => {
  const group = { rows: seats('a', 'b'), open: true, button: {} };
  const [appended] = reconcile([seats('a', 'b', 'c')], [group]);
  const replacement = seats('b', 'c');
  const [moved] = reconcile([replacement], [appended]);
  assert.equal(moved.button, group.button);
  assert.equal(moved.open, true);
  assert.equal(moved.rows, replacement);
  assert.equal(group.rows.length, 2);
  assert.equal(reconcile([replacement], [])[0].open, false);
  assert.equal(reconcile([seats('d', 'e')], [group])[0].open, false);
});

test('split runs never share a button and joining runs keeps keyboard focus and visible detail', () => {
  const group = { rows: seats('a', 'b', 'c', 'd'), open: true, button: {} };
  const split = reconcile([seats('a', 'b'), seats('c', 'd')], [group]);
  assert.deepEqual(split.map(g => g.open), [true, true]);
  assert.equal(split[0].button, group.button);
  assert.equal(split[1].button, undefined);
  split[1].button = {};
  split[1].open = false;
  const [merged] = reconcile([group.rows], split, split[1].button);
  assert.equal(merged.button, split[1].button);
  assert.equal(merged.open, true);
  const active = seats('x', 'y');
  active[1].focused = true;
  assert.equal(reconcile([active], [])[0].open, true);
});
