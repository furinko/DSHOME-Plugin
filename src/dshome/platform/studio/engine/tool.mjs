import { ensure, integer, key, line, list, own, shape as object, snapshot } from './guard.mjs';
import { compileProgram } from './program.mjs';

// A program returns data. Only a gesture on a displayed control can turn
// that data into a regular engine action on the view's own table.
const groups = new Set(['stack','row','panel','grid']);
const inputs = new Set(['input','textarea','number','range','date','toggle','select']);
const displays = new Set(['text','heading','note','metric','badge','progress','output']);
export const isDisplay = node => displays.has(node?.type);
export const TOOL_TEXT_LIMIT = 16384;
const tones = ['default','accent','positive','warning','negative','muted'];
const scalar = v => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v);
// Computed property names may come from user records. A diagnostic can
// identify the failing control, but cannot reflect arbitrary record text.
function shape(value, allowed, path) {
  object(value,null,path);
  if (allowed) ensure(Object.keys(value).every(k=>allowed.includes(k)),path,'含不支持的属性或不可写字段');
}
function smallState(value) {
  shape(value, null, 'state');
  for (const name of Object.keys(value)) key(name, 'state');
  return snapshot(value, 'state', 64 * 1024);
}
const color = (value, at) => ensure(typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value), at, '请使用 #RRGGBB 颜色');
const numeric = type => type === 'number' || type === 'range';

function checkInput(node, value, at) {
  if (numeric(node.type)) {
    ensure((node.type === 'number' && value === null) ||
      (Number.isFinite(value) && !(value < node.min || value > node.max)), at, '请输入范围内的数字');
    if (node.step && value !== null) {
      const step = (value - (node.min ?? 0)) / node.step;
      ensure(Number.isFinite(step) && Math.abs(step - Math.round(step)) < 1e-8, at, '数值与步长不符');
    }
  } else if (node.type === 'toggle') ensure(typeof value === 'boolean', at, '开关须为布尔值');
  else {
    ensure(typeof value === 'string' && value.length <= TOOL_TEXT_LIMIT, at, '请输入不超过 ' + TOOL_TEXT_LIMIT + ' 个字符的文字');
    if (node.type === 'select') ensure(node.options.includes(value), at, '未找到选项');
    if (node.type === 'date' && value) ensure(/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().startsWith(value), at, '日期请用 YYYY-MM-DD');
  }
}

function control(node, state, at) {
  const {type} = node;
  const options = numeric(type) ? ['min','max','step'] : type === 'select' ? ['options'] : type === 'textarea' ? ['rows'] : [];
  shape(node, ['type','key','label','disabled','placeholder',...options], at);
  if (own(node,'placeholder')) line(node.placeholder, at, 240);
  if (numeric(type)) {
    for (const k of options) if (own(node,k)) ensure(Number.isFinite(node[k]), at, k + ' 须为数字');
    ensure(!(node.min > node.max || node.step <= 0), at, '输入范围或步长无效');
    if (type === 'range') ensure(node.max > node.min, at, '滑块需要 min 和 max');
  }
  if (type === 'select') {
    const values = list(node.options, at, 128);
    for (const v of values) line(v, at);
    ensure(new Set(values).size === values.length, at, '选项重复');
  }
  const fallback = type === 'toggle' ? false : type === 'number' ? null : type === 'range' ? node.min : node.options?.[0] ?? '';
  node.value = own(state,node.key) ? state[node.key] : fallback;
  checkInput(node, node.value, at);
}

function button(node, at, writable) {
  shape(node, ['type','key','label','tone','color','disabled','set','add','edit','select'], at);
  const effects = ['add','edit','select'].filter(k => own(node,k));
  ensure(effects.length <= 1 && (effects.length || own(node,'set')), at, '按钮需 set 或一个 add、edit、select 操作');
  if (own(node,'set')) smallState(node.set);
  if (own(node,'select')) line(node.select, at, 256);
  for (const op of ['add','edit']) if (own(node,op)) {
    shape(node[op], writable, at + '.' + op);
    const values = Object.values(node[op]);
    ensure(values.every(v => v === null || scalar(v)), at, '仅可写入标量字段');
    if (op === 'edit') ensure(values.length && values.length <= 16, at, '修改须指定 1–16 个字段');
  }
}

function frame(nodes, state, view, table, fields) {
  const controls = new Map(), path = 'views.' + view.key + '.config.program';
  const writable = table.readonly || table.scan ? [] : fields.filter(f => !f.readonly && !f.formula).map(f => f.key);
  let count = 0, defaults;
  function inspect(items, parent, level) {
    list(items, parent, 512);
    ensure(level <= 10, parent, '布局嵌套不能超过 10 层', 'LIMIT');
    items.forEach((node, index) => {
      const at = parent + '[' + index + ']';
      ensure(++count <= 768, at, '控件过多', 'LIMIT');
      shape(node, null, at);
      const {type, label} = node;
      if (own(node,'rows')) integer(node.rows, at, 2, 40);
      if (own(node,'tone')) ensure(tones.includes(node.tone), at, '未知色调');
      if (own(node,'color')) color(node.color, at);
      if (own(node,'label')) line(label, at, 240);
      if (groups.has(type)) {
        shape(node, ['type','label','tone','children',...(type === 'grid' ? ['columns'] : [])], at);
        if (type === 'grid') integer(node.columns, at, 1, 24);
        inspect(node.children, at + '.children', level + 1);
        return;
      }
      if (displays.has(type)) {
        shape(node, ['type','label','key','value','tone','color',...(type === 'progress' ? ['max'] : type === 'output' ? ['rows'] : [])], at);
        if (type === 'output') line(label, at + '.label', 240);
        ensure(node.value === null || scalar(node.value), at, 'value 须为标量');
        if (type === 'progress') ensure(Number.isFinite(node.value) && Number.isFinite(node.max) && node.max > 0 &&
          node.value >= 0 && node.value <= node.max, at, '进度须在 0 和 max 之间');
        if (!own(node,'key')) return;
      } else {
        ensure(type === 'button' || inputs.has(type), at, '未知控件类型');
        line(label, at + '.label', 240);
        if (own(node,'disabled')) ensure(typeof node.disabled === 'boolean', at, 'disabled 须为布尔值');
        if (type === 'button') {
          button(node, at, writable);
          if (node.add || node.edit) ensure(writable.length, at, '当前视图没有可写字段');
          if (node.add) ensure(!table.fields.some(f=>f.readonly && !f.formula), at, '含只读字段，无法新增');
          if (node.edit && table.primary) ensure(!own(node.edit,table.primary), at, '工具不能更换主键');
        }
        else control(node,state,at);
      }
      key(node.key, at + '.key');
      if ((type === 'select' || type === 'range') && !own(state,node.key)) {
        (defaults ??= {})[node.key] = node.value;
      }
      ensure(!controls.has(node.key), at, '控件 key 重复', 'DUPLICATE');
      controls.set(node.key, node);
    });
  }
  inspect(nodes, path, 1);
  return {nodes, controls, state, table, defaults};
}

export function compileTool(view, table) {
  const path = 'views.' + view.key + '.config';
  shape(view.config, ['program','initial','accent'], path);
  const {program, initial = {}, accent} = view.config;
  const defaults = smallState(initial);
  if (accent !== undefined) color(accent, path + '.accent');
  const run = compileProgram(program, path + '.program');
  const fields = table.fields.filter(f => !view.fields || view.fields.includes(f.key));
  const project = row => row && Object.fromEntries([['_id',row._id], ...fields.map(f => [f.key,row[f.key] ?? null])]);
  return (rows, row, values = defaults) => {
    ensure(rows.length <= 1024, path, '最多处理 1024 行，请缩小数据范围', 'LIMIT');
    const projected = snapshot(rows.map(project), path);
    const selected = projected[rows.indexOf(row)] ?? null;
    const render = state => frame(run({rows:projected, row:selected, state}), state, view, table, fields);
    // Selects and sliders always have a visible value, even if a dynamic list
    // just appeared. Compute button effects from that same value.
    let result = render(smallState(values));
    if (result.defaults) {
      result = render(smallState({...values,...result.defaults}));
      ensure(!result.defaults, path, '初值改变了输入布局，请在 initial 或 set 中明确指定');
    }
    return {...result, row, rows};
  };
}

// The maker replays exactly the same gestures in an isolated engine.
// IDs are allocated by the caller, never by generated code.
export function toolGesture(frame, event, nextId) {
  const {controls, table, state, row, rows} = frame;
  const at = 'control.' + key(event.key,'control.key'), node = controls.get(event.key);
  ensure(node && !node.disabled, at, '控件不存在或已停用', 'CONDITION');
  if (inputs.has(node.type)) {
    checkInput(node,event.value,at);
    return {state:smallState({...state,[node.key]:event.value}), actions:[]};
  }
  ensure(node.type === 'button' && !own(event,'value'), at, '请选择可操作的按钮');
  const actions = [];
  if (node.add) actions.push({type:'add',table:table.key,id:nextId(),values:node.add});
  if (node.select) {
    ensure(rows.some(r => r._id === node.select), at, '目标行不在当前范围');
    actions.push({type:'select',table:table.key,id:node.select});
  }
  if (node.edit) {
    ensure(row && rows.includes(row), at, '请先选中目标记录');
    for (const [field,value] of Object.entries(node.edit)) {
      const target = table.fields.find(f => f.key === field);
      if (row[field] !== value) actions.push({type:target.transitions ? 'transition' : 'edit',table:table.key,id:row._id,field,value});
    }
  }
  return {state:smallState({...state,...node.set}), actions};
}
