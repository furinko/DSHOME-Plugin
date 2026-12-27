import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMinimap, mapEn, mapZh } from '../../src/dshome/chat/map/index.mjs';
import { geometry, jump, keyTarget, locationText, position, scrub, wheelPixels, windowRows } from '../../src/dshome/chat/map/model.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .00001, `${actual} ≠ ${expected}`);

test('sticky input changes the readable height, not the native scroll range', () => {
  for (const values of [[0, 0, 0], [800, 1, 100], [200, 200, 160], [700, 800, -1], [400, NaN, 80]]) {
    assert.equal(geometry(...values), null);
  }
  const map = geometry(800, 800, 120);
  assert.equal(map.view, 680);
  assert.equal(map.thumb, map.strip);
  assert.deepEqual(position(map, 300), { top: 0, offset: 0, percent: 0 });
  assert.equal(scrub(map, 70, 4), 0);
  assert.equal(jump(map, 0, 12), 0);
  const a = geometry(900, 5000, 160), b = geometry(900, 5100, 260);
  assert.equal(a.view + a.range, b.view + b.range);
  assert.equal(a.range, 4100);
  assert.equal(a.strip, a.picture);
});

test('clicks are local to the drawn window, dragging reaches either end even on a long transcript', () => {
  for (const dimensions of [[240, 480, 112], [1000, 2300, 180.125], [876, 9376, 160], [1175, 9012345, 212]]) {
    const map = geometry(...dimensions);
    for (const fraction of [0, .0125, .22, .5, .99, 1]) {
      const top = map.range * fraction;
      const pos = position(map, top);
      near(pos.top + pos.offset, top * map.scale);
      near(jump(map, pos.offset, pos.top + map.thumb / 2), top);
      near(scrub(map, pos.top + 3.125, 3.125), top);
    }
    assert.equal(scrub(map, -10, 5), 0);
    assert.equal(scrub(map, map.strip + 10, 5), map.range);
    assert.equal(position(map, -30).percent, 0);
    assert.equal(position(map, map.range + 30).percent, 100);
  }
  const map = geometry(1200, 610000, 200);
  assert.equal(map.strip, 760);
  const halfway = position(map, map.range / 2);
  const down = jump(map, halfway.offset, map.strip);
  assert.ok(down > map.range / 2 && down < map.range * .52);
});

test('only visible, measured rows in a long mixed-height column are visited', () => {
  let bottom = -80;
  const rows = Array.from({ length: 6000 }, (_, i) => {
    if (i % 11 < 3 || i > 150 && i <= 308) return null;
    const top = bottom + 1.25;
    bottom = top + (i === 475 ? 80000 : i % 137 + 22);
    return { top, bottom };
  });
  for (const start of [0, 7400, 80000, 190250.5, bottom - 3, bottom + 1]) {
    let reads = 0;
    const found = [];
    windowRows(rows, start, start + 6000, row => { reads++; return row; }, row => found.push(row));
    assert.deepEqual(found, rows.filter(row => row && row.bottom >= start && row.top <= start + 6000));
    assert.ok(reads < rows.length / 10, `measured ${reads} rows`);
  }
});

test('wheel modes respect zoom gestures, navigation keys page by the visible area', () => {
  const map = geometry(800, 3000, 190);
  for (const [event, expected] of [[{}, 2], [{ deltaMode: 1 }, 42], [{ deltaMode: 2 }, 1220],
    [{ ctrlKey: true }, 0], [{ metaKey: true }, 0], [{ deltaY: NaN }, 0], [{ deltaY: -4 }, -4]]) {
    assert.equal(wheelPixels({ deltaY: 2, ...event }, map.view, 21), expected);
  }
  assert.equal(wheelPixels({ deltaY: -2, deltaMode: 1 }, 300, NaN), -32);
  for (const [key, target] of Object.entries({ ArrowUp: 460, ArrowRight: 540, PageUp: 0, PageDown: 1110, Home: 0, End: 2200, Tab: null })) {
    assert.equal(keyTarget(key, 500, map), target);
  }
});

test('accessible feedback uses midpoint or exact hover hit, gaps never invent a turn', () => {
  const map = geometry(920, 610000, 120), pos = position(map, map.range / 2);
  const middle = pos.top + map.thumb / 2;
  const marks = [{ top: pos.offset + middle - 3, bottom: pos.offset + middle + 3, turn: 42, label: 'mapAnswer' }];
  const React = { createElement: (type, props) => props, useRef: () => ({}), useLayoutEffect() {} };
  assert.deepEqual(Object.keys(mapZh), Object.keys(mapEn));
  for (const dict of [mapZh, mapEn]) {
    const t = key => dict[key], slider = createMinimap(React, t)({});
    assert.equal(slider.role, 'slider');
    assert.equal(slider['aria-label'], dict.mapName);
    assert.match(slider['aria-description'], /Esc.+Page Up.+Home.+End/);
    const quote = `${dict.mapTurn} 42 · ${dict.mapAnswer}`;
    assert.equal(locationText(t, map, marks, pos), `${dict.mapScroll} 50% · ${quote}`);
    assert.equal(locationText(t, map, marks, pos, middle), quote);
    assert.equal(locationText(t, map, marks, pos, middle + 8), '');
    assert.equal(locationText(t, map, [], pos), `${dict.mapScroll} 50%`);
  }
});
