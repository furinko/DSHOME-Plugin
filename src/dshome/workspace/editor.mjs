import { documentMatches } from '../../workbench/editor-tools.mjs';
import { textareaProjection } from '../../workbench/textarea.mjs';
import { canSave, unsaved } from './model.mjs';
import { composing, download, moveButton } from './controls.mjs';

// Never turn a host shortcut (especially Save As), a comparison or a key
// confirming composition into a write. Swallow auto-repeat, not the first press.
export function editorCommand(event, draft, search, discard, disk) {
  if (event.defaultPrevented || composing(event)) return null;
  if (event.key === 'Escape') {
    if (discard) return 'cancelClose';
    if (search && event.target === search) return 'return';
    return disk ? 'cancelCompare' : null;
  }
  if (!draft || event.target !== draft || event.altKey || event.shiftKey || !!event.ctrlKey === !!event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key !== 's' && key !== 'f') return null;
  return event.repeat ? 'suppress' : key === 'f' ? 'find' : 'save';
}

export function saveNotice(doc) {
  if (!doc.path || doc.readOnly || canSave(doc)) return '';
  if (doc.saving) return 'saving';
  if (doc.comparing) return 'comparing';
  if (doc.disk) return 'finishCompare';
  return doc.blocked ? 'checkFirst' : 'unchanged';
}

export function matchIndex(matches, start, end, backwards) {
  if (!matches.length) return -1;
  const index = backwards ? matches.findLastIndex(item => item.end <= start)
    : matches.findIndex(item => item.start >= end);
  return index >= 0 ? index : backwards ? matches.length - 1 : 0;
}

export function tabName(path, tabs) {
  const parts = path.split('/');
  let label = parts.pop();
  while (parts.length && tabs.some(tab => tab.path && tab.path !== path &&
    (tab.path === label || tab.path.endsWith(`/${label}`)))) label = `${parts.pop()}/${label}`;
  return label;
}

// A delayed read needs both its original ticket and the user's focus. A missing
// trigger is never permission to steal focus from the scene or native composer.
export function shouldFocus(request, origin, activeElement) {
  return request?.direct === true || (!!request?.source && request.source === origin?.source &&
    !!origin.trigger && origin.trigger === activeElement);
}

export function createEditor(React, tr, { button, icon, FileLayout }) {
  const { createElement: h, useRef, useState, useMemo, useLayoutEffect } = React;
  const title = doc => doc.path || `${tr('note')} ${doc.note}`;

  function Document({ store, doc, wrap, discard, focus, origin, afterClose }) {
    const { id, path, text, disk, blocked } = doc;
    const editor = useRef(null), search = useRef(null), cancel = useRef(null);
    const comparison = useRef(null), diskView = useRef(null);
    const [query, setQuery] = useState('');
    const [hit, setHit] = useState(null);
    const [notice, setNotice] = useState('');
    useLayoutEffect(() => { setNotice(''); }, [doc]);
    const display = useMemo(() => textareaProjection(text.replace(/^\uFEFF/, '')).text, [text]);
    const matches = useMemo(() => documentMatches(display, query), [display, query]);
    useLayoutEffect(() => {
      const node = editor.current;
      if (shouldFocus(focus, origin, node.ownerDocument.activeElement)) node.focus();
    }, [focus, origin]);
    useLayoutEffect(() => { if (discard) cancel.current.focus(); }, [discard]);
    useLayoutEffect(() => {
      // Keep the trigger mounted while reading. A receipt outside this document
      // or after the user has moved on must not pull focus into the comparison.
      const trigger = comparison.current;
      if (disk && trigger && trigger.ownerDocument.activeElement === trigger) diskView.current?.focus();
    }, [disk]);
    const compare = compact => button('compare', 'compare', () => {
      if (!doc.comparing && !disk) void store.compare(id);
    }, { ref: comparison, disabled: doc.saving, 'aria-disabled': !!(doc.comparing || disk) }, compact);
    const close = confirmed => { store.close(id, confirmed); afterClose(doc); };
    const resolve = mode => { store.resolve(id, disk, mode); editor.current.focus(); };
    const copy = () => {
      const name = path ? `${path.split('/').at(-1)}.txt` : `note-${doc.note}.txt`;
      download(editor.current, name, text, store.report);
    };
    function find(backwards) {
      const input = editor.current;
      const index = matchIndex(matches, input.selectionStart, input.selectionEnd, backwards);
      const match = matches[index];
      if (!match) return;
      input.setSelectionRange(match.start, match.end);
      setHit({ match, index });
      search.current.focus();
    }
    const current = hit && hit.match === matches[hit.index] ? hit : null;
    const clear = () => { setQuery(''); setHit(null); search.current.focus(); };
    const shortcut = event => {
      const command = editorCommand(event, editor.current, search.current, discard, disk);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      if (command === 'suppress') return;
      if (command === 'cancelCompare') return resolve('cancel');
      if (command === 'cancelClose') store.cancelClose();
      if (command === 'return' || command === 'cancelClose') return editor.current.focus();
      if (command === 'find') { search.current.focus(); search.current.select(); }
      else if (!path || doc.readOnly) copy();
      else if (canSave(doc)) void store.save(id);
      else setNotice(saveNotice(doc));
    };
    const status = doc.saving ? 'saving' : doc.comparing ? 'comparing' : unsaved(doc) ? 'dirty' : doc.saved ? 'saved' : path ? 'clean' : 'memory';
    const resume = () => store.resumeDocument(id);
    return h('div', { className: 'ws-document', onKeyDown: shortcut,
      onFocusCapture: resume, onPointerDownCapture: resume, onSelectCapture: resume },
      h('div', { className: 'ws-row ws-path' },
        h('span', { title: title(doc), className: 'ws-location', dir: 'auto' }, title(doc)),
        h('small', { 'aria-live': 'polite', 'data-dirty': unsaved(doc) }, tr(notice || status)),
        button('close', 'close', () => close(), { disabled: doc.saving || doc.comparing }, true)),
      discard && h('div', { className: 'ws-row ws-banner', role: 'alert' }, tr('confirm'),
        button('cancel', null, () => { store.cancelClose(); editor.current.focus(); }, { ref: cancel }),
        button('discard', 'close', () => close(doc))),
      blocked && h('div', { className: 'ws-row ws-banner', role: 'alert' }, tr(blocked),
        compare(false)),
      doc.saveError && h('div', { role: 'alert', className: 'ws-banner' }, `${tr('saveFailed')} · ${tr(doc.saveError)}`),
      doc.readOnly && !doc.saveError && h('small', { className: 'ws-hint' }, tr('READ_ONLY')),
      h('div', { className: 'ws-row ws-tools' },
        h('div', { className: 'ws-row ws-find' },
          h('input', { type: 'search', ref: search, placeholder: tr('find'), 'aria-label': tr('find'),
            'aria-keyshortcuts': 'Control+F Meta+F', title: tr('findHint'), maxLength: 256, value: query,
            onChange: event => setQuery(event.target.value), onKeyDown: event => {
              if (event.key === 'Enter' && !composing(event)) {
                event.preventDefault(); event.stopPropagation(); find(event.shiftKey);
              }
            } }),
          query && button('clear', 'close', clear, {}, true),
          button('previous', 'up', () => find(true), { disabled: !matches.length }, true),
          button('next', 'down', () => find(false), { disabled: !matches.length }, true)),
        path && !blocked && compare(true),
        button(path ? 'copy' : 'exportNote', 'download', copy, {
          className: !path || doc.readOnly ? 'ws-primary' : '',
          'aria-keyshortcuts': !path || doc.readOnly ? 'Control+S Meta+S' : undefined }),
        path && !doc.readOnly && button('save', 'save', () => store.save(id), {
          className: 'ws-primary', title: tr('saveHint'), 'aria-keyshortcuts': 'Control+S Meta+S', disabled: !canSave(doc) })),
      query && h('div', { className: 'ws-row ws-tools ws-count' },
        h('small', { role: 'status' }, !matches.length ? tr('noMatch') :
          `${current ? `${current.index + 1} / ` : ''}${matches.length}${matches.length === 10000 ? `+ · ${tr('matchLimit')}` : ''}`),
        current && h('bdi', { className: 'ws-preview' },
          display.slice(Math.max(0, current.match.start - 22), current.match.start),
          h('mark', null, display.slice(current.match.start, current.match.end)),
          display.slice(current.match.end, current.match.end + 22)),
        current && button('jump', null, () => editor.current.focus())),
      disk && h('div', { className: 'ws-compare' },
        h('strong', null, tr('disk')),
        h('textarea', { ref: diskView, readOnly: true, value: disk.text, 'aria-label': tr('disk'), rows: 5, spellCheck: false }),
        unsaved(doc) && h('small', null, tr(disk.readOnly ? 'READ_ONLY' : 'keepHint')),
        h('div', { className: 'ws-row' },
          unsaved(doc) ? button('keep', null, () => resolve('keep'))
            : button('reload', 'refresh', () => resolve('reload')),
          button('cancel', null, () => resolve('cancel')))),
      h('textarea', { ref: editor, className: 'ws-text', value: display, spellCheck: false, autoCapitalize: 'off',
        autoComplete: 'off', 'aria-label': `${tr('editor')} · ${title(doc)}`, wrap: wrap ? 'soft' : 'off',
        onChange: event => store.edit(id, event.target.value) }),
      h('small', { className: 'ws-hint' }, tr('privacy')));
  }

  return function Editor({ store, state, focus, origin, afterClose }) {
    const doc = state.tabs.find(tab => tab.id === state.selected);
    const active = useRef(null);
    useLayoutEffect(() => {
      const item = active.current;
      if (!item) return;
      const row = item.parentElement;
      if (item.offsetLeft < row.scrollLeft) row.scrollLeft = item.offsetLeft;
      else if (item.offsetLeft + item.offsetWidth > row.scrollLeft + row.clientWidth)
        row.scrollLeft = item.offsetLeft + item.offsetWidth - row.clientWidth;
    }, [doc?.id, state.pane, state.tabs.length]);
    if (!doc) return null;
    return h('section', { className: 'ws-card ws-editor', 'aria-label': tr('editor') },
      h(FileLayout, { store, state },
        h('div', { className: 'ws-tabs', role: 'group', 'aria-label': tr('documents'),
          onKeyDown: moveButton }, state.tabs.map(tab =>
          h('button', { key: tab.id, type: 'button', ref: tab === doc ? active : null,
            'aria-pressed': tab === doc, title: title(tab), 'aria-label': title(tab) +
              (tab.saveError || tab.blocked ? ` · ${tr('saveFailed')}` : unsaved(tab) ? ` · ${tr('dirty')}` : ''),
            onClick: () => store.select(tab.id) }, icon(tab.path ? 'file' : 'note'),
          h('span', { className: 'ws-ellipsis', dir: 'auto' }, tab.path ? tabName(tab.path, state.tabs) : title(tab)),
          tab.saveError || tab.blocked ? h('span', { className: 'ws-failed', 'aria-hidden': true }, '!')
            : unsaved(tab) && h('span', { className: 'ws-dot', 'aria-hidden': true }))))),
      h(Document, { key: doc.id, store, doc, wrap: state.layout.wrap, discard: state.discard === doc,
        focus, origin, afterClose }));
  };
}
