import { ENGINE_LIMITS, validateData, validateDefinition } from '../engine/index.mjs';
import { missingInputs, addInputViews } from '../portable/inputs.mjs';
import { addView, change, find, language, newTable, without } from './model.mjs';
import { css, choices, ui } from './ui.mjs';
import { createFormula, fieldsPanel } from './fields.mjs';
import { layoutPanel, viewsPanel } from './views.mjs';
import { actionsPanel, seedPanel } from './actions.mjs';
export { emptyDefinition } from './model.mjs';

export function editorError(definition, data) {
  try {
    if (data == null) validateDefinition(definition);
    else validateData(definition, data);
    return '';
  } catch (error) { return String(error?.message || error); }
}

// A controlled v3 draft, not a save surface. Key by draft identity (not revision).
// Keep intermediate invalid input in the draft; only the owner can publish it.
export function createEditor(React) {
  const h = React.createElement;
  const Formula = createFormula(React);
  return function Editor({ definition: def, onChange: publishDraft, data, onDataChange, onValidityChange, locale = 'zh-CN', disabled = false }) {
    const t = language(locale);
    const [selection, selectState] = React.useState({ panel: 'fields' });
    const selectKey = name => value => selectState(prev => ({ ...prev, [name]: value }));
    const error = React.useMemo(() => editorError(def, data), [def, data]);
    const [pending, setPending] = React.useState(null);
    const [inputIssue, report] = React.useState(null);
    // Schema-only undo is safe only while both the exact draft and its seed are current.
    const [history, setHistory] = React.useState(null);
    const past = history?.head === def && history?.data === data ? history.past : [];
    function onChange(next) {
      setHistory({ head: next, data, past: [...past.slice(-29), def] });
      publishDraft(next);
    }
    function undo() {
      const head = past.at(-1);
      if (!head) return;
      setHistory({ head, data, past: past.slice(0, -1) });
      publishDraft(head);
    }
    const current = pending?.def === def && pending?.data === data && !disabled ? pending : null;
    const valid = !error && !current;
    React.useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
    React.useEffect(() => { if (pending && !current) setPending(null); }, [pending, current]);
    const writable = data != null && typeof onDataChange === 'function';
    const panel = selection.panel === 'seed' && !writable ? 'fields' : selection.panel;
    const confirm = (label, hint, apply) => setPending({ label, hint, apply, def, data });
    const x = { ...ui(h, t, confirm), def, data, Formula, update: onChange, limits: ENGINE_LIMITS };
    const { row, btn, note, input, select, remove, stack } = x;
    const title = t('手工建模', 'Manual editor');
    if (def?.version !== 3 || !def.tables?.length || !def.views?.length || def.tables.some(table => !table?.fields?.length)) {
      return h('div', { role: 'alert' }, error || t('请先转换为新版定义。', 'Convert to v3 first.'));
    }
    const table = find(def.tables, selection.table) ?? def.tables[0];
    const missing = error ? [] : missingInputs(def);
    const addInputs = () => {
      let next;
      try { next = addInputViews(def); } catch (cause) { report({ def, message: cause.message }); return; }
      report(null);
      onChange(next);
      selectState(prev => ({ ...prev, panel: 'views', view: next.views[def.views.length].key }));
    };
    const ti = def.tables.indexOf(table);
    const referenced = def.views.some(v => v.table === table.key || v.link?.table === table.key) || def.actions?.some(a => a.table === table.key);
    const editTable = values => onChange({ ...def, tables: change(def.tables, ti, values) });
    const add = mode => {
      const next = newTable(def, t, mode);
      const result = addView({ ...def, tables: [...def.tables, next] }, next);
      onChange(result);
      selectState({ panel: 'fields', table: next.key, view: result.views.at(-1).key });
    };
    const canAdd = def.tables.length < ENGINE_LIMITS.tables && def.views.length < ENGINE_LIMITS.views;
    const tabs = [['fields', t('数据与公式', 'Fields & formulas')], ...(writable ? [['seed', t('录入', 'Rows')]] : []),
      ['views', t('视图与联动', 'Views & links')], ['layout', t('布局', 'Layout')], ['actions', t('动作', 'Actions')]];
    return h('section', { className: 'wse', 'aria-label': title }, h('style', null, css),
      current && h('div', { className: 'wse-box', role: 'group', 'aria-label': current.label,
        onKeyDown: e => { if (e.key === 'Escape') { e.preventDefault(); setPending(null); } } },
      note(current.hint), row(btn(t('取消', 'Cancel'), () => setPending(null), { autoFocus: true }),
        btn(`${t('确认', 'Confirm ')}${current.label}`, () => { setPending(null); current.apply(); }))),
      h('fieldset', { disabled: disabled || !!current, className: 'wse-stack', 'aria-label': title },
        row(input(t('工作台名称', 'Workbench name'), def.name, name => onChange({ ...def, name }), { maxLength: 160 }),
          btn(t('撤销结构修改', 'Undo design edit'), undo, { disabled: !past.length })),
        h('div', { className: 'wse-row wse-heading', role: 'group', 'aria-label': title }, tabs.map(([key, label]) => btn(label, () => selectKey('panel')(key),
          { key, 'aria-pressed': panel === key }))),
        error ? h('div', { role: 'alert' }, `${t('请修正后再预览：', 'Fix before preview: ')}${error}`) : note(t('已通过结构校验', 'Structure validated')),
        missing.length > 0 && x.box(note(`${t('缺少录入入口：', 'No input view: ')}${missing.map(item => item.label).join(' · ')}`),
          btn(t('为缺少录入入口的表补齐视图', 'Add missing input views'), addInputs),
          inputIssue?.def === def && h('div', { role: 'alert' }, inputIssue.message)),
        ['fields', 'actions', 'seed'].includes(panel) && row(select(t('当前数据表', 'Selected table'), table.key, choices(def.tables),
          value => selectState(s => ({ ...s, table: value, field: undefined, record: undefined }))),
          panel === 'fields' && remove(t('删除表', 'Delete table'), () => onChange({ ...def, tables: without(def.tables, ti) }),
            def.tables.length === 1 || referenced || !!data?.[table.key])),
        panel === 'fields' && stack(row(btn(t('＋ 数据表', '+ Table'), () => add('records'), { disabled: !canAdd }),
          btn(t('＋ 参数组', '+ Parameters'), () => add('singleton'), { disabled: !canAdd }),
          btn(t('＋ 参数扫描', '+ Sweep'), () => add('scan'), { disabled: !canAdd })),
          note(t('新建表时自动创建对应视图。字段和表的标识固定，改名不影响引用。删除前请先移除关联视图、动作与数据。',
            'New tables include a view. Renaming preserves identifiers. Remove linked views, actions and data before deleting a table.')),
          fieldsPanel(x, table, editTable, selection.field, selectKey('field'))),
        panel === 'seed' && seedPanel(x, table, selectKey('record'), selection.record, onDataChange),
        panel === 'views' && viewsPanel(x, selection.view, selectKey('view')),
        panel === 'layout' && layoutPanel(x),
        panel === 'actions' && actionsPanel(x, table, selection.action, selectKey('action'))));
  };
}
