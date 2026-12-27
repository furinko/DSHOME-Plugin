import assert from 'node:assert/strict';
import { test } from 'node:test';
import { geometry, position } from '../../src/dshome/chat/map/model.mjs';
import { picture } from '../../src/dshome/chat/map/page.mjs';

function seat(top, height, kind, turn, dataset = {}) {
  const flags = new Set();
  return {
    flags, dataset: { chatFlowKind: kind, chatTurn: String(turn), ...dataset },
    hasAttribute: name => flags.has(name),
    matches: selector => selector.includes('[data-chat-flow-key]') || flags.has('hidden') ||
      flags.has('data-dshm-collapsed') && !flags.has('data-dshm-head'),
    getBoundingClientRect: () => ({ top, bottom: top + height, height, width: 680 }),
    get textContent() { throw Error('The minimap must not read message contents'); },
  };
}
const small = geometry(900, 3000, 100);

test('marks are measured by seat, consecutive parts of the same turn have independent labels', () => {
  const children = [
    seat(0, 20, 'user', 1), seat(23, 40, 'assistant-step', 1, { chatGroupPart: 'reasoning' }),
    seat(65, 18, 'tool-call', 1), seat(85, 50, 'assistant-step', 1), seat(140, 0, 'empty', 2),
    seat(180, 0, 'context', 3), seat(185, 22, 'steering', 3), seat(218, 24, 'unknown', 'invalid'),
  ];
  const page = picture({ children }, 0, small, 0, 35);
  assert.deepEqual(page.marks.map(row => [row.label, row.turn]), [
    ['mapYou', 1], ['mapThinking', 1], ['mapTool', 1], ['mapAnswer', 1], ['mapYou', 3], ['mapActivity', null],
  ]);
  assert.deepEqual(page.paths.map(d => d.split('M').length - 1), [3, 1, 2]);
  assert.ok(page.paths.every(d => !/invalid|unknown|NaN|Infinity/.test(d)));
});

test('merging and revealing a batch paints a single summary or the original rows', () => {
  const children = [seat(0, 30, 'tool-call', 2), seat(32, 21, 'command', 2), seat(55, 24, 'context', 2)];
  const labels = () => picture({ children }, 0, small, 0, 42).marks.map(mark => mark.label);
  const initial = labels();
  children[0].flags.add('data-dshm-head');
  for (const row of children) row.flags.add('data-dshm-collapsed');
  assert.deepEqual(labels(), ['mapActivity']);
  for (const row of children) row.flags.clear();
  assert.deepEqual(labels(), initial);
});

test('a native process group contributes its closed anchor or only the unclipped part of visible members', () => {
  const group = seat(40, 80, null, 3);
  group.flags.add('data-chat-group-key');
  group.flags.add('data-chat-paging-anchor');
  const clip = seat(60, 60);
  const children = [seat(0, 40, 'context', 3), seat(42, 35, 'command', 3), seat(80, 90, 'tool-call', 3)];
  clip.querySelector = () => ({ children, matches: () => false });
  group.querySelector = () => clip;
  const draw = () => picture({ children: [group] }, 0, small, 0, 44);
  assert.deepEqual(draw().marks.map(mark => mark.label), ['mapActivity']);
  group.flags.delete('data-chat-paging-anchor');
  const open = draw();
  assert.deepEqual(open.marks.map(mark => mark.label), ['mapActivity', 'mapTool']);
  assert.equal(open.marks[0].top, 60 * small.scale);
  assert.ok(open.marks[1].bottom <= 120 * small.scale);
  assert.ok(open.observed.has(clip));
  children[0].flags.add('hidden');
  children[2].flags.add('hidden');
  assert.deepEqual(draw().marks.map(mark => mark.label), ['mapActivity']);
});

test('near the tail of a very long session, path coordinates and observers stay local', () => {
  const map = geometry(1060, 10000000, 148);
  const children = Array.from({ length: 50000 }, (_, i) => seat(i * 200, 196, 'user', i + 1));
  for (const fraction of [0, .33, .5, .81, 1]) {
    const { offset } = position(map, map.range * fraction);
    const p = picture({ children }, 0, map, offset, 58);
    assert.ok(p.observed.size <= 180);
    const coordinates = [...p.paths[2].matchAll(/M[\d.]+ ([\d.]+)h/g)].map(m => Number(m[1]));
    assert.equal(coordinates.length, p.marks.length);
    assert.ok(Math.max(...coordinates) <= map.strip * 3);
    const expected = children.filter(row => {
      const { top, bottom } = row.getBoundingClientRect();
      return top * map.scale < p.end && bottom * map.scale > p.start;
    });
    assert.deepEqual(p.marks.map(mark => mark.turn), expected.map(row => Number(row.dataset.chatTurn)));
  }
});
