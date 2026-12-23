import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createModeSwitch, deriveMode, modeSwitchCss, seatWidth } from '../../../src/dshome/switch/index.mjs'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'
import { createLink } from '../../../src/dshome/ui/bridge.mjs'
import { brandCss } from '../../../src/dshome/theme/styles.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'

const tr = translator()
const Fragment = 'Fragment'
const h = (type, props, ...children) => ({
  type, props: { ...(props || {}), children: children.length === 0 ? [] : children.length === 1 ? children[0] : children },
})
const renderer = (dict = uiZh) => createModeSwitch({ createElement: h, Fragment }, translator(key => dict[key]))
const view = (props, dict = uiZh) => renderer(dict)({ ready: true, selected: false, ...props })
const ev = extra => ({ stopPropagation() { this.stopped = (this.stopped || 0) + 1 }, preventDefault() { this.prevented = (this.prevented || 0) + 1 }, ...extra })
const text = value => String(value).replace(/\s+/g, ' ').trim()

function parts(vnode) {
  assert.equal(vnode.type, Fragment)
  const [seat, status] = vnode.props.children
  assert.equal(vnode.props.children.length, 2)
  assert.equal(seat.type, 'span')
  assert.equal(seat.props.className, 'dh-mode-seat')
  const [style, button] = seat.props.children
  assert.equal(seat.props.children.length, 2)
  assert.equal(style.type, 'style')
  assert.equal(style.props.children, modeSwitchCss)
  assert.equal(button.type, 'button')
  assert.equal(button.props.className, 'dh-mode-button')
  const buttonKids = button.props.children
  assert.ok(buttonKids.length === 2 || buttonKids.length === 3)
  const [thumb, labels, badge = null] = buttonKids
  assert.equal(thumb.type, 'span'); assert.equal(thumb.props.className, 'dh-mode-thumb'); assert.equal(thumb.props['aria-hidden'], true)
  assert.equal(thumb.props.children.length, 0)
  assert.equal(labels.type, 'span'); assert.equal(labels.props.className, 'dh-mode-labels')
  const [chat, desk] = labels.props.children
  assert.equal(labels.props.children.length, 2)
  assert.equal(chat.type, 'span'); assert.equal(chat.props.className, 'dh-mode-label'); assert.equal(chat.props['data-mode'], 'chat')
  assert.equal(desk.type, 'span'); assert.equal(desk.props.className, 'dh-mode-label'); assert.equal(desk.props['data-mode'], 'desk')
  assert.equal(status.type, 'span'); assert.equal(status.props.className, 'dh-mode-status')
  return { vnode, seat, style, button, thumb, labels, chat, desk, badge, status }
}

test('single native button is the whole block: stable two-label name, Desk-mapped aria-pressed, dynamic description/title', () => {
  assert.equal(seatWidth, 104)
  const locales = [
    [uiZh, { name: '模式：聊天／工作台', chatDesc: '当前模式：聊天。按一下切换到鲸鱼工作台。', deskDesc: '当前模式：鲸鱼工作台。按一下切换到聊天。', chat: '聊天', desk: '工作台' }],
    [uiEn, { name: 'Mode: Chat / Desk', chatDesc: 'Current mode: Chat. Press to switch to Whale Desk.', deskDesc: 'Current mode: Whale Desk. Press to switch to Chat.', chat: 'Chat', desk: 'Desk' }],
  ]
  for (const [dict, words] of locales) {
    for (const ready of [true, false]) for (const selected of [true, false, true, false]) {
      const ref = {}
      const onToggle = () => {}
      const vnode = view({ ready, selected, button: ref, onToggle }, dict)
      const p = parts(vnode)
      const deskActive = ready && selected
      const mode = deskActive ? 'desk' : 'chat'
      assert.equal(p.seat.props['data-inline'], undefined)
      assert.equal(p.seat.props.role, undefined)
      assert.equal(p.seat.props['aria-label'], undefined)
      assert.equal(p.seat.props.children.length, 2)
      assert.equal(p.vnode.props.children.length, 2)
      assert.equal(p.button.type, 'button')
      assert.equal(p.button.props.type, 'button')
      assert.equal(p.button.props.ref, ref)
      assert.equal(p.button.props['data-mode'], mode)
      assert.equal(p.button.props['aria-pressed'], deskActive)
      assert.equal(p.button.props.disabled, !ready)
      assert.equal(p.button.props['aria-label'], words.name)
      assert.equal(p.button.props['aria-label'], dict.whaleModeLabel)
      assert.equal(p.button.props['aria-label'].includes(dict.whaleChat) && p.button.props['aria-label'].includes(dict.whaleDesk), true)
      assert.equal(p.button.props['aria-description'], deskActive ? words.deskDesc : words.chatDesc)
      assert.equal(p.button.props.title, p.button.props['aria-description'])
      for (const forbidden of ['role', 'aria-checked', 'aria-selected', 'tabIndex', 'onPointerDown', 'onMouseDown', 'onTouchStart', 'onContextMenu', 'onDoubleClick']) {
        assert.equal(p.button.props[forbidden], undefined, forbidden)
      }
      assert.equal(typeof p.button.props.onClick, 'function')
      assert.equal(typeof p.button.props.onKeyDown, 'function')
      // Thumb and labels are decorative/paint-only children of the one button.
      assert.equal(p.thumb.props['aria-hidden'], true)
      assert.equal(p.labels.props['aria-hidden'], undefined)
      assert.equal(p.chat.props.children, words.chat)
      assert.equal(p.desk.props.children, words.desk)
      assert.equal(p.chat.props['aria-hidden'], undefined)
      assert.equal(p.desk.props['aria-hidden'], undefined)
      // Badge: only when deriveMode asks for it, aria-hidden, inside the button.
      const expectedBadge = ''
      assert.equal(p.badge, null)
      assert.equal(expectedBadge, '')
      // Live status is an adjacent sibling, never inside the button name.
      assert.equal(p.status.props.role, 'status')
      assert.equal(p.status.props['aria-live'], 'polite')
      assert.equal(p.status.props['aria-atomic'], 'true')
      assert.equal(p.status.props['data-inline'], undefined)
      assert.equal(p.status.props['aria-label'], undefined)
      assert.deepEqual(p.status.props.children, [])
      const all = JSON.stringify(vnode)
      for (const old of ['dh-mode-control', 'dh-mode-option', 'dh-mode-pill', 'dh-mode-switch', 'dh-mode-track', 'dh-mode-knob', 'aria-checked', '"group"']) assert.equal(all.includes(old), false, old)
    }
  }
})

test('inline fallback renders the same 104x38 single button and a clipped live status marked data-inline', () => {
  const p = parts(view({ inline: true, ready: true, selected: false, notice: '连接中断，已返回聊天。请重新打开并核对修订。' }))
  assert.equal(p.seat.props['data-inline'], 'true')
  assert.equal(p.status.props['data-inline'], 'true')
  assert.equal(p.button.props['data-mode'], 'chat')
  assert.equal(p.button.props['aria-label'], '模式：聊天／工作台')
  assert.equal(p.status.props.children.length, 2)
  const [glyph, textSpan] = p.status.props.children
  assert.equal(glyph.props.className, 'dh-mode-status-glyph'); assert.equal(glyph.props['aria-hidden'], true); assert.equal(glyph.props.children, '!')
  assert.equal(textSpan.props.className, 'dh-mode-status-text'); assert.equal(textSpan.props.children, uiZh.whaleLost)
  // Same single button also works in inline when selected/ready.
  const desk = parts(view({ inline: true, ready: true, selected: true }))
  assert.equal(desk.seat.props['data-inline'], 'true'); assert.equal(desk.status.props['data-inline'], 'true')
  assert.equal(desk.button.props['aria-pressed'], true); assert.equal(desk.button.props['data-mode'], 'desk')
  assert.deepEqual(desk.status.props.children, [])
})

test('base DOM maps badge/status receipts: badge aria-hidden in button, live glyph/text in sibling status, suffix in description', () => {
  for (const dict of [uiZh, uiEn]) {
    for (const selected of [false, true]) {
      const inserted = parts(view({ selected, ready: true, inserted: true, notice: dict.whaleInserted }, dict))
      assert.equal(inserted.badge.type, 'span')
      assert.equal(inserted.badge.props.className, 'dh-mode-badge')
      assert.equal(inserted.badge.props['aria-hidden'], true)
      assert.equal(inserted.badge.props.children, '✓')
      assert.equal(inserted.status.props.children.length, 2)
      const [glyph, label] = inserted.status.props.children
      assert.equal(glyph.type, 'span'); assert.equal(glyph.props.className, 'dh-mode-status-glyph'); assert.equal(glyph.props['aria-hidden'], true); assert.equal(glyph.props.children, '✓')
      assert.equal(label.type, 'span'); assert.equal(label.props.className, 'dh-mode-status-text'); assert.equal(label.props.children, dict.whaleInserted)
      const desc = selected ? dict.whaleModeDeskNext : dict.whaleModeChatNext
      assert.equal(inserted.button.props['aria-description'], `${desc} ${dict.whaleInsertedShort} ${dict.whaleInserted}`)
      assert.equal(inserted.button.props.title, inserted.button.props['aria-description'])
      // Warning badge wins when alert/lost applies; ✓ returns when only an inserted receipt without alert is shown on Desk.
      const warned = parts(view({ selected, ready: true, alert: 'offline', inserted: true, notice: dict.whaleInserted }, dict))
      assert.equal(warned.badge.props.children, selected ? '✓' : '!')
      assert.equal(warned.status.props.children[0].props.children, '!')
      assert.equal(warned.status.props.children[1].props.children, `offline ${dict.whaleInserted}`)
      // No badge for a plain chat state; no warning badge for Missing either (only the status glyph !).
      assert.equal(parts(view({ selected, ready: true }, dict)).badge, null)
      const missing = parts(view({ selected, ready: false, notice: dict.whaleMissing }, dict))
      assert.equal(missing.badge, null)
      assert.equal(missing.status.props.children[0].props.children, '!')
      assert.equal(missing.button.props.disabled, true)
    }
  }
})

test('every enabled click flips to the other mode exactly once, independent of pressed state or pointer location', () => {
  assert.equal(seatWidth, 104)
  for (const selected of [false, true]) {
    const next = selected ? 'chat' : 'desk'
    let calls = []
    const { button } = parts(view({ selected, ready: true, onToggle: value => calls.push(value) }))
    for (const x of [0, 1, 2, 4, 7, 25, 47, 48, 51, 52, 70, 93, 100, 102, 103]) {
      calls = []
      const e = ev({ button: 0, detail: 1, clientX: x })
      button.props.onClick(e)
      assert.equal(e.stopped, 1)
      assert.deepEqual(calls, [next], `selected=${selected} x=${x}`)
    }
  }
  // Two native clicks in a row (a double click or two quick presses) are two independent flips: Desk then Chat.
  let stateProps = { ready: true, selected: false }
  const log = []
  const flip = () => {
    const { button } = parts(view({ ...stateProps, onToggle: value => { log.push(value); stateProps = { ...stateProps, selected: value === 'desk' } } }))
    button.props.onClick(ev({ button: 0, detail: 1 }))
  }
  flip(); flip()
  assert.deepEqual(log, ['desk', 'chat'])
  assert.equal(stateProps.selected, false)
})

test('disabled or prevented clicks do nothing; disabled keeps stable name/description while showing Chat', () => {
  // A prevented click (e.g. a capture handler cancelled it) on an enabled button is ignored.
  let calls = []
  let p = parts(view({ selected: false, ready: true, onToggle: value => calls.push(value) }))
  let e = ev({ button: 0, defaultPrevented: true })
  p.button.props.onClick(e)
  assert.equal(e.stopped, 1); assert.deepEqual(calls, [])
  p = parts(view({ selected: true, ready: true, onToggle: value => calls.push(value) }))
  p.button.props.onClick(ev({ button: 0, defaultPrevented: true }))
  assert.deepEqual(calls, [])
  // Native disabled: all click attempts ignored, even for the selected side or with defaultPrevented false.
  for (const selected of [false, true]) {
    calls = []
    const disabled = parts(view({ ready: false, selected, notice: uiZh.whaleMissing, onToggle: value => calls.push(value) }))
    for (const extra of [{ button: 0 }, { button: 2 }, { button: 0, defaultPrevented: true }, { detail: 2 }, {}]) {
      const c = ev(extra)
      disabled.button.props.onClick(c)
      assert.equal(c.stopped, 1)
    }
    assert.deepEqual(calls, [])
    assert.equal(disabled.button.props.disabled, true)
    assert.equal(disabled.button.props['aria-pressed'], false)
    assert.equal(disabled.button.props['data-mode'], 'chat')
    assert.equal(disabled.button.props['aria-label'], '模式：聊天／工作台')
    assert.equal(disabled.button.props.title, `当前模式：聊天。按一下切换到鲸鱼工作台。 ${uiZh.whaleMissing}`)
    assert.equal(disabled.button.props['aria-description'], disabled.button.props.title)
  }
})

test('Enter and Space remain native single activation; keydown only stops propagation and suppresses repeat/IME defaults', () => {
  for (const key of ['Enter', ' ']) {
    let calls = []
    const { button } = parts(view({ selected: false, ready: true, onToggle: value => calls.push(value) }))
    let e = ev({ key })
    button.props.onKeyDown(e)
    assert.equal(e.stopped, 1); assert.equal(e.prevented, undefined); assert.equal(e.keyCodeRead, undefined)
    e = ev({ key, repeat: true }); button.props.onKeyDown(e)
    assert.equal(e.stopped, 1); assert.equal(e.prevented, 1)
    e = ev({ key, nativeEvent: { isComposing: true } }); button.props.onKeyDown(e)
    assert.equal(e.stopped, 1); assert.equal(e.prevented, 1)
    // The handler never synthesizes a click or calls onToggle itself: native activation is the only source of clicks.
    assert.deepEqual(calls, [])
  }
  for (const other of ['a', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab', 'Escape', 'Shift']) {
    const calls = []
    const { button } = parts(view({ selected: false, ready: true, onToggle: value => calls.push(value) }))
    const e = ev({ key: other })
    button.props.onKeyDown(e)
    assert.equal(e.stopped, undefined, other); assert.equal(e.prevented, undefined, other); assert.deepEqual(calls, [])
  }
})

test('deriveMode keeps all business states, receipts, badges and glyphs; descriptions are the new current+next strings', () => {
  for (const [t, words] of [[key => uiZh[`whale${key}`], uiZh], [key => uiEn[`whale${key}`], uiEn]]) {
    let d = deriveMode({ selected: false, ready: true }, t)
    assert.equal(d.mode, 'chat'); assert.equal(d.deskActive, false); assert.equal(d.pressed, false)
    assert.equal(d.chatPressed, true); assert.equal(d.deskPressed, false)
    assert.equal(d.disabled, false); assert.equal(d.warning, false); assert.equal(d.badge, ''); assert.equal(d.statusText, ''); assert.equal(d.statusGlyph, '')
    assert.equal(d.chatLabel, words.whaleChat); assert.equal(d.deskLabel, words.whaleDesk)
    assert.equal(d.name, words.whaleModeLabel)
    assert.equal(d.descChat, words.whaleModeChatNext); assert.equal(d.descDesk, words.whaleModeDeskNext); assert.equal(d.desc, words.whaleModeChatNext)

    d = deriveMode({ selected: true, ready: true }, t)
    assert.equal(d.mode, 'desk'); assert.equal(d.deskActive, true); assert.equal(d.pressed, true)
    assert.equal(d.chatPressed, false); assert.equal(d.deskPressed, true)
    assert.equal(d.desc, words.whaleModeDeskNext)
    assert.equal(d.descChat, words.whaleModeChatNext); assert.equal(d.descDesk, words.whaleModeDeskNext)

    d = deriveMode({ selected: false, ready: false, notice: words.whaleMissing }, t)
    assert.equal(d.mode, 'chat'); assert.equal(d.deskActive, false); assert.equal(d.pressed, false); assert.equal(d.disabled, true); assert.equal(d.warning, false)
    assert.equal(d.badge, ''); assert.equal(d.statusText, words.whaleMissing); assert.equal(d.statusGlyph, '!')
    assert.equal(d.desc, `${words.whaleModeChatNext} ${words.whaleMissing}`)

    d = deriveMode({ selected: false, ready: false, lost: true, notice: words.whaleLost }, t)
    assert.equal(d.warning, true); assert.equal(d.badge, '!'); assert.equal(d.statusText, words.whaleLost)
    assert.equal(d.statusGlyph, '!'); assert.equal(d.desc, `${words.whaleModeChatNext} ${words.whaleLost}`)

    d = deriveMode({ selected: false, ready: true, lost: true, notice: words.whaleCheckAgain }, t)
    assert.equal(d.disabled, false); assert.equal(d.warning, true); assert.equal(d.badge, '!')
    assert.equal(d.statusText, words.whaleLost); assert.equal(d.statusGlyph, '!')
    assert.equal(d.desc.includes(words.whaleCheckAgain), false)

    d = deriveMode({ selected: false, ready: false, renderFailed: true, notice: words.whaleRenderFailed }, t)
    assert.equal(d.warning, true); assert.equal(d.badge, '!'); assert.equal(d.statusText, words.whaleRenderFailed); assert.equal(d.statusGlyph, '!')

    d = deriveMode({ selected: false, ready: true, alert: 'alert!', notice: 'notice!' }, t)
    assert.equal(d.warning, true); assert.equal(d.badge, '!'); assert.equal(d.statusText, 'alert! notice!')
    assert.equal(d.statusGlyph, '!'); assert.equal(d.desc, `${words.whaleModeChatNext} alert! notice!`)

    d = deriveMode({ selected: true, ready: true, inserted: true, notice: words.whaleInserted }, t)
    assert.equal(d.mode, 'desk'); assert.equal(d.pressed, true); assert.equal(d.badge, '✓'); assert.equal(d.statusGlyph, '✓'); assert.equal(d.statusText, words.whaleInserted)
    assert.equal(d.desc, `${words.whaleModeDeskNext} ${words.whaleInsertedShort} ${words.whaleInserted}`)
    assert.equal(d.statusText.split(words.whaleInserted).length - 1, 1)

    d = deriveMode({ selected: true, ready: true, alert: 'a', inserted: true, notice: 'a' }, t)
    assert.equal(d.statusText, `a ${words.whaleInserted}`)
    assert.equal(d.statusGlyph, '!'); assert.equal(d.warning, false); assert.equal(d.badge, '✓')

    // A stale selected flag cannot press Desk while not ready; Chat/false is shown and disabled.
    d = deriveMode({ selected: true, ready: false, notice: words.whaleMissing }, t)
    assert.equal(d.mode, 'chat'); assert.equal(d.deskActive, false); assert.equal(d.pressed, false)
    assert.equal(d.deskPressed, false); assert.equal(d.chatPressed, true)
    assert.equal(d.desc, `${words.whaleModeChatNext} ${words.whaleMissing}`)
    assert.equal(d.badge, '')
  }
})

test('locale keys for the single button are paired, new and distinct from the legacy keys', () => {
  const zhKeys = Object.keys(uiZh), enKeys = Object.keys(uiEn)
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort())
  for (const key of ['whaleModeLabel', 'whaleModeChatNext', 'whaleModeDeskNext']) {
    assert.equal(typeof uiZh[key], 'string'); assert.equal(typeof uiEn[key], 'string')
    assert.ok(uiZh[key].length > 0 && uiEn[key].length > 0)
  }
  assert.equal(new Set(zhKeys).size, zhKeys.length); assert.equal(new Set(enKeys).size, enKeys.length)
  assert.equal(uiZh.whaleModeLabel, '模式：聊天／工作台'); assert.equal(uiEn.whaleModeLabel, 'Mode: Chat / Desk')
  assert.equal(uiZh.whaleModeChatNext, '当前模式：聊天。按一下切换到鲸鱼工作台。')
  assert.equal(uiEn.whaleModeChatNext, 'Current mode: Chat. Press to switch to Whale Desk.')
  assert.equal(uiZh.whaleModeDeskNext, '当前模式：鲸鱼工作台。按一下切换到聊天。')
  assert.equal(uiEn.whaleModeDeskNext, 'Current mode: Whale Desk. Press to switch to Chat.')
  // Existing keys stay untouched for host-dictionary compatibility; the new keys do not duplicate them.
  assert.equal(uiZh.whaleMode, '模式'); assert.equal(uiEn.whaleMode, 'Mode')
  assert.equal(uiZh.whaleChatCurrent, '当前模式：聊天。'); assert.equal(uiEn.whaleChatCurrent, 'Current mode: Chat.')
  assert.equal(uiZh.whaleChatSwitch, '切换到聊天。'); assert.equal(uiEn.whaleChatSwitch, 'Switch to Chat.')
  assert.equal(uiZh.whaleDeskCurrent, '当前模式：鲸鱼工作台。'); assert.equal(uiEn.whaleDeskCurrent, 'Current mode: Whale Desk.')
  assert.equal(uiZh.whaleDeskSwitch, '切换到鲸鱼工作台。'); assert.equal(uiEn.whaleDeskSwitch, 'Switch to Whale Desk.')
  assert.equal(uiZh.whaleInsertedShort, '已插入。'); assert.equal(uiEn.whaleInsertedShort, 'Inserted.')
  for (const old of ['whaleChatCurrent', 'whaleChatSwitch', 'whaleDeskCurrent', 'whaleDeskSwitch', 'whaleMode']) {
    assert.notEqual(uiZh.whaleModeLabel, uiZh[old]); assert.notEqual(uiZh.whaleModeChatNext, uiZh[old]); assert.notEqual(uiZh.whaleModeDeskNext, uiZh[old])
  }
})

test('legacy binding adapter: a stale render cannot open another session or dismiss an approval', () => {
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
    const snapshot = link.snapshot()
    const binding = snapshot.binding
    return parts(view({ selected: snapshot.active, ready: !!snapshot.binding, lost: snapshot.lost,
      renderFailed: snapshot.renderFailed, inserted: snapshot.inserted, button: {}, onToggle: () => {
        return binding ? link.toggle(binding.entry.token, binding) : link.leave(link.snapshot())
      } }))
  }
  const click = button => button.props.onClick(ev({ button: 0 }))
  bind('A', true)
  assert.equal(link.snapshot().active, false)
  const stale = current() // stale captured while Chat is current: Desk is not active
  assert.equal(stale.button.props['aria-pressed'], false); assert.equal(stale.button.props['data-mode'], 'chat')
  assert.equal(stale.button.props['aria-description'], uiZh.whaleModeChatNext)
  click(stale.button) // opens the studio through the captured binding A
  assert.equal(link.snapshot().active, true)
  assert.equal(current().button.props['aria-pressed'], true); assert.equal(current().button.props['data-mode'], 'desk')
  assert.equal(current().button.props.title, uiZh.whaleModeDeskNext)
  // Re-binding to B invalidates A's lease; the stale handler is inert.
  bind('B', false); click(stale.button)
  assert.equal(link.current().id, 'B'); assert.equal(link.snapshot().active, true)
  assert.equal(current().button.props['aria-pressed'], true)
  // An approval-bearing session keeps its native prompt; a stale toggle cannot dismiss it.
  bind('B', false, { kind: 'approval' }); click(stale.button)
  assert.equal(link.current().pending, true)
  bind('B', false, {}); click(stale.button)
  assert.equal(link.snapshot().binding, null); assert.equal(current().button.props.disabled, true)
  bind('B', false); available = false; link.notify(); click(stale.button)
  assert.equal(link.snapshot().lost, true); assert.equal(link.snapshot().active, false)
  assert.equal(current().button.props['aria-pressed'], false); assert.equal(current().button.props.disabled, true)
  assert.equal(current().button.props['data-mode'], 'chat')
  assert.match(current().button.props.title, /连接中断/)
  available = true; link.notify(); assert.equal(link.snapshot().active, true)
  // Closing with a receipt sets inserted; the single button and live status describe it.
  link.close(false, true)
  assert.equal(link.snapshot().inserted, true)
  const receipt = current()
  assert.equal(receipt.seat.props['data-inline'], undefined)
  assert.equal(receipt.button.props['data-mode'], 'chat'); assert.equal(receipt.button.props['aria-pressed'], false)
  assert.equal(receipt.button.props.title.includes('已放入原生输入框'), true)
  assert.equal(receipt.button.props.title.includes('已插入。'), true)
  assert.equal(receipt.status.props.children[0].props.children, '✓')
  assert.equal(receipt.badge.props.children, '✓')
  // The one button always flips: from the receipt (Chat shown) a click reopens Desk and clears the receipt.
  click(receipt.button)
  assert.equal(link.snapshot().inserted, false)
  assert.equal(link.snapshot().active, true)
  assert.equal(current().button.props['aria-pressed'], true)
  // Clicking now that Desk is active flips back to Chat once (no pressed no-op).
  click(current().button)
  assert.equal(link.snapshot().active, false)
  assert.equal(current().button.props['aria-pressed'], false)
  assert.ok(stopped.includes('A'))
  link.dispose()
})

// ---------- palette / contrast ----------
const hex = value => value.slice(1).match(/../g).map(part => parseInt(part, 16))
const rgbOf = value => value.match(/[\d.]+/g).map(Number)
const mix = (top, bottom, weight) => top.map((v, i) => Math.round(v * weight + bottom[i] * (1 - weight)))
const toHex = rgb => '#' + rgb.map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase()
function luminance(channels) {
  const [r, g, b] = channels.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [lo, hi] = [a, b].map(luminance).sort((x, y) => x - y)
  return (hi + 0.05) / (lo + 0.05)
}
const tok = (name, theme) => tokens[name][theme]
const ch = (name, theme) => hex(tok(name, theme))

test('39 paired tokens: the original 22 stay byte-exact, r3 seg tokens are gone, 17 mode pairs match exact literals and formulas', () => {
  assert.equal(seatWidth, 104)
  assert.equal(Object.keys(tokens).length, 39)
  for (const modes of Object.values(tokens)) assert.deepEqual(Object.keys(modes), ['light', 'dark'])
  assert.deepEqual(Object.keys(tokens).filter(name => name.startsWith('--dshome-seg-')), [])
  const original = Object.fromEntries(Object.entries(tokens).filter(([name]) => !name.startsWith('--dshome-mode-')))
  assert.equal(Object.keys(original).length, 22)
  const sha = text => createHash('sha256').update(text).digest('hex')
  const paletteHash = palette => sha(JSON.stringify(Object.entries(palette).sort()))
  assert.equal(paletteHash(original), '35c5d00271b9b0afcddeb37270ef30b852077c85f5cb7dac705301d470c81159')
  assert.notEqual(paletteHash({ ...original, '--dsw-alias-brand-primary': { ...original['--dsw-alias-brand-primary'], dark: '#4D6BFE' } }), '35c5d00271b9b0afcddeb37270ef30b852077c85f5cb7dac705301d470c81159')
  assert.deepEqual(tokens['--dsw-alias-brand-primary'], { light: '#4D6BFE', dark: '#6B84FF' })
  assert.deepEqual(tokens['--dsw-alias-label-primary'], { light: '#1a2233', dark: '#dbe4f0' })
  assert.deepEqual(tokens['--dsw-alias-bg-layer-1'], { light: '#ffffff', dark: '#131a29' })
  assert.deepEqual(tokens['--dsw-specific-sidebar-fill'], { light: '#eef2f9', dark: '#0c111c' })
  const mode = Object.keys(tokens).filter(name => name.startsWith('--dshome-mode-'))
  assert.deepEqual(mode, [
    '--dshome-mode-field', '--dshome-mode-border', '--dshome-mode-thumb', '--dshome-mode-ink', '--dshome-mode-on-ink',
    '--dshome-mode-hover-field', '--dshome-mode-hover-border', '--dshome-mode-hover-thumb',
    '--dshome-mode-active-field', '--dshome-mode-active-border', '--dshome-mode-active-thumb',
    '--dshome-mode-disabled-field', '--dshome-mode-disabled-border', '--dshome-mode-disabled-thumb',
    '--dshome-mode-disabled-ink', '--dshome-mode-disabled-fg', '--dshome-mode-focus',
  ])
  const expected = {
    '--dshome-mode-field': ['#E1E7F9', '#161D33'], '--dshome-mode-border': ['#7082A6', '#667BA6'],
    '--dshome-mode-thumb': ['#FFFFFF', '#232D50'], '--dshome-mode-ink': ['#35489D', '#A1B2F8'],
    '--dshome-mode-on-ink': ['#FFFFFF', '#131A29'],
    '--dshome-mode-hover-field': ['#D7DDF3', '#1E263F'], '--dshome-mode-hover-border': ['#5E71A3', '#788CBF'], '--dshome-mode-hover-thumb': ['#F7F8FB', '#283257'],
    '--dshome-mode-active-field': ['#C9D1EC', '#29324F'], '--dshome-mode-active-border': ['#576AA2', '#7F92C8'], '--dshome-mode-active-thumb': ['#EBEDF5', '#303A61'],
    '--dshome-mode-disabled-field': ['#E9EDF4', '#131926'], '--dshome-mode-disabled-border': ['#8F9CB3', '#455674'],
    '--dshome-mode-disabled-thumb': ['#F7F8FB', '#1C2435'], '--dshome-mode-disabled-ink': ['#52617F', '#8E9DB8'],
    '--dshome-mode-disabled-fg': ['#687A9F', '#78869E'], '--dshome-mode-focus': ['#35489D', '#A1B2F8'],
  }
  for (const [name, [light, dark]] of Object.entries(expected)) assert.deepEqual(tokens[name], { light, dark }, name)
  // Formulas from specs/dshome-toggle-r4-20261221/tokens.json must reproduce every derived literal (8-bit rounding).
  for (const theme of ['light', 'dark']) {
    const brand = ch('--dsw-alias-brand-primary', theme), label = ch('--dsw-alias-label-primary', theme)
    const sidebar = ch('--dsw-specific-sidebar-fill', theme), layer1 = ch('--dsw-alias-bg-layer-1', theme)
    const field = ch('--dshome-mode-field', theme), border = ch('--dshome-mode-border', theme)
    const thumb = ch('--dshome-mode-thumb', theme), ink = ch('--dshome-mode-ink', theme)
    assert.equal(toHex(mix(brand, label, 0.52)), tok('--dshome-mode-ink', theme))
    assert.equal(toHex(mix(brand, sidebar, theme === 'light' ? 0.08 : 0.10)), tok('--dshome-mode-field', theme))
    assert.equal(toHex(mix(brand, layer1, theme === 'light' ? 0 : 0.18)), tok('--dshome-mode-thumb', theme))
    assert.equal(tok('--dshome-mode-on-ink', theme).toLowerCase(), tok('--dsw-alias-bg-layer-1', theme).toLowerCase())
    assert.equal(toHex(mix(field, ink, 0.94)), tok('--dshome-mode-hover-field', theme))
    assert.equal(toHex(mix(border, ink, 0.70)), tok('--dshome-mode-hover-border', theme))
    assert.equal(toHex(mix(thumb, ink, 0.96)), tok('--dshome-mode-hover-thumb', theme))
    assert.equal(toHex(mix(field, ink, 0.86)), tok('--dshome-mode-active-field', theme))
    assert.equal(toHex(mix(border, ink, 0.58)), tok('--dshome-mode-active-border', theme))
    assert.equal(toHex(mix(thumb, ink, 0.90)), tok('--dshome-mode-active-thumb', theme))
    assert.equal(tok('--dshome-mode-focus', theme), tok('--dshome-mode-ink', theme))
  }
  // The DSHOME whale formula (86% brand + 14% label) remains its own untouched source; mode ink uses 52/48.
  const themeSource = readFileSync(new URL('../../../src/dshome/theme/index.mjs', import.meta.url), 'utf8')
  assert.match(themeSource, /color: 'color-mix\(in srgb,var\(--dsw-alias-brand-primary\) 86%,var\(--dsw-alias-label-primary\)\)'/)
  assert.equal(themeSource.match(/color-mix\(in srgb,var\(--dsw-alias-brand-primary\) 86%,var\(--dsw-alias-label-primary\)\)/g).length, 1)
})

test('computed WCAG contrast clears 4.5:1 text and 3:1 non-text indicators in both themes; raw-brand and thumb-only shortcuts fail', () => {
  const ratios = {}
  for (const theme of ['light', 'dark']) {
    const t = name => ch(name, theme)
    const pairs = {
      'text.selected': [t('--dshome-mode-ink'), t('--dshome-mode-thumb'), 8.187, 6.552, 4.5],
      'ink-pip': [t('--dshome-mode-ink'), t('--dshome-mode-thumb'), 8.187, 6.552, 3],
      'text.unselected': [t('--dsw-alias-label-secondary'), t('--dshome-mode-field'), 5.620, 10.705, 4.5],
      'text.hover-selected': [t('--dshome-mode-ink'), t('--dshome-mode-hover-thumb'), 7.709, 6.080, 4.5],
      'text.hover-unselected': [t('--dsw-alias-label-secondary'), t('--dshome-mode-hover-field'), 5.133, 9.588, 4.5],
      'text.active-selected': [t('--dshome-mode-ink'), t('--dshome-mode-active-thumb'), 7.003, 5.379, 4.5],
      'text.active-unselected': [t('--dsw-alias-label-secondary'), t('--dshome-mode-active-field'), 4.567, 8.094, 4.5],
      'text.badge-glyph': [t('--dshome-mode-on-ink'), t('--dshome-mode-ink'), 8.187, 8.480, 4.5],
      'text.status-region': [t('--dsw-alias-label-secondary'), t('--dsw-specific-sidebar-fill'), 6.184, 12.101, 4.5],
      'nontext.border-sidebar': [t('--dshome-mode-border'), t('--dsw-specific-sidebar-fill'), 3.443, 4.448, 3],
      'nontext.border-field': [t('--dshome-mode-border'), t('--dshome-mode-field'), 3.129, 3.935, 3],
      'nontext.focus-sidebar': [t('--dshome-mode-focus'), t('--dsw-specific-sidebar-fill'), 7.292, 9.203, 3],
      'nontext.hover-border-field': [t('--dshome-mode-hover-border'), t('--dshome-mode-hover-field'), 3.555, 4.488, 3],
      'nontext.active-border-field': [t('--dshome-mode-active-border'), t('--dshome-mode-active-field'), 3.464, 4.117, 3],
    }
    for (const [id, [fg, bg, lightWant, darkWant, floor]] of Object.entries(pairs)) {
      const ratio = contrast(fg, bg)
      ratios[`${id}:${theme}`] = Number(ratio.toFixed(3))
      const want = theme === 'light' ? lightWant : darkWant
      assert.ok(Math.abs(ratio - want) <= 0.003, `${id} ${theme}: ${ratio.toFixed(3)} vs ${want}`)
      assert.ok(ratio >= floor, `${id} ${theme} below ${floor}: ${ratio.toFixed(3)}`)
    }
    // Informational disabled pairs remain legible (not exempted as active controls).
    const disabledSelected = contrast(t('--dshome-mode-disabled-ink'), t('--dshome-mode-disabled-thumb'))
    assert.ok(Math.abs(disabledSelected - (theme === 'light' ? 5.859 : 5.665)) < 0.01)
    const disabledUnselected = contrast(t('--dshome-mode-disabled-fg'), t('--dshome-mode-disabled-field'))
    assert.ok(Math.abs(disabledUnselected - (theme === 'light' ? 3.670 : 4.773)) < 0.01)
    // The paper thumb against the soft field is deliberately light (1.24:1): it is NOT the sole state indicator.
    const thumbVsField = contrast(t('--dshome-mode-thumb'), t('--dshome-mode-field'))
    assert.ok(thumbVsField < 1.3 && (theme === 'light' ? 1.235 : 1.243) - thumbVsField < 0.01, `thumb vs field ${thumbVsField}`)
    // Negative controls: the raw brand as selected ink fails 4.5:1 on the thumb in both themes.
    const brandVsThumb = contrast(t('--dsw-alias-brand-primary'), t('--dshome-mode-thumb'))
    assert.ok(brandVsThumb < 4.5, `raw brand as ink on thumb ${theme}: ${brandVsThumb}`)
    if (theme === 'light') assert.ok(Math.abs(brandVsThumb - 4.330) < 0.002)
  }
  assert.equal(ratios['text.selected:light'], 8.187)
  assert.equal(ratios['text.selected:dark'], 6.552)
  assert.equal(ratios['nontext.border-field:light'], 3.129)
  assert.equal(ratios['text.hover-unselected:dark'], 9.588)
})

// ---------- CSS contract ----------
const rule = (selector, sheet = modeSwitchCss) => {
  const key = selector + ' {'
  let start = sheet.indexOf(key)
  // Skip a comma-separated selector list ending with this selector (e.g. `.a, .b, .dh-mode-label {`).
  while (start > 0 && /,\s*$/.test(sheet.slice(Math.max(0, start - 4), start))) start = sheet.indexOf(key, start + 1)
  assert.ok(start >= 0, `missing rule ${selector}`)
  const end = sheet.indexOf('}', start + key.length)
  assert.ok(end > start, `unterminated rule ${selector}`)
  return text(sheet.slice(start + key.length, end))
}
const inner = (body, fragment) => assert.ok(text(body).includes(fragment), `missing "${fragment}" in: ${text(body).slice(0, 240)}`)
const forcedStart = modeSwitchCss.indexOf('@media (forced-colors: active) {')
assert.ok(forcedStart > 0)
const forced = modeSwitchCss.slice(forcedStart)
const SHADOW_REST = '--dh-mode-shadow: 0 1px 2px light-dark(rgba(26,34,51,.12), rgba(0,0,0,.38));'
const SHADOW_HOVER = '--dh-mode-hover-shadow: 0 1px 3px light-dark(rgba(26,34,51,.16), rgba(0,0,0,.46));'

test('production CSS carries the r4 grid, 104x38 single-button block, 48x30 thumb/labels and 110x44 ::before hit band', () => {
  assert.doesNotMatch(modeSwitchCss, /dh-mode-(control|option|pill|switch|track|grip|lamp|caption|knob|rail|plate)|--dshome-seg-|--dh-seg-|aria-checked|aria-pressed|\.is-hover|\.is-focus|role="|\[data-theme|!important|position:\s*fixed|transition:\s*all|#[0-9a-f]{3,8}\b|box-shadow:[^;}]*\binset\b/i)
  for (const [, name] of modeSwitchCss.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(Object.hasOwn(tokens, name) || ['--dh-mode-shadow', '--dh-mode-hover-shadow', '--dsw-font-family'].includes(name), name)
  }
  const session = rule('.dh-mode-session')
  inner(session, 'position: relative; flex: 1 1 auto; min-width: 0;')
  inner(session, 'display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;')
  inner(session, 'column-gap: 8px; row-gap: 6px; padding-bottom: 3px;')
  inner(session, SHADOW_REST); inner(session, SHADOW_HOVER)
  assert.equal(rule('.dh-mode-session > :first-child'), 'min-width: 0;')
  const seat = rule('.dh-mode-seat')
  inner(seat, 'position: relative; display: block; flex: none; width: 104px; height: 38px;')
  inner(seat, 'pointer-events: auto; -webkit-app-region: no-drag;')
  inner(seat, SHADOW_REST); inner(seat, SHADOW_HOVER)
  assert.equal(rule('.dh-mode-seat[data-inline="true"]'), 'flex: none; width: 104px; height: 38px;')
  const button = rule('.dh-mode-button')
  inner(button, 'position: relative; box-sizing: border-box; display: block;')
  inner(button, 'width: 104px; height: 38px; margin: 0; padding: 3px;')
  inner(button, 'appearance: none; -webkit-appearance: none;')
  inner(button, 'background-color: var(--dshome-mode-field);')
  inner(button, 'border: 1px solid var(--dshome-mode-border); border-radius: 10px; corner-shape: round;')
  inner(button, 'color: var(--dsw-alias-label-secondary);')
  inner(button, 'font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 12px; line-height: 18px; font-weight: 500;')
  inner(button, 'letter-spacing: 0.01em; text-align: center; direction: ltr;')
  inner(button, 'cursor: pointer; isolation: isolate; overflow: visible;')
  inner(button, 'touch-action: manipulation; -webkit-tap-highlight-color: transparent;')
  inner(button, '-webkit-user-select: none; user-select: none; -webkit-app-region: no-drag;')
  inner(button, 'transition: background-color 150ms ease, border-color 150ms ease;')
  assert.equal(rule('.dh-mode-button::before'), 'content: ""; position: absolute; inset: -4px; border-radius: 13px;')
  const thumb = rule('.dh-mode-thumb')
  inner(thumb, 'position: absolute; left: 3px; top: 3px; width: calc(50% - 3px); height: calc(100% - 6px);')
  inner(thumb, 'box-sizing: border-box; border-radius: 6px; corner-shape: round;')
  inner(thumb, 'background-color: var(--dshome-mode-thumb); box-shadow: var(--dh-mode-shadow);')
  inner(thumb, 'pointer-events: none; z-index: 0;')
  inner(thumb, 'transition: transform 180ms cubic-bezier(0.22, 0.82, 0.25, 1), background-color 150ms ease, box-shadow 150ms ease;')
  assert.equal(rule('.dh-mode-button[data-mode="desk"] .dh-mode-thumb'), 'transform: translateX(100%);')
  const labels = rule('.dh-mode-labels')
  inner(labels, 'position: relative; z-index: 1; display: grid; grid-template-columns: 1fr 1fr; align-items: stretch;')
  inner(labels, 'width: 100%; height: 100%; pointer-events: none;')
  const label = rule('.dh-mode-label')
  inner(label, 'display: inline-flex; align-items: center; justify-content: center; min-width: 0;')
  inner(label, 'white-space: nowrap; color: var(--dsw-alias-label-secondary); font-weight: 500;')
  inner(label, 'transition: color 150ms ease;')
  const selectedLabels = rule('.dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"],\n.dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"]')
  inner(selectedLabels, 'color: var(--dshome-mode-ink); font-weight: 600;')
  const pip = rule('.dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"]::before,\n.dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"]::before')
  inner(pip, 'content: ""; flex: none; width: 5px; height: 5px; margin-right: 4px; border-radius: 50%; background-color: currentColor;')
  // No thumb border, no extra rings/halos, no per-option hover/focus.
  assert.doesNotMatch(modeSwitchCss, /\.dh-mode-thumb[^{}]*\{[^}]*border\s*:/)
  assert.equal((modeSwitchCss.match(/\.dh-mode-button:focus-visible/g) || []).length, 2, 'one normal + one forced-colors focus-visible rule for the switch')
  assert.match(modeSwitchCss, /\.dh-make-board:focus-visible/)
  assert.doesNotMatch(modeSwitchCss, /\.dh-mode-(label|thumb|badge|labels)(?:\[[^\]]*\])*(?:::[a-z-]+)?\s*:(?:hover|focus|active)/)
})

test('state colours and motion map only to paired r4 tokens: hover, active, focus-visible, disabled, badge and status', () => {
  const hoverMedia = '@media (hover: hover)'
  assert.ok(modeSwitchCss.indexOf(hoverMedia) > 0 && modeSwitchCss.indexOf(hoverMedia) < modeSwitchCss.indexOf('.dh-mode-button:enabled:hover'))
  const hover = rule('.dh-mode-button:enabled:hover')
  assert.equal(hover, 'background-color: var(--dshome-mode-hover-field); border-color: var(--dshome-mode-hover-border);')
  const hoverThumb = rule('.dh-mode-button:enabled:hover .dh-mode-thumb')
  assert.equal(hoverThumb, 'background-color: var(--dshome-mode-hover-thumb); box-shadow: var(--dh-mode-hover-shadow);')
  const active = rule('.dh-mode-button:enabled:active')
  assert.equal(active, 'background-color: var(--dshome-mode-active-field); border-color: var(--dshome-mode-active-border);')
  const activeThumb = rule('.dh-mode-button:enabled:active .dh-mode-thumb')
  assert.equal(activeThumb, 'background-color: var(--dshome-mode-active-thumb); box-shadow: none;')
  const focus = rule('.dh-mode-button:focus-visible')
  assert.equal(focus, 'outline: 2px solid var(--dshome-mode-focus); outline-offset: 2px; box-shadow: none;')
  const disabled = rule('.dh-mode-button:disabled')
  assert.equal(disabled, 'background-color: var(--dshome-mode-disabled-field); border-color: var(--dshome-mode-disabled-border); cursor: not-allowed;')
  assert.equal(rule('.dh-mode-button:disabled .dh-mode-thumb'), 'background-color: var(--dshome-mode-disabled-thumb); box-shadow: none;')
  assert.equal(rule('.dh-mode-button:disabled .dh-mode-label'), 'color: var(--dshome-mode-disabled-fg);')
  const disabledSelected = rule('.dh-mode-button:disabled[data-mode="chat"] .dh-mode-label[data-mode="chat"],\n.dh-mode-button:disabled[data-mode="desk"] .dh-mode-label[data-mode="desk"]')
  assert.equal(disabledSelected, 'color: var(--dshome-mode-disabled-ink); font-weight: 600;')
  const badge = rule('.dh-mode-badge')
  inner(badge, 'position: absolute; top: -5px; right: -5px; z-index: 2; box-sizing: border-box;')
  inner(badge, 'display: inline-flex; align-items: center; justify-content: center;')
  inner(badge, 'min-width: 13px; height: 13px; padding: 0 2px; border-radius: 7px; corner-shape: round;')
  inner(badge, 'background-color: var(--dshome-mode-ink); color: var(--dshome-mode-on-ink);')
  inner(badge, 'font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 9px; line-height: 1; font-weight: 700; text-align: center;')
  inner(badge, 'box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill); pointer-events: none;')
  assert.equal(rule('.dh-mode-badge[hidden]'), 'display: none;')
  const status = rule('.dh-mode-status')
  inner(status, 'grid-column: 1 / -1; min-width: 0; display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: 0;')
  inner(status, 'color: var(--dsw-alias-label-secondary);')
  inner(status, 'font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 12px; line-height: 18px; letter-spacing: 0.01em; font-weight: 500;')
  inner(status, 'overflow-wrap: anywhere; white-space: normal; pointer-events: none;')
  assert.equal(rule('.dh-mode-status:empty,\n.dh-mode-status[data-inline="true"]'), 'position: absolute; width: 1px; height: 1px; margin: 0; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;')
  const glyph = rule('.dh-mode-status-glyph')
  inner(glyph, 'flex: none; display: inline-flex; align-items: center; justify-content: center; width: 13px; height: 13px;')
  inner(glyph, 'margin-top: 2.5px; border-radius: 50%; corner-shape: round;')
  inner(glyph, 'background-color: var(--dshome-mode-ink); color: var(--dshome-mode-on-ink);')
  inner(glyph, 'font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 9px; line-height: 1; font-weight: 700;')
  inner(glyph, 'box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill);')
  assert.equal(rule('.dh-mode-status-text'), 'min-width: 0; overflow-wrap: anywhere;')
  assert.equal(rule('.dh-mode-thumb, .dh-mode-button, .dh-mode-label', modeSwitchCss.slice(modeSwitchCss.indexOf('@media (prefers-reduced-motion: reduce)'))), 'transition: none;')
})

test('forced-colours block keeps only system colours, explicit disabled ButtonFace, two label opt-outs and system focus/hover/active/badge', () => {
  assert.equal((modeSwitchCss.match(/forced-color-adjust/g) || []).length, 2, 'only the label rules mention forced-color-adjust')
  assert.doesNotMatch(forced, /--dshome-|--dh-mode-|--dsw-alias|--dsw-specific|--dsw-font|#[0-9a-f]{3,8}\b|rgba?\(/i)
  assert.equal(rule('.dh-mode-button, .dh-mode-thumb, .dh-mode-label', forced), 'transition: none;')
  assert.equal(rule('.dh-mode-button', forced), 'background-color: ButtonFace; border-color: ButtonText; box-shadow: none; color: ButtonText;')
  assert.equal(rule('.dh-mode-thumb', forced), 'background-color: Highlight; box-shadow: none;')
  assert.equal(rule('.dh-mode-label', forced), 'forced-color-adjust: none; color: ButtonText;')
  assert.equal(rule('.dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"],\n  .dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"]', forced), 'forced-color-adjust: none; color: HighlightText;')
  assert.equal(rule('.dh-mode-button:disabled', forced), 'background-color: ButtonFace; border-color: GrayText; color: GrayText;')
  assert.equal(rule('.dh-mode-button:disabled .dh-mode-thumb', forced), 'background-color: GrayText; box-shadow: none;')
  assert.equal(rule('.dh-mode-button:disabled .dh-mode-label', forced), 'color: GrayText;')
  assert.equal(rule('.dh-mode-button:disabled[data-mode="chat"] .dh-mode-label[data-mode="chat"],\n  .dh-mode-button:disabled[data-mode="desk"] .dh-mode-label[data-mode="desk"]', forced), 'color: Canvas;')
  assert.equal(rule('.dh-mode-button:focus-visible', forced), 'outline: 2px solid Highlight; outline-offset: 2px;')
  assert.equal(rule('.dh-mode-button:enabled:hover', forced), 'background-color: ButtonFace; border-color: ButtonText;')
  assert.equal(rule('.dh-mode-button:enabled:hover .dh-mode-thumb,\n  .dh-mode-button:enabled:active .dh-mode-thumb', forced), 'background-color: Highlight; box-shadow: none;')
  assert.equal(rule('.dh-mode-button:enabled:active', forced), 'background-color: ButtonFace; border-color: ButtonText;')
  assert.equal(rule('.dh-mode-badge', forced), 'background-color: ButtonFace; color: ButtonText; outline: 2px solid ButtonText; outline-offset: 0; box-shadow: none;')
  assert.equal(rule('.dh-mode-status', forced), 'color: ButtonText;')
  assert.equal(rule('.dh-mode-status-glyph', forced), 'background-color: ButtonFace; color: ButtonText; outline: 2px solid ButtonText; outline-offset: 0; box-shadow: none;')
  // The explicit disabled background is required because the normal :disabled rule (0,2,0) would beat the plain
  // .dh-mode-button ButtonFace rule (0,1,0) in the real forced-colour paint path.
  assert.ok(forced.indexOf('.dh-mode-button:disabled { background-color: ButtonFace;') > 0)
})

test('brand row stays native; the HOC wrapper keeps native New Session + Control and one grid item; no old selectors remain in source', () => {
  assert.doesNotMatch(brandCss, /button:has|span:has|:is\(button,span\):has|dh-home-anchor|anchor-name|position-anchor|position:absolute|dh-mode-seat|--dshome-mode-|--dshome-seg-/)
  assert.doesNotMatch(brandCss, /focus-visible|outline-offset|overflow:visible|margin-right:auto/)
  assert.match(brandCss, /\.dh-home-signature \{\s*--dh-word:[^}]*display:inline-flex; align-items:center; gap:3px; min-width:0; max-width:100%;/)
  const uiSource = readFileSync(new URL('../../../src/dshome/platform/client.mjs', import.meta.url), 'utf8')
  const switchSource = readFileSync(new URL('../../../src/dshome/switch/index.mjs', import.meta.url), 'utf8')
  assert.match(uiSource, /return wide \? h\('div', \{ className: 'dh-mode-session' \}, action, h\(Control, \{ active, \.\.\.feedback \}\)\)/)
  assert.match(uiSource, /const ModeSwitch = createModeSwitch\(React, tr\)/)
  assert.equal(uiSource.match(/h\(ModeSwitch,/g).length, 1)
  assert.match(uiSource, /active \? navigation.leave\(\) : navigation.enter\(\)/)
  assert.match(uiSource, /selected: active, ready: true/)
  assert.doesNotMatch(uiSource, /sidebar\.panellist|binding|ctx\.sessions/)
  assert.doesNotMatch(uiSource, /dh-mode-(button|seat|control|pill|option)|gridTemplateColumns/)
  for (const old of ['dh-mode-control', 'dh-mode-option', 'dh-mode-pill', 'role: \'group\'', 'aria-checked', 'onGroupKeyDown', 'arrowTargets', 'is-hover', 'is-focus', 'cursor:default', 'light-dark(rgba(26,34,51,.30)']) {
    assert.equal(switchSource.includes(old), false, old)
  }
  assert.match(switchSource, /onClick\(e\) \{\s*e\.stopPropagation\(\)\s*if \(d\.disabled \|\| e\.defaultPrevented\) return\s*props\.onToggle\?\.\(d\.mode === 'desk' \? 'chat' : 'desk', e\)/)
  assert.match(switchSource, /h\(React\.Fragment, null,\s*h\('span', \{/)
  assert.match(switchSource, /h\('style', null, modeSwitchCss\)/)
})

test('M2: README, docs, bundle locale and package description describe the r4 same-row 104x38 single button and reject old copy', () => {
  const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  const zh = JSON.parse(read('bundle/dshome/locale/zh.json')).meta.description
  const en = JSON.parse(read('bundle/dshome/locale/en.json')).meta.description
  const packagedReadme = read('docs/DSHOME-C.md')
  const repoReadme = read('README.md')
  assert.match(zh, /「新建会话」右侧同行并排一枚 104×38 的「聊天／工作台」单拨动按钮；整个按钮任意位置点一下即可进入鲸鱼工作台或返回聊天/)
  assert.match(zh, /软品牌淡底上，白纸片随选中态滑动，选中标签为墨蓝字并带一颗 5px 墨点，两个标签始终可见/)
  assert.match(zh, /没有提示时状态区不占位，有提示时在按钮下方另起一行/)
  assert.doesNotMatch(zh, /第二行|两段拨动|蓝色选中片|选中片标出|按钮右侧|版本号右侧|右侧的开关|实心选中/)
  assert.match(en, /a single 104×38 Chat \/ Desk toggle button sits beside New Session on the same row: click anywhere on the button to open Whale Desk or return to chat/)
  assert.match(en, /A white paper thumb slides across the soft brand field, the selected label turns ink blue with a 5px ink pip, and both labels stay visible/)
  assert.match(en, /The live status takes no space when empty and appears on its own row below the toolbar when there is a message/)
  assert.doesNotMatch(en, /two-segment|second row below New Session|blue selected plate|right of the toggle|to the right of the toggle|version in the left sidebar/i)

  assert.match(packagedReadme, /「新建会话」右侧同行并排一枚 104×38 的「聊天／工作台」（Chat／Desk）单拨动按钮/)
  assert.match(packagedReadme, /整个按钮就是同一个原生按钮热区/)
  assert.match(packagedReadme, /白纸片（深色为抬高的海军蓝片）随当前模式滑到一侧/)
  assert.match(packagedReadme, /选中标签为 DSHOME 字标墨蓝、字重 600 并带一颗 5px 同色墨点/)
  assert.match(packagedReadme, /点击已选侧、另一侧、纸片、内边距或外侧扩展带的任意位置都会翻转到另一模式/)
  assert.match(packagedReadme, /双击是两次独立按下，按住鼠标未抬起不切换/)
  assert.match(packagedReadme, /用 Tab 聚焦后按空格、回车每次按下切换一次；不再有方向键或 Home／End 选项漫游/)
  assert.match(packagedReadme, /没有状态提示时实时状态区仅对读屏可见、不占高；有提示时在工具栏下方另起整行并在宽度内换行/)
  assert.match(packagedReadme, /侧栏底部的鲸鱼图标/)
  assert.match(packagedReadme, /原版 22 对浅深色与拨动按钮的 17 对模式配色（共 39 对）/)
  assert.doesNotMatch(packagedReadme, /100×30|100x30|两段拨动|蓝色选中片|下方的第二行|按钮右侧|版本号右边|滑块在右、灯暗|滑块在左、灯亮|CSS 锚点时开关在新会话同行|方向键、Home、End 移动焦点并选择/)

  assert.match(repoReadme, /## 左侧栏模式控件：同行并排的单按钮拨动切换（当前源码）/)
  assert.match(repoReadme, /原生「新建会话」按钮保留余下宽度，右侧 8px 间距处同行并排一枚 104×38 的「聊天／工作台」（英文 Chat／Desk）单拨动按钮，两者同顶同底/)
  assert.match(repoReadme, /整个按钮就是同一个原生按钮热区/)
  assert.match(repoReadme, /软品牌淡底、一条冷板岩边线，白纸片（深色为抬高的海军蓝片）随当前模式滑到一侧/)
  assert.match(repoReadme, /选中标签改用 DSHOME 字标墨蓝、字重 600，字前带一颗 5px 同色墨点/)
  assert.match(repoReadme, /没有状态提示时实时状态区仅对读屏可见、不占高，包装高约 41px；有提示时在工具栏下方另起整行/)
  assert.match(repoReadme, /侧栏底部的鲸鱼图标/)
  assert.doesNotMatch(repoReadme, /100×30|100x30|两段拨动|蓝色选中片|版本号右边|版本号右侧|右侧的开关|固定右上角|top-right position|inline mode switch|方向键、Home、End 移动焦点并选择对应项|第二行：|two-segment control|second row below the native/)
  // The package version stays owned by release bookkeeping: this copy sync
  // only checks that the packaged README title still follows the manifest.
  const manifest = JSON.parse(read('bundle/dshome/manifest.json'))
  assert.ok(packagedReadme.startsWith(`# DSHOME · 工作台（${manifest.version}）\n`), 'packaged README title follows the manifest version')
})
