import { isArchived, readBoard, readModule, validateState } from '../../core/index.mjs';
import { calculate } from '../../apps/index.mjs';
import { initial, readable, scales } from '../../modules/model.mjs';
import { evaluate, validateData, validateDefinition } from '../engine/index.mjs';

const field = (key, label, type = 'text') => ({key, label, type});
const text = (key, label) => field(key, label, 'longtext');
const number = (key, label) => field(key, label, 'number');
const derived = (key, label, formula) => ({ ...number(key, label), formula });

// Old expressions consist only of numeric literals, local identifiers, and
// arithmetic. Consume scientific notation as a unit (e.g. e2 can be a key).
function translate(expression, keys) {
  return expression.replace(/[a-zA-Z][a-zA-Z0-9_]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g,
    token => keys.get(token) ?? token.replace(/\.(?=[eE]|$)/, '.0'));
}

function uniqueKey(used, root) {
  let key = root, n = 0;
  while (used.has(key)) key = root + ++n;
  used.add(key);
  return key;
}

// Map configuration and raw values separately. In particular do NOT use the
// v1 calculator's output as input: it replaces missing numbers by zero.
function custom(module, old, table, out) {
  const { fields, actions = [], status, transitions, view } = module.config;
  const collection = module.kind === 'collection';
  const used = new Set(fields.map(f => f.key));
  const keys = new Map(fields.map(f => [f.key, ['true','false'].includes(f.key) ? uniqueKey(used, 'legacy_' + f.key) : f.key]));
  const schema = fields.map(f => f.type === 'formula' ? derived(keys.get(f.key), f.label, translate(f.expression, keys)) :
    field(keys.get(f.key), f.label, f.type));
  const options = new Map(status?.options.map(o => [o.key, o.label]));
  const group = uniqueKey(used, 'status');
  const buttons = [];
  const button = action => {
    const key = `button${out.actions.length + 1}`;
    buttons.push(key);
    out.actions.push({key, table, ...action});
  };
  if (collection) {
    schema.push({ ...field(group, status.label, 'enum'), default: options.get(status.initial), options: [...options.values()],
      transitions: transitions.map(({from,to}) => [options.get(from),options.get(to)]) });
    for (const {label, from, to} of transitions) button({label, when: `${group} == ${JSON.stringify(options.get(from))}`,
      effects: [{type: 'transition', field: group, formula: JSON.stringify(options.get(to))}]});
  }
  for (const {label, target, expression} of actions) button({label,
    effects: [{type: 'set', field: keys.get(target), formula: translate(expression, keys)}]});
  let missing = 0;
  const records = collection ? old.records : [{id: 'main', values: old.values}];
  const rows = records.map(record => {
    const row = {_id: record.id};
    if (collection) row[group] = options.get(record.status);
    for (const f of fields) {
      if (f.type === 'formula') continue;
      const value = record.values[f.key], key = keys.get(f.key);
      if (f.type === 'text') row[key] = value === undefined ? null : String(value);
      else if (value === undefined || (typeof value === 'string' && !value.trim())) {
        row[key] = null;
        missing++;
      } else if (typeof value === 'number' || (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) && Number.isFinite(Number(value)))) {
        row[key] = Number(value);
      } else {
        // Only uncommitted custom inputs can have text drafts in numeric cells.
        const draft = uniqueKey(used, 'draft');
        schema.push(text(draft, f.label + ' · 原草稿'));
        row[draft] = value;
        row[key] = null;
        out.warnings.push(`${module.title}：${f.label} 不是完整数值，原文保留在「${f.label} · 原草稿」，计算值留空。`);
      }
    }
    return row;
  });
  if (missing) out.warnings.push(`${module.title}：${missing} 个未填数值从旧版的按 0 试算改为未知，相关公式可能留空。`);
  if (collection) out.warnings.push(`${module.title}：状态以原显示名保存；保留已存的 0，无法追溯哪些曾由旧版补零。`);
  out.tables.push({key: table, label: module.title, fields: schema, ...(!collection ? {singleton: true} : {})});
  out.data[table] = rows;
  out.mappings.push(`${module.title} → ${table}（${rows.length} 行）：${fields.map(f => `${f.key} → ${keys.get(f.key)}`).join('，')}${collection ? `；状态 → ${group}` : ''}`);
  if (!collection && fields.some(f => f.type === 'formula')) {
    try {
      const oldValues = calculate(module.config, old.values);
      for (const f of fields) if (f.type === 'formula') out.compare.push({table, key: keys.get(f.key), before: oldValues[f.key], label: `${module.title} · ${f.label}`});
    } catch { out.warnings.push(`${module.title}：旧版公式或草稿无法计算，请核对新版试算结果。`); }
  }
  return {table, kind: collection ? view : 'form', ...(view === 'board' ? {group} : {}), ...(buttons.length ? {actions: buttons} : {})};
}

function legacyAttack(prefix, level) {
  const n = `(${level} - 1)`;
  return `round(${prefix}base + ${prefix}gain * ${n} * (1 + ${prefix}rate * ${n} / 9900))`;
}

function convert(module, old, table, out, saved) {
  const add = (fields, rows, opts = {}) => {
    out.tables.push({key: table, label: module.title, fields, ...opts});
    out.data[table] = rows;
    out.mappings.push(`${module.title} → ${table}（${rows.length} 行）：${fields.map(f => `${f.label} → ${f.key}`).join('，')}`);
  };
  switch (module.kind) {
    case 'notes':
      add([text('text', '笔记')], [{_id: 'main', text: old.text}], {singleton: true});
      return {table, kind: 'text'};
    case 'chapters': case 'editor':
      add([field('title', '章节标题'), text('text', '正文')], old.items.map(({id,title,text}) => ({_id:id,title,text})));
      return {table, kind: module.kind === 'chapters' ? 'list' : 'text', labelField: 'title'};
    case 'cast':
      add([field('name', '姓名'), field('role', '身份'), text('bio', '人物小传与关系')],
        old.items.map(({id,name,role,bio}) => ({_id:id,name,role,bio})));
      return {table, kind: 'table', labelField: 'name'};
    case 'nodes': {
      const options = ['起点','选择','事件','结局'];
      add([field('nodeId', '节点 ID'), field('title', '节点标题'), text('note', '说明'),
        {...field('type','类型','enum'), options}, number('x','横坐标'), number('y','纵坐标')],
      old.nodes.map(({id,title,note,type,x,y}) => ({_id:id,nodeId:id,title,note,type:options[type],x,y})), {primary:'nodeId'});
      const edges = `${table}Links`;
      out.tables.push({key:edges,label:`${module.title} · 连线`,fields:[field('from','来源 ID'),field('to','目标 ID')]});
      out.data[edges] = old.links.map(([from,to], i) => ({_id:`edge${i+1}`,from,to}));
      out.views.push({key:`${table}Edges`,table:edges,kind:'table',title:`${module.title} · 连线`});
      out.mappings.push(`${module.title} · 连线 → ${edges}（${old.links.length} 行）：来源 → from，目标 → to`);
      out.warnings.push(`${module.title}：坐标和连线保留为两张表，非原拖拽画布，编辑节点时需同步维护连线。`);
      return {table,kind:'table',labelField:'title'};
    }
    case 'params': {
      const labels = ['初始攻击','每级增长','后期加速 (%)','预览等级'];
      const fields = scales.map(([key,min,max],i) => ({ ...number(key,labels[i]),min,max,step:1 }));
      const values = Object.fromEntries(scales.map(([key]) => [key,saved ? old[key] : null]));
      add([...fields, derived('attack','预览攻击力',legacyAttack('', 'level')),
        derived('increase','本级增长',`if(level == 1, 0, attack - ${legacyAttack('', 'level - 1')})`),
        derived('gainTotal','累计提升','attack - base'), derived('maxAttack','满级攻击力',legacyAttack('', '100'))],
      [{_id:'main',...values}], {singleton:true});
      out.warnings.push(`${module.title}：保留 32 版攻击力示例公式，不是项目实测或推断的业务规则。` +
        (saved ? '沿用该分区已保存的示例参数。' : '旧版未保存示例参数，新版留空待填。'));
      return {table,kind:'controls',title:`旧版攻击力示例 · ${module.title}`};
    }
    case 'custom': case 'collection': return custom(module,old,table,out);
    default: throw Error(`无法升级模块：${module.title}`);
  }
}

// Conversion is a read-only operation. The host must check the original
// catalog revision again before creating a separate, unbound studio board.
export function previewUpgrade(state, boardId) {
  validateState(state);
  const board = state.boards.find(b => b.id === boardId);
  if (!board || isArchived(state, board)) throw Error('请先打开或恢复待升级的旧工作台');
  const {project} = readBoard(state,boardId);
  const out = {tables:[], views:[], actions:[], data:{}, mappings:[], compare:[], warnings:[
    '仅复制当前有效项目分区的已保存内容；不改原台，不复制版本历史、其他分区、助手授权或编辑现场。',
  ]};
  const modules = board.app.modules;
  const keys = new Map(modules.map((m,i) => [m.key,`source${i+1}`]));
  const scans = new Set();
  for (const module of modules) {
    const current = readModule(state, boardId, module.key);
    if (current.project !== project) throw Error(`「${module.title}」与工作台项目不同，不能跨分区组合数据，请先核对绑定`);
    const key = keys.get(module.key), title = module.title, source = keys.get(module.config?.source);
    let view;
    if (module.kind === 'chart') {
      const table = `${source}Levels`;
      if (!scans.has(table)) {
        scans.add(table);
        out.tables.push({key:table, label:`${title} · 旧版示例`,scan:{field:'level',min:1,max:100,step:1},
          fields:[number('level','等级'),derived('attack','攻击力',legacyAttack(`${source}.`, 'level'))]});
      }
      view = {table, kind:'chart',title:`旧版攻击力示例 · ${title}`,x:'level',series:[{field:'attack',label:'攻击力',kind:'line'}]};
      out.mappings.push(`${title} → ${table}：引用 ${source}，仅复现等级 1–100 的攻击力示例。`);
    } else if (module.kind === 'editor' && source) {
      view = {table:source,kind:'text',labelField:'title'};
      out.mappings.push(`${title} → ${source}：与章节表共享正文。`);
    } else {
      const previous = current.data ?? initial(module.kind);
      if (!readable(module,previous)) throw Error(`「${title}」的旧版数据格式异常，请在原台核对后重试`);
      view = convert(module,previous,key,out,current.data != null);
    }
    out.views.push({key:`${key}View`,title,...view});
  }
  const definition = validateDefinition({version:3, name:`${board.name} · 升级副本`, tables:out.tables,
    views:out.views, ...(out.actions.length ? {actions:out.actions} : {})});
  const data = validateData(definition,out.data);
  const {rows,issues} = evaluate(definition,data);
  for (const {table,key,label,before} of out.compare) {
    const after = rows[table][0][key];
    if (before !== after) out.warnings.push(`${label}：旧版 ${before} → 新版 ${after ?? '未知'}。`);
  }
  if (issues.length) out.warnings.push(`新版试算有 ${issues.length} 项提示，请在预览中核对缺值、公式或草稿。`);
  return {definition,data,mappings:out.mappings,warnings:out.warnings};
}
