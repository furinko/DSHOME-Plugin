// Built-in canvas@1. The maker describes geometry, never elements, attributes or programs.
import { ensure, integer, key, list, shape, snapshot, validScalar } from '../engine/guard.mjs';

export const CANVAS_GUIDE = [
  `自由图形/卡片/空间/时间轴：声明 extensions:[{key:'canvas',version:1}]，视图 kind:'extension',extension:'canvas',config:{width:640,height:320,columns:1,pageSize:8,marks:[{type:'circle',x:{field:'x',range:[20,600]},y:{index:'row',scale:36,offset:24},r:7,fill:'#008899'}]}。`,
  `width,height 整数80..4096；columns?1..16，pageSize?1..64 默认64；marks 1..32 按序叠放。type:rect(x,y,width,height,radius?) / circle(x,y,r) / diamond(x,y,r) / line(x,y,x2,y2) / text(x,y,text 为纯文本或{field,prefix?,suffix?,maxChars?1..96},size?8..72,anchor? start/middle/end)。`,
  `坐标和尺寸=数值或{field,scale?,offset?}或{index:'row'|'column'|'item',scale?,offset?}（页内自0，行列按columns）或{field,range:[起,止],domain?:[下界,上界]}映射数值或日期，默认按该列当前过滤全部行极值，跨字段对齐给相同 domain。`,
  `fill?/stroke?=#RRGGBB或{field,cases:[{value,color}],fallback}；strokeWidth?0..16，opacity?0.05..1。repeat? row(默认全部行可点选)/once(固定背景无绑定)/selected(仅选中行)；action?须是view.actions中的同行动作键。动作上方装饰或文字设 passThrough:true 让点击穿透，不可同时给 action。字段仅本表。禁止额外属性/脚本/链接/HTML。`,
].join('');

const geometry = new Map([
  ['rect', ['x', 'y', 'width', 'height']], ['circle', ['x', 'y', 'r']],
  ['diamond', ['x', 'y', 'r']], ['line', ['x', 'y', 'x2', 'y2']], ['text', ['x', 'y']],
]);
const paints = ['fill', 'stroke'];
const common = ['type', 'repeat', 'action', 'passThrough', 'opacity', ...paints, 'strokeWidth'];
const positive = new Set(['width', 'height', 'r']);
function number(value, path, min = -16384, max = 16384) {
  ensure(Number.isFinite(value) && value >= min && value <= max, path, `须为 ${min}..${max} 之间的有限数字`);
}
function color(value, path) {
  ensure(typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value), path, '颜色须为 #RRGGBB');
}
function literal(value, path) {
  ensure(typeof value === 'string' && value.length <= 160 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<[a-z/!?]|(?:javascript|vbscript|data|file|https?|ftp|mailto)\s*:|\/\/|\\\\|url\s*\(/i.test(value), path, '仅可用短纯文本，不得含链接或标记');
}
function checkPosition(binding, path, name, fixed, field) {
  if (typeof binding === 'number') return number(binding, path, positive.has(name) ? 0.001 : -16384);
  ensure(!fixed, path, '固定图形不能绑定数据');
  shape(binding, ['field', 'index', 'scale', 'offset', 'range', 'domain'], path);
  const isField = binding.field !== undefined;
  ensure(isField !== (binding.index !== undefined), path, '须指定 field 或 index 之一');
  if (isField) {
    const type = field(binding.field, `${path}.field`).type;
    ensure(type === 'number' || (type === 'date' && binding.range !== undefined), path, '坐标须为数值字段，日期须给 range');
  } else ensure(['item', 'row', 'column'].includes(binding.index), path, '未知布局索引');
  if (binding.domain !== undefined) {
    const domain = list(binding.domain, `${path}.domain`, 2, 2);
    ensure(isField && binding.range !== undefined && domain.every(v => v != null && validScalar({ type: field(binding.field, path).type }, v)) &&
      domain[0] < domain[1], `${path}.domain`, 'domain 须与 field 和 range 一起使用，提供同类型的递增上下界');
  }
  if (binding.range !== undefined) {
    ensure(isField && binding.scale === undefined && binding.offset === undefined, path, 'range 仅与 field 配合');
    list(binding.range, `${path}.range`, 2, 2).forEach((v, i) => number(v, `${path}.range[${i}]`, positive.has(name) ? 0.001 : -16384));
  } else {
    if (binding.scale !== undefined) number(binding.scale, `${path}.scale`);
    if (binding.offset !== undefined) number(binding.offset, `${path}.offset`);
  }
}
function checkPaint(paint, path, fixed, field) {
  if (typeof paint === 'string') return color(paint, path);
  ensure(!fixed, path, '固定图形不能绑定数据');
  shape(paint, ['field', 'cases', 'fallback'], path);
  const type = field(paint.field, `${path}.field`).type;
  color(paint.fallback, `${path}.fallback`);
  const seen = new Set();
  list(paint.cases, `${path}.cases`, 16).forEach((pair, i) => {
    const at = `${path}.cases[${i}]`;
    shape(pair, ['value', 'color'], at);
    const value = pair.value;
    if (type === 'number') ensure(Number.isFinite(value), at, '须为数值');
    else if (type === 'boolean') ensure(typeof value === 'boolean', at, '须为布尔值');
    else literal(value, at);
    ensure(!seen.has(value), at, '重复的颜色条件');
    seen.add(value);
    color(pair.color, `${at}.color`);
  });
}

export function validateCanvas(view, table) {
  const path = `views.${view.key}.config`;
  const config = snapshot(view.config, path, 65536);
  shape(config, ['width', 'height', 'marks', 'columns', 'pageSize'], path);
  integer(config.width, `${path}.width`, 80, 4096);
  integer(config.height, `${path}.height`, 80, 4096);
  if (config.columns !== undefined) integer(config.columns, `${path}.columns`, 1, 16);
  if (config.pageSize !== undefined) integer(config.pageSize, `${path}.pageSize`, 1, 64);
  const field = (name, at) => {
    key(name, at);
    const found = table.fields.find(f => f.key === name);
    ensure(found, at, `未知字段 ${name}`);
    return found;
  };
  list(config.marks, `${path}.marks`, 32).forEach((mark, i) => {
    const at = `${path}.marks[${i}]`;
    shape(mark, null, at);
    const dims = geometry.get(mark.type);
    ensure(dims, `${at}.type`, '未知图形类型');
    const extra = mark.type === 'text' ? ['text', 'anchor', 'size'] : mark.type === 'rect' ? ['radius'] : [];
    shape(mark, [...common, ...dims, ...extra], at);
    const fixed = mark.repeat === 'once';
    if (mark.passThrough !== undefined) ensure(typeof mark.passThrough === 'boolean' && !(mark.passThrough && mark.action !== undefined), `${at}.passThrough`, '须为布尔值；穿透的装饰不可指定动作');
    ensure(mark.repeat === undefined || ['row', 'selected', 'once'].includes(mark.repeat), `${at}.repeat`, '未知重复方式');
    if (mark.action !== undefined) ensure(!fixed && view.actions?.includes(key(mark.action, `${at}.action`)), `${at}.action`, '动作须在视图中声明且图形须关联行');
    for (const dim of dims) checkPosition(mark[dim], `${at}.${dim}`, dim, fixed, field);
    for (const paint of paints) if (mark[paint] !== undefined) checkPaint(mark[paint], `${at}.${paint}`, fixed, field);
    if (mark.strokeWidth !== undefined) number(mark.strokeWidth, `${at}.strokeWidth`, 0, 16);
    if (mark.opacity !== undefined) number(mark.opacity, `${at}.opacity`, 0.05, 1);
    if (mark.radius !== undefined) number(mark.radius, `${at}.radius`, 0, 128);
    if (mark.type === 'text') {
      if (mark.size !== undefined) number(mark.size, `${at}.size`, 8, 72);
      if (mark.anchor !== undefined) ensure(['start', 'middle', 'end'].includes(mark.anchor), `${at}.anchor`, '标注对齐方式不合法');
      if (typeof mark.text === 'string') literal(mark.text, `${at}.text`);
      else {
        ensure(!fixed, at, '固定图形不能绑定数据');
        shape(mark.text, ['field', 'prefix', 'suffix', 'maxChars'], `${at}.text`);
        field(mark.text.field, `${at}.text.field`);
        if (mark.text.maxChars !== undefined) integer(mark.text.maxChars, `${at}.text.maxChars`, 1, 96);
        for (const k of ['prefix', 'suffix']) if (mark.text[k] !== undefined) literal(mark.text[k], `${at}.text.${k}`);
      }
    }
  });
  return config;
}

export function remapCanvas(config, { field = k => k, action = k => k } = {}) {
  const next = snapshot(config, 'canvas', 65536);
  for (const m of next.marks) {
    if (m.action !== undefined) m.action = action(m.action);
    for (const item of Object.values(m)) if (item?.field !== undefined) item.field = field(item.field);
  }
  return next;
}

export function defaultCanvas(table) {
  const x = { index: 'column', scale: 216, offset: 8 }, y = { index: 'row', scale: 78, offset: 8 };
  return { width: 648, height: 312, columns: 3, pageSize: 12, marks: [
    { type: 'rect', x, y, width: 200, height: 62, fill: '#115E59', radius: 10 },
    { type: 'text', x: { ...x, offset: 22 }, y: { ...y, offset: 43 }, text: { field: table.fields[0].key, maxChars: 10 }, fill: '#FFFFFF' },
  ] };
}
