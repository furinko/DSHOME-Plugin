import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createSlide, modeButton, modeSwitchCss as css } from '../../../src/dshome/switch/index.mjs'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'
import { createLink } from '../../../src/dshome/ui/bridge.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'

const tr = translator()
const activate = { detail: 0 }

// Numerical pointer inputs only. These tests do not measure browser layout.
function control(props = {}, width = 128) {
  let toggles = 0
  const frames = [], captures = []
  const slide = createSlide(value => frames.push(value))
  const attrs = modeButton(tr, { hero: false, ready: true, selected: false, onToggle: () => toggles++, ...props }, slide)
  const left = 327.25
  const currentTarget = { getBoundingClientRect: () => ({ left, top: 39, width, height: 30 }), setPointerCapture: id => captures.push(id) }
  const point = (x, y = 0, pointerId = 1) => ({ currentTarget, pointerId, clientX: left + x, clientY: 54 + y,
    detail: 1, button: 0, isPrimary: pointerId === 1 })
  return { attrs, slide, frames, captures, point, count: () => toggles }
}

test('localized stable switch name, controlled state, contextual action and native focus ref', () => {
  for (const dict of [uiZh, uiEn]) {
    const t = translator(key => dict[key]), button = { current: null }
    const states = [false, true].map(selected => modeButton(t, { ready: true, hero: false, button, selected }, createSlide(assert.fail)))
    for (const [i, attrs] of states.entries()) {
      assert.equal(attrs.role, 'switch')
      assert.equal(attrs.type, 'button')
      assert.equal(attrs.ref, button)
      assert.equal(attrs.disabled, false)
      assert.equal(attrs['aria-checked'], !!i)
      assert.equal(attrs['data-whale-open'], !!i)
      assert.equal(attrs['aria-label'], `DSHOME ${dict.whaleStudioEntry}`)
      assert.equal(attrs.title, i ? dict.whaleBack : dict.whaleOpen)
      assert.equal('aria-expanded' in attrs || 'aria-pressed' in attrs, false)
    }
    assert.equal(states[0]['aria-label'], states[1]['aria-label'])
    assert.equal(t('StudioShort'), dict === uiZh ? '工作台' : 'Work')
  }
})

test('hero is a one-way launcher, retained but inactive for restoration while Studio owns Back', () => {
  const button = { current: null }
  for (const selected of [false, true]) {
    const { attrs, count } = control({ hero: true, button, selected })
    assert.equal(attrs.ref, button)
    assert.equal(attrs.hidden, selected)
    assert.equal(attrs.disabled, selected)
    assert.equal(attrs['aria-label'], tr('Open'))
    assert.doesNotMatch(attrs.title, /返回聊天/)
    for (const name of ['role', 'aria-checked', 'onKeyDown', 'onPointerDown']) assert.ok(!(name in attrs))
    attrs.onClick(activate)
    assert.equal(count(), selected ? 0 : 1)
  }
})

test('tap chooses the actual half, never inverts the selected half, even near the seam and at compact widths', () => {
  for (const width of [128, 91.5, 48]) for (const selected of [false, true]) {
    const { attrs, point, captures, count } = control({ selected }, width)
    const tap = x => {
      const event = point(x)
      attrs.onPointerDown(event)
      attrs.onPointerUp(event)
      attrs.onLostPointerCapture(event)
      attrs.onClick(event)
    }
    for (const x of selected ? [width / 2, width - 1] : [0, width / 2 - .25]) tap(x)
    attrs.onClick(point(-1))
    attrs.onClick(point(width))
    attrs.onClick({ ...point(selected ? 1 : width - 1), defaultPrevented: true })
    assert.equal(count(), 0)
    tap(selected ? width / 2 - .25 : width / 2)
    assert.equal(count(), 1)
    assert.deepEqual(captures, [1, 1, 1])
    assert.equal(attrs['aria-checked'], selected, 'no optimistic change without confirmation by the owner')
  }
})

test('a captured tap cannot cross the seam, slip outside, or change sides due to click rounding', () => {
  for (const selected of [false, true]) {
    const { attrs, point, count } = control({ selected })
    const sign = selected ? -1 : 1, other = 64 + sign * 30
    for (const [down, up] of [
      [point(64 - sign), point(64 + sign)],
      [point(64 + sign), point(64 - sign)],
      [point(other, -14), point(other, -19)],
      [point(other, 14), point(other, 15)],
      [point(selected ? 1 : 127), point(selected ? -1 : 128)],
    ]) {
      attrs.onPointerDown(down)
      attrs.onPointerUp(up)
      attrs.onClick(point(other))
      assert.equal(count(), 0)
    }
    const edge = point(64 + sign * .1)
    attrs.onPointerDown(edge)
    attrs.onPointerUp(edge)
    attrs.onLostPointerCapture(edge)
    attrs.onClick(point(64 - sign * .1))
    assert.equal(count(), 1)
  }
})

test('native activation once; only unmodified directional changes are additional keyboard commands', () => {
  for (const selected of [false, true]) {
    const { attrs, count } = control({ selected })
    const next = selected ? 'ArrowLeft' : 'ArrowRight'
    const same = selected ? 'ArrowRight' : 'ArrowLeft'
    for (const key of ['Enter', ' ', 'Escape', 'Tab']) attrs.onKeyDown({ key, preventDefault: assert.fail })
    for (const prop of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'defaultPrevented']) {
      attrs.onKeyDown({ key: next, [prop]: true, preventDefault: assert.fail })
    }
    let stopped = 0
    const preventDefault = () => stopped++
    attrs.onKeyDown({ key: same, preventDefault })
    attrs.onKeyDown({ key: next, repeat: true, preventDefault })
    assert.equal(count(), 0)
    attrs.onKeyDown({ key: next, preventDefault })
    assert.equal(stopped, 3)
    assert.equal(count(), 1)
    attrs.onClick(activate)
    assert.equal(count(), 2)
  }
})

test('gate closed: fail to native chat, expose the reason, never advertise or dispatch an open', () => {
  for (const ready of [false, null, undefined]) {
    const { attrs, point, captures, count } = control({ ready, selected: true, alert: '待确认', notice: tr('Missing') })
    assert.equal(attrs.disabled, true)
    assert.equal(attrs['aria-checked'], false)
    assert.equal(attrs['aria-description'], `待确认 · ${tr('Missing')}`)
    assert.equal(attrs.title, attrs['aria-description'])
    attrs.onClick(activate)
    attrs.onPointerDown(point(30))
    attrs.onPointerUp(point(95))
    attrs.onClick(point(95))
    attrs.onKeyDown({ key: 'ArrowRight', preventDefault: assert.fail })
    assert.deepEqual(captures, [])
    assert.equal(count(), 0)
  }
  for (const name of ['CheckAgain', 'Lost', 'RenderFailed', 'Inserted']) {
    const { attrs } = control({ notice: tr(name) })
    assert.equal(attrs.title, `${tr(name)} · ${tr('Open')}`)
  }
})

test('the plate follows the actual width, clamps and commits once; trailing click is not another gesture', () => {
  for (const width of [128, 48]) for (const selected of [false, true]) {
    const { attrs, frames, point, count } = control({ selected }, width)
    const sign = selected ? -1 : 1, mid = width / 2, travel = mid - 2
    const destination = point(mid + sign * travel / 2)
    attrs.onPointerDown(point(mid - sign * travel / 2))
    attrs.onPointerMove(point(mid))
    attrs.onPointerMove(point(mid + sign * travel / 4))
    attrs.onPointerMove(point(mid + sign * 200))
    assert.deepEqual(frames, [.5, .5 + sign / 4, Number(!selected)])
    assert.equal(count(), 0)
    attrs.onPointerUp(destination)
    attrs.onLostPointerCapture(destination)
    attrs.onClick(destination)
    assert.equal(frames.at(-1), null)
    assert.equal(count(), 1)
    attrs.onClick(activate)
    assert.equal(count(), 2, 'a keyboard click after a drag must not be swallowed')
    attrs.onPointerDown(destination)
    attrs.onPointerUp(destination)
    attrs.onClick(destination)
    assert.equal(count(), 3, 'a subsequent independent tap must work')
  }
})

test('drag back, same-side release, scroll, cancellation, capture loss, blur and owner reset all snap back', () => {
  for (const reason of ['back', 'same', 'scroll', 'cancel', 'lost', 'blur', 'reset']) {
    const { attrs, slide, point, captures, frames, count } = control()
    attrs.onPointerDown(point(10, 0, 2))
    attrs.onPointerDown({ ...point(10), button: 2 })
    attrs.onPointerDown(point(10))
    attrs.onPointerDown(point(110, 0, 2))
    attrs.onPointerUp(point(110, 0, 2))
    attrs.onLostPointerCapture(point(110, 0, 2))
    assert.deepEqual(captures, [1])
    attrs.onPointerMove(point(reason === 'same' ? 55 : 90))
    if (reason === 'scroll') attrs.onPointerMove(point(14, 21))
    if (reason === 'cancel') attrs.onPointerCancel(point(35))
    if (reason === 'lost') attrs.onLostPointerCapture(point(35))
    if (reason === 'blur') attrs.onBlur()
    if (reason === 'reset') slide.cancel()
    attrs.onPointerUp(point(reason === 'same' ? 55 : reason === 'back' ? 10 : 110))
    attrs.onClick(point(110))
    assert.equal(count(), 0, reason)
    assert.equal(frames.at(-1), null, reason)
    attrs.onClick(activate)
    assert.equal(count(), 1)
  }
})

test('the real preview link rechecks outstanding approvals, disconnects and receipt state at dispatch', () => {
  const generation = {}, token = Symbol(), stopped = []
  let available = true
  const link = createLink({ generation: () => generation, available: () => available, stop: id => stopped.push(id) })
  const frame = Symbol(), dock = Symbol()
  const bridge = { kind: 'bridge', frame, mainId: 'A', ownerId: 'A', id: 'A', retained: true, open: 'open',
    panel: null, status: { pendingInteraction: null }, input: { draftRev: 7 } }
  link.put(frame, { kind: 'frame', main: true, valid: id => id === 'A', hero: false })
  link.put(dock, bridge)
  link.put(token, { kind: 'entry', id: 'A', hero: false })
  const current = () => control({ ready: link.snapshot().binding?.entry.token === token,
    selected: link.snapshot().active, onToggle: () => link.toggle(token) }).attrs
  const { point } = control(), work = point(96), chat = point(32)
  const stale = current()
  stale.onClick(work)
  current().onClick(work)
  assert.equal(current()['aria-checked'], true)
  assert.deepEqual(stopped, [])
  link.put(dock, { ...bridge, status: { pendingInteraction: { kind: 'approval' } } })
  stale.onClick(work)
  assert.equal(current().disabled, true)
  assert.equal(link.current(), null)
  link.put(dock, bridge)
  current().onClick(work)
  available = false
  link.notify()
  stale.onClick(work)
  assert.equal(link.snapshot().lost, true)
  assert.equal(current()['aria-checked'], false)
  available = true
  link.notify()
  assert.equal(current()['aria-checked'], false)
  current().onClick(work)
  link.close(false, true)
  assert.equal(link.snapshot().inserted, true)
  current().onClick(chat)
  assert.equal(link.snapshot().inserted, true, 'choosing the current side cannot clear the receipt')
  current().onClick(work)
  assert.equal(link.snapshot().inserted, false)
  current().onClick(chat)
  assert.deepEqual(stopped, ['A', 'A', 'A', 'A'])
  link.dispose()
})

test('one scoped button uses the original fish and a whole sliding segment; compact hides only the words', async () => {
  const source = await readFile(new URL('../../../src/dshome/switch/index.mjs', import.meta.url), 'utf8')
  assert.equal(source.match(/h\('button'/g)?.length, 1)
  assert.match(source, /import \{ fishPath \} from '\.\.\/theme\/fish\.mjs'/)
  assert.match(source, /d: fishPath/)
  assert.match(source, /option\(false, bubble, tr\('Chat'\)\), option\(true, fish, tr\('StudioShort'\)\)/)
  assert.match(source, /role: 'status'/)
  assert.match(source, /slide\.cancel\(\) \}, \[slide, hero, selected, ready, sessionId, generation\]/)
  assert.match(css, /inline-size:128px; min-inline-size:48px; max-inline-size:100%/)
  assert.match(css, /min-height:30px; padding:2px/)
  assert.match(css, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(css, /clip-path:inset\(0 50% 0 0% round 6px\); pointer-events:none/)
  assert.match(css, /\[aria-checked=true\] \.dh-mode-plate \{clip-path:inset\(0 0% 0 50% round 6px\)\}/)
  assert.match(css, /@media \(prefers-reduced-motion:no-preference\) \{\s*\.dh-mode-switch \.dh-mode-plate \{transition:clip-path/)
  assert.equal(css.match(/transition:/g)?.length, 1)
  assert.match(css, /:focus-visible \{outline:2px solid/)
  assert.match(css, /@media \(forced-colors:active\)[^@]+background:Highlight; color:HighlightText/)
  assert.match(css, /@container dh-mode [^{]+\{\s*\.dh-mode-switch \.dh-mode-label \{display:none/)
  assert.match(css, /@media \(max-width:1100px\) \{\s*\.dh-studio-entry\.dh-mode-switch \{max-inline-size:48px/)
  assert.match(css, /\.dh-mode-launch\[hidden\] \{display:none/)
  assert.doesNotMatch(css, /#[a-f0-9]{3,8}\b|rgba?\(|hsla?\(|position:\s*fixed|!important|\.dh-mode-thumb|\[data-slot/iu)
  assert.ok([...css.matchAll(/var\(--([^,)]+)/g)].every(([, name]) => /^(dsw-alias|mode)-/.test(name)))
})

test('original palette: label contrast ≥4.5 and moving plate contrast ≥3 in both modes', () => {
  const mix = (a, b, p) => a.map((v, i) => v * p + b[i] * (1 - p))
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], .05)
  const contrast = (a, b) => Math.max(luminance(a) / luminance(b), luminance(b) / luminance(a))
  const [, washPct] = /--mode-wash:color-mix\(in srgb,var\(--mode-accent\) (\d+)%,var\(--mode-paper\)\)/.exec(css)
  const [, bluePct] = /--mode-blue:color-mix\(in srgb,var\(--mode-accent\) (\d+)%,var\(--mode-ink\)\)/.exec(css)
  assert.match(css, /background:var\(--mode-blue\); color:var\(--mode-paper\)/)
  for (const mode of ['light', 'dark']) {
    const [accent, paper, ink, quiet] = ['brand-primary', 'bg-layer-1', 'label-primary', 'label-secondary']
      .map(key => tokens[`--dsw-alias-${key}`][mode].slice(1).match(/../g).map(v => parseInt(v, 16)))
    const wash = mix(accent, paper, washPct / 100), plate = mix(accent, ink, bluePct / 100)
    assert.ok(contrast(paper, plate) >= 4.5, mode + ' selected')
    assert.ok(contrast(quiet, wash) >= 4.5, mode + ' alternate')
    assert.ok(contrast(plate, wash) >= 3, mode + ' position')
  }
})
