import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { compileFunction } from 'node:vm'
import { connect, progressEn, progressZh, setMinimapDiagnostics, minimapDiagnosticsEnabled, MINIMAP_DIAGNOSTICS_FLAG } from '../../../src/dshome/progress/index.mjs'
import { geometry, jump, position, project, scrub } from '../../../src/dshome/progress/model.mjs'

// Reuse the existing call recorder, not the legacy plugin or its test suite.
// These are synchronous effect/operation checks, not rendered pixels or FPS.
const source = await readFile(new URL('../../domtest.mjs', import.meta.url), 'utf8')
const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))
const record = compileFunction(part('function createStyle()', 'function makeDocument()') +
  part('function instrument()', '/** Build a session,') + 'return { El, log: instrument() }', ['globalThis', 'Date'])

function fixture(t, hidden = false, slotted = false, { locale = progressEn, tooltip } = {}) {
  const win = { AbortController, performance }, scope = { window: win }
  const { El, log } = record(scope, {})
  Object.assign(win, { ResizeObserver: scope.ResizeObserver, MutationObserver: scope.MutationObserver })
  win.ResizeObserver.prototype.unobserve = () => {}
  const node = () => new El('div')
  const body = node(), native = node(), root = node(), port = node(), footer = node(), flow = node()
  const rail = node(), drawing = node(), thumb = node(), tip = tooltip ?? node(), line = node(), report = node()
  drawing.ownerSVGElement = node()
  drawing.append(node(), node(), node())
  tip.hidden = line.hidden = report.hidden = true
  const calls = { seeks: [], rects: 0, scans: 0, rail: 0, readbacks: 0 }
  let top = 0, gap = 0, lowerGap = 0, wrote = false, capture, concealed = hidden === 'explicit'
  body.ownerDocument = { defaultView: win }
  body.dataset = { conversationSession: 'test', conversationVariant: 'main' }
  body.clientTop = port.clientTop = 0
  body.getBoundingClientRect = port.getBoundingClientRect = () => ({ top: 0, width: 960 })
  footer.getBoundingClientRect = () => ({ height: 200 })
  root.isConnected = true; root.closest = () => body
  native.querySelector = () => port; native.contains = el => el === port
  port.querySelector = () => footer; port.querySelectorAll = () => [flow]
  port.contains = el => el === flow || el === footer
  flow.contains = el => !!el
  port.clientHeight = 1200; rail.clientWidth = 36
  rail.getBoundingClientRect = () => { calls.rail++; return { top: 8 } }
  rail.toggleAttribute = (name, on) => on ? rail.setAttribute(name, '') : rail.removeAttribute(name)
  rail.focus = () => {}
  rail.setPointerCapture = id => { capture = id }
  rail.hasPointerCapture = id => capture === id
  rail.releasePointerCapture = id => { assert.equal(id, capture); capture = null }
  const map = () => geometry(port.clientHeight, port.scrollHeight, 200)
  Object.defineProperty(port, 'scrollTop', { get() { if (wrote) calls.readbacks++; return top } })
  port.scrollTo = args => {
    assert.equal(args.behavior, 'instant')
    top = Math.max(0, Math.min(args.top, map().range))
    calls.seeks.push(top); wrote = true
  }
  const closest = sel => sel === '[data-conversation-content]' ? body : sel === '[data-conversation-scroll]' ? port : null
  flow.closest = footer.closest = closest
  const slot = slotted ? node() : flow
  if (slotted) {
    const surface = node()
    slot.parentElement = surface.parentElement = flow
    slot.setAttribute('data-slot', 'conversation.chat.flow')
    slot.matches = sel => sel === '[data-slot="conversation.chat.flow"]'
    surface.setAttribute('data-text-interaction-surface', '')
    flow.append(slot, surface)
  }
  const start = i => i * 100 + (i >= 100 ? gap : 0) + (i >= 1050 ? lowerGap : 0)
  const row = i => ({
    parentElement: slot, nodeType: 1, matches: sel => sel.includes('[data-chat-flow-key]'), querySelector: () => null,
    closest(sel) {
      if (i === 600 && sel.includes('[data-turn-process-hidden]')) {
        if (concealed) return this
        if (hidden === 'ancestor') return slot
      }
      return closest(sel)
    },
    dataset: { chatTurn: String(i + 1), chatFlowKind: 'user' },
    getBoundingClientRect() {
      calls.rects++
      const y = start(i) - top
      return { top: y, bottom: y + 90, width: 800, height: hidden === true && i === 1 ? 0 : 90 }
    },
  })
  const rows = Array.from({ length: 1200 }, (_, i) => row(i))
  flow.querySelectorAll = () => { calls.scans += rows.length; return rows }
  port.scrollHeight = rows.length * 100 + 200
  const dispose = connect({ root, native, sessionId: 'test', rail, drawing, thumb, tip, line, report, t: k => locale[k] })
  t.after(dispose)
  assert.equal(rail.style.visibility, 'visible')
  assert.equal(log.observers[0].target, native)
  function event(type, y, extra = {}) {
    wrote = false
    let prevented = false
    rail.dispatchEvent({ type, clientY: y + 8, pointerId: 3, isPrimary: true, button: 0,
      preventDefault() { prevented = true }, stopPropagation() {}, ...extra })
    return prevented
  }
  function frame() {
    wrote = false
    const callbacks = log.raf.splice(0)
    assert.ok(callbacks.length)
    for (const cb of callbacks) cb()
    const pos = position(map(), top)
    assert.equal(thumb.style.transform, `translateY(${pos.top}px)`)
    assert.equal(rail.getAttribute('aria-valuenow'), String(pos.percent))
  }
  function resize(spacing, append = false, notify = true, lower = 0) {
    gap = spacing
    lowerGap = lower
    if (append) {
      rows.push(row(rows.length))
      log.observers[0].cb([{ type: 'childList', target: slot, nextSibling: null, previousSibling: rows.at(-2), removedNodes: [], addedNodes: [rows.at(-1)] }])
    }
    port.scrollHeight = rows.length * 100 + 200 + gap + lowerGap
    if (notify) log.resizers[0].cb([{ target: flow }])
    calls.rects = calls.scans = 0
  }
  function checkVisible() {
    const m = map(), { offset } = position(m, top)
    const d = drawing.children[2].getAttribute('d')
    for (let i = 2; i < rows.length; i++) {
      const mark = project({ top: start(i), height: 90, label: 'mapYou' }, m, rail.clientWidth)
      if (i === 600 && (concealed || hidden === 'ancestor')) { assert.ok(!d.includes(mark.path)); continue }
      if (mark && mark.bottom >= offset && mark.top <= offset + m.strip) assert.ok(d.includes(mark.path), `missing mark ${i}`)
    }
  }
  const scroll = (y, spacer = 0) => {
    top = y; port.scrollHeight += spacer
    port.dispatchEvent({ type: 'scroll', target: port }); frame()
  }
  function insert(shape) {
    const running = { nodeType: 1, parentElement: slot, matches: sel => sel === '[data-chat-running]', nextSibling: null }
    const fresh = row(rows.length), last = rows.at(-1)
    const rec = { type: 'childList', target: slot, previousSibling: last, nextSibling: null, removedNodes: [], addedNodes: [fresh] }
    switch (shape) {
      case 'before running': rec.nextSibling = running; break
      case 'running before more': rec.nextSibling = { ...running, nextSibling: rows[1] }; break
      case 'unknown': delete rec.nextSibling; break
      case 'middle': rec.nextSibling = last; rec.previousSibling = rows.at(-2); break
      case 'prepend': rec.previousSibling = null; rec.nextSibling = rows[0]; break
      case 'moved': rec.addedNodes = [rows[12]]; rec.removedNodes = [rows[12]]; break
      case 'missing predecessor': delete rec.previousSibling; break
      case 'nested slot': slot.parentElement = node(); break
      case 'group': fresh.matches = sel => sel.includes('[data-chat-group-key]'); break
      case 'nested seat': fresh.querySelector = () => rows[0]; break
      case 'same node': rec.addedNodes = [last]; break
      case 'replacement': rec.target = fresh.parentElement = { ...slot, closest }; break
    }
    calls.rects = calls.scans = 0
    if (rec.addedNodes[0] === fresh) rows.push(fresh)
    log.observers[0].cb([rec])
    if (shape === 'two records') {
      const second = row(rows.length)
      rows.push(second)
      log.observers[0].cb([{ ...rec, previousSibling: fresh, addedNodes: [second] }])
    }
    port.scrollHeight = rows.length * 100 + 200
    frame()
  }
  function conceal(value) {
    concealed = value
    assert.ok(log.observers[0].options.attributeFilter.includes('data-turn-process-hidden'))
    log.observers[0].cb([{ type: 'attributes', target: rows[600], attributeName: 'data-turn-process-hidden' }])
  }
  return { event, map, frame, calls, scroll, resize, checkVisible, tip, line, rail, insert, conceal, report, win, port, dispose }
}

// Count DOM operations, not observer callbacks or time. Replacing textContent
// creates a different Text; writing Text.data preserves the existing child.
function trackedTip() {
  const counts = { childList: 0, characterData: 0 }
  let child = null
  return {
    counts, style: {}, get firstChild() { return child }, get textContent() { return child?.data ?? '' },
    set textContent(value) {
      counts.childList++
      child = value ? { nodeType: 3, nextSibling: null, get data() { return value },
        set data(next) { counts.characterData++; value = next } } : null
    },
  }
}

test('tip: one Text across 101 distinct positions; plain, Shift and Ctrl drags share live navigation in both languages', t => {
  for (const locale of [progressZh, progressEn]) for (const keys of [{}, { shiftKey: true }, { ctrlKey: true }]) {
    const tooltip = trackedTip()
    const { event, frame, rail, map, report, win, calls, line } = fixture(t, false, false, { locale, tooltip })
    let now = 0, clockReads = 0
    win.performance = { now: () => { clockReads++; return now } }
    const m = map(), grab = m.thumb / 2
    assert.equal(tooltip.firstChild, null)
    event('pointerdown', grab, keys); frame()
    assert.equal(rail.getAttribute('data-drag'), 'live')
    assert.equal(line.hidden, false)
    const first = tooltip.firstChild
    assert.equal(tooltip.textContent, `${locale.mapScroll} 0% · ${locale.mapTurn} 6 · ${locale.mapYou}`)
    for (let i = 1; i <= 100; i++) {
      now += 12; event('pointermove', grab + m.travel * i / 100); frame()
      assert.equal(tooltip.hidden, false)
      assert.equal(line.hidden, false)
      assert.equal(tooltip.textContent, rail.getAttribute('aria-valuetext'))
      assert.ok(tooltip.textContent.startsWith(`${locale.mapScroll} ${i}%`))
    }
    assert.equal(tooltip.textContent, `${locale.mapScroll} 100% · ${locale.mapTurn} 1196 · ${locale.mapYou}`)
    assert.equal(calls.seeks.length, 100)
    assert.equal(calls.seeks.at(-1), m.range)
    assert.equal(calls.readbacks, 0)
    t.diagnostic(`${locale.mapScroll} ${Object.keys(keys)[0] ?? 'plain'}: ${JSON.stringify(tooltip.counts)}`)
    assert.deepEqual(tooltip.counts, { childList: 1, characterData: 100 })
    assert.equal(tooltip.firstChild, first)
    event('pointerup', grab + m.travel)
    assert.ok(tooltip.hidden)
    assert.equal(line.hidden, true)
    assert.equal(rail.hasAttribute('data-drag'), false)
    assert.equal(report.hidden, true)
    assert.equal(report.textContent, '')
    assert.equal(calls.readbacks, 0)
    assert.equal(clockReads, 0)
  }
})

test('default Shift and Ctrl drags produce the same live feedback, seeks and no report as a plain drag', t => {
  const traces = []
  for (const keys of [{}, { shiftKey: true }, { ctrlKey: true }]) {
    const tooltip = trackedTip()
    const { event, frame, map, calls, rail, line, tip, report, win } = fixture(t, false, false, { locale: progressEn, tooltip })
    let now = 0
    win.performance = { now: () => now }
    const m = map(), grab = m.thumb / 2, steps = 8
    const frames = []
    const sample = () => frames.push({
      seeks: calls.seeks.slice(), drag: rail.getAttribute('data-drag'), lineHidden: line.hidden,
      tipHidden: tip.hidden, tip: tip.textContent, readbacks: calls.readbacks,
    })
    event('pointerdown', grab, keys); frame(); sample()
    for (let i = 1; i <= steps; i++) {
      now += 16; event('pointermove', grab + m.travel * i / steps, keys); frame(); sample()
    }
    event('pointerup', grab + m.travel, keys)
    assert.equal(rail.hasAttribute('data-drag'), false)
    assert.ok(tip.hidden && line.hidden)
    assert.equal(report.hidden, true)
    assert.equal(report.textContent, '')
    assert.equal(calls.readbacks, 0)
    traces.push({ frames, seeks: calls.seeks.slice(), reportHidden: report.hidden, reportText: report.textContent, readbacks: calls.readbacks })
  }
  assert.deepEqual(traces[1], traces[0])
  assert.deepEqual(traces[2], traces[0])
  for (const trace of traces) {
    assert.equal(trace.reportHidden, true)
    assert.equal(trace.reportText, '')
    assert.equal(trace.readbacks, 0)
  }
})

test('tip: empty hover, repeat, reconnect, locale switch and Escape keep their semantics without diagnostic reports', t => {
  const tooltip = trackedTip()
  let first
  for (const [i, locale] of [progressEn, progressEn, progressZh].entries()) {
    const { event, frame, rail, map, report, calls, dispose } = fixture(t, false, false, { locale, tooltip })
    event('pointermove', 95 * map().scale); frame()
    assert.ok(tooltip.hidden)
    assert.equal(tooltip.counts.childList, i ? 1 : 0)
    for (let j = 0; j < 4; j++) { event('pointermove', 1); frame() }
    first ??= tooltip.firstChild
    assert.equal(tooltip.firstChild, first)
    assert.equal(tooltip.textContent, `${locale.mapTurn} 1 · ${locale.mapYou}`)
    assert.deepEqual(tooltip.counts, { childList: 1, characterData: i === 2 ? 1 : 0 })
    assert.ok(rail.getAttribute('aria-valuetext').startsWith(`${locale.mapScroll} 0%`))
    if (i === 2) {
      const grab = map().thumb / 2
      event('pointerdown', grab); event('pointermove', 430); frame()
      event('keydown', 0, { key: 'Escape' }); frame()
      assert.equal(calls.seeks.at(-1), 0); assert.ok(tooltip.hidden && report.hidden)
    }
    event('pointerdown', map().thumb / 2, { shiftKey: true }); event('pointerup', map().thumb / 2)
    assert.equal(report.hidden, true)
    assert.equal(report.textContent, '')
    dispose(); assert.equal(tooltip.firstChild, first)
  }
})

test('real effect callbacks coalesce hover, keep instantaneous motion, skip edge repeats and reconcile external scrolls', t => {
  const { event, frame, map, calls, scroll, line, tip, rail } = fixture(t)
  for (let i = 0; i < 30; i++) event('pointermove', i * 2)
  assert.equal(calls.rail, 0)
  frame(); assert.equal(calls.rail, 1)
  const m = map(), grab = m.thumb / 2
  event('pointerdown', grab)
  for (let i = 1; i <= 60; i++) {
    const y = grab + m.travel * i / 60
    event('pointermove', y - 1); event('pointermove', y); frame()
    assert.equal(calls.seeks.length, i)
    assert.ok(Math.abs(calls.seeks.at(-1) - scrub(m, y, grab)) < 1e-7)
    assert.equal(line.hidden || tip.hidden, false)
  }
  assert.equal(calls.readbacks, 0)
  for (let i = 0; i < 20; i++) { event('pointermove', 800 + i); frame() }
  assert.equal(calls.seeks.length, 60)
  scroll(1200); assert.equal(calls.seeks.length, 60)
  event('pointermove', 840); frame(); assert.equal(calls.seeks.length, 61)
  event('pointermove', 50); event('pointerup', 76); frame()
  assert.equal(calls.seeks.at(-1), scrub(m, 76, grab))
  assert.equal(calls.seeks.length, 62)
  assert.equal(rail.hasPointerCapture(3), false)
  assert.ok(tip.hidden && line.hidden)
})

test('click, Escape, capture loss, Ctrl drag and wheel increments retain their input semantics', t => {
  const { event, frame, map, calls, rail, line, tip, report } = fixture(t)
  event('pointerdown', 300); event('pointerup', 300); frame()
  const top = jump(map(), 0, 300)
  assert.deepEqual(calls.seeks, [top]); assert.equal(calls.readbacks, 0)
  event('pointerdown', 670); event('pointermove', 560)
  assert.ok(event('keydown', 0, { key: 'Escape' })); frame()
  assert.equal(calls.seeks.at(-1), top)
  const from = position(map(), top).top + 4
  event('pointerdown', from, { ctrlKey: true }); frame()
  assert.equal(rail.getAttribute('data-drag'), 'live')
  event('pointermove', 140); frame()
  assert.equal(calls.readbacks, 0)
  assert.equal(line.hidden, false)
  assert.equal(tip.hidden, false)
  const stop = calls.seeks.at(-1)
  event('pointermove', 300); event('lostpointercapture', 300); frame()
  assert.equal(calls.seeks.at(-1), stop)
  assert.ok(tip.hidden && line.hidden && report.hidden)
  assert.equal(report.textContent, '')
  assert.equal(event('wheel', 0, { deltaY: 20, ctrlKey: true }), false)
  for (const deltaY of [40, 8, -2]) assert.ok(event('wheel', 0, { deltaY }))
  assert.equal(calls.seeks.at(-1), stop + 46)
})

test('default keyboard paging, click, wheel and Escape navigation remain intact', t => {
  const { event, frame, map, calls, rail, tip, line, report } = fixture(t)
  const m = map()
  event('pointerdown', 300); event('pointerup', 300); frame()
  const clicked = jump(m, 0, 300)
  assert.deepEqual(calls.seeks, [clicked])
  assert.equal(event('keydown', 0, { key: 'ArrowDown' }), true)
  assert.equal(calls.seeks.at(-1), Math.min(clicked + 40, m.range))
  frame()
  assert.equal(event('keydown', 0, { key: 'PageDown' }), true)
  assert.equal(calls.seeks.at(-1), Math.min(clicked + 40 + m.view, m.range))
  frame()
  assert.equal(event('keydown', 0, { key: 'End' }), true)
  assert.equal(calls.seeks.at(-1), m.range)
  frame()
  assert.equal(rail.getAttribute('aria-valuenow'), '100')
  assert.equal(event('keydown', 0, { key: 'Home' }), true)
  assert.equal(calls.seeks.at(-1), 0)
  frame()
  assert.equal(event('keydown', 0, { key: 'PageUp' }), true)
  assert.equal(calls.seeks.at(-1), 0)
  frame()
  assert.equal(event('keydown', 0, { key: 'Tab' }), false)
  assert.equal(event('wheel', 0, { deltaY: 30 }), true)
  assert.equal(calls.seeks.at(-1), 30)
  const start = calls.seeks.at(-1)
  const from = position(m, start).top + 4
  event('pointerdown', from); event('pointermove', 500); frame()
  assert.notEqual(calls.seeks.at(-1), start)
  assert.equal(event('keydown', 0, { key: 'Escape' }), true)
  frame()
  assert.equal(calls.seeks.at(-1), start)
  assert.ok(tip.hidden && line.hidden && report.hidden)
  assert.equal(calls.readbacks, 0)
})

function timedDrag(t, locale, keys) {
  const tooltip = trackedTip()
  const fx = fixture(t, false, false, { locale, tooltip })
  let now = 0
  fx.win.performance = { now: () => now }
  const m = fx.map(), grab = m.thumb / 2, steps = 8
  fx.event('pointerdown', grab, keys); fx.frame()
  for (let i = 1; i <= steps; i++) {
    now += 100
    fx.event('pointermove', grab + m.travel * i / steps, keys); fx.frame()
  }
  fx.port.dispatchEvent({ type: 'scrollend' })
  fx.port.dispatchEvent({ type: 'scrollend' })
  const during = {
    drag: fx.rail.getAttribute('data-drag'), lineHidden: fx.line.hidden, tipHidden: fx.tip.hidden,
    readbacks: fx.calls.readbacks,
  }
  fx.event('pointerup', grab + m.travel, keys)
  return { fx, during, reportText: fx.report.textContent, reportHidden: fx.report.hidden }
}

test('explicit diagnostics restore both measured paths, readings and clean reset', t => {
  t.after(() => setMinimapDiagnostics(false))
  setMinimapDiagnostics(false)
  assert.equal(minimapDiagnosticsEnabled(), false)
  assert.equal(MINIMAP_DIAGNOSTICS_FLAG in globalThis, false)
  setMinimapDiagnostics(true)
  assert.equal(minimapDiagnosticsEnabled(), true)
  assert.equal(globalThis[MINIMAP_DIAGNOSTICS_FLAG], true)
  for (const locale of [progressZh, progressEn]) {
    for (const [keys, live, name] of [
      [{ shiftKey: true }, true, locale.mapLive],
      [{ ctrlKey: true }, false, locale.mapControl],
    ]) {
      const { fx, during, reportText, reportHidden } = timedDrag(t, locale, keys)
      assert.equal(during.drag, live ? 'live' : '')
      assert.equal(during.lineHidden, !live)
      assert.equal(during.tipHidden, false)
      if (live) assert.equal(during.readbacks, 0)
      else assert.ok(during.readbacks > 0)
      assert.equal(reportHidden, false)
      const lines = reportText.split('\n')
      assert.equal(lines.length, 3)
      assert.equal(lines[0], locale.mapCadence)
      assert.ok(lines[1].startsWith(`${name} · ${locale.mapDistance} `))
      assert.match(lines[1], / \d+ px · 10\.0 Hz · >33\.3 ms: 100\.0%$/)
      assert.equal(lines[2], `${locale.mapGap} p95 100.0 ms · ${locale.mapDraw} p95 0.00 ms · scrollend ×2`)
      assert.equal(fx.rail.hasAttribute('data-drag'), false)
      t.diagnostic(`${locale === progressZh ? 'zh' : 'en'} ${live ? 'Shift' : 'Ctrl'}: ${reportText.replace(/\n/g, ' | ')}`)
    }
  }
  setMinimapDiagnostics(false)
  assert.equal(minimapDiagnosticsEnabled(), false)
  assert.equal(MINIMAP_DIAGNOSTICS_FLAG in globalThis, false)
  const after = fixture(t)
  let now = 0
  after.win.performance = { now: () => now }
  const m = after.map(), grab = m.thumb / 2
  after.event('pointerdown', grab, { shiftKey: true }); after.frame()
  for (let i = 1; i <= 6; i++) {
    now += 100
    after.event('pointermove', grab + m.travel * i / 6, { shiftKey: true }); after.frame()
  }
  after.event('pointerup', grab + m.travel, { shiftKey: true })
  assert.equal(after.rail.getAttribute('data-drag'), null)
  assert.equal(after.report.hidden, true)
  assert.equal(after.report.textContent, '')
  assert.equal(after.calls.readbacks, 0)
})

test('diagnostic opt-in is sampled per drag; mid-drag toggles do not leak into an active capture', t => {
  t.after(() => setMinimapDiagnostics(false))
  setMinimapDiagnostics(false)
  const first = fixture(t)
  let now = 0
  first.win.performance = { now: () => now }
  const m1 = first.map(), grab1 = m1.thumb / 2
  first.event('pointerdown', grab1, { shiftKey: true }); first.frame()
  setMinimapDiagnostics(true)
  for (let i = 1; i <= 6; i++) {
    now += 100
    first.event('pointermove', grab1 + m1.travel * i / 6, { shiftKey: true }); first.frame()
  }
  first.event('pointerup', grab1 + m1.travel, { shiftKey: true })
  assert.equal(first.rail.getAttribute('data-drag'), null)
  assert.equal(first.report.hidden, true)
  assert.equal(first.report.textContent, '')
  assert.equal(first.calls.readbacks, 0)

  const second = fixture(t)
  now = 0
  second.win.performance = { now: () => now }
  const m2 = second.map(), grab2 = m2.thumb / 2
  second.event('pointerdown', grab2, { shiftKey: true }); second.frame()
  for (let i = 1; i <= 8; i++) {
    now += 100
    second.event('pointermove', grab2 + m2.travel * i / 8, { shiftKey: true }); second.frame()
  }
  setMinimapDiagnostics(false)
  assert.equal(minimapDiagnosticsEnabled(), false)
  second.event('pointerup', grab2 + m2.travel, { shiftKey: true })
  assert.equal(second.report.hidden, false)
  assert.ok(second.report.textContent.startsWith(`${progressEn.mapCadence}\n${progressEn.mapLive} · `))
})

test('column-only reflow and simultaneous tail inserts cannot hide earlier spacing changes', t => {
  for (const hidden of [false, true]) {
    const { event, frame, map, resize, calls, checkVisible, scroll } = fixture(t, hidden)
    event('pointerdown', map().thumb / 2)
    resize(300); event('pointermove', 631); frame(); checkVisible()
    assert.ok(hidden ? calls.rects >= 1200 : calls.rects < 150)
    event('pointermove', 243); frame(); checkVisible()
    event('pointerup', 243); frame(); checkVisible()
    resize(300, true, false); frame(); checkVisible()
    assert.equal(calls.scans, 0); assert.equal(calls.rects, 2)
    resize(643, true); frame(); checkVisible()
    assert.ok(calls.rects >= 1200)
    scroll(71000); checkVisible()
  }
})

test('unchanged tail bounds do not prove unchanged interior spacing on a simultaneous flow resize', t => {
  const { event, frame, map, resize, calls, checkVisible, scroll } = fixture(t)
  resize(0, false, true, 32); frame()
  event('pointerdown', map().thumb / 2)
  resize(32, true); event('pointermove', 556); frame(); checkVisible()
  assert.equal(calls.scans, 0); assert.ok(calls.rects < 150)
  event('pointerup', 556); frame(); checkVisible()
  scroll(39000); checkVisible()
  resize(0, true, true, 32); frame(); checkVisible()
})

test('rc.4 flow slot accepts only new direct terminal seats, including immediately before running', t => {
  const { event, map, frame, calls, insert, checkVisible } = fixture(t, false, true)
  for (const shape of ['single', 'before running', 'two records']) {
    insert(shape)
    assert.equal(calls.scans, 0, shape)
    assert.equal(calls.rects, shape === 'two records' ? 3 : 2, shape)
  }
  event('pointerdown', map().thumb / 2); event('pointermove', 800); frame(); checkVisible()
  event('pointerup', 800); frame(); checkVisible()
})

test('ambiguous slot structures fall back to discovery instead of corrupting row order', t => {
  for (const shape of ['running before more', 'unknown', 'middle', 'prepend', 'moved', 'missing predecessor',
    'nested slot', 'group', 'nested seat', 'same node', 'replacement']) {
    const { insert, calls } = fixture(t, false, true)
    insert(shape)
    assert.ok(calls.scans >= 1200, shape)
  }
})

test('matching scroll feedback still updates the ruler after the host reclaims its out-of-column spacer', t => {
  const { event, map, frame, calls, scroll, checkVisible } = fixture(t, false, true)
  scroll(0, 6000)
  const { thumb, travel } = map()
  event('pointerdown', thumb / 2)
  event('pointermove', thumb / 2 + travel / 2); frame()
  assert.deepEqual(calls.seeks, [62500])
  scroll(calls.seeks[0], -6000); checkVisible()
  assert.deepEqual(calls.seeks, [62500])
  event('pointermove', thumb / 2 + travel); frame()
  assert.equal(calls.seeks.at(-1), map().range)
})

test('only an explicitly concealed seat can be skipped; reveals and ancestor ambiguity are remeasured', t => {
  for (const hidden of ['explicit', 'ancestor']) {
    const { event, map, frame, calls, resize, checkVisible, conceal } = fixture(t, hidden, true)
    event('pointerdown', map().thumb / 2)
    resize(21); event('pointermove', 380); frame(); checkVisible()
    assert.ok(hidden === 'explicit' ? calls.rects < 150 : calls.rects > 1100, `${hidden} ${calls.rects}`)
    if (hidden === 'explicit') {
      conceal(false); frame(); checkVisible()
      conceal(true); resize(60); frame(); checkVisible()
      resize(90); event('pointermove', 640); frame(); assert.ok(calls.rects < 150)
      conceal(false); event('pointermove', 379); frame(); checkVisible()
    }
    event('pointerup', 380); frame(); checkVisible()
  }
})
