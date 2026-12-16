import { createDocument } from '../../workbench/document.mjs';
import { createLocalFileTransport } from '../../workbench/local-file.mjs';
import { localFormat, preparePreview } from '../../workbench/local-preview.mjs';
import { documentMatches } from '../../workbench/editor-tools.mjs';
import { applyTextareaEdit, textareaProjection } from '../../workbench/textarea.mjs';

// Deliberately pass File snapshots, never a writable handle, Host path or RPC.
// The Session key indexes in-page memory only. A late file read cannot select
// an item after its opener was detached, even on a rapid A → B → A switch.
export function createDocuments(t) {
  const shelves = new Map();
  let total = 0, closed = false, serial = 0;
  function shelf(id) {
    if (!id || closed) throw Error(t('entryChanged'));
    if (!shelves.has(id)) shelves.set(id, { tabs: [], selected: null });
    return shelves.get(id);
  }
  async function open(id, file, signal) {
    const target = shelf(id);
    signal.throwIfAborted();
    const capacity = () => {
      if (total >= 24 || file.size > 32 * 1024 * 1024) throw Error(t('capacity'));
    };
    capacity();
    const tab = { id: ++serial, name: file.name };
    const kind = localFormat(file.name);
    if (kind === 'pdf' || kind === 'unsupported' || /(^|\.)svg$/i.test(file.name)) throw Error(t('unsupported'));
    if (kind === 'text') {
      tab.doc = createDocument({ path: file.name, transport: createLocalFileTransport({ file }) });
      await tab.doc.load(signal);
    } else {
      tab.preview = await preparePreview(file);
    }
    signal.throwIfAborted();
    if (closed || shelves.get(id) !== target) throw Error(t('entryChanged'));
    capacity();
    target.tabs.push(tab);
    target.selected = tab;
    total++;
    return tab;
  }
  async function remove(id, tab, confirm) {
    const target = shelf(id);
    if (!target.tabs.includes(tab) || (tab.doc && !await tab.doc.requestClose(confirm))) return false;
    const index = target.tabs.indexOf(tab);
    if (closed || index < 0) return false;
    target.tabs.splice(index, 1);
    if (target.selected === tab) target.selected = target.tabs.at(-1) ?? null;
    total--;
    if (!target.tabs.length) shelves.delete(id);
    return true;
  }
  return {
    shelf, open, remove,
    hasUnsaved: () => [...shelves.values()].some(item => item.tabs.some(tab => tab.doc?.getSnapshot().dirty)),
    dispose() { closed = true; shelves.clear(); },
  };
}

export function createEditor(React, t) {
  const h = React.createElement;
  return function Editor({ tab }) {
    const doc = tab.doc, input = React.useRef(null), search = React.useRef(null);
    const [query, setQuery] = React.useState('');
    const [limit, setLimit] = React.useState(false);
    const { text, dirty } = React.useSyncExternalStore(doc.subscribe, doc.getSnapshot);
    const display = React.useMemo(() => textareaProjection(text), [text]);
    const matches = React.useMemo(() => documentMatches(display.text, query), [display.text, query]);
    function next() {
      const node = input.current;
      const found = matches.find(item => item.start >= node.selectionEnd) ?? matches[0];
      if (!found) return;
      node.focus();
      node.setSelectionRange(found.start, found.end);
    }
    function download() {
      const a = input.current.ownerDocument.createElement('a');
      a.download = /\.txt$/i.test(tab.name) ? tab.name : `${tab.name}.txt`;
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
    }
    return h(React.Fragment, null,
      h('div', { className: 'home-row' },
        h('input', { ref: search, type: 'search', value: query, maxLength: 256, placeholder: t('find'),
          'aria-label': t('find'), onChange: e => setQuery(e.target.value), onKeyDown: e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); next(); }
          } }),
        h('button', { type: 'button', disabled: !matches.length, onClick: next }, t('next'), ` (${matches.length})`),
        h('small', null, t(dirty ? 'changed' : 'ok')),
        h('button', { type: 'button', onClick: download }, t('export'))),
      limit && h('p', { role: 'alert' }, t('draftLimit')),
      h('textarea', { ref: input, value: display.text, 'aria-label': t('edit'), spellCheck: false,
        onChange: e => {
          const next = e.target.value, max = 2 * 1024 * 1024;
          if (next.length > max) { setLimit(true); return; }
          const raw = applyTextareaEdit(doc.getSnapshot().text, next);
          if (raw.length > max / 3 && new TextEncoder().encode(raw).length > max) { setLimit(true); return; }
          setLimit(false);
          doc.edit(raw);
        },
        onKeyDown: e => {
          if (!(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
          if (e.key.toLowerCase() === 'f') { e.preventDefault(); search.current.focus(); }
          if (e.key.toLowerCase() === 's') { e.preventDefault(); download(); }
        } }));
  };
}
