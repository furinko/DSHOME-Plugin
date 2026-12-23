import { change, move, patch, without } from './model.mjs';
import { choices, pair } from './ui.mjs';

const geometry = { rect: { width: 100, height: 40 }, line: { x2: 140, y2: 70, stroke: '#267a9b' }, text: { text: 'A' }, circle: { r: 12 }, diamond: { r: 16 } };
function dimension(x, table, name, value, set, fixed) {
  const { t, row, select, num } = x;
  const mode = typeof value === 'number' || value == null ? 'constant' : value.range ? 'range' : value.index ?? 'field';
  const numeric = table.fields.filter(f => f.type === 'number' || (mode === 'range' && f.type === 'date'));
  const modes = [['constant', t('固定', 'Fixed')], ['column', t('列号', 'Column')], ['row', t('行号', 'Row')], ['item', t('序号', 'Index')],
    ['field', t('按字段', 'By field')], ['range', t('按区间', 'By range')]];
  return row(select(name, mode, fixed ? modes.slice(0, 1) : modes, kind => {
    if (kind === 'constant') set(10);
    else if (kind === 'range') set({ field: numeric[0]?.key ?? '', range: [10, 200] });
    else if (kind === 'field') set({ field: numeric[0]?.key ?? '' });
    else set({ index: kind, scale: 36, offset: 16 });
  }),
  mode === 'constant' && num(t('值', 'Value'), value, set),
  (mode === 'field' || mode === 'range') && select(t('坐标字段', 'Data field'), value.field, choices(numeric), field => set({ ...value, field })),
  mode === 'range' ? [0, 1].map(i => x.h('div', { key: i }, num(i ? t('终点', 'End') : t('起点', 'Start'), value.range[i], n => set({ ...value, range: value.range.map((v, j) => i === j ? n ?? null : v) })))) :
    mode !== 'constant' && row(num(t('缩放', 'Scale'), value.scale, scale => set(patch(value, { scale }))), num(t('偏移', 'Offset'), value.offset, offset => set(patch(value, { offset })))));
}
export function canvasPanel(x, view, table, set) {
  const { t, grid, box, btn, input, num, select, more, order, remove, row, note } = x;
  const config = view.config;
  const edit = values => set(patch(config, values));
  const { marks } = config;
  const kinds = [['rect', t('矩形', 'Rect')], ['circle', t('圆', 'Circle')], ['diamond', t('菱形', 'Diamond')], ['line', t('线段', 'Line')], ['text', t('标注', 'Text')]];
  return box(grid(...[['width', t('画布宽度', 'Width')], ['height', t('画布高度', 'Height')], ['columns', t('列数', 'Columns')], ['pageSize', t('每页记录', 'Page size')]].map(([key, title]) =>
    num(title, config[key], v => edit({ [key]: v }), { step: 1 }))),
  ...marks.map((mark, i) => {
    const editMark = values => edit({ marks: change(marks, i, values) });
    const fixed = mark.repeat === 'once';
    const dimensions = ['x', 'y', ...Object.keys(geometry[mark.type]).filter(k => !['text','stroke'].includes(k))];
    const source = typeof mark.text === 'object' ? mark.text : null;
    return more(`${i + 1} · ${kinds.find(([k]) => k === mark.type)[1]}`,
      row(order(i, marks.length, delta => edit({ marks: move(marks, i, delta) })), remove(t('删除图形', 'Remove shape'), () => edit({ marks: without(marks, i) }), marks.length === 1)),
      grid(select(t('绘制对象', 'Repeat'), mark.repeat ?? 'row', [['row', t('每行', 'Each row')], ['selected', t('选中行', 'Selected')], ['once', t('固定背景', 'Once')]], repeat => editMark({ repeat })),
        select(t('点击动作', 'Click action'), mark.action, pair(view.actions ?? []), v => editMark({ action: v || undefined }), t('无', 'None'))),
      ...dimensions.map(k => dimension(x, table, k, mark[k], v => editMark({ [k]: v }), fixed)),
      mark.type === 'text' && grid(select(t('标注内容', 'Caption'), source?.field, fixed ? [] : choices(table.fields),
        v => editMark({ text: v ? { ...source, field: v } : '' }), t('固定文字', 'Literal')),
      source ? row(...['prefix','suffix'].map(k => input(k === 'prefix' ? t('前缀', 'Prefix') : t('后缀', 'Suffix'), source[k], v => editMark({ text: { ...source, [k]: v } })))) :
        input(t('文字', 'Text'), mark.text, text => editMark({ text })), num(t('字号', 'Size'), mark.size, size => editMark({ size }))),
      grid(...['fill', 'stroke'].map(k => {
        const paint = mark[k], label = k === 'fill' ? t('填充', 'Fill') : t('描边', 'Stroke');
        return typeof paint === 'object' ? more(`${label} · ${paint.field}`, note(t('条件配色', 'Conditional colors')),
          ...paint.cases.map((c, j) => input(String(c.value), c.color, color => editMark({ [k]: { ...paint, cases: change(paint.cases, j, { color }) } }), { type: 'color' })),
          input(t('其他', 'Fallback'), paint.fallback, fallback => editMark({ [k]: { ...paint, fallback } }), { type: 'color' }),
          btn(t('清除配色', 'Clear colors'), () => editMark({ [k]: undefined }))) :
          row(input(label, paint ?? '#267a9b', value => editMark({ [k]: value }), { type: 'color' }), paint && btn(t('清除', 'Clear'), () => editMark({ [k]: undefined })));
      }), num(t('透明度', 'Opacity'), mark.opacity, opacity => editMark({ opacity }), { step: 0.05, min: 0.05, max: 1 })));
  }), row(...kinds.map(([type, label]) => btn(`＋ ${label}`, () => edit({ marks: [...marks, { type, x: 24, y: 24, ...geometry[type] }] }), { disabled: marks.length >= 32 }))));
}
