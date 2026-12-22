// No localStorage: the owning session keeps only an unfinished form, along
// with the base snapshot needed to check its revision after a remount.
export const noteKinds = ['character', 'relation', 'setting', 'timeline', 'thread'];
export const modes = ['continue', 'review', 'revise'];

export function chapterLabel(n, lang) {
  if (lang === 'en') return `Chapter ${n}`;
  const digits = '零一二三四五六七八九';
  const cn = n < 10 ? digits[n] : n < 100 ? `${n < 20 ? '' : digits[Math.floor(n / 10)]}十${n % 10 ? digits[n % 10] : ''}` : n;
  return `第${cn}章`;
}

// Only suppress a duplicate Markdown heading in reading mode. Never trim,
// parse HTML, or round-trip a rendered paragraph back into the source.
export function paragraphs({ body, title }) {
  const lines = body.split(/\r?\n/u);
  const heading = lines[0].match(/^\uFEFF?#\s+(?:第[零〇一二三四五六七八九十百千万\d]+章\s*)?(.+?)\s*$/u);
  if (heading?.[1] === title) lines.shift();
  return lines.filter(line => line.trim());
}

export function groupChapters(rows) {
  const volumes = new Map();
  for (const row of rows) {
    if (!volumes.has(row.volume)) volumes.set(row.volume, []);
    volumes.get(row.volume).push(row);
  }
  return [...volumes];
}

export function makeDraft({ book, chapter }, fresh, volume) {
  if (!book || book.readOnly || (fresh ? !book.nextChapter : !chapter?.editable)) return null;
  return fresh ? { chapter: book.nextChapter, title: '', body: '', volume: book.chapters.at(-1)?.volume || volume }
    : { chapter: chapter.chapter, title: chapter.title, volume: chapter.volume, body: chapter.body };
}

export function notesToDate({ book, chapter }, all) {
  if (all || !chapter) return book.items;
  const visible = book.items.filter(item => !item.chapter || item.chapter <= chapter.chapter);
  const known = new Set(visible.filter(item => item.kind === 'character').map(item => item.id));
  return visible.filter(item => item.kind !== 'relation' || (known.has(item.from) && known.has(item.to)));
}

export function materialCommand({ book, chapter, form }) {
  const { kind, title, text, status, from, to, range, id } = form;
  if (!noteKinds.includes(kind) || book.readOnly) return null;
  const people = book.items.filter(item => item.kind === 'character' && item.id !== id);
  if (kind === 'relation' && (from === to || ![from, to].every(key => people.some(item => item.id === key)))) return null;
  const entry = { id: id || crypto.randomUUID(), kind, title: title.trim(), text,
    ...(status && { status }), ...(range && { chapter: Number(range) }), ...(kind === 'relation' && { from, to }) };
  const items = id ? book.items.map(item => item.id === id ? entry : item) : [...book.items, entry];
  return { action: 'materials', book: book.id, expectedRevision: book.revision, items,
    ...(chapter && { chapter: chapter.chapter }) };
}

export function handoffCommand({ book, chapter, edit, form }, mode) {
  if (edit || form || !book || book.readOnly || book.kind === 'sample' || !chapter?.editable ||
      !modes.includes(mode) || !chapter.version || chapter.versions[0]?.version !== chapter.version) return null;
  return { action: 'handoff', book: book.id, chapter: chapter.chapter, version: chapter.version,
    expectedRevision: book.revision, mode };
}

function validReply(value, cmd) {
  if (!value || value.ok !== true || !Array.isArray(value.books)) return false;
  const { book, chapter } = value;
  if (!book) return cmd.action === 'open' && !cmd.book && !value.books.length && chapter === null;
  if (!book.id || !book.revision || !Array.isArray(book.items) || !Array.isArray(book.chapters) ||
      !value.books.some(item => item.id === book.id)) return false;
  if (cmd.action === 'fork' ? book.kind !== 'practice' || book.readOnly : cmd.book && book.id !== cmd.book) return false;
  if (cmd.action === 'create' && (book.kind !== 'book' || book.readOnly)) return false;
  if (['draft', 'materials'].includes(cmd.action) && cmd.expectedRevision === book.revision) return false;
  if (cmd.action === 'draft' && (chapter?.body !== cmd.body || chapter?.title !== cmd.title ||
      chapter?.version !== chapter?.versions?.[0]?.version)) return false;
  if (cmd.chapter && cmd.chapter !== chapter?.chapter) return false;
  if (!chapter) return !book.chapters.length;
  return !!chapter.version && (!cmd.version || cmd.version === chapter.version) && typeof chapter.body === 'string' &&
    Array.isArray(chapter.versions) && Array.isArray(chapter.reviews) && book.chapters.some(row => row.chapter === chapter.chapter);
}

const dirty = state => !!(state.edit || state.form || state.busy === 'saving');
const empty = { books: [], book: null, chapter: null, edit: null, form: null, modal: '', busy: '', notice: '', error: '', verify: false, warnings: [], uncertain: false };
// Each host-owned retained object belongs to exactly one session and source.
// A reading position never pins manuscript text or an obsolete version.
const bookmarks = new WeakMap();

export function createNovelModel(sessionId, retained, props) {
  let state = empty, active = false, pending;
  const listeners = new Set();
  const t = key => props().t(key);
  function publish(patch) {
    const before = dirty(state);
    state = { ...state, ...patch };
    const unsaved = dirty(state);
    retained.current = unsaved ? { sessionId, snapshot: state } : null;
    if (before !== unsaved) props().onDirtyChange?.(unsaved);
    for (const listener of listeners) listener();
  }
  function update(patch) {
    if (!active || pending) return false;
    publish({ error: '', notice: '', ...patch });
    return true;
  }
  async function run(cmd, check = false, restore = false) {
    if (!active || pending || !cmd) return false;
    const writing = !['open', 'handoff'].includes(cmd.action);
    if (state.verify && writing) { update({ error: t('verify') }); return false; }
    if (!writing && !check && dirty(state)) { update({ error: t('inProgress') }); return false; }
    const token = pending = {};
    const current = () => active && token === pending;
    const finish = patch => {
      if (current()) { pending = null; publish({ busy: '', ...patch }); }
    };
    publish({ busy: writing ? 'saving' : check || cmd.action === 'handoff' ? 'checking' : 'loading', error: '', notice: '' });
    try {
      let result = await props().call(cmd);
      if (!current()) return false;
      let fallback = false;
      if (restore && result?.ok === false && ['NOT_FOUND', 'CORRUPT'].includes(result.code)) {
        bookmarks.delete(retained);
        fallback = true;
        cmd = { action: 'open' };
        result = await props().call(cmd);
        if (!current()) return false;
      }
      if (result?.ok === false) {
        if (writing && (result.code === 'UNCERTAIN' || result.uncertain)) throw Error(t('verify'));
        const conflict = result.code === 'CONFLICT';
        finish({ error: conflict && dirty(state) ? t('different') : String(result.error || t('invalid')),
          verify: state.verify || (conflict && dirty(state)) });
        return false;
      }
      if (cmd.action === 'handoff') {
        if (!result?.ok || typeof result.prompt !== 'string' || !result.prompt.trim() || !result.seatId) throw Error(t('invalid'));
        let staged = false;
        try { staged = await props().fillDraft(result.prompt); } catch { /* show selectable text instead */ }
        if (!current()) return false;
        finish(staged === true ? { modal: '', notice: t('staged') } : { modal: 'blocked', prompt: result.prompt });
        return staged === true;
      }
      if (!validReply(result, cmd) || (cmd.action === 'draft' && result.chapter.version === state.chapter?.version)) throw Error(t('invalid'));
      const { books, book, chapter } = result;
      const warnings = Array.isArray(result.warnings) ? result.warnings.filter(w => typeof w === 'string') : [];
      if (check) {
        if (state.uncertain && ['create', 'fork'].includes(state.modal)) {
          const extra = books.filter(next => !state.books.some(row => row.id === next.id));
          finish({ verify: true, error: [t('checkShelf'), ...extra.map(row => row.title)].join(' '), warnings });
          return false;
        }
        const changed = state.book?.revision !== book?.revision || state.chapter?.version !== chapter?.version;
        finish({ verify: changed, warnings, error: changed ? t('different') : '', notice: changed ? '' : t('unchanged') });
        return !changed;
      }
      if (book) bookmarks.set(retained, { sessionId, book: book.id, ...(chapter && { chapter: chapter.chapter }) });
      else bookmarks.delete(retained);
      finish({ ...empty, books, book, chapter, warnings, prompt: '', notice: fallback ? t('lostPlace') : writing ? t(cmd.action === 'fork' ? 'copied' : 'saved') : '' });
      return true;
    } catch (err) {
      finish({ error: writing ? t('verify') : err?.message || t('offline'), verify: writing || state.verify, uncertain: writing || state.uncertain });
      return false;
    }
  }
  function open(book, chapter, version) {
    return run({ action: 'open', ...(book && { book }), ...(chapter && { chapter }), ...(version && { version }) });
  }
  function check() {
    const { book, chapter } = state;
    return run({ action: 'open', ...(book && { book: book.id }), ...(chapter && { chapter: chapter.chapter }) }, true);
  }
  function attach() {
    active = true;
    const saved = retained.current;
    if (saved?.sessionId === sessionId && saved.snapshot) {
      const uncertain = saved.snapshot.uncertain || saved.snapshot.busy === 'saving';
      publish({ ...saved.snapshot, busy: '', verify: true, uncertain, notice: '', error: t(uncertain ? 'verify' : 'restored') });
    } else {
      state = empty;
      const mark = bookmarks.get(retained);
      if (mark?.sessionId === sessionId) {
        const { book, chapter } = mark;
        void run({ action: 'open', book, ...(chapter && { chapter }) }, false, true);
      } else void open();
    }
    return () => { pending = null; active = false; };
  }
  return { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, snapshot: () => state, attach, update, open, run, check };
}
