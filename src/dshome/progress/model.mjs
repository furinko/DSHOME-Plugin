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
export function project(row, map, width) {
  if (!row || !(width > 6) || !(row.height > 0) || !Number.isFinite(row.top + row.height)) return null
  const top = Math.max(0, row.top * map.scale)
  const bottom = Math.min(map.picture, (row.top + row.height) * map.scale)
  if (bottom <= top) return null
  const mine = row.label === 'mapYou'
  const lane = mine ? 2 : row.label === 'mapAnswer' ? 1 : 0
  const w = Math.max(6, Math.min(width * 0.68, width * (mine ? 0.62 : 0.9) * (0.35 + row.height / 1200)))
  const h = Math.max(1, bottom - top - 1)
  const radius = Math.min(2, h / 2)
  const x = mine ? width - w - 2 : 2
  const r = px(radius), dx = px(w - 2 * radius), dy = px(h - 2 * radius)
  const path = `M${px(x + radius)} ${px(top)}h${dx}q${r} 0 ${r} ${r}v${dy}q0 ${r} ${-r} ${r}` +
    `h${-dx}q${-r} 0 ${-r} ${-r}v${-dy}q0 ${-r} ${r} ${-r}Z`
  return { lane, path, top, bottom: top + h, label: row.label, turn: row.turn }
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
