// Small outline glyphs share the weight and 24-unit grid of the studio header.
const paths = {
  files: 'M3 7V5h7l3 3h8v12H3zM3 10h18',
  file: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h4',
  note: 'M4 4h16v11l-5 5H4zM15 20v-5h5M8 10h6M11 7v6',
  terminal: 'M3 5h18v14H3zM7 9l3 3-3 3M13 15h4',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18',
  layout: 'M3 4h18v16H3zM3 9h18M9 9v11',
  save: 'M4 3h12l4 4v14H4zM8 3v6h7V3M8 21v-7h8v7',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  up: 'M12 20V4M6 10l6-6 6 6', down: 'M12 4v16m-6-6 6 6 6-6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  refresh: 'M20 6v6h-6M4 18v-6h6M5 8a8 8 0 0 1 15 4M4 12a8 8 0 0 0 15 4',
  compare: 'M8 4H3v16h5M16 4h5v16h-5M8 12h8M13 9l3 3-3 3',
  close: 'M6 6l12 12M6 18 18 6',
  back: 'M20 12H4M10 6l-6 6 6 6',
  more: 'M5 12h.4m6.6 0h.4m6.6 0h.4',
};

export const composing = event => event.isComposing || event.nativeEvent?.isComposing ||
  event.keyCode === 229 || event.nativeEvent?.keyCode === 229;

// Move only focus; Enter/Space remain native activation. In particular, arrow
// navigation never starts discovery, opens a file or selects another draft.
export function moveButton(e, vertical = false) {
  if (composing(e) || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
      e.target.parentElement !== e.currentTarget) return;
  const target = e.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? e.target.previousElementSibling
    : e.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? e.target.nextElementSibling
    : e.key === 'Home' ? e.currentTarget.firstElementChild
    : e.key === 'End' ? e.currentTarget.lastElementChild : null;
  if (target && !target.disabled) { e.preventDefault(); e.stopPropagation(); target.focus(); }
}

export function controls(h, tr) {
  function icon(name, size = 16) {
    return h('svg', { 'aria-hidden': true, focusable: false, width: size, height: size, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: paths[name] }));
  }
  function button(word, glyph, onClick, props = {}, compact = false) {
    const label = tr(word);
    return h('button', { type: 'button', title: label, 'aria-label': label, onClick, ...props },
      glyph && icon(glyph), typeof compact === 'string'
        ? [h('span', { key: 'full', className: 'ws-full' }, label),
          h('span', { key: 'short', className: 'ws-short' }, tr(compact))]
        : !compact && label);
  }
  return { icon, button };
}

// A browser download is a request for a copy, not proof of a save.
export function download(node, name, text, report, receipt = 'exported') {
  try {
    const a = node.ownerDocument.createElement('a');
    a.download = name;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.href = url;
    try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    report(receipt);
  } catch { report('downloadFailed', true); }
}
