import { batch, category, geometry, hit, jump, keyTarget, position, project, rollback, scrub, wheelPixels } from './model.mjs'
import { css } from './styles.mjs'

export const progressZh = {
  mapName: '聊天缩略图 · 已加载内容', mapHint: '点击定位，拖动视口框浏览，Esc 取消拖动。方向键滚动，Page Up 和 Page Down 翻页，Home 和 End 到首尾。',
  mapScroll: '滚动位置', mapFits: '已加载内容全部可见',
  mapTurn: '回合', mapYou: '你', mapAnswer: '助手', mapThinking: '思考', mapTool: '工具调用', mapActivity: '过程',
}
export const progressEn = {
  mapName: 'Chat minimap · loaded content', mapHint: 'Click to jump, drag the viewport to browse, Esc to cancel a drag. Use arrows to scroll, Page Up and Page Down to page, Home and End for the edges.',
  mapScroll: 'Scroll position', mapFits: 'All loaded content is visible',
  mapTurn: 'Turn', mapYou: 'You', mapAnswer: 'Assistant', mapThinking: 'Reasoning', mapTool: 'Tool call', mapActivity: 'Activity',
}

// A pointer identifies a measured mark, not a hypothetical scroll position.
// Keyboard and drag feedback instead report the actual scrollport midpoint.
export function locationText(t, map, bars, pos, pointer = null) {
  const bar = hit(bars, pos.offset + (pointer ?? pos.top + map.thumb / 2))
  const mark = bar ? (bar.turn ? `${t('mapTurn')} ${bar.turn} · ` : '') + t(bar.label) : ''
  if (pointer != null) return mark
  if (!map.range) return t('mapFits')
  return `${t('mapScroll')} ${pos.percent}%` + (mark ? ` · ${mark}` : '')
}

const content = '[data-conversation-content]'
const scroller = '[data-conversation-scroll]'
const composer = '[data-composer-seat]'
const column = '[data-chat-flow]:not([data-step-process-content])'
const group = '[data-chat-group-key]'
// rc.3 ChatNodeSeat: visible parts share a node key. Measure each actual
// seat, not its key or text. A folded process group has one paging anchor;
// an open group is a wrapper, not an additional message.
const seat = '[data-chat-flow-key][data-chat-flow-kind], [data-chat-group-key][data-chat-paging-anchor]'
const concealed = '[hidden],[aria-hidden="true"],[data-turn-process-hidden]'
const processBody = '[data-step-process-body]'
const anchors = `${scroller},${column},${composer},${group},${processBody},[data-chat-flow-key]`

function readRow({ el, clip }, origin, flow) {
  if (flow.contains(el.closest(concealed))) return null
  const rect = el.getBoundingClientRect()
  if (!rect.height || !rect.width) return null
  let { top, bottom } = rect
  if (clip) {
    // A process may own its own capped scrollport. Never paint its hidden
    // continuation across the summary above or the following turn.
    const box = clip.getBoundingClientRect()
    if (box.height) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom) }
  }
  if (bottom <= top) return null
  const turn = Number(el.dataset.chatTurn)
  return { top: top - origin, height: bottom - top,
    label: category(el.dataset.chatFlowKind, el.dataset.chatGroupPart),
    turn: Number.isSafeInteger(turn) && turn > 0 ? turn : null }
}

// Frame owns the main-session lease and hides the map with its native pane.
// No second session subscription, host slot replacement or document search.
function connect({ root, native, sessionId, rail, drawing, thumb, tip, t }) {
  const body = root?.closest(content)
  const win = body?.ownerDocument.defaultView
  if (!sessionId || !native || !win?.ResizeObserver || !win.MutationObserver || !rail) return
  let port, flow, footer, map, width, drag, hover, dead = false
  let keyTimer = null, lastValue, lastTip, lastPos
  // Locale changes reconnect this effect. Only cache the fixed vocabulary,
  // never a growing list of turn numbers or scroll positions.
  const labels = new Map()
  const label = key => {
    if (!labels.has(key)) labels.set(key, t(key))
    return labels.get(key)
  }
  let rows = [], bars = [], order = new Map()
  const groups = new Map(), moved = new Set()
  const abort = new win.AbortController()
  const { signal } = abort
  const attached = () => !dead && root.isConnected && body.dataset.conversationSession === sessionId &&
    body.dataset.conversationVariant === 'main' && native.contains(port) && port.contains(flow) && !native.contains(flow.closest(concealed))
  const ready = () => map && map.range > 0 && bars.length && attached() && !rail.closest('[inert],[hidden],[aria-hidden="true"]')
  const queue = batch(fn => win.requestAnimationFrame(fn), id => win.cancelAnimationFrame(id), draw)
  const scroll = () => queue.request()
  const sizes = new win.ResizeObserver(entries => {
    let first = Infinity
    for (const { target } of entries) {
      if (target !== flow) first = Math.min(first, order.get(target) ?? 0)
    }
    // A growing last row also resizes the column. Keep the clean prefix.
    queue.request(first === Infinity ? 0 : first)
  })

  function hideTip() {
    if (keyTimer != null) win.clearTimeout(keyTimer)
    keyTimer = null; hover = null; tip.hidden = true
    rail.removeAttribute('data-locate')
  }
  function release() {
    const id = drag?.id
    drag = null; hideTip()
    rail.removeAttribute('data-drag')
    if (id != null && rail.hasPointerCapture(id)) rail.releasePointerCapture(id)
  }
  function cancelDrag() {
    const start = drag
    release()
    if (start && ready()) seek(rollback(start, map, port.scrollHeight - port.clientHeight))
  }
  function detach() {
    release()
    port?.removeEventListener('scroll', scroll)
    flow?.removeEventListener('scroll', nestedScroll, true)
    sizes.disconnect()
    port = flow = footer = map = null
    rows = []; bars = []; order.clear(); groups.clear(); moved.clear()
    rail.removeAttribute('data-live')
  }
  function nestedScroll(e) {
    // Nested groups have independent scrolling. Do not forward it or treat
    // code-block and tool-panel scroll events as transcript movement.
    const members = groups.get(e.target)
    if (members) { moved.add(members); queue.request() }
  }
  function collect() {
    const box = native.querySelector(scroller)
    const seatBox = box?.querySelector(`:scope > ${composer}`)
    // ChatAside comes before the main flow and can contain a nested chat.
    // Exclude other conversations before choosing a flow, not afterwards.
    const chat = box && Array.from(box.querySelectorAll(column)).find(el =>
      el.closest(content) === body && el.closest(scroller) === box &&
      !el.closest(composer) && !native.contains(el.closest(concealed)))
    if (!chat || !seatBox || !root.isConnected || body.dataset.conversationSession !== sessionId ||
        body.dataset.conversationVariant !== 'main' || seatBox.closest(content) !== body) {
      detach(); return 0
    }
    if (port !== box || flow !== chat || footer !== seatBox) {
      detach()
      port = box; flow = chat; footer = seatBox
      port.addEventListener('scroll', scroll, { passive: true })
      flow.addEventListener('scroll', nestedScroll, { passive: true, capture: true })
      for (const element of [body, port, footer, flow]) sizes.observe(element)
    }
    const next = new Map(), items = []
    let first = rows.length
    groups.clear(); moved.clear()
    for (const el of flow.querySelectorAll(seat)) {
      if (el.closest(content) !== body || el.closest(scroller) !== port) continue
      if (el.parentElement.closest(group)?.hasAttribute('data-chat-paging-anchor')) continue
      const clip = el.closest(processBody)
      const index = items.length, previous = rows[index]
      if (previous?.el !== el || previous.clip !== clip) first = Math.min(first, index)
      const row = index < first ? previous : { el, clip }
      if (clip) {
        if (!groups.has(clip)) groups.set(clip, [])
        groups.get(clip).push(row)
      }
      items.push(row); next.set(el, index)
    }
    for (const el of order.keys()) if (!next.has(el)) sizes.unobserve(el)
    for (const el of next.keys()) if (!order.has(el)) sizes.observe(el)
    order = next
    rows = items
    rail.toggleAttribute('data-live', rows.length > 0)
    // A newly inserted sibling can change the preceding row's spacing.
    return Math.max(0, Math.min(first, rows.length) - 1)
  }

  function paint(first) {
    const rect = port.getBoundingClientRect()
    const seatHeight = footer.getBoundingClientRect().height
    const origin = rect.top + port.clientTop - port.scrollTop
    const next = geometry(port.clientHeight, port.scrollHeight, seatHeight)
    const w = rail.clientWidth
    if (!next || !w || !seatHeight || !rows.length) {
      release(); map = null; rail.style.visibility = 'hidden'; return
    }
    if (!map || map.scale !== next.scale || w !== width) first = 0
    width = w; map = next
    // Batch all layout reads before writing any paths. No measurement of
    // invisible/virtual rows is extrapolated from a preview or turn count.
    const update = row => { row.bar = project(readRow(row, origin, flow), map, width) }
    for (let i = first; i < rows.length; i++) update(rows[i])
    for (const members of moved) for (const row of members) if (order.get(row.el) < first) update(row)
    moved.clear()
    const top = rect.top - body.getBoundingClientRect().top - body.clientTop + 8
    bars = rows.map(row => row.bar).filter(Boolean)
    const paths = [[], [], []]
    for (const bar of bars) paths[bar.lane].push(bar.path)
    for (let i = 0; i < paths.length; i++) {
      const path = drawing.children[i], d = paths[i].join('')
      if (path.getAttribute('d') !== d) path.setAttribute('d', d)
    }
    rail.style.top = `${top}px`
    rail.style.height = `${map.strip}px`
    rail.style.setProperty('--dh-map-tip-limit', `${Math.max(0, Math.floor(rect.width) - 32)}px`)
    rail.style.visibility = bars.length ? 'visible' : 'hidden'
    if (!map.range || !bars.length) release()
    rail.tabIndex = map.range && bars.length ? 0 : -1
    rail.setAttribute('aria-disabled', String(!map.range))
    thumb.style.height = `${map.thumb}px`
  }
  function describe(pos, value) {
    if (!drag && keyTimer == null && hover == null) return
    const y = hover ?? pos.top + map.thumb / 2
    const text = hover == null ? value : locationText(label, map, bars, pos, y)
    rail.toggleAttribute('data-locate', true)
    rail.style.setProperty('--dh-map-y', `${Math.round(Math.max(0, Math.min(map.strip - 1, y)))}px`)
    tip.hidden = !text
    if (!text) return
    if (text !== lastTip) { tip.textContent = text; lastTip = text }
    tip.style.top = `${Math.round(Math.max(14, Math.min(map.strip - 14, y)))}px`
  }
  function keyFeedback() {
    if (keyTimer != null) win.clearTimeout(keyTimer)
    hover = null
    keyTimer = win.setTimeout(hideTip, 1800)
    queue.request()
  }
  function draw(first, structure) {
    if (structure) first = Math.min(first, collect())
    if (!flow || !attached()) { if (flow) detach(); return }
    if (first !== Infinity || moved.size || !map || port.scrollHeight - port.clientHeight !== map.range) paint(first)
    if (!map) return
    const pos = position(map, port.scrollTop)
    if (lastPos?.offset !== pos.offset) drawing.style.transform = `translateY(${-pos.offset}px)`
    if (lastPos?.top !== pos.top) thumb.style.transform = `translateY(${pos.top}px)`
    lastPos = pos
    const value = locationText(label, map, bars, pos)
    if (lastValue !== value) {
      rail.setAttribute('aria-valuenow', String(pos.percent))
      rail.setAttribute('aria-valuetext', value)
      lastValue = value
    }
    describe(pos, value)
  }

  function seek(top) {
    if (ready() && Number.isFinite(top)) port.scrollTo({ top, behavior: 'instant' })
  }
  const localY = e => e.clientY - rail.getBoundingClientRect().top
  rail.addEventListener('pointerdown', e => {
    if (drag || e.button !== 0 || !e.isPrimary || !ready()) return
    const y = localY(e), top = port.scrollTop, pos = position(map, top)
    rail.focus({ preventScroll: true })
    hideTip()
    rail.setPointerCapture(e.pointerId)
    if (y < pos.top || y > pos.top + map.thumb) seek(jump(map, pos.offset, y))
    drag = { id: e.pointerId, grab: y - position(map, port.scrollTop).top, top, range: map.range, view: map.view }
    rail.setAttribute('data-drag', '')
    queue.request()
  }, { signal })
  rail.addEventListener('pointermove', e => {
    if (!map || !e.isPrimary) return
    if (drag) {
      if (e.pointerId === drag.id) seek(scrub(map, localY(e), drag.grab))
    } else if (e.pointerType !== 'touch') {
      if (keyTimer != null) hideTip()
      hover = localY(e); queue.request()
    }
  }, { signal })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    rail.addEventListener(name, e => {
      if (e.pointerId !== drag?.id) return
      if (name === 'pointercancel') cancelDrag()
      else release()
    }, { signal })
  }
  rail.addEventListener('pointerleave', () => { if (!drag && hover != null) hideTip() }, { signal })
  rail.addEventListener('focus', () => { if (ready() && rail.matches(':focus-visible')) keyFeedback() }, { signal })
  rail.addEventListener('blur', release, { signal })
  rail.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
    if (e.key === 'Escape' && (drag || !tip.hidden || hover != null)) {
      e.preventDefault(); e.stopPropagation(); cancelDrag(); return
    }
    if (!ready() || drag) return
    const target = keyTarget(e.key, port.scrollTop, map)
    if (target == null) return
    e.preventDefault(); e.stopPropagation(); seek(target); keyFeedback()
  }, { signal })
  rail.addEventListener('wheel', e => {
    if (!ready()) return
    const line = e.deltaMode === 1 ? parseFloat(win.getComputedStyle(port).lineHeight) : 0
    const delta = wheelPixels(e, map.view, line)
    if (!delta) return
    e.preventDefault(); seek(port.scrollTop + delta)
  }, { passive: false, signal })

  // Watch only our Frame's native subtree. Text streaming does not dirty the
  // map: ResizeObserver reports its actual size changes. Our own SVG, tooltip
  // and transforms are siblings and cannot feed back into this observer.
  const changes = new win.MutationObserver(records => {
    for (const rec of records) {
      if (rec.type === 'attributes') {
        if (!flow || rec.target.contains(flow) || rec.target.matches(anchors)) queue.request(order.get(rec.target) ?? 0, true)
      } else {
        for (const nodes of [rec.removedNodes, rec.addedNodes]) {
          for (const el of nodes) if (el.nodeType === 1 && (el.matches(anchors) || el.querySelector(anchors))) {
            queue.request(Infinity, true)
          }
        }
      }
    }
  })
  changes.observe(native, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'data-chat-flow-kind', 'data-chat-group-part', 'data-chat-turn', 'data-chat-paging-anchor', 'data-turn-process-hidden'] })
  function dispose() { dead = true; queue.dispose(); changes.disconnect(); abort.abort(); detach() }
  try { draw(0, true) } catch (error) { dispose(); throw error }
  return dispose
}

export function createProgress(React, t) {
  const h = React.createElement
  return function Progress({ root, native, sessionId, useLocale, studio }) {
    const locale = useLocale()
    const rail = React.useRef(null), drawing = React.useRef(null), thumb = React.useRef(null), tip = React.useRef(null)
    React.useLayoutEffect(() => connect({ root: root.current, native: native.current, sessionId,
      rail: rail.current, drawing: drawing.current, thumb: thumb.current, tip: tip.current, t }),
    [root, native, sessionId, locale, studio])
    return h(React.Fragment, null,
      h('style', null, css),
      h('div', { ref: rail, className: 'dh-turn-map', role: 'slider', 'aria-orientation': 'vertical',
        'aria-label': t('mapName'), 'aria-description': t('mapHint'), 'aria-valuemin': 0, 'aria-valuemax': 100,
        'data-studio': studio ? '' : undefined },
      h('svg', { 'aria-hidden': true, focusable: false }, h('g', { ref: drawing },
        h('path', { className: 'dh-map-quiet' }), h('path', { className: 'dh-map-answer' }), h('path', { className: 'dh-map-you' }))),
      h('div', { className: 'dh-map-thumb', ref: thumb, 'aria-hidden': true }),
      h('span', { className: 'dh-map-tip', ref: tip, hidden: true, 'aria-hidden': true })))
  }
}
