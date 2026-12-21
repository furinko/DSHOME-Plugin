import { batch, category, dragInput, dragLayout, dragMode, drawingIndex, geometry, hit, jump, keyTarget, measuredWindow, position, project, rollback, scrub, wheelPixels } from './model.mjs'
import { css } from './styles.mjs'
import { startTiming } from './timing.mjs'

export const progressZh = {
  mapName: '聊天缩略图 · 已加载内容', mapHint: '点击定位，拖动视口框浏览，在图上滚动定位，Esc 取消拖动。方向键滚动，Page Up 和 Page Down 翻页，Home 和 End 到首尾。',
  mapCadence: '主线程 rAF 回调（非 GPU 帧率）', mapLive: 'Shift 新路径', mapControl: 'Ctrl 原路径',
  mapGap: '间隔', mapDraw: '同步处理', mapDistance: '移动', mapShort: '采样不足，请连续拖动至少 1 秒。',
  mapScroll: '滚动位置', mapFits: '已加载内容全部可见',
  mapTurn: '回合', mapYou: '你', mapAnswer: '助手', mapThinking: '思考', mapTool: '工具调用', mapActivity: '过程',
}
export const progressEn = {
  mapName: 'Chat minimap · loaded content', mapHint: 'Click to jump, drag the viewport to browse, scroll on the map to move, Esc to cancel a drag. Use arrows to scroll, Page Up and Page Down to page, Home and End for the edges.',
  mapCadence: 'Main-thread rAF callbacks (not GPU FPS)', mapLive: 'Shift new', mapControl: 'Ctrl original',
  mapGap: 'Interval', mapDraw: 'Sync work', mapDistance: 'Travel', mapShort: 'Too few samples. Drag continuously for at least 1 second.',
  mapScroll: 'Scroll position', mapFits: 'All loaded content is visible',
  mapTurn: 'Turn', mapYou: 'You', mapAnswer: 'Assistant', mapThinking: 'Reasoning', mapTool: 'Tool call', mapActivity: 'Activity',
}

// Developer-only drag diagnostics. Nothing enables this automatically: there
// is no shortcut, storage or URL switch. Call setMinimapDiagnostics(true) from
// a module caller, or set this global to true from DevTools, then start a new
// drag. The flag is page-local and not persisted; false/delete cleans it up.
// Each drag samples the flag at pointerdown, so an in-flight drag keeps the
// mode it started with.
export const MINIMAP_DIAGNOSTICS_FLAG = '__DSHOME_MINIMAP_DIAGNOSTICS__'
export function setMinimapDiagnostics(enabled) {
  if (enabled === true) globalThis[MINIMAP_DIAGNOSTICS_FLAG] = true
  else delete globalThis[MINIMAP_DIAGNOSTICS_FLAG]
}
export function minimapDiagnosticsEnabled() {
  return globalThis[MINIMAP_DIAGNOSTICS_FLAG] === true
}

export function reading(t, { live, ends, distance, moves }, result) {
  const name = t(live ? 'mapLive' : 'mapControl')
  if (!result || moves < 2) return `${name} · ${t('mapShort')}`
  const { fps, p95, slow, draw95 } = result
  return `${name} · ${t('mapDistance')} ${Math.round(distance)} px · ${fps.toFixed(1)} Hz · >33.3 ms: ${slow.toFixed(1)}%\n` +
    `${t('mapGap')} p95 ${p95.toFixed(1)} ms · ${t('mapDraw')} p95 ${draw95.toFixed(2)} ms · scrollend ×${ends}`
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
const nodeSeat = '[data-chat-flow-key][data-chat-flow-kind]'
const seat = `${nodeSeat}, [data-chat-group-key][data-chat-paging-anchor]`
const concealed = '[hidden],[aria-hidden="true"],[data-turn-process-hidden]'
const processBody = '[data-step-process-body]'
const anchors = `${scroller},${column},${composer},${group},${processBody},[data-chat-flow-key]`

function readRow({ el, clip }, origin, flow, clips) {
  // Only the seat's own observed visibility attributes prove it can be
  // skipped. An ancestor mask, a clip or zero size is not such a guarantee.
  const mask = el.closest(concealed)
  if (!clip && mask === el) return false
  if (flow.contains(mask)) return null
  const rect = el.getBoundingClientRect()
  if (!rect.height || !rect.width) return null
  let { top, bottom } = rect
  if (clip) {
    // A process may own its own capped scrollport. Never paint its hidden
    // continuation across the summary above or the following turn.
    if (!clips.has(clip)) clips.set(clip, clip.getBoundingClientRect())
    const box = clips.get(clip)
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
export function connect({ root, native, sessionId, rail, drawing, thumb, tip, line, report, t }) {
  const body = root?.closest(content)
  const win = body?.ownerDocument.defaultView
  if (!sessionId || !native || !win?.ResizeObserver || !win.MutationObserver || !rail) return
  let port, flow, footer, map, width, drag, hover, dead = false
  let keyTimer = null, lastValue, lastTip, lastPos, lastLayout, lastMarker
  let reportTimer = null, previous = '', portHeight
  const sheet = drawing.ownerSVGElement
  // Locale changes reconnect this effect. Only cache the fixed vocabulary,
  // never a growing list of turn numbers or scroll positions.
  const labels = new Map()
  const label = key => {
    if (!labels.has(key)) labels.set(key, t(key))
    return labels.get(key)
  }
  let rows = [], picture, lastPaths, order = new Map()
  let additions = [], flowResize = false, partial = null
  const groups = new Map(), moved = new Set()
  const abort = new win.AbortController()
  const { signal } = abort
  const attached = () => !dead && root.isConnected && body.dataset.conversationSession === sessionId &&
    body.dataset.conversationVariant === 'main' && native.contains(port) && port.contains(flow) && !native.contains(flow.closest(concealed))
  const ready = () => map && map.range > 0 && picture.bars.length && attached() && !rail.closest('[inert],[hidden],[aria-hidden="true"]')
  const queue = batch(fn => win.requestAnimationFrame(fn), id => win.cancelAnimationFrame(id), (first, structure) => {
    const probe = drag?.probe
    if (!probe) return draw(first, structure)
    const start = win.performance.now()
    draw(first, structure)
    probe.draw(win.performance.now() - start)
  })
  const scroll = () => queue.request()
  const motion = dragInput(() => {
    // Do not include a stationary hold before the first move in either run.
    if (drag.measure && !drag.probe) {
      const run = drag
      run.ends = run.moves = run.distance = 0
      run.count = () => { run.ends++ }
      port.addEventListener('scrollend', run.count, { passive: true })
      run.probe = startTiming(win)
    }
    scroll()
  }, y => {
    const target = scrub(map, y - drag.origin, drag.grab)
    // Moving farther outside the rail cannot move a clamped viewport. A
    // native prepend or external scroll still wins until the next real move.
    const edge = target === 0 || target === map.range
    const top = drag.live && edge && port.scrollTop === target ? target : seek(target, drag.live)
    if (drag.probe && top != null) {
      drag.moves++
      drag.distance += Math.abs(y - drag.lastY)
      drag.lastY = y
    }
    return top
  })
  const sizes = new win.ResizeObserver(entries => {
    let first = Infinity
    for (const { target } of entries) {
      if (target !== flow) first = Math.min(first, order.get(target) ?? 0)
    }
    // A growing last row also resizes the column. Keep the clean prefix.
    if (first === Infinity) flowResize = true
    queue.request(first)
  })

  function hideTip() {
    if (keyTimer != null) win.clearTimeout(keyTimer)
    keyTimer = null; hover = null
    if (!tip.hidden) tip.hidden = true
    if (lastMarker != null) rail.removeAttribute('data-locate')
    lastMarker = null
    if (!line.hidden) line.hidden = true
  }
  function hideReport() {
    if (reportTimer != null) win.clearTimeout(reportTimer)
    reportTimer = null
    if (!report.hidden) { report.hidden = true; report.textContent = '' }
  }
  function showReport(current) {
    hideReport()
    report.textContent = [label('mapCadence'), current, previous].filter(Boolean).join('\n')
    previous = current
    report.hidden = false
    reportTimer = win.setTimeout(hideReport, 14000)
  }
  function release() {
    const id = drag?.id
    if (drag?.probe) {
      port.removeEventListener('scrollend', drag.count)
      drag.probe.cancel()
    }
    if (drag?.live) {
      // Return the buffered group to its normal one-strip coordinate system.
      if (sheet.style.transform) sheet.style.transform = ''
      if (tip.style.transform) tip.style.transform = ''
      if (lastPos) drawing.style.transform = `translateY(${-lastPos.offset}px)`
      queue.request(partial ? 0 : drag.dirty)
    }
    motion.clear()
    drag = null; hideTip(); hideReport()
    rail.removeAttribute('data-drag')
    if (id != null && rail.hasPointerCapture(id)) rail.releasePointerCapture(id)
  }
  function cancelDrag() {
    const start = drag
    const actual = start && ready() && port.contains(footer) && liveGeometry()
    if (actual) seek(rollback(start, actual, actual.range), true)
    release()
  }
  function detach() {
    release()
    port?.removeEventListener('scroll', scroll)
    flow?.removeEventListener('scroll', nestedScroll, true)
    sizes.disconnect()
    port = flow = footer = map = null
    rows = []; picture = lastPaths = lastPos = null; order.clear(); groups.clear(); moved.clear()
    additions = []; flowResize = false; partial = lastLayout = null
    previous = ''; lastValue = null
    rail.removeAttribute('data-live')
  }
  function nestedScroll(e) {
    // Nested groups have independent scrolling. Do not forward it or treat
    // code-block and tool-panel scroll events as transcript movement.
    const members = groups.get(e.target)
    if (members) { moved.add(members); queue.request() }
  }
  // rc.4 wraps the ordered rows in a display:contents slot. Status may
  // follow the last seat; the text interaction surface is outside the slot.
  // Prove adjacency from MutationRecord, not by scanning for the last row.
  function rowParent(parent) {
    return parent === flow || (parent?.parentElement === flow && parent.matches('[data-slot="conversation.chat.flow"]'))
  }
  function atTail({ target, previousSibling, nextSibling, removedNodes }) {
    if (removedNodes.length || !previousSibling) return false
    const last = additions.at(-1) ?? rows.at(-1)?.el
    if (previousSibling !== last || last.parentElement !== target || !rowParent(target)) return false
    return nextSibling === null || (nextSibling?.nodeType === 1 && nextSibling.parentElement === target &&
      nextSibling.nextSibling === null && nextSibling.matches('[data-chat-running]'))
  }
  function collect() {
    const tail = additions
    additions = []
    // Only direct new seats from end-of-list mutation records qualify. A
    // prepend, move, wrapper or group change uses normal discovery below.
    const parent = rows.at(-1)?.el.parentElement
    if (tail?.length && parent && rowParent(parent) && attached() && port.contains(footer) &&
        tail.every(el => el.parentElement === parent && el.matches(nodeSeat) && !el.matches(group))) {
      const first = rows.length - 1
      for (const el of tail) {
        order.set(el, rows.length)
        rows.push({ el, clip: null })
        sizes.observe(el)
      }
      return first
    }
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
    for (const members of moved) first = Math.min(first, order.get(members[0].el))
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
    if (rail.hasAttribute('data-live') !== !!rows.length) rail.toggleAttribute('data-live', rows.length > 0)
    // A newly inserted sibling can change the preceding row's spacing.
    return Math.max(0, Math.min(first, rows.length) - 1)
  }

  function liveGeometry() {
    return geometry(port.clientHeight, port.scrollHeight, footer.getBoundingClientRect().height)
  }
  function alignGrab(next, origin) {
    if (drag) {
      drag.origin = origin
      drag.grab *= next.thumb / map.thumb
    }
  }
  function measure(first, height, total, windowed) {
    const rect = port.getBoundingClientRect()
    const seatHeight = footer.getBoundingClientRect().height
    const scrollTop = port.scrollTop
    const origin = rect.top + port.clientTop - scrollTop
    portHeight = height
    const next = geometry(height, total, seatHeight)
    const w = rail.clientWidth
    if (!next || !w || !seatHeight || !rows.length) {
      release(); map = lastLayout = null; rail.style.visibility = 'hidden'; return
    }
    if (!map || map.scale !== next.scale || map.view !== next.view || w !== width) {
      first = 0; windowed = false
    }
    alignGrab(next, rect.top + 8)
    width = w; map = next
    const clips = new Map()
    const read = row => {
      const bounds = readRow(row, origin, flow, clips)
      return bounds === false ? false : project(bounds, map, width)
    }
    if (partial) first = 0
    partial = null
    if (windowed && picture?.flat && !groups.size && rows.length > 512) {
      const y = motion.pending
      const target = y == null ? scrollTop : scrub(map, y - drag.origin, drag.grab)
      partial = measuredWindow(rows.length, position(map, target).offset, map.strip, i => read(rows[i]))
    }
    if (partial) picture.refresh(partial.rows)
    else {
      let dirty = first
      for (let i = first; i < rows.length; i++) rows[i].bar = read(rows[i])
      for (const members of moved) for (const row of members) {
        const index = order.get(row.el)
        if (index < first) { row.bar = read(row); dirty = Math.min(index, dirty) }
      }
      moved.clear()
      if (!picture) picture = drawingIndex(rows)
      else picture.refresh(rows, dirty)
    }
    const top = rect.top - body.getBoundingClientRect().top - body.clientTop + 8
    const { bars } = picture
    if (!map.range || !bars.length) release()
    return { top, strip: map.strip, limit: Math.max(0, Math.floor(rect.width) - 32),
      visibility: bars.length ? 'visible' : 'hidden', tab: map.range && bars.length ? 0 : -1,
      disabled: !map.range, thumb: map.thumb, scrollTop, origin: rect.top + 8 }
  }
  function applyLayout(layout) {
    if (layout.top !== lastLayout?.top) rail.style.top = `${layout.top}px`
    if (layout.strip !== lastLayout?.strip) rail.style.height = `${layout.strip}px`
    if (layout.limit !== lastLayout?.limit) rail.style.setProperty('--dh-map-tip-limit', `${layout.limit}px`)
    if (layout.visibility !== lastLayout?.visibility) rail.style.visibility = layout.visibility
    if (layout.tab !== lastLayout?.tab) rail.tabIndex = layout.tab
    if (layout.disabled !== lastLayout?.disabled) rail.setAttribute('aria-disabled', String(layout.disabled))
    if (layout.thumb !== lastLayout?.thumb) thumb.style.height = `${layout.thumb}px`
    lastLayout = layout
  }
  function describe(pos, value, pointer) {
    if (!drag && keyTimer == null && hover == null) return
    const y = pointer ?? pos.top + map.thumb / 2
    const text = pointer == null ? value : locationText(label, map, picture.bars, pos, y)
    const center = Math.max(14, Math.min(map.strip - 14, y))
    if (drag?.live) {
      // The line and label travel with the thumb. Only very short maps can
      // put the midpoint closer to an edge than half a tooltip.
      if (line.hidden) line.hidden = false
      const correction = center === y ? '' : `translateY(${center - y}px)`
      if (tip.style.transform !== correction) tip.style.transform = correction
    } else {
      const marker = Math.round(Math.max(0, Math.min(map.strip - 1, y)))
      if (lastMarker == null) rail.toggleAttribute('data-locate', true)
      if (lastMarker !== marker) rail.style.setProperty('--dh-map-y', `${marker}px`)
      lastMarker = marker
      const top = `${Math.round(center) - pos.top}px`
      if (tip.style.top !== top) tip.style.top = top
    }
    if (tip.hidden !== !text) tip.hidden = !text
    if (!text || text === lastTip) return
    // Reuse our own Text across frames and effect reconnects. Replacing the
    // child would also wake ancestor childList observers on each new label.
    const node = tip.firstChild
    if (node?.nodeType === 3 && !node.nextSibling) {
      if (node.data !== text) node.data = text
    } else tip.textContent = text
    lastTip = text
  }
  function keyFeedback() {
    if (keyTimer != null) win.clearTimeout(keyTimer)
    hover = null
    keyTimer = win.setTimeout(hideTip, 1800)
    queue.request()
  }
  function draw(first, structure) {
    const resized = flowResize
    flowResize = false
    if (drag?.live && (!ready() || !port.contains(footer))) { release(); structure = true }
    const count = rows.length
    if (structure) first = Math.min(first, collect())
    if (!flow || (!drag?.live && !attached())) { if (flow) detach(); return }
    // Even a matching scroll echo can follow a change to the host spacer
    // outside the column, without a ResizeObserver signal. Recheck the ruler
    // before seeking or skipping feedback. Commit layout only after seek.
    const height = port.clientHeight, total = port.scrollHeight
    const live = drag?.live
    if (live) { first = Math.min(first, drag.dirty); drag.dirty = Infinity }
    // A new last seat does not prove unchanged spacing between existing
    // seats. On a column-only resize, always measure the current geometry.
    const tail = structure && rows.length > count && first === count - 1
    const windowed = live && !moved.size && ((resized && tail) ||
      (!structure && first === Infinity && (resized || partial)))
    if (height !== portHeight || !map || resized ||
        (first === Infinity && total - height !== map.range)) first = 0
    if (partial) {
      // Partial pictures never supply the full hit index after release,
      // during structural changes or once the pointer leaves its bounds.
      if (!windowed) first = 0
      else if (first === Infinity) {
        const y = motion.pending
        const offset = position(map, y == null ? port.scrollTop : scrub(map, y - drag.origin, drag.grab)).offset
        if (offset < partial.top || offset + map.strip > partial.bottom) first = 0
      }
    } else if (live && !structure && !moved.size && first > 0 && first < Infinity) {
      const y = motion.pending
      const next = dragLayout(map, rows, first, height, total, y == null ? null : y - drag.origin,
        drag.grab, y == null ? port.scrollTop : null)
      if (next) { map = next; drag.dirty = first; first = Infinity }
    }
    const layout = first !== Infinity || moved.size ? measure(first, height, total, windowed) : null
    if (!map) return
    if (drag?.live) {
      // The captured target is already clamped. Do not force layout after
      // writing it; native scroll feedback and release reconcile rounding.
      const pos = position(map, motion.flush() ?? layout?.scrollTop ?? port.scrollTop)
      if (!layout && drag.rendered && lastPos.top === pos.top && lastPos.offset === pos.offset) return
      if (layout) applyLayout(layout)
      drag.rendered = true
      return render(pos, picture.paths(pos.offset, map.strip, true))
    }
    // Seek before reading the actual (possibly clamped) native position so
    // the thumb and feedback do not trail the transcript by a frame.
    motion.flush()
    const pos = position(map, port.scrollTop)
    const paths = picture.paths(pos.offset, map.strip)
    const pointer = hover == null ? null : hover - (layout?.origin ?? rail.getBoundingClientRect().top)
    if (layout) applyLayout(layout)
    render(pos, paths, pointer)
  }
  function render(pos, paths, pointer) {
    if (paths !== lastPaths) {
      for (let i = 0; i < paths.length; i++) {
        if (paths[i] !== lastPaths?.[i]) drawing.children[i].setAttribute('d', paths[i])
      }
      lastPaths = paths
    }
    if (drag?.live) {
      // SVG coordinates stay still for an entire overscanned page. Translate
      // only the clipped, three-strip surface, never a transcript-sized layer.
      if (drag.originY !== picture.origin) {
        drag.originY = picture.origin
        drawing.style.transform = `translateY(${-picture.origin}px)`
      }
      const shift = picture.shift(pos.offset)
      if (shift !== drag.shift) sheet.style.transform = `translate3d(0,${shift}px,0)`
      drag.shift = shift
    } else if (lastPos?.offset !== pos.offset) drawing.style.transform = `translateY(${-pos.offset}px)`
    if (lastPos?.top !== pos.top) thumb.style.transform = `translateY(${pos.top}px)`
    if (lastPos?.percent !== pos.percent) rail.setAttribute('aria-valuenow', String(pos.percent))
    lastPos = pos
    const value = locationText(label, map, picture.bars, pos)
    if (lastValue !== value) {
      rail.setAttribute('aria-valuetext', value)
      lastValue = value
    }
    describe(pos, value, pointer)
  }

  function seek(top, checked = false) {
    if ((checked || ready()) && Number.isFinite(top)) {
      port.scrollTo({ top, behavior: 'instant' })
      return top
    }
  }
  const localY = e => e.clientY - rail.getBoundingClientRect().top
  rail.addEventListener('pointerdown', e => {
    if (drag || e.button !== 0 || !e.isPrimary || !ready()) return
    const { live, measure } = dragMode(e, minimapDiagnosticsEnabled())
    const y = localY(e), top = port.scrollTop, pos = position(map, top)
    rail.setPointerCapture(e.pointerId)
    const target = y < pos.top || y > pos.top + map.thumb ? seek(jump(map, pos.offset, y), true) : top
    const grab = y - position(map, live ? target : port.scrollTop).top
    rail.focus({ preventScroll: true })
    hideTip(); hideReport()
    drag = { id: e.pointerId, origin: e.clientY - y, grab, top, range: map.range, view: map.view,
      live, measure, lastY: e.clientY, dirty: Infinity }
    if (live) tip.style.top = ''
    motion.start(e.clientY)
    rail.setAttribute('data-drag', live ? 'live' : '')
    queue.request()
  }, { signal })
  rail.addEventListener('pointermove', e => {
    if (!map || !e.isPrimary) return
    if (drag) {
      if (e.pointerId === drag.id) motion.move(e.clientY)
    } else if (e.pointerType !== 'touch') {
      if (keyTimer != null) hideTip()
      hover = e.clientY; queue.request()
    }
  }, { signal })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    rail.addEventListener(name, e => {
      if (e.pointerId !== drag?.id) return
      if (name === 'pointercancel') cancelDrag()
      else {
        const run = drag
        if (name === 'pointerup') {
          // A prepend/resize can race the final move and its pending frame.
          const next = ready() && port.contains(footer) && liveGeometry()
          if (!next?.range) { release(); queue.request(0, true); return }
          alignGrab(next, port.getBoundingClientRect().top + 8)
          if (map.view !== next.view || map.range !== next.range) queue.request(0)
          map = next
        }
        const result = name === 'pointerup' && run.measure && reading(label, run, run.probe?.finish())
        if (name === 'pointerup') motion.flush(e.clientY)
        release()
        if (result) showReport(result)
      }
    }, { signal })
  }
  rail.addEventListener('pointerleave', () => { if (!drag && hover != null) hideTip() }, { signal })
  rail.addEventListener('focus', () => { if (ready() && rail.matches(':focus-visible')) keyFeedback() }, { signal })
  rail.addEventListener('blur', release, { signal })
  rail.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return
    if (e.key === 'Escape' && (drag || !tip.hidden || hover != null || !report.hidden)) {
      e.preventDefault(); e.stopPropagation(); cancelDrag(); return
    }
    if (e.altKey || e.ctrlKey || e.metaKey || !ready() || drag) return
    const top = port.scrollTop, target = keyTarget(e.key, top, map)
    if (target == null) return
    e.preventDefault(); e.stopPropagation()
    if (target !== top) seek(target, true)
    keyFeedback()
  }, { signal })
  rail.addEventListener('wheel', e => {
    if (!ready()) return
    const line = e.deltaMode === 1 ? parseFloat(win.getComputedStyle(port).lineHeight) : 0
    const delta = wheelPixels(e, map.view, line)
    if (!delta) return
    e.preventDefault()
    const top = port.scrollTop
    if (delta < 0 && top <= 0 || delta > 0 && top >= map.range && top >= port.scrollHeight - port.clientHeight) return
    seek(top + delta, true)
  }, { passive: false, signal })

  // Watch only our Frame's native subtree. Text streaming does not dirty the
  // map: ResizeObserver reports its actual size changes. Our own SVG, tooltip
  // and transforms are siblings and cannot feed back into this observer.
  const changes = new win.MutationObserver(records => {
    for (const rec of records) {
      if (rec.type === 'attributes') {
        const index = order.get(rec.target)
        if (index != null && rec.attributeName !== 'data-chat-paging-anchor' && rec.target.matches(seat)) {
          queue.request(index)
        } else if (!flow || rec.target.contains(flow) || rec.target.matches(anchors)) {
          additions = null
          queue.request(index ?? 0, true)
        }
        continue
      }
      // rc.4 CodeBlock's content subtree contains only generated highlights.
      // Its outer row is already observed; don't scan every inserted span.
      if (!additions || rec.target.closest('[data-code-block-content]')) continue
      const append = atTail(rec)
      scan: for (const nodes of [rec.removedNodes, rec.addedNodes]) {
        for (const el of nodes) {
          if (el.nodeType !== 1) continue
          if (append && !order.has(el) && el.matches(nodeSeat) && !el.matches(group) && !el.querySelector(anchors)) additions.push(el)
          else if (el.matches(anchors) || el.querySelector(anchors)) additions = null
          else continue
          queue.request(Infinity, true)
          if (!additions) break scan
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
    const line = React.useRef(null), report = React.useRef(null)
    React.useLayoutEffect(() => connect({ root: root.current, native: native.current, sessionId,
      rail: rail.current, drawing: drawing.current, thumb: thumb.current, tip: tip.current, line: line.current, report: report.current, t }),
    [root, native, sessionId, locale, studio])
    return h(React.Fragment, null,
      h('style', null, css),
      h('div', { ref: rail, className: 'dh-turn-map', role: 'slider', 'aria-orientation': 'vertical',
        'aria-label': t('mapName'), 'aria-description': t('mapHint'), 'aria-valuemin': 0, 'aria-valuemax': 100,
        'data-studio': studio ? '' : undefined },
      h('div', { className: 'dh-map-clip', 'aria-hidden': true }, h('svg', { focusable: false }, h('g', { ref: drawing },
        h('path', { className: 'dh-map-quiet' }), h('path', { className: 'dh-map-answer' }), h('path', { className: 'dh-map-you' })))),
      h('div', { className: 'dh-map-follow', ref: thumb, 'aria-hidden': true },
        h('div', { className: 'dh-map-thumb' }),
        h('span', { className: 'dh-map-line', ref: line, hidden: true }),
        h('span', { className: 'dh-map-tip', ref: tip, hidden: true })),
      h('span', { className: 'dh-map-report', ref: report, hidden: true, role: 'status' })))
  }
}
