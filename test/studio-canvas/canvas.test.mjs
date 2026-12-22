import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, validateDefinition, viewRows, selectedRow, actionEnabled, ENGINE_GUIDE } from '../../src/dshome/platform/studio/engine/index.mjs';
import { validateCanvas, defaultCanvas, remapCanvas, CANVAS_GUIDE } from '../../src/dshome/platform/studio/canvas/index.mjs';
import { canvasPage } from '../../src/dshome/platform/studio/canvas/render.mjs';

const table = { key: 'places', label: 'Places', fields: [
  { key: 'name', type: 'text', label: 'Title' }, { key: 'start', type: 'date', label: 'Start' },
  { key: 'flag', type: 'boolean', label: 'Active' }, { key: 'x', type: 'number', label: 'X' },
  { key: 'y', type: 'number', label: 'Y' }, { key: 'double', type: 'number', label: 'Twice', formula: 'x * 2' },
] };
const rows = [
  { _id: 'a', name: 'East', start: '2026-05-01', x: 10, y: 60, flag: true },
  { _id: 'b', name: 'Hall', start: '2026-05-02', x: 60, y: 30, flag: false },
  { _id: 'c', name: 'Lab', start: '2026-05-05', x: 70, y: 80, flag: true },
];
const paint = { field: 'flag', cases: [{ value: true, color: '#009988' }], fallback: '#777777' };
const space = { width: 340, height: 140, marks: [
  { type: 'rect', repeat: 'once', x: 0, y: 0, width: 340, height: 140, fill: '#111827' },
  { type: 'circle', x: { field: 'double' }, y: { field: 'y' }, r: 6, fill: paint },
  { type: 'text', x: { field: 'double', offset: 16 }, y: { field: 'y' }, text: { field: 'name' }, fill: '#FFFFFF' },
  { type: 'diamond', x: 310, y: 112, r: 10, repeat: 'selected', action: 'enable' },
] };
function scene(config = space) {
  return { version: 3, name: 'Scene', tables: [table], extensions: [{ key: 'canvas', version: 1 }],
    actions: [{ key: 'enable', table: 'places', label: 'Enable', when: '!flag', effects: [{ type: 'set', field: 'flag', formula: 'true' }] }],
    views: [{ key: 'plan', title: 'Plan', table: 'places', labelField: 'name', actions: ['enable'], kind: 'extension', extension: 'canvas', config }] };
}
function draw(result, view, page = 0) {
  return canvasPage(view, table, viewRows(result, view), selectedRow(result, view), page);
}

test('spatial map: engine → geometry → selection → guarded action → refreshed fill and formula coordinate', () => {
  assert.ok(ENGINE_GUIDE.includes(CANVAS_GUIDE));
  const def = scene(), [view] = def.views;
  const engine = createEngine(def);
  const initial = engine.evaluate({ places: rows });
  const start = draw(initial, view);
  assert.equal(start.shapes[0].event, null);
  assert.equal(start.shapes.length, 8);
  const second = start.shapes[2];
  assert.deepEqual([second.attrs.cx, second.attrs.cy, second.attrs.fill], [120, 30, '#777777']);
  assert.equal(start.shapes[5].text, 'Hall');
  assert.deepEqual(second.event, { type: 'select', table: 'places', id: 'b' });
  const picked = engine.applyAction(initial.data, initial.ui, second.event);
  const marker = draw(picked, view).shapes.at(-1);
  assert.equal(marker.attrs.points, '310,102 320,112 310,122 300,112');
  assert.deepEqual(marker.event, { type: 'run', key: 'enable', id: 'b' });
  assert.equal(actionEnabled(picked, 'enable', 'b'), true);
  const updated = engine.applyAction(picked.data, picked.ui, marker.event);
  assert.equal(draw(updated, view).shapes[2].attrs.fill, '#009988');
  assert.equal(actionEnabled(updated, 'enable', 'b'), false);
  assert.throws(() => engine.applyAction(updated.data, updated.ui, marker.event), { code: 'CONDITION' });
  const edited = engine.applyAction(updated.data, updated.ui, { type: 'edit', table: 'places', id: 'b', field: 'x', value: 85 });
  assert.equal(draw(edited, view).shapes[2].attrs.cx, 170);
  assert.equal(rows[1].flag, false);
});

test('milestone timeline: stable date range over filtered rows, paging, inverted axis, selection and labels', () => {
  const tick = { field: 'start', range: [320, 20] }, y = { index: 'row', scale: 32, offset: 40 };
  const def = scene({ width: 340, height: 128, pageSize: 2, marks: [
    { type: 'line', x: 20, y, x2: tick, y2: y, stroke: '#556677', strokeWidth: 3 },
    { type: 'diamond', x: tick, y, r: 5 },
    { type: 'text', x: tick, y: { ...y, offset: 29 }, text: { field: 'start', prefix: 'Due: ' }, anchor: 'middle' },
  ] });
  const [view] = def.views;
  const engine = createEngine(def);
  const ready = engine.evaluate({ places: rows });
  const first = draw(ready, view);
  assert.deepEqual(first.shapes.slice(0, 2).map(s => [s.attrs.x2, s.attrs.y2]), [[320, 40], [245, 72]]);
  assert.equal(first.shapes[5].text, 'Due: 2026-05-02');
  const last = draw(ready, view, 999);
  assert.deepEqual([last.page, last.pages, last.shapes[0].attrs.x2, last.shapes[0].attrs.y], [1, 2, 20, 40]);
  const filtered = engine.applyAction(ready.data, ready.ui, { type: 'filter', table: 'places', value: 'Hall' });
  assert.equal(draw(filtered, view).shapes[0].attrs.x2, 170);
  const empty = engine.evaluate({});
  assert.deepEqual(draw(empty, view).items, []);
});

test('card wall: repeated layout, missing and long text, no metadata supplied by cell contents', () => {
  const config = defaultCanvas(table);
  const view = scene(config).views[0];
  const cells = Array.from({ length: 17 }, (_, i) => ({ _id: String(i), name: 'Entry' }));
  cells[0].name = '<image href="https://example.invalid" onload="go()"/>';
  cells[1].name = 'Z'.repeat(10000);
  cells[2].name = null;
  const { shapes, pages } = canvasPage(view, table, cells, cells[4]);
  assert.equal(pages, 2);
  assert.equal(shapes.length, 24);
  assert.deepEqual([shapes[4].attrs.x, shapes[4].attrs.y, shapes[4].active], [224, 86, true]);
  assert.equal(shapes[12].text, cells[0].name.slice(0, 10) + '…');
  assert.deepEqual(Object.keys(shapes[12].attrs).sort(), ['fill', 'fontSize', 'opacity', 'stroke', 'strokeWidth', 'textAnchor', 'x', 'y']);
  assert.equal(shapes[13].text.length, 11);
  assert.equal(shapes[14].text, '—');
});

test('explicit domains align positions across fields and keep dates stable when only a single item is visible', () => {
  const axes = { domain: [0, 100], range: [0, 500] };
  const date = { field: 'start', range: [10, 90], domain: ['2026-05-01', '2026-05-05'] };
  const config = { width: 640, height: 120, marks: [{ type: 'line', x: { field: 'x', ...axes }, x2: { field: 'y', ...axes }, y: date, y2: date }] };
  const view = scene(config).views[0];
  const { attrs } = canvasPage(view, table, [rows[1]], null).shapes[0];
  assert.deepEqual([attrs.x, attrs.x2, attrs.y, attrs.y2], [300, 150, 30, 30]);
});

test('no false zero marks: skip missing, overflow, negative dimensions; zero position is valid', () => {
  const config = { width: 640, height: 240, marks: [{ type: 'circle', x: { field: 'x', scale: 3 }, y: 24, r: { field: 'y' } }] };
  const view = scene(config).views[0];
  const items = [null, 0, 1e308, -4].map((x, i) => ({ _id: String(i), x, y: i === 3 ? -2 : 1 }));
  const { shapes, skipped } = canvasPage(view, table, items, null);
  assert.equal(shapes[0].attrs.cx, 0);
  assert.equal(shapes.length, 1);
  assert.equal(skipped, 3);
});

test('label overlay supports plain inequality text and click-through to a row action', () => {
  const config = defaultCanvas(table);
  config.marks[0].action = 'enable';
  config.marks[1].passThrough = true;
  config.marks[1].text = 'x < 5';
  const view = scene(config).views[0];
  const { shapes } = canvasPage(view, table, rows, rows[1]);
  assert.deepEqual(shapes[1].event, { type: 'run', key: 'enable', id: 'b' });
  assert.equal(shapes[4].event, null);
  config.marks[1].action = 'enable';
  assert.throws(() => validateCanvas(view, table), { code: 'INVALID' });
});

test('composition remaps every local field and action without rewriting literals or mutating input', () => {
  const before = structuredClone(space);
  const config = remapCanvas(space, { field: k => `f_${k}`, action: k => `a_${k}` });
  assert.deepEqual(space, before);
  assert.equal(config.marks[1].x.field, 'f_double');
  assert.equal(config.marks[1].fill.field, 'f_flag');
  assert.equal(config.marks[2].text.field, 'f_name');
  assert.equal(config.marks[3].action, 'a_enable');
  assert.equal(config.marks[0].fill, '#111827');
});

test('negative controls: unknown capability, script/link/markup injection, malicious styles, actions, fields and resource bounds', () => {
  for (const extensions of [[], [{ key: 'canvas', version: 2 }], [{ key: 'Canvas', version: 1 }]]) {
    assert.throws(() => validateDefinition({ ...scene(), extensions }), { code: 'EXTENSION' });
  }
  const circle = space.marks[1];
  const broken = [
    { type: 'script' }, { type: 'foreignObject' }, { href: 'https://example.invalid' }, { style: { background: '#FFFFFF' } },
    { onClick: 'go()' }, { fill: 'url(javascript:x)' }, { stroke: 'red' }, { fill: { ...paint, fallback: 'url(https://x)' } },
    { fill: { ...paint, cases: [...paint.cases, ...paint.cases] } }, { fill: { ...paint, cases: [{ value: 0, color: '#FFFFFF' }] } },
    { x: { field: 'other' } }, { x: { field: 'name' } }, { y: { field: 'start' } }, { x: { field: 'constructor' } },
    { x: { index: 'column', field: 'x' } }, { x: { field: 'x', range: [0, 2], scale: 2 } }, { x: { index: 'unknown' } },
    { x: { field: 'start', range: [0, 10], domain: ['2026-01-01', '2026-02-31'] } },
    { x: { field: 'x', range: [1, 2], domain: [2, 1] } }, { x: { field: 'x', domain: [1, 2] } },
    { r: -1 }, { r: 20000 }, { action: 'drop' }, { repeat: 'once' }, { opacity: 0 }, { strokeWidth: 200 },
  ];
  const configs = broken.map(change => ({ ...space, marks: [{ ...circle, ...change }] }));
  for (const text of ['<a>', 'https://x', 'javascript:noop', { field: 'name', prefix: '<iframe>' }]) {
    configs.push({ ...space, marks: [{ type: 'text', x: 10, y: 10, text }] });
  }
  configs.push({ ...space, width: 5000 }, { ...space, pageSize: 65 }, { ...space, columns: 0 }, { ...space, marks: Array(33).fill(circle) },
    { ...space, marks: [{ ...space.marks[0], action: 'enable' }] });
  for (const config of configs) assert.throws(() => validateDefinition(scene(config)), err => err.path.startsWith('views.plan.config'), JSON.stringify(config));
  const getter = { ...circle, get x() { assert.fail('must not execute getters'); } };
  assert.throws(() => validateCanvas(scene({ ...space, marks: [getter] }).views[0], table), { code: 'INVALID' });
});
