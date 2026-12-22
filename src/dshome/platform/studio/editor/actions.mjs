import { change, find, freshKey, optional, patch, removeAction, seedRecord, without } from './model.mjs';
import { choices } from './ui.mjs';

const writable = t => t && !t.scan && !t.readonly ? t.fields.filter(f => !f.readonly && f.formula === undefined) : [];
const effectFor = field => ({ type: field.transitions ? 'transition' : 'set', field: field.key,
  formula: field.transitions?.length ? JSON.stringify(field.transitions[0][1]) : field.key });
export function actionsPanel(x, table, key, choose) {
  const { t, def, update, h, Formula, stack, row, note, grid, btn, box, select, remove, input, check, more, limits } = x;
  const actions = def.actions ?? [];
  const action = find(actions, key) ?? actions[0];
  const index = actions.indexOf(action);
  const available = writable(table);
  const source = find(def.tables, action?.table);
  const options = writable(source);
  const insert = () => {
    const id = freshKey(actions, 'a');
    update({ ...def, actions: [...actions, { key: id, label: t('动作 ', 'Action ') + id.slice(1), table: table.key, effects: [effectFor(available[0])] }] });
    choose(id);
  };
  const edit = values => update({ ...def, actions: change(actions, index, values) });
  const unused = options.find(f => !action.effects.some(effect => effect.field === f.key));
  return stack(row(action && select(t('当前动作', 'Action'), action.key, choices(actions), choose),
    btn(t('＋ 为所选表添加动作', '+ Action on selected table'), insert, { disabled: !available.length || actions.length >= limits.actions })),
  note(t('每个按钮作用于一条记录，同时按原值计算。状态字段自动执行允许的流转，普通字段赋值。',
    'One button updates one row using its prior values. State fields follow their allowed transitions.')),
  !available.length && note(t('所选表无可写字段。', 'The selected table has no writable fields.')),
  action && source && box(row(h('strong', null, `${source.label} · ${action.key}`),
    remove(t('删除动作', 'Delete action'), () => update(removeAction(def, index)))),
  input(t('按钮文字', 'Button label'), action.label, label => edit({ label })),
  h('strong', null, t('显示在以下视图', 'Show in these views')),
  row(...def.views.filter(v => v.table === source.key).map(view => check(view.title, view.actions?.includes(action.key), enabled => {
    const keys = view.actions ?? [];
    const next = patch(view, { actions: optional(enabled ? [...keys, action.key] : keys.filter(k => k !== action.key)) });
    update({ ...def, views: def.views.map(v => v === view ? next : v) });
  }))),
  more(t('启用条件', 'Enabled when'), h(Formula, { x, table: source, label: t('布尔表达式，留空始终允许', 'Boolean condition; empty for always'),
    value: action.when, set: when => edit({ when: when || undefined }) })),
  ...action.effects.map((effect, i) => {
    const set = values => edit({ effects: change(action.effects, i, values) });
    const field = find(options, effect.field);
    return box(grid(select(t('修改字段', 'Update field'), effect.field, choices(options), v => set(effectFor(find(options, v)))),
      remove(t('移除操作', 'Remove effect'), () => edit({ effects: without(action.effects, i) }), action.effects.length === 1)),
    field?.type === 'enum' && row(...field.options.map(v => btn(v, () => set({ formula: JSON.stringify(v) })))),
    h(Formula, { x, table: source, label: t('新值表达式', 'Value expression'), value: effect.formula, set: formula => set({ formula }) }));
  }), btn(t('＋ 同时修改另一字段', '+ Update another field'), () => edit({ effects: [...action.effects, effectFor(unused)] }),
    { disabled: !unused || action.effects.length >= limits.effects })));
}

// Only for an explicitly writable manual seed, never a source file or a live table.
export function seedPanel(x, table, choose, rowId, onDataChange) {
  const { t, data, select, scalar, row, note, btn, remove, stack, grid } = x;
  if (table.scan || table.readonly) return note(t('此表为扫描表或只读表，无需手工录入。', 'No manual input for a sweep or read-only table.'));
  const records = data[table.key] ?? [];
  const record = records.find(r => r._id === rowId) ?? records[0];
  const save = next => onDataChange(patch(data, { [table.key]: optional(next) }));
  function add() {
    const item = seedRecord(table, records);
    if (!item) return;
    save([...records, item]); choose(item._id);
  }
  return stack(note(t('编辑手工初始记录。计算字段由预览计算，状态列使用默认初态。',
    'Enter initial rows. Preview evaluates formulas. State fields start at their default.')),
  row(record && select(t('当前记录', 'Current row'), record._id, records.map(r => [r._id, `${r._id} · ${String(r[table.primary ?? table.fields[0].key] ?? '').slice(0, 48)}`]), choose),
    btn(t('＋ 记录', '+ Row'), add, { disabled: !!table.singleton && records.length > 0 }),
    record && remove(t('删除记录', 'Delete row'), () => save(records.filter(r => r !== record)))),
  record && grid(...table.fields.filter(f => f.formula === undefined).map(f => scalar(f, record[f.key], value => save(change(records, records.indexOf(record), { [f.key]: value })),
    f.label + (f.unit ? ` (${f.unit})` : '') + (f.required || table.primary === f.key ? ' *' : ''), f.readonly || !!f.transitions))));
}
