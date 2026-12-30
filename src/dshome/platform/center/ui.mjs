const controls = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,a[href],[tabindex="0"]';

export function rememberFocus(memory, id, node) {
  if (!node || node === node.ownerDocument.body) return;
  const anchor = node.dataset.whaleFocus;
  // Hidden desks can fire selection events while React reconciles their text.
  if (!node.getClientRects().length) return;
  memory.set(id, { node, anchor, top: node.scrollTop, left: node.scrollLeft,
    selection: typeof node.selectionStart === 'number' ? [node.selectionStart, node.selectionEnd, node.selectionDirection] : null });
}

export function detachFocus(memory) {
  for (const [id, { node, ...bookmark }] of memory) {
    if (bookmark.anchor) memory.set(id, bookmark);
    else memory.delete(id);
  }
}

export function restoreFocus(memory, id, fallback, root) {
  if (!fallback || !fallback.getClientRects().length) return;
  const doc = root.ownerDocument;
  if (doc.activeElement && doc.activeElement !== doc.body && !root.contains(doc.activeElement)) return;
  const entry = memory.get(id);
  let node = entry?.node;
  // Never interpolate a project or record name into a selector. The bookmark
  // includes instance + project + record, so a rebinding cannot match by title.
  if (entry?.anchor && (!node?.isConnected || node.dataset.whaleFocus !== entry.anchor)) {
    node = [...fallback.querySelectorAll('[data-whale-focus]')].find(n => n.dataset.whaleFocus === entry.anchor);
  }
  if (!node || node.disabled || !fallback.contains(node) || !node.getClientRects().length) {
    fallback.focus({ preventScroll: true });
    return;
  }
  const { selection, top, left } = entry;
  node.focus({ preventScroll: true });
  if (selection && typeof node.selectionStart === 'number') node.setSelectionRange(...selection);
  node.scrollTop = top;
  node.scrollLeft = left;
  rememberFocus(memory, id, node);
}

export function projectNames(state) {
  const values = [...(Array.isArray(state.prefs.projects) ? state.prefs.projects : []),
    ...state.spaces.map(s => s.project), ...state.boards.flatMap(b => [b.project, ...b.instances.map(m => m.project)])];
  return [...new Set(values.filter(v => typeof v === 'string' && v.trim()))];
}

export function createUi(React) {
  const h = React.createElement;
  const el = (tag, className, ...children) => h(tag, { className: 'whc-' + className }, ...children);
  const row = (...items) => el('div', 'row', ...items);
  const note = (...items) => el('p', 'note', ...items);
  const button = (label, onClick, variant = '', props = {}) => h('button', {
    type: 'button', className: 'whc-btn ' + variant, onClick, ...props,
  }, label);
  const field = (label, child) => el('label', 'field', h('span', null, label), child);
  const input = (value, change, props = {}) => h('input', { className: 'whc-input', value, onChange: e => change(e.target.value), ...props });
  const select = (value, choices, change, props = {}) => h('select', { className: 'whc-input', value, onChange: e => change(e.target.value), ...props },
    choices.map(([key, label]) => h('option', { key, value: key }, label)));
  const check = (label, checked, toggle) => el('label', 'check', h('input', { type: 'checkbox', checked, onChange: e => toggle(e.target.checked) }), label);
  const icon = (symbol, title, fn, props) => button(symbol, fn, 'icon', { title, 'aria-label': title, ...props });
  function Project({ label, state, value, change, t }) {
    const id = React.useId();
    const mode = value === null ? 'inherit' : value === '' ? 'none' : 'name';
    return el('div', 'project', field(label, select(mode, [['inherit', t('Inherit')], ['none', t('None')], ['name', t('Specify')]],
      v => change(v === 'inherit' ? null : v === 'none' ? '' : ' '))),
    mode === 'name' && field(t('ProjectName'), input(value === ' ' ? '' : value, v => change(v || ' '), { list: id, maxLength: 80 })),
    h('datalist', { id }, projectNames(state).map(name => h('option', { key: name, value: name }))));
  }
  function Layer({ title, onClose, t, children, assistant, busy, chat, bookmark, describedBy }) {
    const modal = React.useRef(null);
    const titleId = React.useId();
    const capture = event => {
      if (event.target.dataset.whaleFocus) rememberFocus(bookmark.focus, 'field', event.target);
    };
    React.useLayoutEffect(() => {
      const box = modal.current;
      const previous = box.ownerDocument.activeElement;
      const root = box.closest('.whc-root');
      box.scrollTop = bookmark.scroll;
      if (!previous || previous === box.ownerDocument.body || root.contains(previous)) {
        if (bookmark.focus.has('field')) restoreFocus(bookmark.focus, 'field', box, root);
        else (box.querySelector('[data-first]') || box.querySelector('input:not(:disabled),textarea:not(:disabled)') || box)
          .focus({ preventScroll: true });
      }
      return () => {
        bookmark.scroll = box.scrollTop;
        const active = box.ownerDocument.activeElement;
        // Removing the focused dialog moves focus to <body> before layout cleanups;
        // restore the opener in that case and whenever focus is still inside the sheet.
        if (previous?.isConnected && root.contains(previous) && (!active || active === box.ownerDocument.body || box.contains(active))) {
          previous.focus({ preventScroll: true });
        }
        detachFocus(bookmark.focus);
      };
    }, [bookmark]);
    const keys = event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.stopPropagation(); event.preventDefault();
        if (!busy) onClose();
      }
      if (event.key !== 'Tab') return;
      const nodes = [...modal.current.querySelectorAll(controls)].filter(n => n.getClientRects().length);
      const target = event.shiftKey ? nodes.at(-1) : nodes[0];
      if (!nodes.includes(event.target) || event.target === (event.shiftKey ? nodes[0] : nodes.at(-1))) {
        event.preventDefault(); (target || modal.current).focus();
      }
    };
    return el('div', 'shade', h('section', { role: 'dialog', 'aria-modal': true, 'aria-label': title,
      'aria-labelledby': titleId, ...(describedBy ? { 'aria-describedby': describedBy } : {}), tabIndex: -1,
      className: 'whc-sheet' + (assistant ? ' whc-ai' : ''), ref: modal, onKeyDown: keys,
      onSelectCapture: capture, onBlurCapture: capture, onFocusCapture: capture },
    assistant ? chat : el('header', 'cap', h('h2', { id: titleId }, title), chat, icon('×', t('Close'), onClose, { disabled: busy })), children));
  }
  function Tide() {
    const waves = [
      'M20 156 C90 148 140 128 205 124 C270 120 330 96 450 78',
      'M20 144 C95 132 155 112 225 108 C295 104 350 86 450 66',
      'M20 132 C105 118 165 98 238 94 C310 90 362 74 450 55',
      'M20 120 C112 104 178 86 252 81 C322 76 372 62 450 44',
      'M20 108 C118 92 190 74 265 70 C334 66 384 50 450 34',
    ];
    return h('svg', { viewBox: '0 0 460 190', preserveAspectRatio: 'xMaxYMid meet', className: 'whc-tide', 'aria-hidden': true },
      h('defs', null,
        h('linearGradient', { id: 'whc-tide-fade', gradientUnits: 'userSpaceOnUse', x1: 20, y1: 0, x2: 440, y2: 0 },
          h('stop', { offset: 0, stopColor: 'currentColor', stopOpacity: 0 }),
          h('stop', { offset: .42, stopColor: 'currentColor', stopOpacity: .36 }),
          h('stop', { offset: 1, stopColor: 'currentColor', stopOpacity: .74 }))),
      ...waves.map((d, i) => h('path', { key: i, d, fill: 'none', stroke: 'url(#whc-tide-fade)', strokeWidth: 1.3, strokeLinecap: 'round' })),
      h('circle', { cx: 348, cy: 76, r: 42, fill: 'none', stroke: 'currentColor', strokeWidth: 1.1, opacity: .22 }),
      h('path', { d: 'M348 34 A42 42 0 0 1 390 76', fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', opacity: .4 }),
      h('path', { d: 'M322 48 A34 34 0 1 0 376 106', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', opacity: .26 }),
      h('circle', { cx: 286, cy: 28, r: 1.8, fill: 'currentColor', opacity: .32 }),
      h('circle', { cx: 412, cy: 128, r: 1.6, fill: 'currentColor', opacity: .28 }));
  }
  function Cover({ app }) {
    return el('div', 'cover', app.modules.slice(0, 4).map(m => h('div', { className: 'whc-mini ' + m.kind, key: m.key },
      h('span', null, m.title), h('i'), h('i'), h('i'))));
  }
  return { h, el, row, note, button, icon, input, select, field, check, Project, Layer, Tide, Cover };
}
