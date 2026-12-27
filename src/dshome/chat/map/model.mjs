// CSS pixels throughout. The sticky footer reduces the area a reader sees,
// not the browser's scroll range. Mixing these two heights loses the tail.
const clamp = (n, max) => Math.max(0, Math.min(n, max));
export function geometry(height, total, composer) {
  if (![height, total, composer].every(Number.isFinite) || height <= 0 || total < height || composer < 0) return null;
  const view = height - composer;
  const band = Math.min(760, view - 16);
  if (band < 48) return null;
  const range = total - height;
  const thumb = Math.max(24, band * 0.08);
  const scale = thumb / view;
  const picture = thumb + range * scale;
  const strip = Math.min(band, picture);
  return { view, range, scale, thumb, picture, strip, travel: strip - thumb };
}

export function position(map, scrollTop) {
  const ratio = map.range ? clamp(scrollTop / map.range, 1) : 0;
  return { top: ratio * map.travel, offset: ratio * (map.picture - map.strip), percent: Math.round(100 * ratio) };
}

// Click uses local picture coordinates. Capturing the thumb is deliberately
// different: its entire travel always reaches both ends of the loaded range.
export function jump(map, offset, y) {
  return clamp((offset + y - map.thumb / 2) / map.scale, map.range);
}
export function scrub(map, y, grab) {
  return map.travel > 0 ? map.range * clamp((y - grab) / map.travel, 1) : 0;
}

export function wheelPixels(event, page, line) {
  if (event.ctrlKey || event.metaKey || !Number.isFinite(event.deltaY)) return 0;
  const unit = event.deltaMode === 1 ? (line > 0 ? line : 16) : event.deltaMode === 2 ? page : 1;
  const delta = event.deltaY * unit;
  return unit > 0 && Number.isFinite(delta) ? delta : 0;
}
export function keyTarget(key, top, { view, range }) {
  switch (key) {
    case 'Home': return 0;
    case 'End': return range;
    case 'ArrowUp': case 'ArrowLeft': return clamp(top - 40, range);
    case 'ArrowDown': case 'ArrowRight': return clamp(top + 40, range);
    case 'PageUp': return clamp(top - view, range);
    case 'PageDown': return clamp(top + view, range);
    default: return null;
  }
}

// Labels are a closed set: no prompt, tool name, key or output ever enters
// the map, tooltip, accessibility tree or a persistent cache.
export function category(kind, part) {
  if (kind === 'user' || kind === 'steering') return 'mapYou';
  if (kind === 'assistant-step') return part === 'reasoning' ? 'mapThinking' : 'mapAnswer';
  if (kind === 'tool-call') return 'mapTool';
  return 'mapActivity';
}

// The rc.5 chat column and open process groups are ordered stacks. Search the
// actual row boxes, skipping hidden/empty seats (which can have top=0). A
// tall item crossing the top boundary must still enter the drawing.
export function windowRows(items, top, bottom, measure, visit) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    let i = mid, rect;
    while (i < hi && !(rect = measure(items[i]))) i++;
    if (rect && rect.bottom < top) lo = i + 1;
    else hi = mid;
  }
  for (let i = lo; i < items.length; i++) {
    const rect = measure(items[i]);
    if (!rect) continue;
    if (rect.top > bottom) break;
    if (rect.bottom >= top) visit(items[i], rect);
  }
}

export function locationText(t, map, marks, position, pointer) {
  const y = position.offset + (pointer ?? position.top + map.thumb / 2);
  const mark = marks.findLast(bar => bar.top <= y && bar.bottom >= y);
  const name = mark ? (mark.turn ? `${t('mapTurn')} ${mark.turn} · ` : '') + t(mark.label) : '';
  if (pointer != null) return name;
  if (!map.range) return t('mapFits');
  return `${t('mapScroll')} ${position.percent}%` + (name ? ' · ' + name : '');
}
