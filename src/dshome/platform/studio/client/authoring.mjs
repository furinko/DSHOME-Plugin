import { createEditor, emptyDefinition } from '../editor/index.mjs';
import { createBinding } from '../binding/client.mjs';
import { isArchived } from '../../core/model.mjs';
import { suggestFolder, review, request, caption } from './forms.mjs';

export function authoring(React, ui) {
  const { h, box, row, stack, field, check, btn, note, input, area, select, heading, progress } = ui;
  const Editor = createEditor(React);
  const Binding = createBinding(React);
  function Bind({ x }) {
    const { t, s, tab, locale } = x;
    return box('form', heading(t('Bind')), note(caption(s.board)), note(t('Lease')),
      h(Binding, { board: s.board, locale, state: s.form.binding ?? null, disabled: !!s.busy,
        request: (r, signal) => tab.binding(s.instance, 'inspectBinding', r, signal),
        onChange: binding => { if (tab.read().instance === s.instance) tab.amend({ binding }); },
        onBind: r => tab.binding(s.instance, 'bind', r) }));
  }
  function project({ t, s, tab }) {
    if (s.board) return note(caption(s.board));
    return field(t('Project'), stack(input(s.form.project, project => tab.amend({ project }), { maxLength: 256, placeholder: t('DefaultPartition') }), note(t('Partition'))));
  }
  function folder({ t, s, tab }, required) {
    return field(t(required ? 'RequiredSource' : 'Source'), input(s.form.root, root => tab.amend({ root, explicitRoot: true }),
      { maxLength: 2048, spellCheck: false, autoComplete: 'off', placeholder: t('Path') }));
  }
  function submit({ s, tab, flushLegacy }) {
    tab.run(request(s), s.page === 'upgrade' ? () => flushLegacy(s.form.boardId) : undefined);
  }
  function Designer({ x }) {
    const { s, t, tab, locale } = x, { form } = s;
    return stack(row(heading(t(s.board ? 'Edit' : 'Blank')), box('grow'),
      btn(t('Check'), () => submit(x), !s.valid || !!s.busy, 'primary')), project(x),
    h(Editor, { key: s.instance, definition: form.definition, data: s.board?.data ?? form.data,
      onChange: definition => tab.amend({ definition }), ...(!s.board && { onDataChange: data => tab.amend({ data }) }),
      onValidityChange: x.validity, locale, disabled: !!s.busy }), !s.valid && note(t('Invalid')));
  }
  function Start({ x }) {
    const { api, s, tab, t, active } = x, { form } = s;
    const [choices, list] = React.useState(null), [round, retry] = React.useState(0);
    const [issue, error] = React.useState('');
    React.useLayoutEffect(() => {
      if (active && s.checking) return tab.clearPreflight;
    }, [active, s.checking, tab]);
    React.useEffect(() => {
      if (!active || s.checking) return;
      const ctrl = new AbortController();
      list(null); error('');
      Promise.resolve().then(() => api.ai({ action: 'models' }, ctrl.signal)).then(({ models }) => {
        if (ctrl.signal.aborted) return;
        list(models);
        if (!tab.read().form.model && models.length) tab.amend({ model: models[0] }, false);
      }).catch(e => { if (!ctrl.signal.aborted) { list([]); error(e.message); } });
      return () => ctrl.abort();
    }, [api, tab, active, round, !!s.checking]);
    const index = choices?.findIndex(m => m.provider === form.model?.provider && m.model === form.model?.model) ?? -1;
    const verify = () => {
      if (index < 0) return;
      try { tab.set({ checking: review(form, t), issue: null }); } catch (e) { tab.fail(e); }
    };
    if (s.checking) {
      const { prompt, model, provider, root } = s.checking;
      const stage = s.readiness?.stage;
      const reason = stage ? `[${stage}] ${t(stage)}` : t('PreflightFailed');
      return box('form', box('hero', heading(t('Review')), h('b', null, t('PromptSent')), box('text', prompt),
        note(`${t('Model')} · ${model} / ${provider}`), note(`${t('Project')} · ${s.board?.project || form.project.trim() || t('DefaultPartition')}`),
        root ? stack(h('strong', null, root), note(t('FolderScope'))) : h('strong', null, t('NoFiles')),
        s.board && note(t('ReviseScope')), note(t('Privacy')), note(t('Budget')), note(t('Lease')),
        box('card', row(btn(t('Preflight'), tab.preflight, !!s.busy), s.busy === 'preflight' && btn(t('Cancel'), tab.clearPreflight)),
          note(t('PreflightHint')), s.busy === 'preflight' && h('div', { role: 'status' }, t('PreflightBusy'), progress(t('PreflightBusy'))),
          s.readiness && (s.readiness.ok ? h('div', { role: 'status', className: 'wsc-status' }, t('PreflightReady')) :
            h('div', { role: 'alert', className: 'wsc-alert' }, reason))),
        row(btn(t('ModifyScope'), () => tab.set({ checking: false, issue: null })), box('grow'),
          btn(t('Consent'), () => submit(x), !!s.busy, 'primary'))));
    }
    return box('form', box('hero',
      row(h('strong', { className: 'wsc-maker-tag' }, t('Builder')), s.board && note(caption(s.board))),
      heading(t(s.board ? 'Modify' : 'Prompt')),
      note(t(s.board ? 'MakerRevision' : 'MakerBrief')),
      area(form.prompt, prompt => tab.amend({ prompt, ...(!form.explicitRoot && { root: suggestFolder(prompt) }) }), {
        'aria-label': t(s.board ? 'Modify' : 'Prompt'), rows: 5, maxLength: 4000, placeholder: t(s.board ? 'AmendHint' : 'Hint'), 'data-whale-focus': 'studio-request',
      }), s.lastFailure && ui.summary(t('PreviousRun'), ui.failedRun(t, s.lastFailure, true)),
      stack(folder(x, false), note(t('PathHint'))), box('grid', !s.board && project(x), field(t('Model'),
        !choices ? progress(t('Models')) : select(index, [[-1, t('Choose')], ...choices.map((m, i) => [i, `${m.name || m.model} · ${m.provider}`])],
          value => tab.amend({ model: choices[Number(value)] || null }, false)))),
      choices && !choices.length && note(issue || t('NoModel')),
      row(btn(t('Models'), () => retry(n => n + 1), !choices, 'plain'), box('grow'),
        btn(t('Review') + ' →', verify, !form.prompt.trim() || index < 0, 'primary'))));
  }
  function Import({ x }) {
    const { tab, t, s } = x;
    const ticket = React.useRef(null);
    React.useEffect(() => () => { ticket.current = null; }, []);
    const read = async event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const token = ticket.current = Symbol();
      tab.amend({ text: '' });
      try {
        if (file.size > 1024 * 1024) throw Error(t('Large'));
        const text = await file.text();
        if (ticket.current === token) tab.amend({ text });
      } catch (e) { if (ticket.current === token) tab.fail(e); }
    };
    return box('form', heading(t('Import')), note(t('ImportHint')),
      field(t('File'), h('input', { type: 'file', accept: '.json,application/json', onChange: read })),
      field(t('Text'), area(s.form.text, text => { ticket.current = null; tab.amend({ text }); }, { rows: 10, maxLength: 1048576, spellCheck: false })),
      project(x), btn(t('Check'), () => submit(x), !s.form.text.trim(), 'primary'));
  }
  function Compose({ x }) {
    const { s, tab, t } = x, { parts, name } = s.form;
    const boards = (x.activeBoards ?? x.boards).filter(board => board.archived !== true);
    return box('form', heading(t('Compose')), note(t('ComposeHint')),
      field(t('Name'), input(name, name => tab.amend({ name }), { maxLength: 160 })), project(x),
      !boards.length && note(t('NoMatch')), boards.map(board => {
        const part = parts.find(p => p.id === board.id);
        const change = keys => tab.amend({ parts: parts.map(p => p === part ? { ...p, keys } : p) });
        return h('div', { className: 'wsc-card', key: board.id }, check(caption(board), !!part, yes => tab.part(board.id, yes)),
          part && stack(note(`v${part.revision} · ${part.keys.length}/${part.views.length}`),
            check(t('All'), part.keys.length === part.views.length, yes => change(yes ? part.views.map(v => v.key) : [])),
            box('grid', part.views.map(v => h('div', { key: v.key }, check(v.title, part.keys.includes(v.key),
              yes => change(yes ? [...part.keys, v.key] : part.keys.filter(k => k !== v.key))))))));
      }), btn(t('Check'), () => submit(x), !name.trim() || !parts.length || parts.some(p => !p.keys.length), 'primary'));
  }
  function Share({ x }) {
    const { s, tab, t } = x, { text, reviewed } = s.form;
    const [url, set] = React.useState('');
    React.useEffect(() => {
      if (!text || !reviewed) return;
      const blob = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      set(blob);
      return () => URL.revokeObjectURL(blob);
    }, [text, reviewed]);
    return box('form', heading(t('Share')), note(t('ShareHint')),
      field(t('Text'), h('textarea', { className: 'wsc-input', rows: 12, readOnly: true, value: text, onFocus: e => e.target.select() })),
      check(t('Reviewed'), !!reviewed, reviewed => tab.amend({ reviewed }, false), { disabled: !text }),
      url && reviewed && h('a', { className: 'wsc-btn primary', href: url, download: 'whale-v3.json' }, t('Download')));
  }
  function Upgrade({ x }) {
    const { s, tab, t, state } = x;
    const legacy = state?.boards.filter(board => !isArchived(state, board)) ?? [];
    return box('form', heading(t('Upgrade')), note(t('UpgradeHint')),
      field(t('Legacy'), select(s.form.boardId, [['', t('Choose')], ...legacy.map(b => [b.id, `${b.name} · ${b.id}`])], boardId => tab.amend({ boardId }))),
      project(x), btn(t('Check'), () => submit(x), !legacy.some(b => b.id === s.form.boardId), 'primary'));
  }
  function Refresh({ x }) {
    const { s, t } = x;
    return box('form', heading(t('Refresh')), project(x), note(t('RefreshHint')), note(t('Lease')),
      ...Object.values(s.board.bindings || {}).map(b => note(`${b.path} · ${b.sheet}`)), folder(x, true),
      btn(t('Compare'), () => submit(x), !s.form.root.trim(), 'primary'));
  }
  function NewMenu({ x }) {
    const { session, locale, t, state } = x;
    const boards = (x.activeBoards ?? x.boards).filter(board => board.archived !== true);
    const page = x.s?.page;
    const item = (key, label, onClick, extraDisabled = false) => {
      const current = page === key;
      return btn(label, onClick, current || extraDisabled, '', { 'aria-pressed': current });
    };
    return h('div', { className: 'wsc-row wsc-newmenu-row' },
      h('div', { className: 'wsc-seg wsc-newmenu', role: 'group', 'aria-label': t('Create') },
        item('create', t('Create'), () => session.open('create')),
        item('manual', t('Blank'), () => session.open('manual', { definition: emptyDefinition(locale), data: {} })),
        item('import', t('Import'), () => session.open('import')),
        item('compose', t('Compose'), () => session.open('compose'), !boards.length)),
      page !== 'upgrade' && state?.boards?.some(b => !isArchived(state, b))
        ? btn(t('Upgrade'), () => session.open('upgrade'), false, 'plain') : null);
  }
  return { NewMenu, pages: { create: Start, manual: Designer, import: Import, upgrade: Upgrade, compose: Compose, share: Share, refresh: Refresh, bind: Bind } };
}
