import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createProgress, progressZh, progressEn, locationText, reading, setMinimapDiagnostics, minimapDiagnosticsEnabled, MINIMAP_DIAGNOSTICS_FLAG } from '../../../src/dshome/progress/index.mjs'
import { batch, category, dragInput, dragLayout, dragMode, drawingIndex, geometry, hit, jump, keyTarget, measuredWindow, position, project, rollback, scrub, wheelPixels } from '../../../src/dshome/progress/model.mjs'
import { css } from '../../../src/dshome/progress/styles.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} != ${expected}`)
}

function renderProgress(dict) {
  const React = {
    Fragment: 'fragment',
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useRef(value) { return { current: value } },
    useLayoutEffect() {},
  }
  const Progress = createProgress(React, key => dict[key])
  return Progress({ root: { current: null }, native: { current: null }, sessionId: 'test', useLocale: () => 'en', studio: false })
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}

test('default aria-description describes navigation only in both languages', () => {
  const diagnostic = /Shift|Ctrl|rAF|p95|scrollend|GPU|FPS|Hz|\bms\b|主线程|帧率|采样|测量|性能|同步处理|间隔/i
  for (const dict of [progressZh, progressEn]) {
    assert.doesNotMatch(dict.mapHint, diagnostic)
    const rendered = renderProgress(dict)
    const slider = findNode(rendered, node => node.props?.role === 'slider')
    assert.ok(slider)
    assert.equal(slider.props['aria-label'], dict.mapName)
    assert.equal(slider.props['aria-description'], dict.mapHint)
    assert.doesNotMatch(slider.props['aria-description'], diagnostic)
    const status = findNode(rendered, node => node.props?.role === 'status')
    assert.equal(status.props.hidden, true)
    assert.equal(status.props.className, 'dh-map-report')
  }
  for (const text of ['点击定位', '拖动视口框', '在图上滚动定位', 'Esc 取消拖动', '方向键', 'Page Up', 'Page Down', 'Home', 'End']) {
    assert.ok(progressZh.mapHint.includes(text), text)
  }
  for (const text of ['Click to jump', 'drag the viewport', 'scroll on the map to move', 'Esc to cancel a drag', 'arrows', 'Page Up', 'Page Down', 'Home', 'End']) {
    assert.ok(progressEn.mapHint.includes(text), text)
  }
})

test('minimap diagnostics are explicit, strict and cleanly reset', t => {
  t.after(() => setMinimapDiagnostics(false))
  setMinimapDiagnostics(false)
  assert.equal(minimapDiagnosticsEnabled(), false)
  assert.equal(MINIMAP_DIAGNOSTICS_FLAG in globalThis, false)
  setMinimapDiagnostics('true')
  assert.equal(minimapDiagnosticsEnabled(), false)
  setMinimapDiagnostics(true)
  assert.equal(minimapDiagnosticsEnabled(), true)
  assert.equal(globalThis[MINIMAP_DIAGNOSTICS_FLAG], true)
  setMinimapDiagnostics(false)
  assert.equal(minimapDiagnosticsEnabled(), false)
  assert.equal(MINIMAP_DIAGNOSTICS_FLAG in globalThis, false)
  globalThis[MINIMAP_DIAGNOSTICS_FLAG] = true
  assert.equal(minimapDiagnosticsEnabled(), true)
  delete globalThis[MINIMAP_DIAGNOSTICS_FLAG]
  assert.equal(minimapDiagnosticsEnabled(), false)
})

test('reject missing layout, allow a real remeasurement, keep a fitting transcript stationary', () => {
  for (const values of [[0, 0, 0], [800, 1, 100], [200, 200, 160], [700, 800, -1], [400, NaN, 80]]) {
    assert.equal(geometry(...values), null)
  }
  const map = geometry(800, 800, 120)
  assert.equal(map.thumb, map.strip)
  assert.equal(map.strip, 0.08 * (800 - 120 - 16))
  assert.deepEqual(position(map, 300), { top: 0, offset: 0, percent: 0 })
  assert.equal(scrub(map, 70, 4), 0)
  assert.equal(jump(map, 0, 12), 0)
})

test('one ruler for the sticky composer, physical range, loaded picture and projected row', () => {
  const map = geometry(900, 3800, 180)
  assert.equal(map.view, 720)
  assert.equal(map.range, 2900)
  assert.equal(map.strip, map.picture)
  const end = position(map, 3000)
  near(end.top + map.thumb, map.strip)
  assert.equal(end.offset, 0)
  const row = project({ top: 2700, height: 180, label: 'mapAnswer', turn: 5 }, map, 38)
  near(row.top, 2700 * map.scale)
  near(jump(map, 0, row.top), 2700 - 360)
  assert.equal(hit([row], row.top).turn, 5)
  assert.equal(hit([row], row.bottom + 5), null)
  assert.equal(hit([], 0), null)
})

test('long-session click stays local, drag reaches both ends; taller input and prepends update the same coordinates', () => {
  const m = geometry(1200, 610000, 200)
  assert.equal(m.strip, 760)
  near(m.thumb, 60.8)
  assert.ok(m.picture > 32767)
  const middle = position(m, m.range / 2)
  near(middle.top, m.travel / 2)
  near(middle.offset, (m.picture - m.strip) / 2)
  const down = jump(m, middle.offset, m.strip)
  assert.ok(down > m.range / 2 && down < m.range * 0.52)
  assert.equal(scrub(m, 5, 5), 0)
  assert.equal(scrub(m, m.travel + 5, 5), m.range)
  assert.equal(position(m, -30).percent, 0)
  assert.equal(position(m, m.range + 30).percent, 100)
  const expanded = geometry(1200, 610130, 330)
  near(expanded.range, m.range + 130)
  near(expanded.range + expanded.view, m.range + m.view)
  const prepended = geometry(1200, 612130, 330)
  assert.equal(prepended.range, expanded.range + 2000)
  const item = 350123
  near(jump(expanded, 0, item * expanded.scale) + 2000, jump(prepended, 0, (item + 2000) * prepended.scale))
})

test('paint, hover, click and captured drag agree at varied zoom, dimensions and fractional positions', () => {
  for (const [height, total, footer] of [[240, 480, 112], [1000, 2300, 180.125], [876, 9376, 160], [1175, 9012345, 212]]) {
    const m = geometry(height, total, footer)
    for (const fraction of [0, 0.0125, 0.22, 0.5, 0.99, 1]) {
      const top = m.range * fraction
      const pos = position(m, top)
      near(pos.top + pos.offset, top * m.scale)
      near(jump(m, pos.offset, pos.top + m.thumb / 2), top)
      near(scrub(m, pos.top + 3.125, 3.125), top)
      assert.ok(pos.top >= 0 && pos.top <= m.travel)
      assert.ok(pos.offset >= 0 && pos.offset <= m.picture - m.strip)
    }
  }
})

test('only measured seats are drawn; privacy-safe roles and turn labels distinguish reasoning and replies', () => {
  const m = geometry(720, 7200, 120)
  const row = { label: 'mapYou', turn: 10, top: 250, height: 100, text: 'should not be included', id: 'private' }
  for (const part of [{ height: 0 }, { top: NaN }, { top: -500 }, { top: m.view + m.range }]) {
    assert.equal(project({ ...row, ...part }, m, 30), null)
  }
  assert.equal(category('steering'), 'mapYou')
  assert.equal(category('assistant-step', 'reasoning'), 'mapThinking')
  assert.equal(category('assistant-step', 'response'), 'mapAnswer')
  assert.equal(category('tool-call'), 'mapTool')
  assert.equal(category('private'), 'mapActivity')
  const bars = ['user', 'assistant-step', 'tool-call'].map((kind, i) =>
    project({ ...row, label: category(kind), top: 250 + 200 * i }, m, 36))
  assert.deepEqual(bars.map(bar => bar.lane), [2, 1, 0])
  assert.doesNotMatch(JSON.stringify(bars), /private|should not|NaN|Infinity/)
  for (const bar of bars) {
    assert.equal(hit(bars, (bar.top + bar.bottom) / 2), bar)
    assert.match(bar.path, /^M[0-9 .qhv-]+Z$/)
  }
})

test('viewport reads measured midpoint, hover names only its own hit and gaps never invent turns', () => {
  const m = geometry(920, 610000, 120), pos = position(m, m.range / 2)
  const center = pos.top + m.thumb / 2
  const bars = [project({ top: m.range / 2 + 350, height: 100, label: 'mapAnswer', turn: 11 }, m, 24)]
  for (const dict of [progressZh, progressEn]) {
    const t = key => dict[key]
    assert.equal(locationText(t, m, bars, pos), `${dict.mapScroll} 50% · ${dict.mapTurn} 11 · ${dict.mapAnswer}`)
    assert.equal(locationText(t, m, bars, pos, center), `${dict.mapTurn} 11 · ${dict.mapAnswer}`)
    assert.equal(locationText(t, m, bars, pos, center + 8), '')
    assert.equal(locationText(t, m, [], pos), `${dict.mapScroll} 50%`)
    assert.equal(locationText(t, m, bars, position(m, m.range)), `${dict.mapScroll} 100%`)
    assert.equal(locationText(t, m, [{ ...bars[0], turn: null }], pos, center), dict.mapAnswer)
    assert.equal(locationText(t, geometry(920, 920, 120), [], { top: 0, offset: 0, percent: 0 }), dict.mapFits)
  }
})

test('cancel can restore the original scrollTop only on the original coordinate system', () => {
  const map = geometry(800, 9200, 140)
  for (const top of [0, 1234.5, map.range]) {
    const start = { range: map.range, view: map.view, top }
    assert.equal(rollback(start, map, map.range), top)
    assert.equal(rollback(start, geometry(800, 9200, 200), map.range), null, 'taller input')
    assert.equal(rollback(start, geometry(800, 9600, 140), map.range + 400), null, 'prepend')
    assert.equal(rollback(start, map, map.range + 400), null, 'pending measurement')
  }
})

test('wheel units, browser zoom, keyboard paging, home/end and unrelated keys', () => {
  const m = geometry(800, 3000, 190)
  for (const [extra, expected] of [[{}, 2], [{ deltaMode: 1 }, 42], [{ deltaMode: 2 }, 1220],
    [{ ctrlKey: true }, 0], [{ metaKey: true }, 0], [{ deltaY: NaN }, 0], [{ deltaY: -4 }, -4]]) {
    assert.equal(wheelPixels({ deltaY: 2, ...extra }, m.view, 21), expected)
  }
  assert.equal(wheelPixels({ deltaY: -2, deltaMode: 1 }, 300, NaN), -32)
  assert.equal(wheelPixels({ deltaY: 2, deltaMode: 2 }, 0, 24), 0)
  assert.equal(keyTarget('ArrowUp', 42, m), 2)
  assert.equal(keyTarget('ArrowDown', m.range - 3, m), m.range)
  assert.equal(keyTarget('PageUp', 50, m), 0)
  assert.equal(keyTarget('PageDown', 500, m), 1110)
  assert.equal(keyTarget('Home', 120, m), 0)
  assert.equal(keyTarget('End', 120, m), 2200)
  assert.equal(keyTarget('Tab', 120, m), null)
})

test('only dirty batches measure; no idle animation or stale callbacks after disposal', () => {
  const scheduled = [], cancelled = [], draws = []
  const q = batch(fn => scheduled.push(fn) - 1, id => cancelled.push(id), (...args) => draws.push(args))
  for (let i = 0; i < 100; i++) q.request()
  assert.equal(scheduled.length, 1)
  scheduled[0]()
  assert.deepEqual(draws, [[Infinity, false]])
  assert.equal(scheduled.length, 1)
  q.request(233); q.request(231); q.request()
  scheduled[1]()
  assert.deepEqual(draws[1], [231, false])
  q.request(25); q.request(0, true); q.request()
  scheduled[2]()
  assert.deepEqual(draws[2], [0, true])
  q.request(0, true); q.dispose(); q.dispose(); q.request()
  scheduled[3]()
  assert.deepEqual(cancelled, [3])
  assert.equal(draws.length, 3)
  assert.equal(scheduled.length, 4)
})

test('drag uses the latest point in the shared drawing batch; release flushes once, cancellation drops it', () => {
  const frames = [], seeks = [], draws = []
  const queue = batch(fn => frames.push(fn), () => {}, (first, structure) => {
    motion.flush()
    draws.push([first, structure, seeks.at(-1)])
  })
  const motion = dragInput(() => queue.request(), y => seeks.push(y))
  motion.start(20)
  motion.flush(20) // a click already jumped on pointerdown
  assert.deepEqual(seeks, [])
  motion.move(25); motion.move(35); queue.request(14, true); motion.move(40)
  assert.equal(frames.length, 1)
  assert.deepEqual(seeks, [])
  frames.shift()()
  assert.deepEqual(draws, [[14, true, 40]])
  motion.move(60); motion.flush(70); motion.clear() // up before the next frame
  frames.shift()()
  assert.deepEqual(seeks, [40, 70])
  motion.start(10); motion.move(80); motion.clear() // Esc, cancel, capture loss or blur
  frames.shift()()
  assert.deepEqual(seeks, [40, 70])
  motion.start(90); motion.move(120); queue.dispose(); motion.clear()
  frames.shift()()
  assert.deepEqual(seeks, [40, 70])
  assert.equal(draws.length, 3)
})

test('long drag: one seek per moving frame and a bounded SVG window, at both input rates', t => {
  const m = geometry(1200, 610000, 200)
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    bar: project({ top: i * 100, height: 90, label: ['mapAnswer', 'mapTool', 'mapYou'][i % 3] }, m, 36),
  }))
  const picture = drawingIndex(rows)
  // preview.13 used the complete paths on every transform and scrubbed on
  // every sample. Compare the same projected marks and coordinates, not FPS.
  const full = [[], [], []]
  for (const { bar } of rows) full[bar.lane].push(bar.path)
  const original = full.map(lane => lane.join(''))
  const count = paths => paths.join('').split('M').length - 1
  assert.equal(count(original), 6000)
  for (const samples of [1, 8]) {
    const frames = [], old = [], seeks = []
    const queue = batch(fn => frames.push(fn), () => {}, () => motion.flush())
    const motion = dragInput(() => queue.request(), y => seeks.push(scrub(m, y, 20)))
    motion.start(20)
    let peak = 0, pages = 0, last
    for (let f = 0; f < 120; f++) {
      for (let s = 1; s <= samples; s++) {
        const y = 20 + m.travel * (f + s / samples) / 120
        old.push(scrub(m, y, 20))
        motion.move(y)
      }
      assert.equal(frames.length, 1)
      frames.shift()()
      assert.equal(seeks.length, f + 1)
      assert.equal(seeks[f], old.at(-1))
      const { offset } = position(m, seeks[f])
      const paths = picture.paths(offset, m.strip)
      if (paths !== last) pages++
      last = paths
      peak = Math.max(peak, count(paths))
      for (const { bar } of rows) {
        if (bar.bottom >= offset && bar.top <= offset + m.strip) assert.ok(paths[bar.lane].includes(bar.path))
      }
    }
    motion.flush(20 + m.travel)
    assert.equal(seeks.length, 120)
    assert.equal(seeks.at(-1), m.range)
    assert.ok(peak < 400 && pages < 60)
    t.diagnostic(`${samples} samples/frame: seek calls ${old.length} -> ${seeks.length}; max SVG subpaths ${count(original)} -> ${peak}; ${pages} pages / 120 frames`)
  }
})

test('buffered transforms equal the original per frame through page changes, reversals and resize', () => {
  const map = geometry(1030, 850300, 160)
  const rows = Array.from({ length: 3300 }, (_, i) => ({ bar: project({ top: i * 250, height: 215, label: 'mapYou' }, map, 26) }))
  const picture = drawingIndex(rows)
  const seeks = []
  const motion = dragInput(() => {}, y => {
    const top = scrub(map, y, 7)
    seeks.push(top)
    return top
  })
  motion.start(-1)
  for (const fraction of [0, 0.001, 0.01, 0.7, 0.65, 1, 0.95, 0.34, 0]) {
    const y = 7 + fraction * map.travel
    motion.move(y - 1); motion.move(y)
    assert.equal(motion.pending, y)
    const top = motion.flush()
    assert.equal(top, seeks.at(-1))
    assert.equal(motion.pending, null)
    assert.equal(motion.flush(), undefined)
    const { offset } = position(map, top)
    for (const strip of [map.strip, 151]) {
      const paths = picture.paths(offset, strip)
      const shift = picture.shift(offset)
      assert.ok(shift <= 0 && shift >= -2 * strip)
      near(-picture.origin + shift, -offset)
      for (const { bar } of rows) {
        if (bar.bottom >= offset && bar.top <= offset + strip) assert.ok(paths[bar.lane].includes(bar.path))
      }
    }
  }
  assert.equal(seeks.length, 9)
})

test('live pages spend their overscan ahead of motion without dropping tall marks or reversing late', t => {
  const m = geometry(1200, 610000, 200)
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    bar: project({ top: i * 100, height: i === 369 ? 80000 : 90, label: ['mapTool', 'mapYou', 'mapAnswer'][i % 3] }, m, 36),
  }))
  const run = (live, steps) => {
    const picture = drawingIndex(rows)
    let previous = [], writes = 0, chars = 0
    for (const fraction of steps) {
      const { offset } = position(m, m.range * fraction)
      const paths = picture.paths(offset, m.strip, live)
      const shift = picture.shift(offset)
      near(-picture.origin + shift, -offset)
      assert.ok(shift <= 0 && shift >= -2 * m.strip)
      for (let i = 0; i < paths.length; i++) {
        if (paths[i] !== previous[i]) { writes++; chars += paths[i].length }
      }
      previous = paths
      for (const { bar } of rows) {
        if (bar.bottom >= offset && bar.top <= offset + m.strip) assert.ok(paths[bar.lane].includes(bar.path))
      }
    }
    return { writes, chars }
  }
  const straight = Array.from({ length: 120 }, (_, i) => (i + 1) / 120)
  const fast = [0, .9, .13, .82, .05, .38, .67, .5, .1, 1, .005, .95, .2]
  for (const steps of [straight, straight.toReversed(), fast]) {
    const original = run(false, steps), live = run(true, steps)
    t.diagnostic(JSON.stringify({ original, live }))
    assert.ok(live.chars < original.chars * 0.7)
    if (steps.length === 120) assert.ok(live.writes < original.writes * 0.7)
  }
})

test('incremental index keeps a clean page and rebuilds only dirty blocks on growth, edits and removal', t => {
  const m = geometry(1200, 610000, 200)
  let reads = 0
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    mark: project({ top: i * 100, height: 90, label: 'mapTool', turn: i }, m, 36),
    get bar() { reads++; return this.mark },
  }))
  const picture = drawingIndex(rows)
  const firstPage = picture.paths(0, m.strip)
  reads = 0
  for (let i = 0; i < 60; i++) {
    rows.at(-1).mark = project({ top: 599900, height: 90 + i, label: 'mapTool' }, m, 36)
    picture.refresh(rows, rows.length - 1)
    assert.equal(picture.paths(0, m.strip), firstPage)
    assert.equal(picture.bars.at(-1), rows.at(-1).mark)
  }
  t.diagnostic(`60 tail updates: ${reads} row visits`)
  assert.ok(reads > 0 && reads <= 60 * 64)
  const check = first => {
    picture.refresh(rows, first)
    assert.deepEqual(picture.bars, rows.map(row => row.mark).filter(Boolean))
    for (const offset of [0, 600, 16000, 34000, 36000]) {
      const lanes = picture.paths(offset, m.strip, true)
      for (const { mark } of rows) if (mark && mark.bottom >= offset && mark.top <= offset + m.strip) {
        assert.ok(lanes[mark.lane].includes(mark.path))
      }
    }
  }
  rows.splice(127, 1); check(127)
  rows[200].mark = null; check(200)
  const last = rows.pop(); check(rows.length)
  rows.push(last); check(rows.length - 1)
  rows.at(-1).mark = { top: 3, bottom: 16, path: 'moved', lane: 0 }; check(rows.length - 1)
  rows.length = 128; check(128)
  rows.length = 0; check(0)
  assert.deepEqual(picture.paths(0, m.strip), ['', '', ''])
})

test('isolated flow resize seeks current measured rows, not a stale height or a guessed tail', () => {
  const count = 6000
  for (const gap of [0, 100, 7200]) {
    const marks = Array.from({ length: count }, (_, i) => {
      const top = i * 6 + (i > 1830 ? gap : 0)
      return { top, bottom: top + 5, turn: i }
    })
    for (const offset of [0, 32000, 10976, 21655, 35240 + gap, 750]) {
      let reads = 0
      const partial = measuredWindow(count, offset, 760, i => { reads++; return marks[i] })
      assert.ok(reads < 145)
      assert.deepEqual(partial.rows.map(row => row.bar), marks.filter(bar => bar.bottom >= partial.top && bar.top <= partial.bottom))
    }
  }
  for (const invalid of [null, { top: 0, bottom: 8000 }]) {
    assert.equal(measuredWindow(count, 1000, 760, i => i === 178 ? invalid : { top: i * 6, bottom: i * 6 + 5 }), null)
    const rows = [{ bar: { top: 1, bottom: 5 } }, { bar: invalid }]
    assert.equal(drawingIndex(rows).flat, false)
  }
  assert.equal(measuredWindow(count, 3000, 760, i => ({ top: i * 6 + 8000, bottom: i * 6 + 8005 })), null)
})

test('a streaming edit inside a live page does not rebase the two unchanged SVG lanes', () => {
  const m = geometry(1200, 600200, 200)
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    bar: project({ top: i * 100, height: 90, label: ['mapYou', 'mapAnswer', 'mapTool'][i % 3] }, m, 36),
  }))
  const picture = drawingIndex(rows), { offset } = position(m, m.range)
  const before = picture.paths(offset, m.strip, true), origin = picture.origin
  rows.at(-1).bar = project({ top: 599900, height: 91, label: 'mapTool' }, m, 36)
  picture.refresh(rows, rows.length - 1)
  const after = picture.paths(offset - 9.5, m.strip, true)
  assert.equal(picture.origin, origin)
  assert.notEqual(after[0], before[0]); assert.deepEqual(after.slice(1), before.slice(1))
})

test('whole hidden blocks never terminate a page; collapse and reveal preserve the complete hit and paint order', () => {
  for (const live of [false, true]) {
    const rows = Array.from({ length: 384 }, () => ({ bar: false }))
    const picture = drawingIndex(rows)
    for (const [first, count] of [[0, 0], [64, 64], [64, 128], [64, 0], [0, 192], [0, 384], [0, 0], [64, 256], [64, 0]]) {
      for (let i = first; i < rows.length; i++) {
        const top = i < first ? i : i - count
        rows[i].bar = i >= first && i < first + count ? false : { top, bottom: top + 1, lane: 0, path: `m${i};` }
      }
      picture.refresh(rows, first)
      const bars = rows.map(row => row.bar).filter(Boolean)
      assert.deepEqual(picture.bars, bars)
      assert.equal(picture.flat, true)
      for (const offset of [40, 0, 57, 126, 39, 270]) {
        const [path] = picture.paths(offset, 55, live)
        const visible = bars.filter(bar => bar.bottom >= offset && bar.top <= offset + 55)
        for (const bar of visible) assert.ok(path.includes(bar.path), `${live} ${first}:${count} missing ${bar.path}`)
        const current = new Set(bars.map(bar => bar.path))
        for (const mark of path.match(/m\d+;/g) ?? []) assert.ok(current.has(mark), `stale ${mark}`)
        const measured = measuredWindow(rows.length, offset, 55, i => rows[i].bar)
        assert.deepEqual(measured?.rows.map(row => row.bar) ?? [], bars.filter(bar => bar.bottom >= offset - 2 && bar.top <= offset + 57))
      }
    }
  }
})

test('only a proven offscreen dirty suffix can wait; use the new native range even during streaming', () => {
  const map = geometry(900, 610000, 120)
  const rows = [{ bar: { top: 10 } }, { bar: { top: map.picture - 300 } }, { bar: null }]
  const plan = (first, y, total = 610000, top = 0) => dragLayout(map, rows, first, 900, total, y, 4, top)
  assert.equal(plan(2, null), map)
  assert.equal(plan(2, 4, 610090).range, map.range + 90)
  assert.equal(plan(2, map.travel + 4, 610090), null, 'pending drag enters dirty strip')
  assert.equal(plan(2, null, 610000, map.range), null, 'native position entered dirty strip')
  assert.equal(plan(2, 4, 609990), null, 'shrink')
  for (const first of [0, 1, 3]) assert.equal(plan(first, 4), null)
  rows[1].clip = true
  assert.equal(plan(2, 4), null)
})

test('capture locks mode; ordinary modifiers do not measure; diagnostics restore short and motionless checks in both languages', () => {
  for (const event of [{}, { shiftKey: true }, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }]) {
    assert.deepEqual(dragMode(event), { live: true, measure: false })
    assert.deepEqual(dragMode(event, false), { live: true, measure: false })
  }
  assert.deepEqual(dragMode({ shiftKey: true }, 'true'), { live: true, measure: false })
  const event = { shiftKey: true }
  const mode = dragMode(event, true)
  event.ctrlKey = true
  assert.deepEqual(mode, { live: true, measure: true })
  assert.deepEqual(dragMode(event, true), { live: false, measure: true })
  assert.deepEqual(dragMode({ ctrlKey: true }, true), { live: false, measure: true })
  assert.deepEqual(dragMode({}, true), { live: true, measure: false })
  const metrics = { fps: 47.25, p95: 28.81, slow: 3.02, draw95: 1.23 }
  for (const dict of [progressZh, progressEn]) {
    const t = key => dict[key]
    const run = { live: true, moves: 2, distance: 237.8, ends: 17 }
    assert.match(dict.mapCadence, /rAF.*GPU/)
    assert.ok(reading(t, run, null).includes(dict.mapShort))
    assert.ok(reading(t, { ...run, moves: 1 }, metrics).includes(dict.mapShort))
    assert.match(reading(t, run, metrics), /Shift.*238 px.*47.3 Hz.*>33.3 ms: 3.0%\n.*p95 28.8 ms.*p95 1.23 ms.*scrollend ×17/)
    assert.match(reading(t, { ...run, live: false }, metrics), /^Ctrl/)
  }
})

test('live branch avoids forced readback and layout feedback; probe and final seek stay capture-scoped', async () => {
  const src = await readFile(new URL('../../../src/dshome/progress/index.mjs', import.meta.url), 'utf8')
  assert.match(src, /if \(drag\.measure && !drag\.probe\).*?startTiming\(win\)/s)
  assert.match(src, /port\.addEventListener\('scrollend', run.count, \{ passive: true \}\)/)
  assert.match(src, /port\.removeEventListener\('scrollend', drag.count\)\s+drag.probe.cancel\(\)/)
  assert.match(src, /position\(map, motion\.flush\(\) \?\? layout\?\.scrollTop \?\? port\.scrollTop\)/)
  assert.match(src, /port\.scrollTo\(\{ top, behavior: 'instant' \}\)\s+return top/)
  assert.match(src, /if \(e\.key === 'Escape'.*?cancelDrag\(\).*?e\.ctrlKey/s)
  assert.match(src, /alignGrab\(next, port\.getBoundingClientRect\(\)\.top \+ 8\).*?map = next.*?motion\.flush\(e\.clientY\)/s)
  assert.match(src, /win\.setTimeout\(hideReport, 14000\)/)
  assert.match(css, /\.dh-map-report \{white-space:pre-wrap; overflow-wrap:anywhere/)
  assert.match(css, /\[data-drag=live\] svg \{height:300%; will-change:transform/)
  const feedback = src.split('function describe')[1].split('if (drag?.live) {')[1].split('} else')[0]
  assert.match(src, /className: 'dh-map-follow', ref: thumb[^\n]+\n\s+h\('div', \{ className: 'dh-map-thumb' \}\),\s+h\('span', \{ className: 'dh-map-line'.*?h\('span', \{ className: 'dh-map-tip'/s)
  assert.match(css, /\.dh-map-line \{position:absolute; inset:50% -2px auto/)
  assert.match(css, /\[data-drag=live\] \.dh-map-tip \{top:50%\}/)
  assert.match(feedback, /if \(line.hidden\) line.hidden = false.*tip.style.transform !== correction/s)
  assert.doesNotMatch(feedback, /style\.top|setProperty|line\.style\.transform/)
})

test('window keeps crossing rows, ignores hidden marks and refreshes changed paths without stale lanes', () => {
  const tall = { top: 2, bottom: 10000, lane: 0, path: 'long' }
  const edge = { top: 4990, bottom: 5001, lane: 1, path: 'edge' }
  const row = { bar: edge }
  const rows = [{ bar: tall }, { bar: null }, row]
  const picture = drawingIndex(rows)
  assert.deepEqual(picture.bars, [tall, edge])
  const mid = picture.paths(5000, 100)
  assert.deepEqual(mid, ['long', 'edge', ''])
  assert.equal(picture.paths(4999, 100), mid)
  assert.deepEqual(picture.paths(9000, 100), ['long', '', ''])
  assert.deepEqual(picture.paths(0, 100), ['long', '', ''])
  assert.deepEqual(picture.paths(5000, 100), mid)
  row.bar = { ...edge, path: 'new', lane: 2 }
  assert.deepEqual(drawingIndex(rows).paths(5000, 100), ['long', '', 'new'])
  assert.deepEqual(drawingIndex([]).paths(0, 100), ['', '', ''])
})

test('main width controls retain their 24px clearance after the lane shifts the scrollport', () => {
  for (const [side, sign] of [['left', '-'], ['right', '+']]) {
    const rule = css.split(`:scope:has(.dswh-frame > .dh-turn-map[data-live]:not([data-studio])) > [data-width-handle="${side}"] {`)[1]?.split('}')[0]
    assert.equal(rule?.trim(), `max-width:max(0px,calc((100% - var(--dh-turn-lane) ${sign} var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));`)
    for (const [body, column, inset] of [[788, 680, 0], [820, 680, 0], [850, 680, 0], [1090, 680, 260], [1640, 880, 0]]) {
      const lane = Math.max(30, Math.min(64, body * 0.05))
      const gutter = (body - lane + (side === 'left' ? -inset : inset) - column) / 2
      const width = Math.max(0, Math.min(10, gutter - 48))
      assert.ok(!width || gutter - 24 - width >= 24)
      if (body === 788) assert.equal(width, 0)
      if (body === 820) assert.equal(width, 1.5)
      if (body === 1640) assert.equal(width, 10)
    }
  }
})

test('static viewport outline against the rail and viewport wash in both palettes', t => {
  const mix = (a, b, p) => a.map((v, i) => v * p + b[i] * (1 - p))
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], .05)
  const contrast = (a, b) => Math.max(luminance(a) / luminance(b), luminance(b) / luminance(a))
  const [, pct] = /--dh-map-edge:color-mix\(in srgb,var\(--dsw-alias-brand-primary\) (\d+)%,var\(--dsw-alias-label-primary\)\)/.exec(css)
  assert.match(css, /background:color-mix\(in srgb,currentColor 9%,transparent\); border:1px solid var\(--dh-map-edge\)/)
  assert.match(css, /background:color-mix\(in srgb,var\(--dsw-alias-label-tertiary\) 5%,transparent\)/)
  for (const mode of ['light', 'dark']) {
    const [accent, ink, muted, base] = ['brand-primary', 'label-primary', 'label-tertiary', 'bg-base']
      .map(key => tokens[`--dsw-alias-${key}`][mode].slice(1).match(/../g).map(v => parseInt(v, 16)))
    const edge = mix(accent, ink, pct / 100), rail = mix(muted, base, .05), wash = mix(accent, rail, .09)
    const min = Math.min(contrast(edge, rail), contrast(edge, wash))
    t.diagnostic(`${mode} minimum ${min.toFixed(2)}:1`)
    assert.ok(min >= 3)
  }
})

test('integration source contract: no global observers, content scraping, private classes, theme literals or hidden controls', async () => {
  const src = await readFile(new URL('../../../src/dshome/progress/index.mjs', import.meta.url), 'utf8')
  assert.equal(typeof createProgress, 'function')
  assert.deepEqual(Object.keys(progressZh), Object.keys(progressEn))
  assert.match(progressZh.mapName, /已加载/)
  assert.match(progressEn.mapName, /loaded/)
  assert.match(src, /changes\.observe\(native,/)
  assert.match(src, /body\.dataset\.conversationSession !== sessionId/)
  assert.match(src, /box\?\.querySelector\(`:scope > \$\{composer\}`\)/)
  assert.match(src, /box\.querySelectorAll\(column\)\)\.find\(el =>\s+el\.closest\(content\) === body && el\.closest\(scroller\) === box/)
  assert.match(src, /\[data-step-process-body\]/)
  assert.match(src, /const members = groups\.get\(e\.target\)/)
  assert.match(src, /native\.contains\(port\) && port\.contains\(flow\)/)
  assert.match(src, /queue\.dispose\(\); changes\.disconnect\(\); abort\.abort\(\); detach\(\)/)
  assert.match(src, /'aria-label': t\('mapName'\)/)
  assert.match(src, /rail\.setAttribute\('aria-valuetext', value\)/)
  assert.match(src, /if \(name === 'pointercancel'\) cancelDrag\(\)/)
  assert.match(src, /if \(e\.pointerId === drag\.id\) motion\.move\(e\.clientY\)/)
  assert.match(src, /if \(name === 'pointerup'\) motion\.flush\(e\.clientY\)\s+release\(\)/)
  assert.match(src, /motion\.clear\(\)\s+drag = null/)
  assert.match(src, /motion\.flush\(\)\s+const pos = position\(map, port\.scrollTop\)\s+const paths = picture\.paths\(pos\.offset, map\.strip\)/)
  assert.match(src, /win\.clearTimeout\(keyTimer\)/)
  assert.match(css, /\.dh-turn-map::before \{content:''; position:absolute; inset:0 -3px\}/)
  assert.match(css, /\.dh-turn-map\[data-locate\]::after[^}]*pointer-events:none/)
  assert.doesNotMatch(src, /document\.|window\.|\.innerHTML|\.innerText|\.textContent(?! =)|setInterval|localStorage|fetch\(|\.click\(|dispatchEvent|\.chat\.aside/)
  assert.match(css, /@scope .*data-conversation-variant="main".* to \(\[data-conversation-content\]\)/)
  assert.match(css, /margin-right:var\(--dh-turn-lane\)/)
  assert.match(css, /\[data-width-handle\] \{\s*margin-left:calc\(var\(--dh-turn-lane\) \/ -2\); margin-right:calc\(var\(--dh-turn-lane\) \/ 2\)/)
  assert.doesNotMatch(css, /#[a-f\d]{3}|!important|position:fixed|animation:|\[class\*|\bnav\b/)
})

// Real ASAR source contract, not a simulation of layout or user gestures.
if (process.versions.electron && process.env.DSH_INSTALL_DIR) {
  test('rc.4 owns the main scrollport, direct footer, width handles, ChatAside, flow and nested row anchors', async () => {
    const read = name => readFile(join(process.env.DSH_INSTALL_DIR, '..', `dsh-client-ui-${name}.tsx`), 'utf8')
    const conversation = name => read(`conversation/src/client/skeleton/${name}`)
    const chat = name => read(`chat/src/client/chat/${name}`)
    const body = await conversation('ConversationContent')
    assert.match(body, /data-conversation-content=""\s+data-conversation-variant=\{props\.variant\}\s+data-conversation-session=\{sessionId\}/)
    assert.match(body, /data-conversation-scroll="">\s*\{sessionId === undefined \? null : <Views \/>\}\s*\{composerSeat\}/)
    assert.match(body, /data-composer-seat=""/)
    assert.match(await conversation('ConversationWidthControls'), /data-width-handle=\{props\.side\}/)
    assert.match(await chat('ChatView'), /<ChatAside [^>]*\/>[\s\S]*?data-chat-flow=""[\s\S]*?renderSlot\('conversation.chat.flow'[\s\S]*?data-text-interaction-surface/)
    assert.match(await chat('ChatFlow'), /\.\.\.rows, \.\.\.leadingRows, \.\.\.openingRows,[\s\S]*<RunningStatus/)
    assert.match(await chat('RunningStatus'), /data-chat-running data-holding=/)
    const viewport = await readFile(join(process.env.DSH_INSTALL_DIR, '..', 'dsh-client-ui-chat/src/client/chat/use-chat-viewport.ts'), 'utf8')
    assert.ok(viewport.includes(':scope > [data-slot="conversation.chat.flow"]'))
    const node = await chat('ChatNodeSeat')
    for (const marker of ['flow-key', 'flow-kind', 'group-part', 'turn']) assert.ok(node.includes(`data-chat-${marker}=`))
    assert.match(node, /data-turn-process-hidden=\{processHidden/)
    const group = await chat('ChatGroupSeat')
    assert.match(group, /data-chat-group-key=\{groupKey\}[\s\S]*?data-chat-paging-anchor=\{grouped && !open/)
    assert.match(group, /data-step-process-body[\s\S]*?data-step-process-content data-chat-flow=""/)
  })
}
