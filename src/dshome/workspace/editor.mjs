import { documentMatches } from '../../workbench/editor-tools.mjs';
import { textareaProjection } from '../../workbench/textarea.mjs';
import { canSave, unsaved } from './model.mjs';
import { download } from './controls.mjs';

// A delayed read needs both its original ticket and the user's focus. A missing
// trigger is never permission to steal focus from the scene or native composer.
export function shouldFocus(request, origin, activeElement) {
  return request?.direct === true || (!!request?.source && request.source === origin?.source &&
    !!origin.trigger && origin.trigger === activeElement);
}

export function createEditor(React, tr, { button, icon }) {
  const { createElement: h, useRef, useState, useMemo, useLayoutEffect } = React;
  const title = doc => doc.path || `${tr('note')} ${doc.note}`;

  function Document({ store, doc, wrap, discard, focus, origin }) {
    const { id, path, text, disk, blocked } = doc;
    const editor = useRef(null), search = useRef(null), cancel = useRef(null);
    const [query, setQuery] = useState('');
    const display = useMemo(() => textareaProjection(text.replace(/^\uFEFF/, '')).text, [text]);
    const matches = useMemo(() => documentMatches(display, query), [display, query]);
    useLayoutEffect(() => {
      const node = editor.current;
      if (shouldFocus(focus, origin, node.ownerDocument.activeElement)) node.focus();
    }, [focus, origin]);
    useLayoutEffect(() => { if (discard) cancel.current.focus(); }, [discard]);
    const copy = () => {
      const name = path ? `${path.split('/').at(-1)}.txt` : `note-${doc.note}.txt`;
      download(editor.current, name, text, store.report);
    };
    function find(backwards) {
      const input = editor.current;
      const match = backwards
        ? matches.findLast(item => item.end <= input.selectionStart) ?? matches.at(-1)
        : matches.find(item => item.start >= input.selectionEnd) ?? matches[0];
      if (!match) return;
      input.focus();
      input.setSelectionRange(match.start, match.end);
    }
    const shortcut = event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && discard) {
        event.preventDefault(); event.stopPropagation(); store.cancelClose(); editor.current.focus(); return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'f' && key !== 's') return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'f') { search.current.focus(); search.current.select(); }
      else if (!path || doc.readOnly) copy();
      else if (canSave(doc)) void store.save(id);
    };
    const status = doc.saving ? 'saving' : unsaved(doc) ? 'dirty' : doc.saved ? 'saved' : path ? 'clean' : 'memory';
    const resume = () => store.resumeDocument(id);
    return h('div', { className: 'ws-document', onKeyDown: shortcut,
      onFocusCapture: resume, onPointerDownCapture: resume, onSelectCapture: resume },
      h('div', { className: 'ws-row ws-path' },
        h('span', { title: title(doc), className: 'ws-ellipsis', dir: 'auto' }, title(doc)),
        h('small', { 'aria-live': 'polite', 'data-dirty': unsaved(doc) }, tr(status)),
        button('close', 'close', () => store.close(id), { disabled: doc.saving || doc.comparing }, true)),
      discard && h('div', { className: 'ws-row ws-banner', role: 'alert' }, tr('confirm'),
        button('cancel', null, () => { store.cancelClose(); editor.current.focus(); }, { ref: cancel }),
        button('discard', 'close', () => store.close(id, doc))),
      blocked && h('div', { className: 'ws-row ws-banner', role: 'alert' }, tr(blocked),
        !disk && button('compare', 'compare', () => store.compare(id), { disabled: doc.comparing })),
      doc.saveError && h('div', { role: 'alert', className: 'ws-banner' }, `${tr('saveFailed')} · ${tr(doc.saveError)}`),
      doc.readOnly && !doc.saveError && h('small', { className: 'ws-hint' }, tr('READ_ONLY')),
      h('div', { className: 'ws-row ws-tools' },
        h('div', { className: 'ws-row ws-find' },
          h('input', { type: 'search', ref: search, placeholder: tr('find'), 'aria-label': tr('find'),
            'aria-keyshortcuts': 'Control+F Meta+F', maxLength: 256, value: query,
            onChange: event => setQuery(event.target.value), onKeyDown: event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); find(event.shiftKey); }
            } }),
          query && h('small', { 'aria-live': 'polite' }, matches.length, matches.length === 10000 && '+'),
          button('previous', 'up', () => find(true), { disabled: !matches.length }, true),
          button('next', 'down', () => find(false), { disabled: !matches.length }, true)),
        path && !blocked && button('compare', 'compare', () => store.compare(id), { disabled: doc.saving || doc.comparing }, true),
        button(path ? 'copy' : 'exportNote', 'download', copy, { className: !path ? 'ws-primary' : '' }, !!path && !doc.readOnly),
        path && !doc.readOnly && button('save', 'save', () => store.save(id), {
          className: 'ws-primary', 'aria-keyshortcuts': 'Control+S Meta+S', disabled: !canSave(doc) })),
      disk && h('div', { className: 'ws-compare' },
        h('strong', null, tr('disk')),
        h('textarea', { readOnly: true, value: disk.text, 'aria-label': tr('disk'), rows: 5, spellCheck: false }),
        h('div', { className: 'ws-row' },
          unsaved(doc) ? button('keep', null, () => store.resolve(id, disk, 'keep'))
            : button('reload', 'refresh', () => store.resolve(id, disk, 'reload')),
          button('cancel', null, () => store.resolve(id, disk, 'cancel')))),
      h('textarea', { ref: editor, className: 'ws-text', value: display, spellCheck: false, autoCapitalize: 'off',
        autoComplete: 'off', 'aria-label': `${tr('editor')} · ${title(doc)}`, wrap: wrap ? 'soft' : 'off',
        onChange: event => store.edit(id, event.target.value) }),
      h('small', { className: 'ws-hint' }, tr('privacy')));
  }

  return function Editor({ store, state, focus, origin }) {
    const doc = state.tabs.find(tab => tab.id === state.selected);
    const active = useRef(null);
    useLayoutEffect(() => {
      const item = active.current;
      if (!item) return;
      const row = item.parentElement;
      if (item.offsetLeft < row.scrollLeft) row.scrollLeft = item.offsetLeft;
      else if (item.offsetLeft + item.offsetWidth > row.scrollLeft + row.clientWidth)
        row.scrollLeft = item.offsetLeft + item.offsetWidth - row.clientWidth;
    }, [doc?.id]);
    if (!doc) return null;
    return h('section', { className: 'ws-card ws-editor', 'aria-label': tr('editor') },
        h('div', { className: 'ws-tabs', role: 'group', 'aria-label': tr('documents') }, state.tabs.map(tab =>
          h('button', { key: tab.id, type: 'button', ref: tab === doc ? active : null,
            'aria-pressed': tab === doc, title: title(tab), 'aria-label': title(tab) +
              (tab.saveError || tab.blocked ? ` · ${tr('saveFailed')}` : unsaved(tab) ? ` · ${tr('dirty')}` : ''),
            onClick: () => store.select(tab.id) }, icon(tab.path ? 'file' : 'note'),
          h('span', { className: 'ws-ellipsis', dir: 'auto' }, title(tab).split('/').at(-1)),
          tab.saveError || tab.blocked ? h('span', { className: 'ws-failed', 'aria-hidden': true }, '!')
            : unsaved(tab) && h('span', { className: 'ws-dot', 'aria-hidden': true })))),
        h(Document, { key: doc.id, store, doc, wrap: state.layout.wrap, discard: state.discard === doc,
          focus, origin }));
  };
}
