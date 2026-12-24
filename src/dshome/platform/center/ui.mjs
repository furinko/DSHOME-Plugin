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
        if (previous?.isConnected && root.contains(previous) && box.contains(box.ownerDocument.activeElement)) previous.focus({ preventScroll: true });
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
    assistant ? chat : el('header', 'cap', h('h2', { id: titleId }, title), chat, icon('×', t('Cancel'), onClose, { disabled: busy })), children));
  }
  function Mark() {
    return h('svg', { viewBox: '0 0 48 40', className: 'whc-mark', 'aria-hidden': true },
      h('path', { fill: 'currentColor', d: 'M4 22c4-12 12-16 23-11 4 2 6 6 10 4 2-1-1-6 1-10 5 3 6 7 5 10l4-1c-1 8-6 9-10 10C30 38 9 37 4 25Q2 24 4 22Z' }),
      h('circle', { cx: 13, cy: 19, r: 1.7, fill: 'var(--whc-card)' }),
      h('path', { d: 'M6 25q8 5 17 0M17 6l-2-3m6 3 3-4', stroke: 'var(--whc-card)', strokeWidth: 2, fill: 'none', strokeLinecap: 'round' }));
  }
  function Tide() {
    return h('svg', { viewBox: '0 0 460 190', preserveAspectRatio: 'xMaxYMax meet', className: 'whc-tide', 'aria-hidden': true },
      h('circle', { cx: 300, cy: 85, r: 68, fill: 'currentColor', opacity: .1 }),
      ...[0, 1, 2].map(i => h('path', { key: i, opacity: .12 + .05 * i, fill: 'currentColor', transform: `translate(0 ${i * 22})`,
        d: 'M0 173Q84 165 156 116T310 110Q385 145 460 53V190H0Z' })),
      h('path', { d: 'M223 125q17-30 49-19c27 10 39 10 56-12-7-13-4-25 4-33l7 16q8-7 25-4-7 18-25 20-29 68-116 32Z', fill: 'currentColor', opacity: .72 }),
      h('path', { d: 'M246 90q-3-16-20-12m25 12q4-21 20-18M155 48q6-2 10 4 4-8 14-7M190 28q6-2 9 3 3-6 12-7', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', fill: 'none', opacity: .56 }));
  }
  function Cover({ app }) {
    return el('div', 'cover', app.modules.slice(0, 4).map(m => h('div', { className: 'whc-mini ' + m.kind, key: m.key },
      h('span', null, m.title), h('i'), h('i'), h('i'))));
  }
  return { h, el, row, note, button, icon, input, select, field, check, Project, Layer, Mark, Tide, Cover };
}
