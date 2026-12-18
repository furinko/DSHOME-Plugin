import test from 'node:test'
import assert from 'node:assert/strict'
import { modeButton, modeSwitchCss } from '../../../src/dshome/switch/index.mjs'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'
import { createLink } from '../../../src/dshome/ui/bridge.mjs'
import { brandCss } from '../../../src/dshome/theme/styles.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'

const tr = translator()
test('left, seam, right and keyboard all invert exactly once from either state', () => {
  for (const selected of [false, true]) for (const x of [0, 10, 31, 38, 44, 51, 70, 75, null]) {
    let count = 0, stopped = 0
    const attrs = modeButton(tr, { ready: true, selected, onToggle: () => count++ })
    assert.equal(attrs.onPointerUp, undefined)
    attrs.onClick({ detail: x === null ? 0 : 1, clientX: x, button: 0, stopPropagation: () => stopped++ })
    assert.equal(count, 1)
    assert.equal(stopped, 1)
  }
})

test('native activation only; ignore repeats, nonprimary and prevented actions; no click-through when gated', () => {
  for (const ready of [true, false]) {
    let count = 0, prevented = 0, stopped = 0
    const attrs = modeButton(tr, { ready, selected: true, notice: ready ? '' : tr('Missing'), onToggle: () => count++ })
    const event = { stopPropagation: () => stopped++, preventDefault: () => prevented++ }
    for (const key of ['Enter', ' ']) {
      attrs.onKeyDown({ ...event, key }); attrs.onKeyDown({ ...event, key, repeat: true })
    }
    assert.equal(prevented, 2)
    attrs.onClick({ ...event, button: 2 }); attrs.onClick({ ...event, defaultPrevented: true })
    if (!ready) { attrs.onClick(event); assert.equal(attrs.title, tr('Missing')) }
    assert.equal(count, 0); assert.ok(stopped >= 6)
    assert.equal(attrs['aria-checked'], ready)
    assert.equal(attrs.disabled, !ready)
  }
})

test('stable localized accessible name and current action, including transient receipts', () => {
  for (const dict of [uiZh, uiEn]) for (const selected of [false, true]) {
    const button = {}, attrs = modeButton(translator(key => dict[key]), { button, ready: true, selected, notice: 'receipt' })
    assert.equal(attrs.type, 'button'); assert.equal(attrs.role, 'switch'); assert.equal(attrs.ref, button)
    assert.equal(attrs['aria-label'], dict.whaleStudioName)
    assert.equal(attrs.title, `receipt · ${selected ? dict.whaleBack : dict.whaleOpen}`)
    assert.equal(attrs['aria-description'], attrs.title)
  }
})

test('switch uses the current dock lease; old callback cannot open another session or dismiss an approval', () => {
  const generation = {}, frame = Symbol(), dock = Symbol(), token = Symbol(), stopped = []
  let available = true
  const link = createLink({ generation: () => generation, available: () => available, stop: id => stopped.push(id) })
  function bind(id, hero, pendingInteraction = null) {
    link.put(frame, { kind: 'frame', main: true, valid: value => value === id, hero })
    link.put(dock, { kind: 'bridge', frame, mainId: id, ownerId: id, id, retained: true, open: 'open',
      panel: null, status: { pendingInteraction }, input: { draftRev: 7 } })
    link.put(token, { kind: 'entry', id, hero, frame: hero ? frame : null })
  }
  const current = () => {
    const { binding, active } = link.snapshot()
    return modeButton(tr, { selected: active, ready: !!binding, onToggle: () => link.toggle(binding.entry.token, binding) })
  }
  const click = (attrs = current()) => attrs.onClick({ stopPropagation() {} })
  bind('A', true); const stale = current(); click(stale)
  assert.equal(current()['aria-checked'], true)
  bind('B', false); click(stale); assert.equal(current()['aria-checked'], true)
  assert.equal(link.current().id, 'B')
  bind('B', false, { kind: 'approval' }); click(stale); assert.equal(link.current().pending, true)
  bind('B', false, {}); click(stale); assert.equal(current().disabled, true)
  bind('B', false); assert.equal(link.current().id, 'B'); available = false; link.notify(); click(stale)
  assert.equal(link.snapshot().lost, true); assert.equal(current()['aria-checked'], false)
  available = true; link.notify(); assert.equal(link.snapshot().active, true); link.close(false, true)
  assert.equal(link.snapshot().inserted, true); click(); assert.equal(link.snapshot().inserted, false)
  click(); assert.deepEqual(stopped, ['A', 'B', 'B', 'B', 'B']); link.dispose()
})

test('inset lighted grip moves left when on and respects accessibility settings', () => {
  assert.match(modeSwitchCss, /\[aria-checked=true\] \.dh-mode-grip\s*\{transform:translateX\(0\)/)
  assert.match(modeSwitchCss, /translateX\(40px\)/)
  for (const key of ['forced-colors:active','prefers-reduced-motion:no-preference','focus-visible','-webkit-app-region:no-drag','pointer-events:auto','dh-mode-lamp']) assert.ok(modeSwitchCss.includes(key))
  assert.doesNotMatch(modeSwitchCss, /#[a-f0-9]{3,8}\b|rgba?\(|!important|\[data-slot|dh-mode-option|dh-mode-row/iu)
})

test('anchored switch, version and stable name fit narrow sidebar budgets', () => {
  const px = (css, selector, property) => Number(css.split(selector + ' {')[1].split('}')[0].match(new RegExp(`\\b${property}:(\\d+)px`))[1])
  const seat = px(modeSwitchCss, '.dh-mode-seat', 'width')
  assert.equal(seat, 76); assert.equal(px(brandCss, '.dh-home-anchor', 'width'), seat)
  const row = seat + px(brandCss, '.dh-home-word', 'width') + px(brandCss, '.dh-home-version', 'width') + 2 * px(brandCss, '.dh-home-signature', 'gap')
  for (const sidebar of [264, 270, 280]) assert.ok(row <= sidebar - 45 - 16)
  const track = prop => px(modeSwitchCss, '.dh-mode-track', prop)
  const space = track('width') - 2 * track('padding') - px(modeSwitchCss, '.dh-mode-grip', 'width')
  assert.equal(space, 40); assert.equal(space, px(modeSwitchCss, '.dh-mode-caption', 'width'))
})

test('opposing masks never expose two legends, even on a partial reverse', () => {
  const rules = [...modeSwitchCss.matchAll(/([^{}]+)\{[^{}]*clip-path:inset\(0 (\d+)% 0 (\d+)%\)/g)]
  const masks = Object.fromEntries(rules.map(([,selector,r,l]) => [selector.trim(), [+r,+l]]))
  const hidden = masks['.dh-mode-switch .dh-mode-desk'][1]
  assert.deepEqual(masks['.dh-mode-switch .dh-mode-chat'], [0, 0])
  assert.deepEqual(masks['.dh-mode-switch[aria-checked=true] .dh-mode-desk'], [0, 0])
  assert.equal(masks['.dh-mode-switch[aria-checked=true] .dh-mode-chat'][0], hidden)
  assert.equal(hidden, 200)
  for (let i = 0; i <= 100; i++) {
    const chat = Math.max(0, 100 - hidden*i/100), desk = Math.max(0, 100 - hidden*(100-i)/100)
    assert.equal(chat*desk, 0); assert.ok(chat <= 100-i && desk <= i)
  }
  const motion = modeSwitchCss.split('@media (prefers-reduced-motion:no-preference)')[1].split('@media')[0]
  for (const prop of ['clip-path','transform','background-color']) assert.ok(motion.includes(prop+' var(--dh-slide)'))
  assert.match(motion, /180ms cubic-bezier/)
  assert.match(brandCss, /prefers-reduced-motion:no-preference[^@]*transition:opacity 180ms/)
})

test('actual theme hues: legends clear WCAG AA on both sidebar mixes', t => {
  const rule = selector => modeSwitchCss.split(selector + ' {')[1].split('}')[0]
  const caption = rule('.dh-mode-switch .dh-mode-caption')
  assert.match(caption, /color:var\(--dsw-alias-label-secondary\);/)
  for (const theme of ['light', 'dark']) {
    const rgb = key => tokens[key][theme].slice(1).match(/../g).map(x => parseInt(x,16))
    function luminance(channels) {
      const [r,g,b] = channels.map(x => x/255).map(x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4)
      return .2126*r + .7152*g + .0722*b
    }
    function contrast(a,b) {
      const [low,high] = [a,b].map(luminance).sort((x,y) => x-y)
      return (high+.05)/(low+.05)
    }
    assert.match(modeSwitchCss, /--blue:var\(--dsw-alias-brand-primary\)/)
    const blue = rgb('--dsw-alias-brand-primary'), face = rgb('--dsw-alias-bg-layer-2')
    const lamp = contrast(blue,face), focus = contrast(blue,rgb('--dsw-specific-sidebar-fill'))
    const grooves = contrast(rgb('--dsw-alias-label-tertiary'),face)
    t.diagnostic(`${theme} lamp ${lamp}, focus ${focus}, grooves ${grooves}`)
    assert.ok(Math.min(lamp,focus,grooves) >= 3)
    const text = rgb('--dsw-alias-label-secondary')
    for (const checked of [false,true]) {
      const track = rule('.dh-mode-switch' + (checked ? '[aria-checked=true]' : '') + ' .dh-mode-track')
      const [,base,pct,tint] = /background-color:color-mix\(in srgb,var\((--[\w-]+)\) (\d+)%,var\((--[\w-]+)\)\)/.exec(track)
      assert.equal(base, '--dsw-specific-sidebar-fill')
      assert.equal(tint, checked ? '--dsw-alias-brand-primary' : '--dsw-alias-border-l2')
      assert.ok(+pct >= 80 && +pct < 100)
      const bg = rgb(base).map((v,i) => (v*pct + rgb(tint)[i]*(100-pct))/100)
      const ratio = contrast(text,bg)
      t.diagnostic([theme,checked,text,bg,ratio].join(' '))
      assert.ok(ratio >= 4.5)
    }
  }
})

test('quiet grip keeps relief, press, indicator and focus without a glow', () => {
  const normal = modeSwitchCss.split('@media')[0]
  assert.doesNotMatch(normal, /gradient|oklch|text-shadow|0 0 4px/)
  assert.match(normal, /\.dh-mode-grip \{[^}]*background:var\(--dsw-alias-bg-layer-2\);[^}]*box-shadow:0 1px 2px/)
  assert.match(normal, /:enabled:active \.dh-mode-grip \{top:1px\}/)
  assert.match(normal, /\[aria-checked=true\] \.dh-mode-lamp \{background:var\(--blue\)\}/)
  assert.match(normal, /:focus-visible \{outline:2px solid var\(--blue\)/)
  assert.match(modeSwitchCss, /forced-colors:active[^@]*outline-color:Highlight/)
})
