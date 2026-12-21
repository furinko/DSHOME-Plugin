import { createDocument } from '../../workbench/document.mjs';
import { createLocalFileTransport } from '../../workbench/local-file.mjs';
import { localFormat, preparePreview } from '../../workbench/local-preview.mjs';
import { documentMatches } from '../../workbench/editor-tools.mjs';
import { applyTextareaEdit, textareaProjection } from '../../workbench/textarea.mjs';
import { download as requestCopy } from '../workspace/controls.mjs';

export function exportName(name) {
  return /\.txt$/i.test(name) ? name : `${name}.txt`;
}

// Deliberately pass File snapshots, never a writable handle, Host path or RPC.
// The Session key indexes in-page memory only. A late file read cannot select
// an item after its opener was detached, even on a rapid A → B → A switch.
export function createDocuments(t) {
  const shelves = new Map();
  const noteNumbers = new Map();
  let total = 0, closed = false, serial = 0;
  const problem = key => Object.assign(Error(t(key)), { localReason: key });
  function shelf(id) {
    if (!id || closed) throw problem('entryChanged');
    if (!shelves.has(id)) shelves.set(id, { tabs: [], selected: null });
    return shelves.get(id);
  }
  // New notes use their own monotonic number per session, never tabs.length.
  // Previews and removals do not touch it, and an emptied shelf resumes after
  // its last issued number until the page-level controller is disposed. The
  // next name also skips names or export suggestions already held by files
  // opened from elsewhere, without renaming those files.
  function noteFile(id) {
    const target = shelf(id), canonical = value => value.toLowerCase();
    const taken = new Set(target.tabs.flatMap(tab => [tab.name, exportName(tab.name)].map(canonical)));
    let number = noteNumbers.get(id) ?? 0, name;
    do {
      name = `${t('note')} ${++number}`;
    } while (taken.has(canonical(name)) || taken.has(canonical(exportName(name))));
    noteNumbers.set(id, number);
    return new File([], name);
  }
  async function open(id, file, signal) {
    const target = shelf(id);
    const before = target.selected, revision = before?.doc?.getSnapshot().editRevision;
    signal.throwIfAborted();
    const capacity = () => {
      if (total >= 24) throw problem('capacity');
      if (file.size > 32 * 1024 * 1024) throw problem('fileSize');
    };
    capacity();
    const tab = { id: ++serial, name: file.name, label: file.webkitRelativePath || file.name };
    const kind = localFormat(file.name);
    if (kind === 'pdf' || kind === 'unsupported' || /(^|\.)svg$/i.test(file.name)) throw problem('unsupported');
    if (kind === 'text') {
      tab.doc = createDocument({ path: file.name, transport: createLocalFileTransport({ file }) });
      await tab.doc.load(signal);
    } else {
      tab.preview = await preparePreview(file);
    }
    signal.throwIfAborted();
    if (closed || shelves.get(id) !== target) throw problem('entryChanged');
    capacity();
    target.tabs.push(tab);
    // Still make the snapshot available, but never displace a newer selection
    // or an editor in which the user resumed typing while the read was pending.
    if (target.selected === before && before?.doc?.getSnapshot().editRevision === revision) target.selected = tab;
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
    shelf, open, remove, noteFile,
    hasUnsaved: () => [...shelves.values()].some(item => item.tabs.some(tab => tab.doc?.getSnapshot().dirty)),
    dispose() { closed = true; shelves.clear(); noteNumbers.clear(); },
  };
}

export function folderResults(files, filter) {
  const query = filter.toLowerCase();
  const matches = query ? files.filter(file => file.webkitRelativePath.toLowerCase().includes(query)) : files;
  return { rows: matches.slice(0, 200), count: matches.length };
}

export function readFailure(error, file) {
  if (['capacity', 'fileSize', 'unsupported', 'entryChanged'].includes(error.localReason)) return error.localReason;
  if (error.code === 'FS_TOO_LARGE') return 'textSize';
  if (['FS_BINARY', 'FS_ENCODING'].includes(error.code)) return 'textType';
  return localFormat(file.name) === 'office' ? 'officeError' : 'readError';
}

export function editorShortcut(e, source) {
  if (e.defaultPrevented || e.isComposing || e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229 || e.altKey || e.repeat) return null;
  if (!e.metaKey && !e.ctrlKey) {
    if (e.key === 'Enter' && source !== 'draft') return e.shiftKey ? 'previous' : 'next';
    if (e.key === 'Escape' && !e.shiftKey && source === 'search') return 'return';
    return null;
  }
  if (e.shiftKey || !!e.metaKey === !!e.ctrlKey) return null;
  return e.key.toLowerCase() === 'f' ? 'find' : source === 'draft' && e.key.toLowerCase() === 's' ? 'export' : null;
}

export function previewLink(blob) {
  try { return URL.createObjectURL(blob); }
  catch { return null; }
}

export function pickMatch(matches, start, end, direction) {
  return direction === 'previous' ? matches.findLast(item => item.end <= start) ?? matches.at(-1)
    : matches.find(item => item.start >= end) ?? matches[0];
}

export function matchCount(total, position) {
  return `${position ? `${position} / ` : ''}${total}${total === 10000 ? '+' : ''}`;
}

// The bounded OOXML reader appends a text-only limit notice, not a real
// sheet/slide. Never identify a sheet by matching a localized title.
export function officeSummary({ file, sections }, t) {
  const kind = file.name.split('.').at(-1).toLowerCase();
  const pages = sections.filter(section => section.limit || section.rows).map((section, index) => ({ ...section,
    title: kind === 'xlsx' ? section.title : kind === 'pptx' ? `${t('slide')} ${index + 1}` : t('wordBody'),
  }));
  return { pages, truncated: pages.length < sections.length, description: t(`summary_${kind}`) };
}

export function createEditor(React, t) {
  const h = React.createElement;
  return function Editor({ tab, queries }) {
    const doc = tab.doc, input = React.useRef(null), search = React.useRef(null);
    const [query, setQuery] = React.useState(() => queries.get(tab)?.query ?? '');
    const [position, setPosition] = React.useState(0);
    const [limit, setLimit] = React.useState(false);
    const [copy, setCopy] = React.useState('');
    const { text, dirty } = React.useSyncExternalStore(doc.subscribe, doc.getSnapshot);
    const display = React.useMemo(() => textareaProjection(text), [text]);
    const matches = React.useMemo(() => documentMatches(display.text, query), [display.text, query]);
    React.useLayoutEffect(() => {
      const node = input.current, field = search.current, saved = queries.get(tab);
      if (saved) {
        node.setSelectionRange(saved.start, saved.end);
        node.scrollTop = saved.top;
      }
      return () => {
        queries.set(tab, { query: field.value, start: node.selectionStart, end: node.selectionEnd, top: node.scrollTop });
      };
    }, [queries, tab]);
    function locate(direction, reveal) {
      const node = input.current;
      const found = pickMatch(matches, node.selectionStart, node.selectionEnd, direction);
      if (!found) return;
      if (reveal) node.focus();
      node.setSelectionRange(found.start, found.end);
      setPosition(matches.indexOf(found) + 1);
    }
    function viewMatch() {
      const node = input.current, found = matches[position - 1];
      node.focus();
      if (found) node.setSelectionRange(found.start, found.end);
    }
    function download() {
      const name = exportName(tab.name);
      requestCopy(input.current, name, text, (_, failed) => setCopy(failed ? 'copyFailed' : 'copyRequested'));
    }
    function shortcut(e) {
      const action = editorShortcut(e, e.currentTarget === input.current ? 'draft' : 'search');
      if (!action) return;
      e.preventDefault();
      if (action === 'find') { search.current.focus(); search.current.select(); }
      else if (action === 'export') download();
      else if (action === 'return') viewMatch();
      else locate(action, false);
    }
    return h('div', null,
      h('div', { className: 'home-row' },
        h('input', { ref: search, type: 'search', value: query, maxLength: 256, placeholder: t('find'),
          'aria-label': t('find'), 'aria-keyshortcuts': 'Control+f Meta+f',
          autoComplete: 'off', spellCheck: false, onChange: e => { setQuery(e.target.value); setPosition(0); }, onKeyDown: shortcut }),
        query && h('small', { role: 'status' }, matches.length ? `${t('matches')} ${matchCount(matches.length, position)}` : t('noMatch')),
        position > 0 && h('button', { type: 'button', onClick: viewMatch }, t('viewMatch')),
        ...['previous', 'next'].map(direction => h('button', { key: direction, type: 'button', disabled: !matches.length,
          onClick: () => locate(direction, true) }, t(direction)))),
      query && h('p', null, t('findHint')),
      limit && h('p', { role: 'alert' }, t('draftLimit')),
      h('textarea', { ref: input, value: display.text, 'aria-label': t('edit'), spellCheck: false, onKeyDown: shortcut,
        onChange: e => {
          const next = e.target.value, max = 2 * 1024 * 1024;
          if (next.length > max) { setLimit(true); return; }
          const raw = applyTextareaEdit(doc.getSnapshot().text, next);
          if (raw.length > max / 3 && new TextEncoder().encode(raw).length > max) { setLimit(true); return; }
          setLimit(false);
          setPosition(0);
          setCopy('');
          doc.edit(raw);
        } }),
      h('div', { className: 'home-row' },
        h('small', { className: 'home-grow' }, t(dirty ? 'changed' : 'ok'), ' · ', t('shortcuts')),
        h('button', { type: 'button', className: 'home-accent', 'aria-keyshortcuts': 'Control+s Meta+s', onClick: download }, t('export'))),
      copy && h('p', { role: copy === 'copyFailed' ? 'alert' : 'status' }, t(copy)));
  };
}
