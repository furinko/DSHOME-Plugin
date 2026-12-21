// CSS pixels throughout. The sticky footer reduces the area a reader sees,
// not the browser's scroll range. Mixing these two heights loses the tail.
const clamp = (n, max) => Math.max(0, Math.min(n, max))
export function geometry(height, total, composer) {
  if (![height, total, composer].every(Number.isFinite) || height <= 0 || total < height || composer < 0) return null
  const view = height - composer
  const band = Math.min(760, view - 16)
  if (band < 48) return null
  const range = total - height
  const thumb = Math.max(24, band * 0.08)
  const scale = thumb / view
  // Only the visible band has a backing box. The drawing itself is a group
  // of SVG paths, so no giant DPR-scaled canvas, even after many prepends.
  const picture = thumb + range * scale
  const strip = Math.min(band, picture)
  return { view, range, scale, thumb, picture, strip, travel: strip - thumb }
}

export function position(map, scrollTop) {
  const ratio = map.range ? clamp(scrollTop / map.range, 1) : 0
  return { top: ratio * map.travel, offset: ratio * (map.picture - map.strip), percent: Math.round(100 * ratio) }
}

// Click uses local picture coordinates. Capturing the thumb is deliberately
// different: its entire travel always reaches both ends of the loaded range.
export function jump(map, offset, y) {
  return clamp((offset + y - map.thumb / 2) / map.scale, map.range)
}
export function scrub(map, y, grab) {
  return map.travel > 0 ? map.range * clamp((y - grab) / map.travel, 1) : 0
}

// Sample modifiers once, when taking capture. Ordinary navigation ignores
// them; the old measured paths exist only behind an explicit diagnostic opt-in.
export function dragMode({ ctrlKey, shiftKey }, diagnostics = false) {
  if (diagnostics !== true) return { live: true, measure: false }
  return { live: !ctrlKey, measure: !!(ctrlKey || shiftKey) }
}

// Keep the current ruler in sync even when a growing tail can postpone its
// row measurements. A prepend, a new scale or unknown bounds must repaint.
export function dragLayout(map, rows, first, height, total, y, grab, scrollTop) {
  const next = total - height === map.range ? map : geometry(height, total, height - map.view)
  if (!next || next.strip !== map.strip || !first || next.range < map.range) return null
  const edge = rows[first - 1]
  if (!edge?.bar || edge.clip) return null
  const top = y == null ? scrollTop : scrub(next, y, grab)
  return edge.bar.top > position(next, top).offset + next.strip + 1 ? next : null
}

// Share the drawing frame with layout and native scroll feedback. Only the
// final pointerup may flush early; a click without motion must not re-seek.
export function dragInput(request, apply) {
  let latest = null, applied = null
  return {
    get pending() { return latest === applied ? null : latest },
    start(y) { latest = applied = y },
    move(y) {
      if (latest == null || latest === y) return
      latest = y
      request()
    },
    flush(y = latest) {
      if (latest == null || y === applied) return
      latest = applied = y
      return apply(y)
    },
    clear() { latest = applied = null },
  }
}

// A resize or prepend can invalidate the grab before its next frame paints.
export function rollback(start, map, liveRange) {
  return start.range === liveRange && start.range === map.range && start.view === map.view ? start.top : null
}

export function wheelPixels(event, page, line) {
  if (event.ctrlKey || event.metaKey || !Number.isFinite(event.deltaY)) return 0
  const unit = event.deltaMode === 1 ? (line > 0 ? line : 16) : event.deltaMode === 2 ? page : 1
  const delta = event.deltaY * unit
  return unit > 0 && Number.isFinite(delta) ? delta : 0
}
export function keyTarget(key, top, { view, range }) {
  switch (key) {
    case 'Home': return 0
    case 'End': return range
    case 'ArrowUp': case 'ArrowLeft': return clamp(top - 40, range)
    case 'ArrowDown': case 'ArrowRight': return clamp(top + 40, range)
    case 'PageUp': return clamp(top - view, range)
    case 'PageDown': return clamp(top + view, range)
    default: return null
  }
}

// Labels are a closed set: no prompt, tool name, key or output ever enters
// the map, tooltip, accessibility tree or a persistent cache.
export function category(kind, part) {
  if (kind === 'user' || kind === 'steering') return 'mapYou'
  if (kind === 'assistant-step') return part === 'reasoning' ? 'mapThinking' : 'mapAnswer'
  if (kind === 'tool-call') return 'mapTool'
  return 'mapActivity'
}

const px = n => Math.round(n * 100) / 100
// A resize can reproject thousands of marks. Only encode the rounded SVG
// outline when a mark actually enters a drawing window. Keep no DOM or text.
class Mark {
  #x; #w; #h; #path
  constructor(lane, x, w, top, h, label, turn) {
    this.lane = lane; this.top = top; this.bottom = top + h
    this.label = label; this.turn = turn
    this.#x = x; this.#w = w; this.#h = h
  }
  get path() {
    if (this.#path) return this.#path
    const radius = Math.min(2, this.#h / 2)
    const r = px(radius), dx = px(this.#w - 2 * radius), dy = px(this.#h - 2 * radius)
    this.#path = `M${px(this.#x + radius)} ${px(this.top)}h${dx}q${r} 0 ${r} ${r}v${dy}q0 ${r} ${-r} ${r}` +
      `h${-dx}q${-r} 0 ${-r} ${-r}v${-dy}q0 ${-r} ${r} ${-r}Z`
    return this.#path
  }
}

export function project(row, map, width) {
  if (!row || !(width > 6) || !(row.height > 0) || !Number.isFinite(row.top + row.height)) return null
  const top = Math.max(0, row.top * map.scale)
  const bottom = Math.min(map.picture, (row.top + row.height) * map.scale)
  if (bottom <= top) return null
  const mine = row.label === 'mapYou'
  const lane = mine ? 2 : row.label === 'mapAnswer' ? 1 : 0
  const w = Math.max(6, Math.min(width * 0.68, width * (mine ? 0.62 : 0.9) * (0.35 + row.height / 1200)))
  const h = Math.max(1, bottom - top - 1)
  const x = mine ? width - w - 2 : 2
  return new Mark(lane, x, w, top, h, row.label, row.turn)
}

export function hit(bars, y) {
  let lo = 0, hi = bars.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (bars[mid].top <= y) lo = mid + 1
    else hi = mid
  }
  const bar = bars[lo - 1]
  return bar && y <= bar.bottom ? bar : null
}

// An isolated column resize is NOT evidence of tail growth. For an already
// measured flat flow, search the *current* layout and read every mark in the
// target strip, never interpolating from old heights. Any uncertain boundary,
// missing mark or overlap requires a normal full measurement instead. Only
// false means an explicitly masked seat, rechecked on every measurement;
// null is unknown geometry. Never reuse a previous list of visible rows.
export function measuredWindow(count, offset, strip, measure) {
  const top = offset - 2, bottom = offset + strip + 2
  let lo = 0, hi = count, left, right, rightIndex
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    let i = mid, bar = measure(i)
    while (bar === false && ++i < hi) bar = measure(i)
    if (i === hi) { hi = mid; continue }
    if (!bar || left?.bottom > bar.top || right?.top < bar.bottom) return null
    if (bar.bottom < top) { lo = i + 1; left = bar }
    else { hi = mid; right = bar; rightIndex = i }
  }
  const rows = []
  if (rightIndex == null) return null
  for (let i = rightIndex; i < count; i++) {
    const bar = i === rightIndex ? right : measure(i)
    if (bar === false) continue
    if (!bar || left?.bottom > bar.top) return null
    if (bar.top > bottom) break
    rows.push({ bar })
    left = bar
  }
  return rows.length ? { top, bottom, rows } : null
}

// Blocks are keyed by source row, not visible bar. A hidden row becoming
// visible only invalidates its block and suffix, including the hit index.
export function drawingIndex(rows) {
  const bars = [], blocks = []
  let page, previous
  function refresh(items, first = 0) {
    const start = Math.min(blocks.length, Math.floor(Math.min(first, items.length) / 64))
    blocks.length = start
    const prefix = blocks.at(-1)
    bars.length = prefix?.end ?? 0
    if (page && page.last >= bars.length) page.paths = null
    let maxBottom = prefix?.maxBottom ?? -Infinity, flat = prefix?.flat ?? true
    for (let i = start * 64; i < items.length;) {
      const block = { first: bars.length, top: Infinity, bottom: -Infinity }
      const until = Math.min(i + 64, items.length)
      for (; i < until; i++) {
        const bar = items[i].bar
        if (bar === false) continue
        if (!bar) { flat = false; continue }
        if (bar.top < maxBottom) flat = false
        maxBottom = Math.max(maxBottom, bar.bottom)
        block.top = Math.min(block.top, bar.top)
        block.bottom = Math.max(block.bottom, bar.bottom)
        bars.push(bar)
      }
      if (page?.paths && block.bottom >= page.top && block.top <= page.bottom) page.paths = null
      blocks.push({ ...block, end: bars.length, maxBottom, flat })
    }
  }
  function paths(offset, strip, live = false) {
    const delta = offset - previous
    previous = offset
    const inside = page && strip === page.strip && offset >= page.top && offset + strip <= page.bottom
    if (inside && page.paths) return page.paths
    // Keep the original symmetric window for Ctrl and ordinary scrolling.
    // Bias overscan towards motion. At strip-sized jumps sending two more
    // strips to the SVG parser each frame costs more than it can save.
    const fast = live && Math.abs(delta) >= strip
    const pad = fast ? 2 : strip
    const bias = live && !fast && delta ? Math.sign(delta) * (strip - 2) : 0
    // A streaming row can invalidate the page's data without invalidating
    // its bounds. Avoid rebasing all the unchanged lanes on a small move.
    const top = live && inside ? page.top : offset - pad + bias
    const bottom = live && inside ? page.bottom : offset + strip + pad + bias
    const lanes = [[], [], []]
    // Prefix maxima retain a tall row even across many complete blocks.
    let lo = 0, hi = blocks.length, last = -1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (blocks[mid].maxBottom < top) lo = mid + 1
      else hi = mid
    }
    const flat = blocks.at(-1)?.flat
    for (let b = lo; b < blocks.length; b++) {
      const block = blocks[b]
      // A run of masked seats has no top; it says nothing about later rows.
      if (block.first === block.end) continue
      if (flat && block.top > bottom) break
      if (block.bottom < top || block.top > bottom) continue
      for (let i = block.first; i < block.end; i++) {
        const bar = bars[i]
        if (bar.bottom >= top && bar.top <= bottom) { lanes[bar.lane].push(bar.path); last = i }
      }
    }
    page = { top, bottom, strip, last, paths: lanes.map(parts => parts.join('')) }
    return page.paths
  }
  refresh(rows, 0)
  return { bars, refresh, paths, get flat() { return blocks.at(-1)?.flat },
    get origin() { return page.top }, shift(offset) { return page.top - offset } }
}

// A single, disposable next-frame batch. Scroll never upgrades to layout
// work unless a real geometry or row change was delivered as well.
export function batch(schedule, cancel, draw) {
  let frame = null, first = Infinity, structure = false, stopped = false
  const flush = () => {
    if (stopped) return
    const dirty = first, changed = structure
    frame = null; first = Infinity; structure = false
    draw(dirty, changed)
  }
  return {
    request(index = Infinity, changed = false) {
      if (stopped) return
      first = Math.min(first, index)
      structure ||= changed
      if (frame === null) frame = schedule(flush)
    },
    dispose() {
      stopped = true
      if (frame !== null) cancel(frame)
      frame = null
    },
  }
}
