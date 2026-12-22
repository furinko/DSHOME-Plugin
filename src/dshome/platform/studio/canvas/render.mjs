import { validateCanvas } from './index.mjs';

// Geometry is evaluated before rendering. Only an explicit, validated list of
// properties is projected to SVG. A bound cell never becomes markup or paint.
function brief(value, max = 96) {
  if (value == null) return '—';
  const text = String(value).slice(0, max + 2).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');
  return text.length <= max ? text : `${text.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…`;
}
function paint(binding, row, fallback) {
  if (!binding) return fallback;
  if (typeof binding === 'string') return binding;
  const value = row[binding.field];
  return binding.cases.find(pair => pair.value === value)?.color ?? binding.fallback;
}
function title(binding, row) {
  if (typeof binding === 'string') return binding;
  return `${binding.prefix ?? ''}${brief(row[binding.field], binding.maxChars)}${binding.suffix ?? ''}`;
}
function domains(config, table, rows) {
  const fields = new Map();
  for (const mark of config.marks) for (const binding of Object.values(mark)) {
    if (!binding?.range || binding.domain !== undefined || fields.has(binding.field)) continue;
    const date = table.fields.find(f => f.key === binding.field).type === 'date';
    const read = row => {
      const value = row[binding.field];
      return date && value != null ? Date.parse(value) : value;
    };
    let low = Infinity, high = -Infinity;
    for (const row of rows) {
      const value = read(row);
      if (!Number.isFinite(value)) continue;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    fields.set(binding.field, [low, high]);
  }
  return fields;
}
function coordinate(binding, row, index, scales) {
  if (typeof binding === 'number') return binding;
  if (binding.range) {
    const asNumber = v => typeof v === 'string' ? Date.parse(v) : v;
    const value = asNumber(row[binding.field]);
    if (!Number.isFinite(value)) return null;
    const [low, high] = binding.domain ? binding.domain.map(asNumber) : scales.get(binding.field);
    const fraction = low === high ? 0.5 : Number.isFinite(high - low)
      ? (value - low) / (high - low) : (value / 2 - low / 2) / (high / 2 - low / 2);
    const [first, last] = binding.range;
    return first + fraction * (last - first);
  }
  const value = binding.field ? row[binding.field] : index[binding.index];
  return Number.isFinite(value) ? value * (binding.scale ?? 1) + (binding.offset ?? 0) : null;
}
function geometry(mark, row, index, scales) {
  const result = {};
  for (const k of ['x', 'y', 'x2', 'y2', 'r', 'width', 'height']) {
    if (mark[k] === undefined) continue;
    const n = coordinate(mark[k], row, index, scales);
    if (!Number.isFinite(n) || Math.abs(n) > 16384 || (['width', 'height', 'r'].includes(k) && n <= 0)) return null;
    result[k] = n;
  }
  const { x, y, r } = result;
  switch (mark.type) {
    case 'circle': return { cx: x, cy: y, r };
    case 'diamond': return { points: `${x},${y - r} ${x + r},${y} ${x},${y + r} ${x - r},${y}` };
    case 'rect': return { ...result, rx: mark.radius ?? 0 };
    case 'text': return { x, y, fontSize: mark.size ?? 14, textAnchor: mark.anchor ?? 'start' };
    case 'line': return result;
  }
}

// Called only with checked config. Extents intentionally use all filtered rows,
// so navigating across pages cannot rescale a graph to a different domain.
function drawPage(config, table, rows, selected, requested = 0) {
  const { pageSize = 64, columns = 1 } = config;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pages - 1, Math.max(0, Number.isInteger(requested) ? requested : 0));
  const items = rows.slice(page * pageSize, (page + 1) * pageSize);
  const scales = domains(config, table, rows);
  const shapes = [];
  let skipped = 0;
  for (const [layer, mark] of config.marks.entries()) {
    const fixed = mark.repeat === 'once';
    const clickable = !fixed && !mark.passThrough;
    for (let i = 0; i < (fixed ? 1 : items.length); ++i) {
      const row = fixed ? null : items[i];
      const active = !fixed && row._id === selected?._id;
      if (mark.repeat === 'selected' && !active) continue;
      const position = geometry(mark, row, { item: i, column: i % columns, row: Math.floor(i / columns) }, scales);
      if (position === null) { skipped++; continue; }
      const tag = mark.type === 'diamond' ? 'polygon' : mark.type;
      const line = tag === 'line', text = tag === 'text';
      const fill = paint(mark.fill, row, text ? 'currentColor' : '#19847C');
      const stroke = paint(mark.stroke, row, line ? fill : 'none');
      const attrs = { ...position, fill, stroke, strokeWidth: mark.strokeWidth ?? (line ? 2 : 1), opacity: mark.opacity ?? 1 };
      const event = !clickable ? null : mark.action ? { type: 'run', key: mark.action, id: row._id }
        : { type: 'select', table: table.key, id: row._id };
      shapes.push({ tag, attrs, layer, item: i, active, event, text: text ? title(mark.text, row) : null });
    }
  }
  return { page, pages, items, shapes, skipped };
}

export function canvasPage(view, table, rows, selected, requested = 0) {
  return drawPage(validateCanvas(view, table), table, rows, selected, requested);
}

export function createCanvas(React) {
  const { createElement: h, useMemo, useState } = React;
  const tools = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', fontSize: '0.875em' };
  return function Canvas({ view, definition, table, rows, selected, dispatch, locale, readOnly, canRun, units = {} }) {
    const en = locale === 'en';
    const [navigation, navigate] = useState(null);
    const [zoom, setZoom] = useState(false);
    const config = useMemo(() => validateCanvas(view, table), [view, table]);
    const { width, height, pageSize = 64 } = config;
    const selectedId = selected?._id;
    const requested = navigation && navigation.key === view.key && selectedId === navigation.selectedId
      ? navigation.page : Math.floor(rows.findIndex(row => row._id === selectedId) / pageSize);
    const { page, pages, items, shapes, skipped } = useMemo(() => drawPage(config, table, rows, selected, requested),
      [config, table, rows, selected, requested]);
    const labelField = view.labelField ?? table.primary ?? table.fields[0].key;
    const name = row => brief(row[labelField] ?? row._id, 64);
    const bound = new Set(config.marks.flatMap(mark => Object.values(mark).map(binding => binding?.field)));
    const labels = table.fields.filter(f => f.key !== labelField && bound.has(f.key)).slice(0, 6);
    const descriptions = items.map(row => [name(row), ...labels.map(f =>
      `${f.label}: ${brief(row[f.key], 48)}${units[f.key] ?? f.unit ?? ''}`)].join(' · '));
    const actions = new Map((definition.actions ?? []).map(a => [a.key, a.label]));
    const choose = id => dispatch({ type: 'select', table: table.key, id });
    const go = next => navigate({ page: next, key: view.key, selectedId });
    const button = (text, onClick, disabled) => h('button', { type: 'button', onClick, disabled }, text);
    // Keyboard users have the same operations through a native row picker and
    // one button per distinct action, not thousands of repeated SVG tab stops.
    const actionKeys = new Set();
    const blocked = (key, id) => !!readOnly || (canRun && !canRun(key, id));
    const draw = ({ attrs, tag, layer, item, active, text, event }) => {
      const run = event?.type === 'run';
      if (run && active) actionKeys.add(event.key);
      const disabled = !event || (run && blocked(event.key, event.id));
      const hint = event && `${run ? actions.get(event.key) + ' · ' : ''}${descriptions[item]}`;
      const props = { ...attrs, key: `${layer}:${item}`,
        style: { cursor: disabled ? (event ? 'not-allowed' : undefined) : 'pointer', pointerEvents: !event ? 'none' : undefined,
          fontWeight: tag === 'text' && active ? 700 : undefined },
        onClick: disabled ? undefined : () => dispatch(event) };
      const node = h(tag, props, hint && h('title', null, hint), text);
      if (!active || tag === 'text') return node;
      const ring = { ...attrs, pointerEvents: 'none', fill: 'none', opacity: 1, stroke: 'currentColor',
        strokeDasharray: '4 3', strokeWidth: attrs.strokeWidth + 3 };
      return h('g', { key: props.key }, h(tag, ring), node);
    };
    const current = items.findIndex(row => row._id === selectedId);
    const title = view.title;
    return h('div', { style: { display: 'grid', minWidth: 0, gap: '8px', gridTemplateColumns: 'minmax(0,1fr)' } },
      h('div', { style: tools },
        pages > 1 && button(en ? 'Previous' : '上一页', () => go(page - 1), page <= 0),
        pages > 1 && h('span', { role: 'status' }, `${page + 1} / ${pages}`),
        pages > 1 && button(en ? 'Next' : '下一页', () => go(page + 1), page + 1 >= pages),
        items.length > 0 && h('select', { 'aria-label': `${title} · ${en ? 'Select row' : '选择记录'}`, style: { maxWidth: '100%' },
          value: current < 0 ? '' : String(current), onChange: e => { const row = items[Number(e.target.value)]; if (row) choose(row._id); } },
          current < 0 && h('option', { value: '', disabled: true }, en ? 'Select row' : '选择记录'),
          items.map((row, i) => h('option', { key: row._id, value: i }, `${page * pageSize + i + 1} · ${name(row)}`))),
        button(zoom ? (en ? 'Fit' : '适应宽度') : (en ? 'Original size' : '原始大小'), () => setZoom(v => !v), false)),
      h('div', { style: { overflow: 'auto', maxHeight: '68vh', borderRadius: '8px' } },
        h('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title,
          style: { display: 'block', width: zoom ? `${width}px` : '100%', maxWidth: zoom ? 'none' : `${width}px`, height: 'auto', margin: 'auto' } },
          h('title', null, title), shapes.map(draw))),
      h('div', { style: tools },
        h('span', { role: 'status', style: { overflowWrap: 'anywhere' } }, !rows.length ? (en ? 'No records' : '暂无记录') : descriptions[current]),
        ...[...actionKeys].map(key => h('button', { type: 'button', key, disabled: blocked(key, selectedId),
          onClick: () => dispatch({ type: 'run', key, id: selectedId }) }, actions.get(key))),
        skipped > 0 && h('span', { role: 'status' }, en ? `${skipped} marks omitted (missing or invalid geometry)` : `${skipped} 个图形因坐标或尺寸缺失或无效未显示`)));
  };
}
