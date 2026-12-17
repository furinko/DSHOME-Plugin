import { applyTextareaEdit } from '../../workbench/textarea.mjs';
import { isText, listDirectory, scanProject, searchProject, textLimit, validateReceipt } from './files.mjs';
import { decodeLayout, layoutLimit, layoutStore, presets } from './layout.mjs';

const maxTabs = 16;
// Only an actual module gets canvas space. Tool trays and feedback are header siblings.
export const isOpen = state => !!state?.tree || !!state?.tabs?.length;
export const unsaved = doc => !!(doc.saving || doc.blocked || doc.text !== doc.base);
export const canSave = doc => !!doc?.path && !doc.readOnly && !doc.saving && !doc.comparing &&
  !doc.disk && !doc.blocked && doc.text !== doc.base;
const failure = code => ({ word: code, error: true });
const errors = new Set(['CONFLICT', 'READ_ONLY', 'UNAVAILABLE', 'STALE', 'DENIED', 'TOO_LARGE',
  'NOT_TEXT', 'INVALID_PATH', 'INVALID_URL', 'UNCERTAIN', 'FAILED']);
const reason = error => errors.has(error?.code) ? error.code : 'FAILED';

// One store per Session, independent of view mounts. Each activation has an epoch;
// reads and discovery have a second ticket so even A → B → A cannot apply a stale reply.
function sessionStore(makeAdapter, layouts, touch) {
  const listeners = new Set();
  let state = { tabs: [], selected: null, focus: null, layout: presets.split, tree: false, drawer: '', folder: null, results: null,
    query: '', listing: '', opening: '', external: '', feedback: null, discard: null, importing: false, stale: false };
  let active = false, disposed = false, loaded = false, adapter;
  let epoch = 0, lists = 0, opens = 0, imports = 0, serial = 0, note = 0;
  const host = () => adapter ??= makeAdapter();
  const patch = change => {
    state = { ...state, ...change };
    if (change.feedback?.word === 'STALE') state.stale = true;
    for (const listener of listeners) listener();
  };
  const find = id => state.tabs.find(tab => tab.id === id);
  const current = () => find(state.selected);
  const update = (id, change, extra) => patch({ ...extra,
    tabs: state.tabs.map(tab => tab.id === id ? { ...tab, ...change } : tab) });
  const report = (word, error = false) => { if (active) patch({ feedback: word ? { word, error } : null }); };
  const valid = lease => active && epoch === lease;

  function stop() {
    if (!active) return;
    active = false;
    epoch++;
    adapter?.suspend();
    // The Host might have committed before cancellation. Never retry automatically.
    const tabs = state.tabs.map(tab => ({ ...tab, comparing: false, disk: null, saving: false,
      blocked: tab.saving ? 'UNCERTAIN' : tab.blocked }));
    patch({ tabs, focus: null, opening: '', listing: '', external: '', drawer: '', discard: null, importing: false, feedback: null });
  }
  function start() {
    if (disposed) return;
    stop();
    const owner = active = Symbol();
    epoch++;
    touch();
    if (!loaded) {
      loaded = true;
      try { patch({ layout: layouts.load() ?? presets.split }); }
      catch { report('layoutUnavailable', true); }
    }
    return () => { if (active === owner) stop(); };
  }

  function drawer(value) {
    if (!active || !['', 'more', 'web', 'layout'].includes(value)) return;
    if (state.importing) imports++;
    // The disclosure is only a view; errors and receipts have their own dismissal.
    patch({ drawer: state.drawer === value ? '' : value, importing: false });
  }
  function hideTree() {
    // Retiring a tree must not abort a save/compare on a still-visible document.
    lists++; opens++;
    patch({ tree: false, listing: '', opening: '' });
  }
  function toggleTree() {
    if (!active) return;
    if (state.drawer) drawer('');
    if (state.tree) return hideTree();
    if (state.layout.side === 'hidden') layout('set', { side: 'left' });
    if (state.folder || state.results) return patch({ tree: true });
    return browse();
  }
  function query(value) {
    if (!active) return;
    lists++;
    patch({ query: value, results: null, listing: '', feedback: null, canScan: false });
  }
  async function browse(path = '', search = false) {
    if (!active) return;
    if (state.layout.side === 'hidden') layout('set', { side: 'left' });
    const lease = epoch, ticket = ++lists;
    const alive = () => valid(lease) && ticket === lists;
    const root = state.folder?.root ?? state.results?.root;
    patch({ tree: true, listing: search ? 'searching' : 'loading', feedback: null, canScan: false });
    try {
      const result = search === 'scan' ? await scanProject(host(), state.query, root, alive)
        : search ? await searchProject(host(), state.query, root) : await listDirectory(host(), path, root);
      if (!alive()) return;
      if (search) patch({ results: result, listing: '' });
      else patch({ folder: result, results: null, listing: '', query: '' });
    } catch (error) {
      if (alive()) patch({ listing: '', feedback: failure(reason(error)), canScan: search === true && reason(error) === 'UNAVAILABLE' });
    }
  }

  // Rebinding is explicit and cannot retarget an old path or version. Even an
  // uncertain write must first be reconciled or discarded by the document owner.
  function reconnect() {
    if (!active || !state.stale) return;
    if (state.tabs.some(tab => tab.path && unsaved(tab))) return report('closeFiles', true);
    epoch++;
    adapter?.dispose();
    adapter = undefined;
    const tabs = state.tabs.filter(tab => !tab.path);
    patch({ tabs, focus: null, selected: tabs.find(tab => tab.id === state.selected)?.id ?? tabs.at(-1)?.id ?? null,
      stale: false, canScan: false, folder: null, results: null, query: '', external: '', opening: '',
      importing: false, discard: null });
    return browse();
  }

  function select(id) {
    if (!active || !find(id)) return;
    opens++;
    patch({ selected: id, focus: { direct: true }, discard: null, opening: '', feedback: null });
  }
  function append(data, focus) {
    const doc = { id: ++serial, base: '', text: '', ...data };
    patch({ tabs: [...state.tabs, doc], selected: doc.id, focus, discard: null, opening: '', feedback: null });
  }
  function newNote() {
    if (!active) return;
    if (state.drawer) drawer('');
    if (state.tabs.length >= maxTabs) return report('capacity', true);
    opens++;
    append({ note: ++note }, { direct: true });
  }
  async function open(path, source) {
    if (!active || !path) return;
    const existing = state.tabs.find(tab => tab.path === path);
    if (existing) return select(existing.id);
    if (state.tabs.length >= maxTabs) return report('capacity', true);
    const lease = epoch, ticket = ++opens, root = state.folder?.root ?? state.results?.root;
    patch({ opening: path, feedback: null, discard: null });
    try {
      const reply = await host().read(path);
      if (!valid(lease) || ticket !== opens) return;
      validateReceipt(reply, path, root, true);
      append({ path, root: reply.root, text: reply.text, base: reply.text, version: reply.version, readOnly: !!reply.readOnly },
        typeof source === 'symbol' ? { source } : null);
    } catch (error) {
      if (valid(lease) && ticket === opens) patch({ opening: '', feedback: failure(reason(error)) });
    }
  }
  // Returning to a document supersedes a pending open. Preventing focus() alone
  // cannot keep a selection or an IME composition alive if its textarea unmounts.
  function resumeDocument(id) {
    if (!active || !state.opening || !id || state.selected !== id) return;
    opens++;
    patch({ opening: '' });
  }
  function edit(id, value) {
    const doc = current();
    if (!active || doc?.id !== id) return;
    resumeDocument(id);
    if (value.length > textLimit) return report('draftLimit', true);
    const bom = doc.text.startsWith('\uFEFF') ? '\uFEFF' : '';
    const text = bom + applyTextareaEdit(doc.text.slice(bom.length), value);
    if (!isText(text)) return report('draftLimit', true);
    update(id, { text, saved: false }, { feedback: null, discard: null });
  }
  function close(id, confirmed) {
    const doc = current();
    if (!active || doc?.id !== id || doc.saving) return;
    if (unsaved(doc) && (confirmed !== doc || state.discard !== doc)) return patch({ discard: doc });
    const index = state.tabs.indexOf(doc);
    const tabs = state.tabs.filter(tab => tab !== doc);
    patch({ tabs, selected: (tabs[index] ?? tabs.at(-1))?.id ?? null, focus: null, discard: null, feedback: null });
  }
  async function save(id) {
    const doc = current();
    if (!active || doc?.id !== id || !canSave(doc)) return;
    const lease = epoch;
    update(id, { saving: true, saved: false, saveError: null }, { discard: null, feedback: null });
    try {
      const receipt = await host().save(doc.path, doc.text, doc.version);
      if (!valid(lease)) return;
      validateReceipt(receipt, doc.path, doc.root, false);
      // A later edit stays dirty, even when the write succeeded.
      update(id, { saving: false, saved: find(id).text === doc.text, base: doc.text, version: receipt.version });
    } catch (error) {
      if (!valid(lease)) return;
      const code = reason(error);
      const blocked = ['CONFLICT', 'STALE', 'UNCERTAIN'].includes(code) ? code : code === 'FAILED' ? 'UNCERTAIN' : null;
      update(id, { saving: false, blocked, saveError: blocked ? null : code, readOnly: code === 'READ_ONLY' },
        code === 'STALE' ? { stale: true } : {});
    }
  }
  async function compare(id) {
    const doc = current();
    if (!active || doc?.id !== id || !doc.path || doc.saving || doc.comparing) return;
    const lease = epoch;
    update(id, { comparing: true, disk: null }, { discard: null, feedback: null });
    try {
      const reply = await host().read(doc.path);
      if (!valid(lease) || !find(id)) return;
      validateReceipt(reply, doc.path, doc.root, true);
      update(id, { comparing: false, disk: { version: reply.version, text: reply.text, readOnly: !!reply.readOnly } });
    } catch (error) {
      if (valid(lease) && find(id)) update(id, { comparing: false },
        state.selected === id ? { feedback: failure(reason(error)) } : {});
    }
  }
  function resolve(id, disk, mode) {
    const doc = current();
    if (!active || doc?.id !== id || !disk || doc.disk !== disk) return;
    if (mode === 'cancel') return update(id, { disk: null });
    if (mode !== 'keep' && mode !== 'reload') return;
    // Never discard a dirty draft through comparison. Only explicit close can do that.
    if (mode === 'reload' && unsaved(doc)) return;
    update(id, { disk: null, version: disk.version, base: disk.text, readOnly: disk.readOnly,
      text: mode === 'keep' ? doc.text : disk.text, saved: false, blocked: null, saveError: null },
      { discard: null, feedback: { word: mode === 'keep' ? 'kept' : 'reloaded' } });
  }

  async function external(action, url, onOpened) {
    if (!active || state.external || !['web', 'terminal'].includes(action)) return;
    const lease = epoch;
    patch({ external: action, feedback: null });
    try {
      if (action === 'web') await host().openWeb(url);
      else await host().openTerminal();
    } catch (error) {
      if (valid(lease)) patch({ external: '', feedback: failure(reason(error)) });
      return;
    }
    // The adapter has checked the native tab kind, expanded state and owner.
    // Never let a receipt from a previous activation close the new workbench.
    if (!valid(lease)) return;
    patch({ external: '', feedback: { word: action === 'web' ? 'webOpened' : 'terminalOpened' } });
    if (valid(lease)) onOpened?.();
  }

  function applyLayout(value, word) {
    if (state.tree && value.side === 'hidden') hideTree();
    patch({ layout: value, importing: false, feedback: word ? { word } : null });
  }
  function layout(action, value) {
    if (!active) return;
    imports++;
    patch({ importing: false, feedback: null });
    try {
      if (action === 'save') {
        layouts.save(state.layout);
        report('layoutSaved');
      } else if (action === 'restore') {
        const saved = layouts.load();
        if (!saved) return report('noLayout', true);
        applyLayout(saved, 'layoutRestored');
      } else if (action === 'reset') applyLayout(presets.split, 'layoutReset');
      else if (action === 'set') applyLayout(decodeLayout(JSON.stringify({ ...state.layout, ...value })));
    } catch { report('layoutUnavailable', true); }
  }
  async function importLayout(file) {
    if (!active || !file) return;
    const lease = epoch, ticket = ++imports;
    if (file.size > layoutLimit) return patch({ importing: false, feedback: failure('badLayout') });
    patch({ importing: true, feedback: null });
    try {
      const value = decodeLayout(await file.text());
      if (valid(lease) && imports === ticket) applyLayout(value, 'layoutImported');
    } catch {
      if (valid(lease) && imports === ticket) patch({ importing: false, feedback: failure('badLayout') });
    }
  }
  return {
    snapshot: () => state,
    isOpen: () => isOpen(state),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    idle: () => !active,
    dirty: () => state.tabs.some(unsaved),
    start, stop, report, drawer, toggleTree, query, browse, reconnect, open, newNote, select, resumeDocument, edit, save, close, compare, resolve, external, layout, importLayout,
    cancelClose() { if (active) patch({ discard: null }); },
    dispose() { stop(); disposed = true; listeners.clear(); adapter?.dispose(); },
  };
}

export function createSessions(makeAdapter, storage) {
  const stores = new Map();
  let disposed = false;
  // Keep at most four inactive clean workspaces. Evict on activation, never in
  // React render, and never evict unsaved notes, drafts or uncertain writes.
  function touch(id) {
    const current = stores.get(id);
    stores.delete(id);
    stores.set(id, current);
    const idle = [...stores].filter(([, store]) => store.idle() && !store.dirty());
    for (const [oldId, old] of idle.slice(0, -4)) {
      stores.delete(oldId);
      old.dispose();
    }
  }
  return {
    session(id) {
      if (disposed || typeof id !== 'string' || !id) return null;
      if (!stores.has(id)) stores.set(id, sessionStore(() => makeAdapter(id), layoutStore(id, storage), () => touch(id)));
      return stores.get(id);
    },
    hasUnsaved: id => id === undefined ? [...stores.values()].some(store => store.dirty()) : !!stores.get(id)?.dirty(),
    dispose() {
      disposed = true;
      for (const store of stores.values()) store.dispose();
      stores.clear();
    },
  };
}
