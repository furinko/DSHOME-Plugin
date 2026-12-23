import { choices, pair } from './ui.mjs';
import { change, find, move, newField, patch, relationFormula, renameOption, setType, without } from './model.mjs';

export function createFormula(React) {
  return function Formula({ x, table, label, value = '', set, exclude }) {
    const { def, t, h, input, btn, note, more, stack, select, grid } = x;
    const [relation, update] = React.useState({ op: 'lookup' });
    const { op, local, target, field } = relation;
    const change = values => update(old => ({ ...old, ...values }));
    const source = find(def.tables, relation.table);
    const match = op === 'lookup' ? source?.primary : target;
    const available = table.fields.filter(f => f.key !== exclude);
    const refs = available.map(f => [f.key, f.label]);
    for (const other of def.tables) if (other.singleton && other.key !== table.key) {
      for (const f of other.fields) refs.push([`${other.key}.${f.key}`, `${other.label} · ${f.label}`]);
    }
    const insert = text => set(value + text);
    const linked = relationFormula({ op, field, target: match, table: source?.key, local });
    const ready = source && find(source.fields, field) && (op === 'lookup' || match ? !!match && !!find(available, local) : true);
    return stack(input(label, value, set, { rows: 2, className: 'wse-code', maxLength: 1024, spellCheck: false }),
      h('div', { className: 'wse-row wse-tags' }, refs.map(([k, name]) => btn(`${name} · ${k}`, () => insert(k), { key: k }))),
      more(t('关联查表 / 分组汇总', 'Lookup / aggregate'),
        grid(select(t('计算方式', 'Operation'), op, [['lookup', t('按唯一键查找', 'Unique lookup')], ['sum', t('合计', 'Sum')],
          ['avg', t('平均', 'Average')], ['min', t('最小', 'Minimum')], ['max', t('最大', 'Maximum')], ['count', t('计数', 'Count')]], v => change({ op: v })),
        select(t('来源表', 'Source table'), source?.key, choices(def.tables), v => update({ op, table: v }))),
        source && grid(select(t('取值字段', 'Value field'), field, choices(source.fields), v => change({ field: v })),
          op === 'lookup' ? note(match ? `${t('唯一键', 'Primary key')}: ${match}` : t('请先为来源表设置唯一键。', 'Set a primary key on the source table first.')) :
            select(t('分组字段', 'Group by'), target, choices(source.fields), v => change({ target: v }), t('全部记录', 'All rows')),
          match && select(t('本表匹配字段', 'Match local field'), local, choices(available), v => change({ local: v }))),
        ready && h('code', null, linked), btn(t('插入表达式', 'Append expression'), () => insert(linked), { disabled: !ready })),
      more(t('公式提示', 'Formula help'), note(t('点击字段可追加引用。单例表用 表.字段；空值会传递。字符串请加引号。',
        'Click a field to append. Use table.field for a singleton. Missing values propagate. Quote strings.')),
        h('code', null, '+ - * / ^  == != > < && ||   if(test, a, b)   round(x, 2)   coalesce(x, 0)   convert(x, factor, "unit")')));
  };
}

function enumEditor(x, field, edit) {
  const { t, btn, check, row, grid, box, input, select, remove } = x;
  const { options, transitions } = field;
  return box(...options.map((option, i) => row(input(`${t('选项', 'Option')} ${i + 1}`, option, v => edit(renameOption(field, i, v))),
    remove(t('移除选项', 'Remove option'), () => edit({ options: without(options, i),
      ...(field.default === option ? { default: undefined } : {}),
      ...(transitions ? { transitions: transitions.filter(pair => !pair.includes(option)) } : {}) }), options.length <= 1))),
  row(btn(t('添加选项', 'Add option'), () => edit({ options: [...options, ''] })),
    field.formula === undefined && check(t('限制状态流转', 'Require transitions'), !!transitions,
      v => edit(v ? { transitions: [], default: field.default ?? options[0] } : { transitions: undefined }))),
  ...(transitions ?? []).map(([from, to], i) => {
    const assign = next => edit({ transitions: transitions.map((pair, j) => i === j ? next : pair) });
    return grid(select(t('从状态', 'From'), from, pair(options), v => assign([v, to])),
      select(t('到状态', 'To'), to, pair(options), v => assign([from, v])),
      remove(t('移除流转', 'Remove rule'), () => edit({ transitions: without(transitions, i) })));
  }), transitions && btn(t('添加允许的流转', 'Add allowed transition'), () => edit({ transitions: [...transitions, [options[0], options[1]]] }),
    { disabled: options.length < 2 }));
}

export function fieldsPanel(x, table, editTable, fieldKey, selectField) {
  const { def, t, h, stack, grid, row, box, btn, note, input, num, check, select, remove, order, scalar, Formula, data, limits } = x;
  const { fields, scan } = table;
  const field = find(fields, fieldKey) ?? fields[0];
  const i = fields.indexOf(field);
  const rows = data?.[table.key] ?? [];
  const occupied = rows.some(r => Object.hasOwn(r, field.key));
  const edit = values => editTable({ fields: change(fields, i, values) });
  const formula = field.formula !== undefined;
  const types = [['text', t('文本', 'Text')], ['number', t('数值', 'Number')], ['boolean', t('布尔', 'Boolean')], ['enum', t('枚举 / 状态', 'Enum / state')],
    ['date', t('日期', 'Date')], ['longtext', t('长文本', 'Long text')], ['richtext', t('富文本', 'Rich text')]];
  const add = calculated => {
    const next = newField(table, t, calculated ? 'number' : 'text');
    if (calculated) next.formula = '';
    editTable({ fields: [...fields, next] });
    selectField(next.key);
  };
  const editScan = values => editTable({ scan: patch(scan, values) });
  return stack(box(grid(input(t('数据表名称', 'Table name'), table.label, label => editTable({ label })),
    !scan && select(t('唯一键', 'Primary key'), table.primary, choices(fields.filter(f => f.formula === undefined && !['longtext','richtext'].includes(f.type))),
      primary => editTable({ primary: primary || undefined }), t('无', 'None'))),
    !scan && row(check(t('单条记录（参数组）', 'Single row (parameters)'), table.singleton, v => editTable({ singleton: v || undefined })),
      check(t('只读表', 'Read-only table'), table.readonly, v => editTable({ readonly: v || undefined }))),
    scan && grid(select(t('扫描变量', 'Sweep field'), scan.field, choices(fields.filter(f => f.type === 'number' && f.formula === undefined)), field => editScan({ field })),
      num(t('起点', 'Start'), scan.min, min => editScan({ min })), num(t('终点', 'End'), scan.max, max => editScan({ max })),
      num(t('扫描步长', 'Sweep step'), scan.step, step => editScan({ step })))),
  row(select(t('当前字段', 'Field'), field.key, choices(fields), selectField),
    !scan && btn(t('＋ 字段', '+ Field'), () => add(false), { disabled: fields.length >= limits.fields }),
    btn(t('＋ 计算列', '+ Formula'), () => add(true), { disabled: fields.length >= limits.fields })),
  box(row(h('strong', null, `${table.key}.${field.key}`), order(i, fields.length, delta => editTable({ fields: move(fields, i, delta) })),
    remove(t('删除字段', 'Delete field'), () => editTable({ fields: without(fields, i), ...(field.key === table.primary ? { primary: undefined } : {}) }),
      fields.length === 1 || occupied || scan?.field === field.key)),
  grid(input(t('字段名称', 'Field name'), field.label, label => edit({ label })),
    select(t('类型', 'Type'), field.type, types, type => editTable({ fields: fields.map(f => f === field ? setType(f, type, t) : f) }),
      null, { disabled: occupied || scan?.field === field.key })),
  occupied && note(t('已有数据：保留字段标识和类型，以免丢失记录。', 'Existing values lock the field identity and type.')),
  !scan && row(!occupied && check(t('使用公式', 'Computed'), formula, v => edit(v ? { formula: '', required: undefined, readonly: undefined, transitions: undefined, default: undefined } :
    { formula: undefined })),
    !formula && check(t('必填', 'Required'), field.required, v => edit({ required: v || undefined })),
    !formula && check(t('只读', 'Read-only'), field.readonly, v => edit({ readonly: v || undefined }))),
  field.type === 'number' && grid(input(t('单位', 'Unit'), field.unit, v => edit({ unit: v || undefined })),
    num(t('小数位数', 'Decimal places'), field.precision, precision => edit({ precision }), { min: 0, step: 1 }),
    !formula && num(t('最小值', 'Minimum'), field.min, min => edit({ min })), !formula && num(t('最大值', 'Maximum'), field.max, max => edit({ max })),
    !formula && num(t('步长', 'Step'), field.step, step => edit({ step }))),
  field.type === 'enum' && enumEditor(x, field, edit),
  formula ? h(Formula, { x, key: `${table.key}.${field.key}`, table, label: t('计算公式', 'Formula'), value: field.formula, exclude: field.key,
    set: formula => edit({ formula }) }) : !scan && scalar(field, field.default, value => edit({ default: value }), t('默认值 / 初态', 'Default / initial value'))));
}
