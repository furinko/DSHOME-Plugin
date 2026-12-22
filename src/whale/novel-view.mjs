import * as React from 'react';
import { novelCss } from './novel-css.mjs';
import { novelText } from './novel-copy.mjs';
import { chapterLabel, createNovelModel, groupChapters, handoffCommand, makeDraft, materialCommand, modes, noteKinds, notesToDate, paragraphs } from './novel-model.mjs';
import { editorCommand } from '../dshome/workspace/editor.mjs';

const h = React.createElement;
const div = (className, ...children) => h('div', { className }, ...children);
const sub = text => h('span', { className: 'nv-sub' }, text);
const btn = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label);
const paths = {
  library: 'M3 4h4v16H3zM10 4h3v16h-3zM15 5l3-1 4 15-3 1z',
  notes: 'M5 3h15v18H5zM3 7h4M3 12h4M3 17h4M11 8h5M11 12h4',
  focus: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5', exit: 'M9 4v5H4m11-5v5h5m0 6h-5v5M4 15h5v5',
  history: 'M3 4v6h6M4 9a9 9 0 1 1 0 7M12 7v5l4 2', refresh: 'M4 10a8 8 0 0 1 14-3l2 3m0-6v6h-6M4 20v-6h6m10 0a8 8 0 0 1-14 3l-2-3',
  add: 'M5 12h14M12 5v14', edit: 'M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  fork: 'M9 8h11v13H9zM15 5V3H4v13h2m6-2h5m-2.5-2.5v5', save: 'M5 12l5 5 9-10',
  ai: 'M10 4c1 6 2 7 8 8-6 1-7 2-8 8-1-6-2-7-8-8 6-1 7-2 8-8zm9-2v6m-3-3h6',
  close: 'M6 6l12 12M18 6 6 18', down: 'M6 9l6 6 6-6', paper: 'M5 3h10l4 4v14H5zM9 11h6M9 15h6',
};
function icon(name) {
  return h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.7, 'aria-hidden': true }, h('path', { d: paths[name] }));
}
const tool = (name, text, click, props) => btn(h(React.Fragment, null, icon(name), text), click, props);
const small = (name, label, click, props) => btn(icon(name), click, { title: label, 'aria-label': label, ...props });

// A contact print and two film spools. The cropped lettering is decorative;
// the actual full title and kind stay available in the shelf selector.
function Cover({ title }) {
  const letters = Array.from(title);
  const spool = (x, y, r) => h('g', { transform: `translate(${x} ${y}) scale(${r / 40})` },
    h('circle', { r: 40, fill: '#d2dff4', stroke: '#172e58', strokeWidth: 1.5 }),
    h('circle', { r: 36, fill: 'none', stroke: '#607ca6' }), h('circle', { r: 6, fill: '#213d6b' }),
    [0, 72, 144, 216, 288].map(a => h('circle', { key: a, transform: `rotate(${a})`, cy: 21, r: 10, fill: '#254374' })));
  return div('nv-cover', h('svg', { viewBox: '0 0 148 206', width: 148, height: 206, 'aria-hidden': true },
    h('path', { fill: '#233f70', d: 'M0 0h148v206H0z' }), h('path', { fill: '#335987', d: 'M8 0h2v206H8zM0 128L148 90v116H0z' }),
    h('path', { fill: '#172f56', d: 'M0 188L148 124v82H0z' }),
    h('circle', { cx: 49, cy: 53, r: 18, fill: '#f0ba88' }),
    h('path', { stroke: '#acc9e9', strokeWidth: 1, fill: 'none', d: 'M16 76h62M21 80h16m15 0h13M30 84h25M22 88h22' }),
    h('path', { stroke: '#ecceab', strokeWidth: 1.6, fill: 'none', d: 'M-6 121C18 109 40 129 51 133L90 152Q122 163 151 150' }),
    spool(35, 157, 38), spool(101, 184, 31),
    h('path', { stroke: '#132746', strokeWidth: 20, fill: 'none', d: 'M-9 211C45 188 83 213 151 155' }),
    [0, 15].map(y => h('path', { key: y, stroke: '#bdcce1', strokeWidth: 2.8, strokeDasharray: '4 4', fill: 'none', transform: `translate(0 ${y})`, d: 'M-9 203C45 180 83 205 151 147' })),
    h('path', { stroke: '#132746', strokeWidth: 3, d: 'M6 0v206' })),
  h('span', { 'aria-hidden': true }, letters.length > 7 ? `${letters.slice(0, 6).join('')}…` : title));
}

function Shelf({ s, t, lang, begin, navigate, dialog }) {
  const { book, chapter } = s;
  return h('nav', { className: 'nv-shelf', 'aria-label': t('library') },
    div('nv-line', h('h2', null, t('switch')), tool('add', t('create'), () => dialog('create', { title: '' }))),
    btn(h(React.Fragment, null, h(Cover, { title: book.title }), div('nv-bookname', book.title, icon('down'))),
      () => dialog('switch'), { className: 'nv-jacket', 'aria-label': `${t('switch')}：${book.title}` }),
    div('nv-line nv-section', h('h2', null, t('contents')), !book.readOnly && !!book.nextChapter &&
      tool('add', t('newChapter'), () => begin(true), { className: 'nv-link' })),
    groupChapters(book.chapters).map(([volume, rows]) => h('details', { key: volume, open: true },
      h('summary', null, volume || t('first')),
      rows.map(row => btn(h(React.Fragment, null, sub(chapterLabel(row.chapter, lang)), row.title), () => navigate(book.id, row.chapter),
        { key: row.chapter, className: 'nv-chapter', 'aria-current': row.chapter === chapter?.chapter ? 'page' : undefined })))));
}

function Feedback({ s, t, model, scrollRef, page }) {
  const message = s.busy ? t(s.busy) : s.notice;
  function select() {
    scrollRef.current?.focus();
    scrollRef.current?.select();
    model.update({ notice: t('copyHint') });
  }
  return div('nv-feedback', s.busy && h('progress', { 'aria-label': message }),
    h('span', { role: 'status' }, message), s.error && h('span', { role: 'alert' }, s.error),
    s.warnings.length > 0 && h('span', { role: 'status' }, s.warnings.join(' ')),
    page && s.verify && s.edit && btn(t('select'), select, { disabled: !!s.busy }),
    s.verify && btn(t('check'), model.check, { disabled: !!s.busy }));
}

function Manuscript({ s, t, lang, begin, dialog, scrollRef }) {
  const { book, chapter } = s;
  if (!chapter) return div('nv-empty', h('h1', null, book.title), !book.readOnly && book.nextChapter &&
    tool('edit', t('empty'), () => begin(true), { className: 'nv-primary' }));
  return h('article', { className: 'nv-page', ref: scrollRef, tabIndex: 0, 'aria-label': t('paper') },
    div('nv-sheet', div('nv-folio', chapterLabel(chapter.chapter, lang)), h('h1', null, chapter.title),
      paragraphs(chapter).map((line, i) => h('p', { key: i }, line)),
      div('nv-end', btn(t('history'), () => dialog('history')))));
}

function field(text, name, value, onChange, props = {}, tag = 'input', options) {
  return h('label', null, text + (props.required ? ' *' : ''), h(tag, { name, autoComplete: 'off', value,
    onChange: event => onChange(event.target.value), ...props }, options));
}
function submit(event, t, fn) {
  event.preventDefault();
  const invalid = [...event.currentTarget.elements].find(el => el.required && !el.value.trim());
  if (invalid) {
    invalid.setCustomValidity(t('blank')); invalid.focus(); invalid.reportValidity();
    invalid.addEventListener('input', () => invalid.setCustomValidity(''), { once: true });
  } else fn();
}
function Editor({ t, s, model, lang, formId, scrollRef }) {
  const { edit, book } = s;
  function save() {
    void model.run({ action: 'draft', book: book.id, expectedRevision: book.revision, ...edit, title: edit.title.trim(), volume: edit.volume.trim() || t('first') });
  }
  const change = key => val => model.update({ edit: { ...edit, [key]: val } });
  return h('form', { className: 'nv-editor', id: formId, onSubmit: e => submit(e, t, save) },
    div('nv-fields', field(t('volume'), 'volume', edit.volume, change('volume'), { maxLength: 80 }),
      field(`${chapterLabel(edit.chapter, lang)} · ${t('chapterTitle')}`, 'title', edit.title, change('title'), { required: true, maxLength: 120 })),
    field(t('paper'), 'body', edit.body, change('body'), { ref: scrollRef, readOnly: !!s.busy, required: true, spellCheck: false, placeholder: t('write') }, 'textarea'),
    sub(t('required')));
}

function Notes({ s, t, dialog, lang, category, setCategory }) {
  const { book, chapter } = s;
  const [all, setAll] = React.useState(false);
  const kind = category === 'reviews' ? 'character' : category;
  const visible = notesToDate(s, all);
  const rows = visible.filter(item => item.kind === kind || (kind === 'character' && item.kind === 'relation'));
  function edit(item) {
    dialog(item ? 'edit' : 'add', { title: '', text: '', status: '', from: '', to: '', kind,
      range: item ? item.chapter || '' : chapter?.chapter || '', ...item });
  }
  const names = new Map(book.items.filter(item => item.kind === 'character').map(item => [item.id, item.title]));
  return h('aside', { className: 'nv-notes', 'aria-label': t('reference') },
    div('nv-line', h('h2', null, t('reference')), !book.readOnly && tool('add', t('add'), () => edit(), { className: 'nv-link' })),
    div('nv-categories', ['character', 'setting', 'timeline', 'thread', 'reviews'].map(key => btn(t(key), () => setCategory(key), {
      key, 'aria-pressed': category === key }))),
    category === 'reviews' ? h(Reviews, { s, t }) : h(React.Fragment, null,
      chapter && div('nv-scope', [false, true].map(value => btn(t(value ? 'all' : 'current'), () => setAll(value), { key: String(value), 'aria-pressed': all === value }))),
      !rows.length && h('p', null, t('noNotes')),
      rows.map(item => h('section', { className: 'nv-entry', key: item.id },
        div('nv-line', h('h3', null, item.title), item.status && sub(item.status),
          !book.readOnly && small('edit', `${t('edit')}：${item.title}`, () => edit(item))),
        item.kind === 'relation' && div('nv-relation', names.get(item.from), h('span', { 'aria-hidden': true }, '―'), names.get(item.to)),
        h('p', null, item.text), all && item.chapter && sub(chapterLabel(item.chapter, lang))))));
}
function Reviews({ s, t }) {
  const { chapter } = s;
  if (!chapter?.reviews.length) return h('p', null, t('noReview'));
  return chapter.reviews.map((review, i) => h('section', { className: 'nv-entry', key: i },
    div('nv-line', h('h3', null, review.verdict), sub(review.by)),
    sub([review.version === chapter.version ? t('same') : t('other'), review.version.slice(0, 8), review.time].filter(Boolean).join(' · ')),
    h('p', null, review.note)));
}

function MaterialFields({ t, s, change, lang }) {
  const { form, book } = s;
  const options = values => values.map(([value, text]) => h('option', { key: value, value }, text));
  const people = book.items.filter(item => item.kind === 'character').map(item => [item.id, item.title]);
  const selector = (key, values, props) => field(t(key), key, form[key], change(key), props, 'select', options(values));
  return h(React.Fragment, null,
    div('nv-fields', selector('type', noteKinds.map(k => [k, t(k)]), { name: 'kind', value: form.kind, disabled: !!form.id, onChange: e => change('kind')(e.target.value) }),
      selector('range', [['', t('all')], ...book.chapters.map(r => [r.chapter, `${chapterLabel(r.chapter, lang)} ${r.title}`])])),
    form.kind === 'relation' && div('nv-fields', ['from', 'to'].map(key => h(React.Fragment, { key }, selector(key, [['', '—'], ...people], { required: true })))),
    field(t('noteTitle'), 'title', form.title, change('title'), { required: true, maxLength: 120 }),
    field(t('text'), 'text', form.text, change('text'), { maxLength: 8192, rows: 6 }, 'textarea'),
    field(t('status'), 'status', form.status, change('status'), { maxLength: 64 }));
}

function Popup({ ctx, close, navigate, chooseCategory }) {
  const { t, s, model, lang, dialog } = ctx;
  const { book, chapter, modal, form, busy } = s;
  const ref = React.useRef(null), heading = React.useId();
  React.useLayoutEffect(() => {
    const el = ref.current; el.showModal();
    return () => el.close();
  }, []);
  const material = modal === 'add' || modal === 'edit';
  const ai = modes.includes(modal);
  const action = ai ? 'stage' : material ? 'saveNote' : modal;
  const change = key => value => model.update({ form: { ...form, [key]: value, changed: true } });
  async function send() {
    let command;
    if (material) {
      command = materialCommand(s);
      if (!command) return model.update({ error: t('needPeople') });
    } else if (modal === 'create') command = { action: 'create', title: form.title.trim() };
    else if (modal === 'fork') command = { action: 'fork', book: book.id, expectedRevision: book.revision,
      ...(chapter && { chapter: chapter.chapter }), ...(form.title.trim() && { title: form.title.trim() }) };
    else command = handoffCommand(s, modal);
    if (await model.run(command)) {
      if (material) chooseCategory(form.kind === 'relation' ? 'character' : form.kind);
      else if (!ai) ctx.showPage();
    }
  }
  let content;
  if (modal === 'switch') {
    content = h(React.Fragment, null, s.books.map(row => btn(div('nv-line', row.title, sub(t(row.kind))), () => navigate(row.id),
      { key: row.id, className: 'nv-option', 'aria-current': row.id === book.id ? 'true' : undefined })),
    tool('add', t('create'), () => dialog('create', { title: '' })));
  } else if (modal === 'history') {
    content = chapter.versions.map((row, i) => btn(h(React.Fragment, null,
      div('nv-line', h('strong', null, row.title), sub(i ? row.stage : t('latest'))),
      sub([row.by, row.time, row.version.slice(0, 8)].filter(Boolean).join(' · ')),
      h('span', { className: 'nv-hash' }, `SHA-256 ${row.sha256}`)),
    () => navigate(book.id, chapter.chapter, row.version), { key: row.version, className: 'nv-option', 'aria-current': row.version === chapter.version ? 'true' : undefined }));
  } else if (modal === 'blocked') {
    content = h('label', null, t('ai'), h('textarea', { value: s.prompt, rows: 8, readOnly: true, onFocus: e => e.target.select() }));
  } else {
    content = h('form', { onSubmit: e => submit(e, t, send) },
      ai ? h(React.Fragment, null, h('p', null, t('aiHint')), h('strong', null, `${t(modal === 'review' ? 'editor' : 'writer')} · ${book.title} / ${chapter.title}`),
        sub(`${t('version')} ${chapter.version}`)) : h(React.Fragment, null,
        material ? h(MaterialFields, { t, s, change, lang }) : h(React.Fragment, null,
          h('p', null, t(modal === 'fork' ? 'forkHint' : 'createHint')),
          field(t('bookTitle'), 'title', form.title, change('title'), { maxLength: 120, required: modal === 'create' })),
        modal !== 'fork' && sub(t('required'))),
      div('nv-actions', btn(t('cancel'), close, { disabled: !!busy }),
        h('button', { type: 'submit', className: 'nv-primary', disabled: !!busy || s.verify }, t(action))));
  }
  return h('dialog', { ref, 'aria-labelledby': heading, onCancel: e => { e.preventDefault(); close(); } },
    div('nv-line', h('h2', { id: heading }, ai ? `AI ${t(modal)}` : t(modal)), small('close', t('close'), close, { disabled: !!busy })),
    h(Feedback, ctx), content);
}

function Desk(props) {
  const { sessionId, active, lang } = props;
  const t = novelText(lang), latest = React.useRef(), fallback = React.useRef(null);
  const retained = props.retained || fallback;
  React.useLayoutEffect(() => { latest.current = { ...props, t }; });
  const model = React.useMemo(() => createNovelModel(sessionId, retained, () => latest.current), [sessionId, retained]);
  const s = React.useSyncExternalStore(model.subscribe, model.snapshot);
  const { book, chapter, edit, busy, modal } = s;
  const [category, setCategory] = React.useState('character');
  const [focus, setFocus] = React.useState(false), [pane, setPane] = React.useState('paper');
  const [layout, setLayout] = React.useState('narrow'), [fold, setFold] = React.useState({});
  const root = React.useRef(null), scrollRef = React.useRef(null), formId = React.useId();
  const wasEditing = React.useRef(false), returning = React.useRef(false);
  React.useLayoutEffect(() => active ? model.attach() : undefined, [model, active]);
  React.useLayoutEffect(() => {
    if (!active) return;
    const observer = new ResizeObserver(([{ contentRect: { width } }]) => setLayout(width >= 990 ? 'wide' : width >= 715 ? 'medium' : 'narrow'));
    observer.observe(root.current); return () => observer.disconnect();
  }, [active]);
  React.useLayoutEffect(() => { setPane('paper'); }, [layout]);
  React.useLayoutEffect(() => {
    const body = scrollRef.current;
    if (body && edit && !wasEditing.current) {
      (edit.title ? body : body.form.elements.namedItem('title')).focus();
    } else if (body && (returning.current || (!edit && wasEditing.current))) {
      // Never steal focus back from a human who left during an async save.
      const doc = body.ownerDocument;
      if (doc.activeElement === doc.body) body.focus();
    }
    wasEditing.current = !!edit;
    returning.current = false;
  }, [!!edit, pane]);
  if (!active) return null;
  const wide = layout === 'wide', narrow = layout === 'narrow';
  const shelf = !focus && (narrow ? pane === 'library' : !fold.library && (wide || pane !== 'notes'));
  const notes = !focus && (wide ? !fold.notes : pane === 'notes');
  const page = !narrow || focus || pane === 'paper';
  const showPage = () => setPane('paper');
  function toggle(key) {
    if (narrow || (!wide && key === 'notes')) setPane(pane === key ? 'paper' : key);
    else { showPage(); setFold({ ...fold, [key]: key === 'library' ? shelf : notes }); }
  }
  function guard() {
    if (edit) { model.update({ error: t('inProgress') }); return false; }
    return !busy;
  }
  function dialog(key, form = null) {
    if (guard()) model.update({ modal: key, form });
  }
  function close() {
    if (!busy && (!s.form?.changed || window.confirm(t('discard')))) {
      model.update({ modal: '', form: null, verify: false, uncertain: false, prompt: '' });
      if (s.uncertain && ['create', 'fork'].includes(modal)) void model.open(book?.id, chapter?.chapter);
    }
  }
  async function navigate(bookId, n, version) {
    if (guard() && await model.open(bookId, n, version)) showPage();
  }
  function begin(fresh) {
    if (!guard()) return;
    const draft = makeDraft(s, fresh, t('first'));
    if (draft) { model.update({ edit: draft }); showPage(); }
  }
  function cancel() {
    if (!busy && (['body', 'title', 'volume'].every(k => edit[k] === chapter?.[k]) || window.confirm(t('discard')))) model.update({ edit: null, verify: false, uncertain: false });
  }
  const ctx = { s, t, lang, model, dialog, navigate, begin, showPage, scrollRef, formId, page };
  const fork = () => dialog('fork', { title: '' });
  const historical = chapter && chapter.versions[0]?.version !== chapter.version;
  const primary = edit ? h(React.Fragment, null, btn(t('cancel'), cancel, { disabled: !!busy }),
    h('button', { type: 'submit', form: formId, className: 'nv-primary', disabled: !!busy || s.verify, 'aria-keyshortcuts': 'Control+S Meta+S' }, icon('save'), t('save')))
    : book?.kind === 'sample' ? tool('fork', t('fork'), fork, { className: 'nv-primary' })
      : historical ? btn(t('latest'), () => navigate(book.id, chapter.chapter), { className: 'nv-primary' })
        : chapter?.editable && !book?.readOnly ? tool('edit', t('edit'), () => begin(false), { className: 'nv-primary' }) : null;
  function keyboard(event) {
    if (modal || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && (focus || pane !== 'paper')) {
      event.stopPropagation(); setFocus(false); showPage();
    }
    const shortcut = edit && editorCommand(event, scrollRef.current);
    if ((shortcut === 'save' || shortcut === 'suppress') && event.key.toLowerCase() === 's') {
      event.preventDefault(); event.stopPropagation();
      if (shortcut === 'save' && !busy && !s.verify) scrollRef.current?.form?.requestSubmit();
    }
  }
  const showAI = !!handoffCommand(s, 'continue');
  return h('section', { ref: root, lang, className: 'nv-desk', 'aria-label': t('desk'), onKeyDown: keyboard },
    h('style', null, novelCss),
    book && h('header', { className: 'nv-bar' },
      page && chapter && btn(t('skip'), () => scrollRef.current?.focus(), { className: 'nv-skip' }),
      !focus && tool('library', t('library'), () => toggle('library'), { 'aria-expanded': shelf }),
      !focus && tool('notes', t('notes'), () => toggle('notes'), { 'aria-expanded': notes }),
      h('span', { className: 'nv-kind' }, t(book.kind)),
      page ? div('nv-actions', tool(focus ? 'exit' : 'focus', t(focus ? 'exit' : 'focus'), () => { showPage(); setFocus(!focus); }),
        !edit && small('refresh', t('refresh'), () => navigate(book.id, chapter?.chapter), { disabled: !!busy }), primary)
        : tool('paper', t('return'), () => { returning.current = true; showPage(); }, { className: 'nv-primary' })),
    !modal && h(Feedback, ctx),
    book ? div('nv-layout', shelf && h(Shelf, ctx),
      h('div', { className: 'nv-center', hidden: !page }, edit ? h(Editor, ctx) : h(Manuscript, { ...ctx, key: `${book.id}:${chapter?.version}` }),
        (chapter || edit) && h('footer', { className: 'nv-footer' },
          sub(`${new Intl.NumberFormat(lang).format(edit ? Array.from(edit.body.replace(/\s/gu, '')).length : chapter.words)} ${t('chars')}`),
          edit ? sub(t('dirty')) : h(React.Fragment, null, sub(chapter.stage), tool('history', t('history'), () => dialog('history'))),
          book.kind === 'sample' && div('nv-ai', icon('ai'), sub(t('sampleAI'))),
          showAI && div('nv-ai', icon('ai'), 'AI', modes.map(key => btn(t(key), () => dialog(key), { key, 'aria-label': `AI ${t(key)}` }))))),
      notes && h(Notes, { ...ctx, key: `${book.id}:${chapter?.chapter}`, category, setCategory }))
      : !busy && div('nv-empty', s.error ? btn(t('retry'), () => model.open()) : tool('add', t('create'), () => dialog('create', { title: '' }), { className: 'nv-primary' })),
    modal && h(Popup, { key: modal, ctx, close, navigate, chooseCategory: setCategory }));
}

export function NovelDesk(props) {
  return h(Desk, { ...props, key: props.sessionId });
}
