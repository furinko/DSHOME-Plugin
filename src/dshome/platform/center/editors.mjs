import { composeApp, exportPackage, importPackage, parseApp, templates, validateApp } from '../apps/index.mjs';
import { collectionTemplate } from '../apps/collection.mjs';
import { previewRevision } from '../core/index.mjs';
import { designApp } from '../ai/client.mjs';
import { boardsFor, pickModules, previewCommand, stalePreview } from './session.mjs';

export function revisionImpact(board, app) {
  const { resetKeys } = previewRevision(board, app);
  const label = m => `${m.title} (${m.key})`;
  return {
    reset: app.modules.filter(m => resetKeys.includes(m.key)).map(label),
    removed: board.app.modules.filter(m => !app.modules.some(n => n.key === m.key)).map(label),
  };
}

export function manualTemplates() { return [...templates(), collectionTemplate()]; }

export function modelIndex(models, selected) {
  if (!selected) return 0;
  return models?.findIndex(m => m.provider === selected.provider && m.model === selected.model) ?? -1;
}

export function createEditors(React, ui) {
  const { h, el, row, note, button, input, icon, select, field, check, Project, Cover } = ui;
  function Maker({ x }) {
    const { api, t, view, update, preview, session } = x;
    const [models, setModels] = React.useState(null);
    const index = modelIndex(models, view.designModel);
    const choose = i => {
      const { provider, model } = models[i];
      update({ designModel: { provider, model } });
    };
    const [error, setError] = React.useState('');
    const [round, refresh] = React.useState(0);
    const working = !!view.designing;
    React.useEffect(() => {
      const ctrl = new AbortController();
      setError(''); setModels(null);
      Promise.resolve().then(() => api.ai({ action: 'models' }, ctrl.signal)).then(result => {
        if (ctrl.signal.aborted) return;
        const models = result.models || [];
        setModels(models);
        if (models.length && !session.view().designModel) {
          const { provider, model } = models[0];
          update({ designModel: { provider, model } });
        }
      }).catch(e => { if (!ctrl.signal.aborted) { setModels([]); setError(e.message); } });
      return () => ctrl.abort();
    }, [api, round, session, update]);
    const generate = () => {
      const model = models?.[index];
      if (!model || working || !view.prompt.trim()) return;
      choose(index);
      session.generate(signal => designApp(api, view.prompt.trim(), { provider: model.provider, model: model.model, signal }));
    };
    return el('div', 'stack', el('div', 'prompt', h('textarea', { className: 'whc-input', rows: 3, value: view.prompt,
      'aria-label': t('Create'), 'data-whale-focus': 'prompt', placeholder: t('Prompt'), maxLength: 4000, disabled: working, onChange: e => update({ prompt: e.target.value }) }),
    note(t('Privacy')), models === null ? h('progress', { 'aria-label': t('Loading') }) : !models.length ?
      row(note(t('NoModel')), button(t('Retry'), () => refresh(round + 1))) : row(
        select(index, [...(index < 0 ? [[-1, t('ChooseModel')]] : []), ...models.map((m, i) => [i, `${m.name || m.model} · ${m.provider}`])],
          v => choose(+v), { disabled: working, 'aria-label': t('Model') }),
        !working && button('✧ ' + t('Generate'), generate, 'primary', { disabled: index < 0 || !view.prompt.trim() })),
    working && row(t('Designing'), h('progress'), button(t('Cancel'), session.cancelDesign)),
    (error || view.designError) && h('p', { className: 'whc-error', role: 'alert' }, error || view.designError)),
    h('h3', null, t('Templates')), el('div', 'templates', manualTemplates().map((app, i) => button(
      [h('b', { key: 'title' }, app.name), h('small', { key: 'desc' }, app.modules.map(m => m.title).join(' · '))],
      () => preview(app), 'template', { key: i, disabled: working }))));
  }
  function Import({ x }) {
    const { t, sheet, amend, attempt, preview, session } = x;
    return el('div', 'stack', note(t('ReadPackage')), h('input', { type: 'file', accept: 'application/json,.json', 'aria-label': t('ReadPackage'), onChange: e => {
      const file = e.target.files?.[0], ticket = session.local.importTicket = Symbol();
      e.target.value = '';
      if (file) attempt(async () => {
        if (file.size > 65536) throw Error(t('TooLarge'));
        const text = await file.text();
        if (session.local.importTicket === ticket) amend({ text });
      });
    } }), h('textarea', { value: sheet.text || '', className: 'whc-input whc-code', 'aria-label': t('ReadPackage'), 'data-whale-focus': 'import',
      onChange: e => { session.local.importTicket = null; amend({ text: e.target.value }); }, spellCheck: false }), note(t('Disclosure')),
    button(t('Preview'), () => attempt(() => preview(importPackage(sheet.text), { source: 'Import', parent: sheet })), 'primary', { disabled: !sheet.text?.trim() }));
  }
  function Collection({ item, t, change }) {
    const config = item.config;
    const names = new Map(config.status.options.map(o => [o.key, o.label]));
    return el('div', 'collection', row(field(t('View'), select(config.view, [['board', t('Board')], ['list', t('List')]], change)),
      note(config.status.label + ' · ' + names.get(config.status.initial))),
    el('div', 'samples ' + config.view, config.status.options.map(o => h('b', { key: o.key }, o.label))),
    note(`${t('Fields')} · `, config.fields.map(f => f.label + (f.expression ? ` = ${f.expression}` : '')).join(' / ')),
    config.actions?.length > 0 && note(`${t('Actions')} · `, config.actions.map(a => `${a.label}: ${a.target} = ${a.expression}`).join(' / ')),
    config.transitions.length > 0 && note(`${t('States')} · `, config.transitions.map(a => `${a.label}: ${names.get(a.from)} → ${names.get(a.to)}`).join(' / ')));
  }
  function Preview({ x, board }) {
    const { t, state, sheet, amend, attempt, run, session, finish, show } = x;
    const { app, raw, type } = sheet;
    const patch = part => amend({ app: { ...app, ...part }, acknowledged: false });
    const move = (i, j) => { const modules = [...app.modules]; modules.splice(j, 0, ...modules.splice(i, 1)); patch({ modules }); };
    const commit = () => run(async () => {
      const clean = validateApp(app);
      if (type === 'revise') await session.flush([sheet.boardId]);
      const next = await session.dispatch(previewCommand(sheet, clean, session.read().state));
      finish(next, type !== 'revise', sheet.source === 'Create');
    });
    if (raw != null) return el('div', 'stack', field(t('Raw'), h('textarea', { className: 'whc-input whc-code', rows: 12, spellCheck: false,
      value: raw, 'data-whale-focus': 'raw', onChange: e => amend({ raw: e.target.value }) })), row(button(t('Cancel'), () => amend({ raw: null })),
      button(t('Apply'), () => attempt(() => amend({ app: parseApp(raw), raw: null, acknowledged: false })), 'primary')));
    const outdated = stalePreview(sheet, state);
    let impact, invalid;
    if (type === 'revise' && !outdated) {
      try { impact = revisionImpact(board, app); } catch (error) { invalid = error.message; }
    }
    const caution = impact && (impact.reset.length || impact.removed.length);
    const spaces = state.spaces.filter(s => state.boards.some(b => b.id === s.boardId && !b.archived));
    return el('div', 'stack', h(Cover, { app }), field(t('Name'), input(app.name, name => patch({ name }), { maxLength: 80, 'data-whale-focus': 'name' })),
      type === 'create' && field(t('Position'), select(sheet.spaceId || '', [['', t('Solo')], ...spaces.map(s => [s.id, s.name])], spaceId => amend({ spaceId }))),
      ['create', 'createSpace'].includes(type) && h(Project, { t, state, label: t(type === 'create' ? 'BoardProject' : 'SpaceProject'), value: sheet.project, change: project => amend({ project }) }),
      row(h('h3', null, `${t('Modules')} · ${app.modules.length}`), button(t('Raw'), () => amend({ raw: JSON.stringify(app, null, 2) }), 'plain')),
      app.modules.map((m, i) => h('div', { className: 'whc-module', key: m.key }, input(m.title,
        title => patch({ modules: app.modules.map(n => n === m ? { ...n, title } : n) }), { 'aria-label': `${t('Modules')} ${i + 1}`, 'data-whale-focus': `module:${m.key}`, maxLength: 80 }),
      icon('↑', t('Up'), () => move(i, i - 1), { disabled: !i }), icon('↓', t('Down'), () => move(i, i + 1), { disabled: i === app.modules.length - 1 }),
      icon('×', t('Remove') + m.title, () => patch({ modules: app.modules.filter(n => n !== m) }), { disabled: app.modules.length === 1 }),
      m.kind === 'collection' ? h(Collection, { item: m, t, change: view => patch({ modules: app.modules.map(n => n === m ? { ...n, config: { ...n.config, view } } : n) }) }) :
        m.config && h('code', null, JSON.stringify(m.config)))),
      sheet.source === 'Import' && note(t('Disclosure')),
      outdated && note(t('Updated')), invalid && note(invalid),
      !!caution && el('div', 'prompt', impact.reset.length > 0 && h('strong', null, t('Reset'), impact.reset.join('、')),
        impact.removed.length > 0 && h('strong', null, t('Retire'), impact.removed.join('、')),
        check(t('ConfirmReset'), !!sheet.acknowledged, acknowledged => amend({ acknowledged }))),
      row(type === 'revise' && button(t('SaveAs'), () => amend({ type: 'saveAs' })),
        sheet.parent && button(t('Change'), () => show(sheet.parent)),
        button(t(type === 'revise' ? 'Save' : 'CreateOpen'), commit, 'primary', { disabled: !!invalid || !!caution && !sheet.acknowledged || outdated || sheet.project === ' ' || x.view.busy })));
  }
  function Share({ x, board }) {
    const { t } = x;
    const text = exportPackage(board.app);
    return el('div', 'stack', note(t('Disclosure')), h('textarea', { readOnly: true, className: 'whc-input whc-code', rows: 14,
      'aria-label': t('Share'), value: text, onFocus: e => e.target.select() }),
    h('a', { className: 'whc-btn primary', download: 'whale-package.json', href: 'data:application/json;charset=utf-8,' + encodeURIComponent(text) }, t('Download')));
  }
  function Compose({ x }) {
    const { t, sheet, amend, state, preview, attempt } = x;
    const selected = sheet.selections || [];
    const sources = boardsFor(state, 'all');
    const [over, hover] = React.useState(false);
    const drag = React.useRef(null);
    const pick = (b, k, on) => amend({ selections: pickModules(selected, b, k, on) });
    const draggable = (b, k) => ({ draggable: true, onDragStart: event => {
      event.stopPropagation(); drag.current = { b, k }; event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData('text/plain', b.name);
    }, onDragEnd: () => { drag.current = null; hover(false); } });
    const build = () => attempt(() => {
      const parts = selected.map(({ boardId, keys }) => ({ app: sources.find(b => b.id === boardId)?.app, keys }));
      preview(composeApp(sheet.name, parts), { type: 'createSpace', parent: sheet });
    });
    return el('div', 'stack', note(t('Selection')), field(t('Name'), input(sheet.name || '', name => amend({ name }), { maxLength: 80 })),
      h('div', { className: 'whc-drop' + (over ? ' over' : ''), onDragOver: e => { if (drag.current) { e.preventDefault(); hover(true); } },
        onDragLeave: () => hover(false), onDrop: e => { e.preventDefault(); hover(false); if (drag.current) pick(drag.current.b, drag.current.k, true); drag.current = null; } },
      selected.length ? selected.map(s => h('span', { key: s.boardId }, `${sources.find(b => b.id === s.boardId)?.name || '—'} · ${s.boardId} × ${s.keys.length}`)) : t('Drop')),
      el('div', 'sources', sources.length ? sources.map(b => {
        const keys = selected.find(s => s.boardId === b.id)?.keys ?? [];
        const project = b.project ?? state.spaces.find(s => s.id === b.spaceId)?.project ?? '';
        return h('section', { key: b.id, className: 'whc-source' }, h('b', draggable(b), check(`${b.name} · ${b.id} · ${project || t('None')} · ${t('Full')}`, keys.length === b.app.modules.length, on => pick(b, null, on))),
          row(...b.app.modules.map((m, i) => h('div', { key: m.key, ...draggable(b, m.key) }, check(`${m.title} · ${m.key} · ${(b.instances[i].project ?? project) || t('None')}`, keys.includes(m.key), on => pick(b, m.key, on))))));
      }) : note(t('NoResults'))), button(t('Preview'), build, 'primary', { disabled: !selected.length || !sheet.name?.trim() }));
  }
  return { Create: Maker, Preview, Import, Compose, Share };
}
