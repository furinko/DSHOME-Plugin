import { collectionView, updateCollection } from '../apps/collection.mjs';
import { sameStamp } from './drafts.mjs';

// Formula columns and the current status are never sent back as editable data.
export function rawValues(config, values) {
  return Object.fromEntries(config.fields.filter(f => f.type !== 'formula').map(f => [f.key, values[f.key] ?? '']));
}

export function collectionCommand(boardId, module, guard, current, command) {
  if (!sameStamp(guard, current)) throw Error('记录已变化，不能覆盖');
  // Host repeats validation on the actual partition before accepting this action.
  updateCollection(module.config, current.data, command);
  const { instanceId, epoch, revision, project } = guard;
  return { type: 'collection', boardId, key: module.key, instanceId, epoch, revision, project, command };
}

export function createCollection(React, button) {
  const { createElement: h, useState, useMemo } = React;
  function Form({ draft, edit, stale, submit, close, busy, t }) {
    const { module, values, id } = draft;
    return h('form', { className: 'whm-form', onSubmit: e => {
      e.preventDefault();
      if (!stale && !busy) submit(id ? { type: 'edit', id, values } : { type: 'add', values });
    } },
    h('small', null, `${module.title} · ${draft.guard.project || t('none')}`),
    stale && h('div', { role: 'alert' }, t('recordStale')),
    module.config.fields.filter(f => f.type !== 'formula').map(f => h('label', { key: f.key }, f.label,
      h('input', { value: values[f.key], readOnly: stale || busy, inputMode: f.type === 'number' ? 'decimal' : 'text',
        maxLength: 2048, onChange: e => edit({ ...draft, issue: '', values: { ...values, [f.key]: e.target.value } }) }))),
    draft.issue && h('div', { role: 'alert' }, draft.issue),
    h('div', { className: 'whm-actions' }, button(t('cancel'), '', close, { text: true, disabled: busy }),
      h('button', { className: 'whm-accent', type: 'submit', disabled: stale || busy }, t(busy ? 'saving' : 'submit'))));
  }

  function Records({ module, data, submit, open, ask, t }) {
    const { config } = module;
    const [filters, set] = useState({ view: config.view, query: '', status: '' });
    const result = useMemo(() => {
      try { return collectionView(config, data, filters); } catch (e) { return { error: e.message }; }
    }, [config, data, filters]);
    const card = record => {
      const { id, values, status } = record;
      const label = config.status.options.find(v => v.key === status)?.label;
      return h('article', { key: id, className: 'whm-record' },
        h('div', { className: 'whm-row' }, h('small', null, id, ' · ', label),
          h('div', null, button(t('recordEdit'), '✎', () => open(record)),
            button(t('delete'), '−', () => ask(t('deleteHint'), () => submit({ type: 'remove', id }))))),
        h('dl', null, config.fields.map(f => h('div', { key: f.key }, h('dt', null, f.label),
          h('dd', { title: f.expression, className: f.type === 'formula' ? 'whm-calculated' : '' }, values[f.key] === '' ? '—' : values[f.key])))),
        h('div', { className: 'whm-actions' },
          config.transitions.map((tr, index) => tr.from === status && button(tr.label, '→', () => submit({ type: 'transition', id, index }),
            { key: 't' + index, text: true, className: 'whm-accent' })),
          config.actions?.map((a, index) => button(a.label, '', () => submit({ type: 'action', id, index }), { key: 'a' + index, text: true }))));
    };
    return h('div', { className: 'whm-records' },
      h('div', { className: 'whm-actions' }, button(t('recordAdd'), '+', () => open(), { text: true, className: 'whm-accent' }),
        ['board', 'list'].map(view => button(t(view === 'board' ? 'kanban' : 'list'), '', () => set({ ...filters, view }),
          { key: view, text: true, 'aria-pressed': filters.view === view }))),
      h('div', { className: 'whm-row' }, h('input', { type: 'search', placeholder: t('filter'), 'aria-label': t('filter'),
        value: filters.query, maxLength: 256, onChange: e => set({ ...filters, query: e.target.value }) }),
      h('select', { 'aria-label': config.status.label, value: filters.status, onChange: e => set({ ...filters, status: e.target.value }) },
        h('option', { value: '' }, `${config.status.label} · ${t('all')}`),
        config.status.options.map(s => h('option', { value: s.key, key: s.key }, s.label)))),
      result.error ? h('div', { role: 'alert' }, result.error) : result.view === 'board' ?
        h('div', { className: 'whm-lanes' }, result.groups.map(group => h('section', { key: group.key, 'aria-label': group.label },
          h('strong', null, `${group.label} · ${group.records.length}`),
          group.records.length ? group.records.map(card) : h('small', null, t('recordEmpty'))))) :
        result.records.length ? result.records.map(card) : h('small', null, t('recordEmpty')));
  }
  return { Form, Records };
}
