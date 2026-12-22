import { addView, change, find, layoutOf, move, optional, patch, removeView, resize, syncCanvas, viewKind, without } from './model.mjs';
import { choices } from './ui.mjs';
import { defaultCanvas } from '../canvas/index.mjs';
import { canvasPanel } from './canvas.mjs';

function chart(x, view, table, edit) {
  const { t, row, grid, box, note, input, btn, remove, select } = x;
  const numeric = table.fields.filter(f => f.type === 'number');
  const add = () => edit({ series: [...view.series, { field: numeric[0].key }] });
  return box(select(t('横轴', 'X axis'), view.x, choices(table.fields), v => edit({ x: v })),
    !numeric.length && note(t('请先在数据表添加数值字段。', 'Add a numeric field to this table first.')),
    ...view.series.map((series, i) => {
      const set = values => edit({ series: change(view.series, i, values) });
      return box(grid(select(`${t('系列', 'Series')} ${i + 1}`, series.field, choices(numeric), field => set({ field })),
        select(t('图形', 'Plot'), series.kind ?? 'line', [['line', t('折线', 'Line')], ['area', t('面积', 'Area')], ['bar', t('柱状', 'Bar')],
          ['scatter', t('散点', 'Scatter')]], kind => set({ kind }))),
      grid(input(t('图例名称', 'Legend'), series.label, v => set({ label: v || undefined }), { placeholder: t('跟随字段', 'Use field') }),
        input(t('颜色', 'Color'), series.color ?? '#3786bc', color => set({ color }), { type: 'color' })),
      row(series.color && btn(t('自动配色', 'Auto color'), () => set({ color: undefined })),
        remove(t('删除系列', 'Remove series'), () => edit({ series: without(view.series, i) }), view.series.length === 1)));
    }), btn(t('＋ 数据系列', '+ Series'), add, { disabled: !numeric.length || view.series.length >= 32 }));
}

function binding(x, view, table, edit) {
  const { def, t, h, grid, row, box, note, check, select, btn, more, Formula } = x;
  const { fields, actions = [] } = view;
  const { link, sort } = view;
  const available = (def.actions ?? []).filter(a => a.table === table.key);
  const set = data => edit({ link: { ...link, ...data } });
  const selected = fields ?? table.fields.map(f => f.key);
  const source = find(def.tables, link?.table);
  const options = choices(table.fields);
  return box(grid(select(t('记录名称', 'Row label'), view.labelField, options, v => edit({ labelField: v || undefined }), t('自动', 'Auto')),
    select(t('排序依据', 'Sort by'), sort?.field, options, field => edit({ sort: field ? { ...sort, field } : undefined }), t('原始顺序', 'Original order')),
    sort && check(t('降序', 'Descending'), sort.desc, desc => edit({ sort: { ...sort, desc } }))),
  more(t('显示字段与顺序', 'Visible fields and order'), note(t('按勾选顺序显示；默认跟随数据表。', 'Follows selection order. All fields by default.')),
    row(...table.fields.map(f => check(f.label, selected.includes(f.key), on => edit({ fields: on ? [...selected, f.key] : selected.filter(k => k !== f.key) })))),
    fields && row(btn(t('跟随数据表', 'Use table order'), () => edit({ fields: undefined })), note(fields.join(' → ')))),
  select(t('联动：跟随哪张表的选中行？', 'Follow selection in'), link?.table, choices(def.tables), key => {
    const parent = find(def.tables, key);
    edit({ link: parent ? { table: key, field: table.fields[0].key, target: parent.primary ?? parent.fields[0].key } : undefined });
  }, t('不联动', 'None')),
  source && grid(select(t('本视图字段', 'Match this field'), link.field, options, field => set({ field })),
    select(t('等于来源字段', 'To source field'), link.target, choices(source.fields), target => set({ target }))),
  more(t('显示条件', 'Conditional visibility'), h(Formula, { x, table, label: t('布尔表达式，留空始终显示', 'Boolean expression; empty for always'),
    value: view.visibleWhen, set: v => edit({ visibleWhen: v || undefined }) })),
  available.length > 0 && more(t('动作按钮', 'Action buttons'), row(...available.map(a => check(a.label, actions.includes(a.key),
    on => edit({ actions: optional(on ? [...actions, a.key] : actions.filter(k => k !== a.key)) }))))));
}

export function viewsPanel(x, viewKey, selectView) {
  const { def, update, t, grid, btn, input, stack, box, row, remove, note, select, limits } = x;
  const view = find(def.views, viewKey) ?? def.views[0];
  const table = find(def.tables, view.table);
  const i = def.views.indexOf(view);
  const edit = updates => {
    const next = { ...def, views: change(def.views, i, updates) };
    update('kind' in updates && (view.kind === 'extension' || updates.kind === 'extension') ? syncCanvas(next) : next);
  };
  const replace = value => update(syncCanvas({ ...def, views: def.views.map(v => v === view ? value : v) }));
  const kinds = [['table', t('表格', 'Table')], ['form', t('表单', 'Form')], ['detail', t('详情', 'Detail')], ['metrics', t('指标卡', 'Metrics')],
    ['chart', t('图表', 'Chart')], ['board', t('看板', 'Board')], ['list', t('列表', 'List')], ['text', t('正文', 'Text')],
    ['controls', t('参数面板', 'Controls')], ['extension', t('自由画布', 'Canvas')]];
  return stack(row(select(t('当前视图', 'View'), view.key, choices(def.views), selectView),
    btn(t('＋ 视图', '+ View'), () => {
      const next = addView(def, table ?? def.tables[0]);
      update(next); selectView(next.views.at(-1).key);
    }, { disabled: def.views.length >= limits.views }),
    remove(t('删除视图', 'Delete view'), () => update(syncCanvas(removeView(def, i))), def.views.length === 1)),
  box(input(t('视图标题', 'View title'), view.title, title => edit({ title })),
    grid(select(t('绑定数据表', 'Data source'), view.table, choices(def.tables), key => {
      x.confirm(t('换表', 'Switch table'), t('将重设此视图的字段、外观与联动。', 'This resets the fields, presentation and links of this view.'),
        () => replace(viewKind({ key: view.key, title: view.title, table: key }, view.kind, find(def.tables, key), defaultCanvas)));
    }), table && select(t('组件类型', 'Component'), view.kind, kinds, kind => {
      const apply = () => replace(viewKind(view, kind, table, defaultCanvas));
      if (view.config || view.series) x.confirm(t('更换组件', 'Change component'), t('将清除原有图形配置。', 'This replaces the plot settings.'), apply);
      else apply();
    })),
    view.kind === 'board' && table && select(t('分组状态字段', 'Group by state'), view.group, choices(table.fields.filter(f => f.type === 'enum')), group => edit({ group })),
    view.kind === 'board' && table && !table.fields.some(f => f.type === 'enum') && note(t('请先添加一个枚举字段。', 'Add an enum field first.'))),
  table && view.kind === 'chart' && chart(x, view, table, edit),
  table && view.extension === 'canvas' && canvasPanel(x, view, table, config => edit({ config })),
  table && binding(x, view, table, edit));
}

export function layoutPanel(x) {
  const { h, def, update, t, box, row, select, btn, order, note } = x;
  const layout = layoutOf(def);
  const save = layout => update(patch(def, { layout }));
  const range = n => Array.from({ length: n }, (_, i) => [`${i + 1}`, i + 1]);
  return box(row(select(t('网格列数', 'Columns'), String(layout.columns), range(12), v => save(resize(layout, Number(v)))),
    btn(t('恢复自动布局', 'Auto layout'), () => save(undefined), { disabled: !def.layout })),
  note(t('按顺序排列，空间不够时自动换行。', 'Items wrap when they exceed the available columns.')),
  h('div', { className: 'wse-map', style: { gridTemplateColumns: `repeat(${layout.columns}, minmax(0,1fr))` } },
    layout.items.map(item => h('div', { key: item.view, style: { gridColumn: `span ${item.span}` } }, find(def.views, item.view)?.title))),
  ...layout.items.map((item, i) => row(h('strong', null, find(def.views, item.view)?.title),
    select(t('占用列数', 'Span'), String(item.span), range(layout.columns), v => save({ ...layout, items: change(layout.items, i, { span: Number(v) }) })),
    order(i, layout.items.length, n => save({ ...layout, items: move(layout.items, i, n) })))));
}
