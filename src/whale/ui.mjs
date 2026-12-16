import React from 'react';
import { evaluateScene } from './engine.mjs';
import { parseRows } from './data.mjs';
import { comparison, display, requestText, rowFromInputs } from './ui-model.mjs';
import { css } from './ui-css.mjs';

const h = React.createElement, pageSize = 50;
const button = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label);
const div = (className, ...children) => h('div', { className }, ...children);
const muted = text => h('span', { className: 'wh-muted' }, text);
export function WhaleMark({ size = 24 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 28 28', fill: 'currentColor', 'aria-hidden': true },
    h('path', { fillRule: 'evenodd', d: 'M2 14c0-6 9-8 15-3 2 2 4 2 5 1-2-2-2-5-1-7 2 1 3 2 4 4l3-2c0 3-1 5-3 7-2 6-7 9-13 9C6 23 2 19 2 14Zm5-1a1.3 1.3 0 1 0 2.6 0 1.3 1.3 0 1 0-2.6 0ZM4 16q5 4 11 0-5 7-11 0Z' }));
}

function Prompt({ state, stage, showChat, t, update, cancel }) {
  const { scene, edit, busy } = state;
  const text = scene ? edit.text : state.intent;
  const request = requestText(t, text, scene);
  function prepare() {
    let staged = false;
    try { staged = stage(request); } catch { /* leave a selectable request */ }
    if (!staged) return update({ fallback: true });
    update({ ...(scene ? { edit: null } : { intent: '' }), notice: t('staged') });
    showChat();
  }
  return div('wh-prompt',
    h('textarea', { 'aria-label': t(scene ? 'revise' : 'heading'), placeholder: t(scene ? 'revisePlaceholder' : 'placeholder'),
      value: text, rows: 3, disabled: !!busy, onChange: e => update(scene ? { edit: { ...edit, text: e.target.value } } : { intent: e.target.value }) }),
    div('wh-row', muted(t('hint')), scene && button(t('cancel'), cancel),
      button(t('stage'), prepare, { className: 'wh-main', disabled: !!busy || !text.trim() || !state.connected || !state.loaded || state.toolAvailable === false })),
    state.fallback && div('wh-fallback', h('p', { role: 'alert' }, t('blocked')),
      h('textarea', { readOnly: true, 'aria-label': t('blocked'), value: request, onFocus: e => e.target.select() }), button(t('chat'), showChat)));
}

function Home(props) {
  const { state, t, model } = props;
  return div('wh-home', h('h1', null, h(WhaleMark, { size: 32 }), t('heading')), h(Prompt, props),
    h('h2', null, t('session'), state.loaded && muted(state.scenes.length)),
    state.loaded && !state.scenes.length && muted(t('empty')),
    state.scenes.map(item => button(h(React.Fragment, null, h('strong', null, item.title),
      muted(`${item.rowCount} ${t('rows')} · v${item.revision}`), '›'), () => model.refresh(state.sessionId, item.id),
    { className: 'wh-item', key: item.id, disabled: !!state.busy || !state.connected })));
}

function Table({ fields, rows, offset = 0, onEdit, disabled, t }) {
  return div('wh-scroll', h('table', { 'aria-label': t('details') },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, '#'),
      fields.map(f => h('th', { key: f.key, scope: 'col', title: f.expression || f.key, className: f.type === 'text' ? '' : 'wh-num' },
        f.type === 'formula' && h('span', { 'aria-label': t('formula') }, 'ƒ '), f.label)), onEdit && h('th', null, t('edit')))),
    h('tbody', null, rows.map((row, i) => h('tr', { key: i }, h('th', { scope: 'row' }, offset + i + 1),
      fields.map(f => h('td', { key: f.key, title: String(row[f.key] ?? ''), className: f.type === 'text' ? '' : 'wh-num' }, display(row[f.key]))),
      onEdit && h('td', null, button(t('edit'), () => onEdit(offset + i), { disabled, 'aria-label': `${t('edit')} #${offset + i + 1}` })))))));
}

function Overview({ scene, rows, metrics, t }) {
  const [measure, setMeasure] = React.useState('');
  const options = scene.fields.filter(f => f.type !== 'text' && rows.some(row => Number.isFinite(row[f.key])));
  const field = options.find(f => f.key === measure) || options.find(f => f.type === 'formula') || options[0];
  const bars = field && comparison(rows, field, scene.fields.find(f => f.type === 'text'));
  if (!rows.length) return null;
  return div('wh-overview',
    metrics.length > 0 && h('dl', null, scene.metrics.map((metric, i) => h('div', { key: i },
      h('dt', null, metric.label), h('dd', { title: String(metrics[i] ?? '') }, display(metrics[i]))))),
    bars?.length > 1 && div('wh-chart', div('wh-row', h('select', { 'aria-label': t('measure'), value: field.key, onChange: e => setMeasure(e.target.value) },
      options.map(f => h('option', { key: f.key, value: f.key }, f.label))), muted(t('chart'))),
    bars.map(({ i, label, value, left, width, zero }) => h('div', { className: 'wh-bar', key: i, title: `#${i + 1} ${label || ''} · ${value}` },
      h('span', null, label || `#${i + 1}`), h('div', { 'aria-hidden': true }, h('b', { style: { left: `${zero}%` } }),
        h('i', { style: { left: `${left}%`, width: `${width}%` }, 'data-negative': value < 0 })), h('span', null, display(value))))));
}

function Editor(props) {
  const { state, t, model, update, cancel } = props;
  const { scene, edit, sessionId } = state;
  const fields = scene.fields.filter(f => f.type !== 'formula');
  const save = cmd => model.save(sessionId, cmd);
  function submitRow() {
    try {
      const row = rowFromInputs(fields, edit.values, t('invalidNumber'));
      save(edit.kind === 'append' ? { action: 'append', rows: [row] } : { action: 'edit', rowIndex: edit.index, row });
    } catch (e) { update({ error: e.message }); }
  }
  const parsed = React.useMemo(() => {
    if (edit.kind !== 'import' || !edit.text) return {};
    try { return { rows: parseRows(edit.text, scene.fields) }; } catch (e) { return { error: e.message }; }
  }, [scene, edit]);
  const actions = (label, onClick, disabled) => div('wh-row', muted(t('unsaved')), button(t('cancel'), cancel),
    button(label, onClick, { disabled: disabled || !state.connected || !!state.latest, className: 'wh-main' }));
  let form;
  if (edit.kind === 'revise') form = h(Prompt, props);
  else if (edit.kind === 'undo') form = div('', h('p', null, t('confirmUndo')), actions(t('undoOK'), () => save({ action: 'undo' })));
  else if (edit.kind === 'import') form = div('wh-import',
    muted(t('fileHint') + fields.map(f => f.label).join(', ')),
    h('input', { type: 'file', accept: '.csv,.json,text/csv,application/json', 'aria-label': t('import'), onChange: e => {
      const file = e.target.files[0]; e.target.value = '';
      if (file && (!edit.text || window.confirm(t('replace')))) model.readFile(sessionId, file);
    } }),
    h('textarea', { rows: 5, spellCheck: false, 'aria-label': 'CSV / JSON', placeholder: fields.map(f => f.key).join(','),
      value: edit.text, onChange: e => update({ edit: { ...edit, text: e.target.value } }) }),
    parsed.error && h('span', { role: 'alert' }, parsed.error),
    parsed.rows && div('', muted(t('preview')), h(Table, { fields, rows: parsed.rows.slice(0, 3), t })),
    actions(t('saveImport') + (parsed.rows ? ` · ${parsed.rows.length} ${t('rows')}` : ''), () => save({ action: 'append', rows: parsed.rows }), !parsed.rows));
  else form = div('', div('wh-fields', fields.map(f => h('label', { key: f.key }, f.label,
    h(f.type === 'text' ? 'textarea' : 'input', { rows: 1, inputMode: f.type === 'number' ? 'decimal' : undefined,
      value: edit.values[f.key] ?? '', onChange: e => update({ edit: { ...edit, values: { ...edit.values, [f.key]: e.target.value } } }) })))),
  actions(t('save'), submitRow));
  return h('fieldset', { disabled: !!state.busy }, h('legend', null, t(edit.kind), edit.kind === 'edit' && ` #${edit.index + 1}`),
    state.latest && div('wh-fallback', h('p', { role: 'alert' }, `${t('conflict')} v${state.latest.revision}`),
      h('textarea', { readOnly: true, value: edit.text || JSON.stringify(edit.values), onFocus: e => e.target.select(), 'aria-label': t('unsaved') }),
      button(t('latest'), () => { if (window.confirm(t('discard'))) update({ scene: state.latest, edit: null }); })), form);
}

function Detail(props) {
  const { state, update, t } = props;
  const { scene, edit } = state;
  const [page, setPage] = React.useState(0);
  const data = React.useMemo(() => { try { return evaluateScene(scene); } catch (e) { return { error: e.message }; } }, [scene]);
  if (data.error) return h('p', { role: 'alert' }, data.error);
  const { rows } = data, last = Math.max(0, Math.ceil(rows.length / pageSize) - 1), offset = Math.min(page, last) * pageSize;
  function start(kind, index) {
    update({ edit: { kind, index, text: '', values: index === undefined ? {} : scene.rows[index] } });
  }
  const locked = !!state.busy || !state.connected;
  return div('wh-detail', div('wh-row', h('h1', null, scene.title), muted(`v${scene.revision} · ${rows.length} ${t('rows')}`)),
    edit ? h(Editor, props) : div('wh-row wh-tools', ['append', 'import', 'revise', 'undo'].map(kind => button(t(kind), () => start(kind), {
      key: kind, disabled: locked || (kind === 'undo' && !scene.canUndo) || (kind === 'revise' && state.toolAvailable === false),
      className: kind === 'append' ? 'wh-main' : '',
    }))),
    !edit && h(Overview, { t, scene, ...data }),
    rows.length ? h(Table, { t, rows: rows.slice(offset, offset + pageSize), fields: scene.fields, offset, disabled: locked || !!edit, onEdit: i => start('edit', i) }) : muted(t('none')),
    last > 0 && div('wh-row', muted(`${offset / pageSize + 1} / ${last + 1}`), button(t('prev'), () => setPage(offset / pageSize - 1), { disabled: !offset }),
      button(t('next'), () => setPage(offset / pageSize + 1), { disabled: offset / pageSize === last })));
}

export function Whale(props) {
  const { state, model, t, legacy, extras, fullscreen } = props;
  const { scene, edit, sessionId, busy, recovery } = state;
  const update = patch => model.update(sessionId, { fallback: false, ...patch });
  const cancel = () => { if ((!edit.text && !['edit', 'append'].includes(edit.kind)) || window.confirm(t('discard'))) update({ edit: null }); };
  const blocked = !!busy || !!edit || !!recovery;
  return h('section', { className: 'dshome-whale', 'aria-label': t('title') }, h('style', null, css),
    div('wh-row wh-nav', scene ? button('‹ ' + t('home'), () => update({ scene: null }), { disabled: blocked }) : h('strong', null, t('title')),
      edit && edit.kind !== 'revise' ? button(t('check'), () => model.verify(sessionId), { disabled: !!busy || !state.connected }) :
        button('↻ ' + t('refresh'), () => model.refresh(sessionId), { disabled: blocked || !state.connected }),
      fullscreen && button('⛶', fullscreen, { 'aria-label': t('fullscreen'), title: t('fullscreen') }), legacy && button(t('legacy'), legacy), extras),
    div('wh-notices', busy && h('progress', { 'aria-label': t(busy) }),
      (busy || state.notice) && h('span', { role: 'status' }, busy ? t(busy) : state.notice),
      !state.connected && h('span', { role: 'status' }, state.unavailable || t('offline')),
      state.toolAvailable === false && h('span', { role: 'status' }, t('noTool')),
      state.error && h('span', { role: 'alert' }, state.error)),
    recovery ? div('wh-content', h('p', { role: 'alert' }, t('recovery')), h('textarea', { readOnly: true, value: recovery, rows: 10, 'aria-label': t('recovery') }),
      button(t('clear'), () => { if (window.confirm(t('discard')) && update({ recovery: null })) model.refresh(sessionId); })) :
      h('div', { key: scene?.id || '', className: 'wh-content' }, h(scene ? Detail : Home, { ...props, update, cancel })));
}
