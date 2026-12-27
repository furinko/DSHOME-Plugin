import { ENGINE_LIMITS as L, decimalAxis, ensure, finite, integer, key, line, list, own, shape, snapshot, unique, validScalar } from './guard.mjs';
import { compatible, compile, notation, typeOf } from './expression.mjs';
import { validateCanvas } from '../canvas/index.mjs';
import { compileTool } from './tool.mjs';
import { OPERATION_LIMITS as O, CAPABILITIES as C } from './capabilities.mjs';
import { hasInvisibleText, hasLocalPathOrUrl, hasScriptOrCredential } from './text-guard.mjs';
import { validateExecutionDefinition } from '../execution/model.mjs';

// Read the schema vocabulary from the capability manifest instead of keeping a
// second list that could silently drift from workbench_capabilities/ENGINE_GUIDE.
const viewKinds = C.viewKinds;
const fieldKinds = C.fieldKinds;
// Strict key and numeric version equality: template strings would coerce a
// string "1" into the trusted numeric version 1 and diverge from drafts/store.
const allowedExtension = ext => C.extensions.some(item => item.key === ext.key && item.version === ext.version);
function flag(item, prop, path) {
  if (own(item,prop)) ensure(typeof item[prop] === 'boolean',`${path}.${prop}`,'须为布尔值');
}
function indexed(items, path, max, min = 1) {
  const map = new Map();
  for (const [i,item] of list(items,path,max,min).entries()) {
    const at = `${path}[${i}]`;
    shape(item,null,at); key(item.key,`${at}.key`);
    ensure(!map.has(item.key),at,`重复键 ${item.key}`,'DUPLICATE');
    map.set(item.key,item);
  }
  return map;
}
function validateField(field,path) {
  const f = field;
  shape(f,['key','label','type','unit','precision','formula','options','min','max','step','required','readonly','transitions','default'],path);
  line(f.label,path+'.label');
  ensure(fieldKinds.includes(f.type),path+'.type','未知字段类型');
  flag(f,'required',path); flag(f,'readonly',path);
  if (own(f,'formula')) {
    ensure(typeof f.formula === 'string' && f.formula.trim(),path+'.formula','必须是非空表达式');
    ensure(!own(f,'default') && !own(f,'transitions'),path,'计算字段不支持初始值或状态迁移');
  }
  if (f.type === 'enum') {
    list(f.options,path+'.options',256).forEach(x => line(x,path+'.options'));
    unique(f.options,path+'.options');
    if (own(f,'transitions')) {
      ensure(!f.readonly && f.options.includes(f.default),path,'状态列需要有效 default，且不能只读');
      const edges = list(f.transitions,path+'.transitions',512,0);
      for (const edge of edges) {
        list(edge,path+'.transitions',2,2);
        ensure(edge[0] !== edge[1] && edge.every(x => f.options.includes(x)),path+'.transitions','状态边无效');
      }
      unique(edges.map(x => JSON.stringify(x)),path+'.transitions');
    }
  } else ensure(!own(f,'options') && !own(f,'transitions'),path,'仅枚举可定义选项与转换');
  if (f.type === 'number') {
    if (own(f,'precision')) integer(f.precision,path+'.precision',0,12);
    for (const k of ['min','max','step']) if (own(f,k)) finite(f[k],`${path}.${k}`);
    ensure(!(f.min > f.max) && !(f.step <= 0),path,'参数上下界或步长无效');
  } else for (const k of ['unit','min','max','step','precision']) ensure(!own(f,k),path,`非数值字段不支持 ${k}`);
  if (own(f,'default')) ensure(validScalar(f,f.default),path+'.default','默认值不符合字段约束');
}
function scanAxis(table,fields,path) {
  const s = table.scan;
  shape(s,['field','min','max','step'],path);
  for (const k of ['min','max','step']) finite(s[k],`${path}.${k}`);
  const x = fields.get(s.field);
  ensure(!table.singleton && x?.type === 'number' && !x.formula && table.fields.every(f => f === x || f.formula),path,'扫描表须有一个原始数值轴，其余字段为公式');
  ensure(s.step > 0 && s.min <= s.max && s.min + s.step > s.min && validScalar(x,s.min) && validScalar(x,s.max),path,'扫描范围/步长无效');
  return decimalAxis(s,path);
}

// Hard per-field text limits stay in one place so schema validation and the
// runtime output guard cannot drift apart.
export function fieldHardChars(field) {
  switch (field.type) {
    case 'text': return 8192;
    case 'longtext': case 'richtext': return 1048576;
    case 'enum': return 256;
    case 'date': return 10;
    case 'number': return 64;
    case 'boolean': return 5;
    default: return 0;
  }
}

function instructionText(value, path) {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.length <= O.instructionChars,
    path, `作业指令须为 1–${O.instructionChars} 字的非空纯文本`);
  ensure(!hasInvisibleText(value), path, '作业指令含不可见控制符或无效编码');
  ensure(!hasLocalPathOrUrl(value, { bareDomains: true }) && !hasScriptOrCredential(value),
    path, '作业指令不得包含 URL、脚本或本机路径');
}

function operationOutputs(operation, table, column, path) {
  shape(operation.output, ['fields'], `${path}.output`);
  const fields = list(operation.output.fields, `${path}.output.fields`, O.outputFields, 1).map((item, i) => {
    const at = `${path}.output.fields[${i}]`;
    shape(item, ['field','maxChars'], at);
    const cell = column(table.key, item.field, `${at}.field`);
    const field = cell.field;
    ensure(field.key !== '_id' && field.key !== table.primary && !field.formula && !field.readonly && !field.transitions,
      `${at}.field`, '输出字段须为同表可写原始字段，排除主键、只读、公式和带状态迁移的字段');
    if (own(item, 'maxChars')) {
      integer(item.maxChars, `${at}.maxChars`, 1, fieldHardChars(field));
    }
    return Object.freeze({ field, ...(own(item, 'maxChars') ? { maxChars: item.maxChars } : {}) });
  });
  unique(fields.map(item => item.field.key), `${path}.output.fields`);
  return fields;
}

export function build(input) {
  const definition = snapshot(input,'definition');
  shape(definition,['version','name','tables','views','actions','layout','extensions','operations','triggers','execution','playbook'],'definition');
  ensure(definition.version === 3,'version','仅接受 version:3');
  line(definition.name,'name');
  const tables = indexed(definition.tables,'tables',L.tables);
  const views = indexed(definition.views,'views',L.views);
  const actions = indexed(definition.actions === undefined ? [] : definition.actions,'actions',L.actions,0);
  const extensions = indexed(definition.extensions === undefined ? [] : definition.extensions,'extensions',16,0);
  for (const ext of extensions.values()) {
    shape(ext,['key','version'],'extensions');
    ensure(allowedExtension(ext),
      'extensions','未安装所需的受信扩展或版本','EXTENSION');
  }
  const columns = new Map(), order = [], scans = new Map(), units = {};
  for (const t of tables.values()) {
    const p = `tables.${t.key}`;
    shape(t,['key','label','fields','primary','singleton','readonly','scan'],p);
    line(t.label,p+'.label'); flag(t,'singleton',p); flag(t,'readonly',p);
    const fields = indexed(t.fields,p+'.fields',L.fields);
    units[t.key] = {};
    for (const f of fields.values()) {
      const at = `${p}.fields.${f.key}`;
      validateField(f,at);
      columns.set(`${t.key}.${f.key}`,{field:f,table:t,kind:typeOf(f,at),path:at});
    }
    ensure(columns.size <= L.columns,p,`字段总数超过 ${L.columns}`,'LIMIT');
    if (own(t,'primary')) {
      const id = fields.get(t.primary);
      ensure(id && !id.formula && id.type !== 'longtext' && id.type !== 'richtext',p+'.primary','主键必须是原始短字段');
    }
    if (own(t,'scan')) scans.set(t.key,scanAxis(t,fields,p+'.scan'));
  }
  let execution;
  if (own(definition,'execution')) {
    ensure(extensions.has('execution'),'definition.execution','含 execution 的定义必须声明 {"key":"execution","version":1}','EXTENSION');
    execution = validateExecutionDefinition(definition, tables);
  }
  let playbook = null, playbookBranchSpecs = null;
  if (own(definition,'playbook')) {
    ensure(extensions.has('playbook'),'definition.playbook','含 playbook 的定义必须声明 {"key":"playbook","version":1}','EXTENSION');
    ensure(execution,'definition.playbook','playbook 阶段流程需要同时声明 execution@1 受控任务','EXTENSION');
    const pb = definition.playbook;
    shape(pb,['stages'],'playbook');
    const rawStages = list(pb.stages,'playbook.stages',16,1);
    const stageKeys = new Set(), stages = [], branchSpecs = [];
    for (const [i,st] of rawStages.entries()) {
      const at = `playbook.stages[${i}]`;
      shape(st,['key','label','taskKey','views','allowEmptyInputs','outputTable','next','branches','loop','onNoChange'],at);
      key(st.key,`${at}.key`);
      ensure(!stageKeys.has(st.key),at,`重复阶段键 ${st.key}`,'DUPLICATE');
      stageKeys.add(st.key);
      line(st.label,`${at}.label`);
      const task = typeof st.taskKey === 'string' ? execution.tasks.get(st.taskKey) : null;
      ensure(task,`${at}.taskKey`,'阶段 taskKey 必须引用 execution.tasks 已声明的任务模板','REFERENCE');
      let stageViews;
      if (own(st,'views')) {
        const vk = list(st.views,`${at}.views`,6,1);
        vk.forEach(v => ensure(typeof v === 'string' && views.has(v),`${at}.views`,'阶段视图必须引用已声明的视图 key','REFERENCE'));
        unique(vk,`${at}.views`);
        stageViews = Object.freeze([...vk]);
      }
      let allowEmptyInputs;
      if (own(st,'allowEmptyInputs')) {
        const ak = list(st.allowEmptyInputs,`${at}.allowEmptyInputs`,64,0);
        const inputKeys = new Set(task.inputs.map(input => input.key));
        ak.forEach(k => ensure(typeof k === 'string' && inputKeys.has(k),`${at}.allowEmptyInputs`,'allowEmptyInputs 只能引用该阶段任务模板已声明的输入 key','REFERENCE'));
        unique(ak,`${at}.allowEmptyInputs`);
        allowEmptyInputs = Object.freeze([...ak]);
      }
      let outputTable;
      if (own(st,'outputTable')) {
        ensure(typeof st.outputTable === 'string' && tables.has(st.outputTable) && !tables.get(st.outputTable).scan,
          `${at}.outputTable`,'阶段 outputTable 必须引用已声明的非扫描表','REFERENCE');
        outputTable = st.outputTable;
      }
      if (own(st,'next')) ensure(typeof st.next === 'string' && st.next !== st.key,`${at}.next`,'next 不能指向阶段自身');
      let branches;
      if (own(st,'branches')) {
        const rawBranches = list(st.branches,`${at}.branches`,16,0);
        branches = rawBranches.map((br,bi) => {
          const bt = `${at}.branches[${bi}]`;
          shape(br,['when','next','table'],bt);
          line(br.when,`${bt}.when`,2000);
          ensure(typeof br.next === 'string' && br.next !== st.key,`${bt}.next`,'分支 next 必须引用其他阶段 key、不能指向阶段自身');
          if (own(br,'table')) ensure(typeof br.table === 'string' && tables.has(br.table),`${bt}.table`,'分支条件 table 必须引用已声明的表','REFERENCE');
          const condTableKey = br.table ?? outputTable ?? null;
          ensure(condTableKey,`${bt}.table`,'分支条件需要目标表：声明 branch.table 或阶段 outputTable','REFERENCE');
          branchSpecs.push({ stageKey: st.key, index: bi, next: br.next, when: br.when, condTableKey, path: `${bt}.when` });
          return Object.freeze({ ...(own(br,'table') ? { table: br.table } : {}), when: br.when, next: br.next });
        });
        branches = Object.freeze(branches);
      }
      let loop;
      if (own(st,'loop')) {
        shape(st.loop,['maxVisits'],`${at}.loop`);
        integer(st.loop.maxVisits,`${at}.loop.maxVisits`,1,20);
        loop = Object.freeze({ maxVisits: st.loop.maxVisits });
      }
      if (own(st,'onNoChange')) ensure(st.onNoChange === 'continue' || st.onNoChange === 'pause',`${at}.onNoChange`,'onNoChange 仅支持 continue 或 pause');
      stages.push(Object.freeze({
        key:st.key,label:st.label,taskKey:task.key,
        ...(stageViews ? {views:stageViews} : {}),
        ...(allowEmptyInputs ? {allowEmptyInputs} : {}),
        ...(outputTable ? {outputTable} : {}),
        ...(own(st,'next') ? {next:st.next} : {}),
        ...(branches ? {branches} : {}),
        ...(loop ? {loop} : {}),
        ...(own(st,'onNoChange') ? {onNoChange:st.onNoChange} : {}),
      }));
    }
    for (const st of stages) {
      if (own(st,'next')) ensure(stageKeys.has(st.next),`playbook.stages.${st.key}.next`,'next 必须引用已声明的阶段 key','REFERENCE');
      for (const br of (st.branches ?? [])) {
        ensure(stageKeys.has(br.next),`playbook.stages.${st.key}.branches.next`,'分支 next 必须引用已声明的阶段 key','REFERENCE');
      }
    }
    playbook = Object.freeze({ stages:Object.freeze(stages) });
    playbookBranchSpecs = branchSpecs;
  }
  const column = (table,field,path) => {
    const item = columns.get(`${key(table,path)}.${key(field,path)}`);
    ensure(item,path,`未知字段 ${table}.${field}`,'REFERENCE');
    return item;
  };
  // Resolve dependencies before assigning an inferred type. This also catches
  // cycles that cross lookup, grouped reductions, and singleton parameters.
  const pending = new Set();
  function resolve(t,f) {
    const item = column(t,f,'formula');
    if (item.done) return item;
    ensure(!pending.has(item),item.path,'公式循环引用','CYCLE');
    ensure(pending.size < L.dependencies,item.path,'依赖链过深','LIMIT');
    if (item.field.formula) {
      pending.add(item);
      const expression = compile(item.field.formula,item.table,resolve,item.path+'.formula');
      if (!item.field.unit && item.field.type === 'number') item.kind.unit = expression.kind.unit;
      compatible(item.kind,expression.kind,item.path);
      item.expression = expression;
      pending.delete(item);
    }
    units[t][f] = item.field.unit || notation(item.kind.unit);
    item.done = true;
    order.push(item);
    return item;
  }
  for (const {table,field} of columns.values()) resolve(table.key,field.key);
  function predicate(value,table,path) {
    if (value === undefined) return null;
    const result = compile(value,table,resolve,path);
    ensure(result.kind.type === 'boolean',path,'条件须为布尔表达式','TYPE');
    return result;
  }
  if (playbook && playbookBranchSpecs?.length) {
    const byStage = new Map();
    for (const spec of playbookBranchSpecs) {
      const expr = predicate(spec.when,tables.get(spec.condTableKey),spec.path);
      if (!byStage.has(spec.stageKey)) byStage.set(spec.stageKey,[]);
      byStage.get(spec.stageKey).push(Object.freeze({ table: spec.condTableKey, when: spec.when, next: spec.next, expr }));
    }
    playbook = Object.freeze({ stages: Object.freeze(playbook.stages.map(s => byStage.has(s.key)
      ? Object.freeze({ ...s, branches: Object.freeze(byStage.get(s.key)) }) : s)) });
  }
  const commands = new Map();
  for (const a of actions.values()) {
    const p = `actions.${a.key}`;
    shape(a,['key','label','table','when','effects'],p); line(a.label,p+'.label');
    const t = tables.get(a.table);
    ensure(t && !t.readonly && !t.scan,p,'动作须关联可写表');
    const effects = list(a.effects,p+'.effects',L.effects).map((effect,i) => {
      const at = `${p}.effects[${i}]`;
      shape(effect,['type','field','formula'],at);
      const cell = column(t.key,effect.field,at);
      const f = cell.field;
      ensure(!f.formula && !f.readonly && effect.type === (f.transitions ? 'transition' : 'set'),at,'动作类型或写入目标无效');
      const formula = compile(effect.formula,t,resolve,at+'.formula');
      compatible(formula.kind,cell.kind,at);
      return {field:f,formula};
    });
    unique(effects.map(x => x.field.key),p+'.effects');
    commands.set(a.key,{table:t,when:predicate(a.when,t,p+'.when'),effects});
  }
  const operations = indexed(definition.operations === undefined ? [] : definition.operations,'operations',O.operations,0);
  const operationPlan = new Map();
  for (const op of operations.values()) {
    const p = `operations.${op.key}`;
    shape(op,['key','label','table','when','input','instruction','output','limits','approval'],p);
    line(op.label,p+'.label',160);
    const t = tables.get(op.table);
    ensure(t && !t.readonly && !t.scan,p,'作业须关联可写且非扫描的表');
    const when = predicate(op.when,t,p+'.when');
    shape(op.input,['fields'],p+'.input');
    const inputFields = list(op.input.fields,p+'.input.fields',O.fields,1).map((name, i) => {
      const cell = column(t.key, name, `${p}.input.fields[${i}]`);
      return cell.field;
    });
    unique(inputFields.map(f => f.key),p+'.input.fields');
    instructionText(op.instruction,p+'.instruction');
    const outputFields = operationOutputs(op,t,column,p);
    const limits = { timeoutMs:O.timeoutMsDefault, maxOutputChars:O.outputCharsDefault };
    if (own(op,'limits')) {
      shape(op.limits,['timeoutMs','maxOutputChars'],p+'.limits');
      if (own(op.limits,'timeoutMs')) integer(op.limits.timeoutMs,p+'.limits.timeoutMs',1,O.timeoutMsHard);
      if (own(op.limits,'maxOutputChars')) integer(op.limits.maxOutputChars,p+'.limits.maxOutputChars',1,O.outputCharsHard);
      if (own(op.limits,'timeoutMs')) limits.timeoutMs = op.limits.timeoutMs;
      if (own(op.limits,'maxOutputChars')) limits.maxOutputChars = op.limits.maxOutputChars;
    }
    ensure(op.approval === undefined || op.approval === 'required',p+'.approval',
      '当前仅支持 approval:"required"','UNSUPPORTED');
    operationPlan.set(op.key,Object.freeze({
      key:op.key,label:op.label,table:t,when,inputFields:Object.freeze(inputFields),
      instruction:op.instruction,outputFields:Object.freeze(outputFields),
      limits:Object.freeze(limits),approval:'required',
    }));
  }
  const triggers = indexed(definition.triggers === undefined ? [] : definition.triggers,'triggers',O.triggers,0);
  const triggerPlan = new Map();
  for (const trigger of triggers.values()) {
    const p = `triggers.${trigger.key}`;
    shape(trigger,['key','label','operation','on'],p);
    if (own(trigger,'label')) line(trigger.label,p+'.label',160);
    const op = operationPlan.get(trigger.operation);
    ensure(op,p+'.operation','触发器必须绑定同台已声明的 AI 作业','REFERENCE');
    shape(trigger.on,['type','field','to','seconds'],p+'.on');
    const on = trigger.on;
    ensure(['edit','interval'].includes(on.type),p+'.on.type','触发器仅支持 edit 与 interval');
    if (on.type === 'edit') {
      ensure(!own(on,'seconds') && own(on,'field'),p+'.on','edit 触发器需要 field，且不能包含 seconds');
      const cell = column(op.table.key,on.field,p+'.on.field');
      const field = cell.field;
      ensure(field.key !== '_id' && !field.formula && !field.readonly,
        p+'.on.field','edit 触发字段须为同表可写原始字段');
      if (own(on,'to')) ensure(validScalar(field,on.to),p+'.on.to','触发值不符合字段约束');
    } else {
      ensure(!own(on,'field') && !own(on,'to') && own(on,'seconds'),p+'.on','interval 触发器需要 seconds，且不能包含 field/to');
      integer(on.seconds,p+'.on.seconds',O.triggerIntervalMinSeconds,O.triggerIntervalMaxSeconds);
    }
    triggerPlan.set(trigger.key,Object.freeze({
      key:trigger.key,label:trigger.label ?? '',operation:trigger.operation,table:op.table.key,
      on:Object.freeze({...on}),
    }));
  }
  const visibility = new Map(), tools = new Map();
  for (const view of views.values()) {
    const p = `views.${view.key}`;
    shape(view,['key','title','kind','table','fields','x','series','group','labelField','link','sort','actions','operations','visibleWhen','extension','config'],p);
    const t = tables.get(view.table);
    ensure(t,p+'.table','未找到视图绑定的表','REFERENCE');
    line(view.title,p+'.title'); ensure(viewKinds.includes(view.kind),p+'.kind','未知视图类型');
    const get = f => column(t.key,f,p);
    if (own(view,'fields')) {
      list(view.fields,p+'.fields',L.fields).forEach(get); unique(view.fields,p+'.fields');
    }
    if (own(view,'labelField')) get(view.labelField);
    if (own(view,'sort')) {
      shape(view.sort,['field','desc'],p+'.sort'); get(view.sort.field); flag(view.sort,'desc',p+'.sort');
    }
    if (own(view,'link')) {
      const link = view.link;
      shape(link,['table','field','target'],p+'.link');
      compatible(get(link.field).kind,column(link.table,link.target,p+'.link').kind,p+'.link');
    }
    if (own(view,'actions')) {
      unique(list(view.actions,p+'.actions',L.actions,0),p+'.actions');
      for (const name of view.actions) ensure(actions.get(name)?.table === t.key,p+'.actions','只能引用本表动作','REFERENCE');
    }
    if (own(view,'operations')) {
      unique(list(view.operations,p+'.operations',O.operations,0),p+'.operations');
      for (const name of view.operations) {
        ensure(typeof name === 'string' && operationPlan.get(name)?.table.key === t.key,
          p+'.operations','只能引用本表已声明的作业','REFERENCE');
      }
    }
    if (view.kind === 'chart') {
      get(view.x);
      for (const s of list(view.series,p+'.series',32)) {
        shape(s,['field','label','kind','color'],p+'.series');
        ensure(get(s.field).field.type === 'number',p+'.series','系列必须是数值');
        if (own(s,'label')) line(s.label,p+'.series.label');
        if (own(s,'kind')) ensure(['line','area','bar','scatter'].includes(s.kind),p+'.series.kind','系列类型无效');
        if (own(s,'color')) ensure(typeof s.color === 'string' && /^#[0-9a-f]{6}$/i.test(s.color),p+'.series.color','颜色须为 #RRGGBB');
      }
    } else ensure(!own(view,'x') && !own(view,'series'),p,'仅图表可指定 x 和 series');
    if (view.kind === 'board') ensure(get(view.group).field.type === 'enum',p+'.group','看板需要枚举分组');
    else ensure(!own(view,'group'),p,'仅看板使用 group');
    if (view.kind === 'extension') {
      ensure(extensions.has(view.extension),p+'.extension','缺少扩展声明','EXTENSION');
      if (view.extension === 'canvas') validateCanvas(view,t);
      else if (view.extension === 'tool') tools.set(view.key, compileTool(view,t));
      else ensure(false,p+'.extension','此扩展不是视图','EXTENSION');
    } else ensure(!own(view,'config') && !own(view,'extension'),p,'仅扩展视图允许配置 extension 和 config');
    visibility.set(view.key,predicate(view.visibleWhen,t,p+'.visibleWhen'));
  }
  if (operationPlan.size > 0 || triggerPlan.size > 0 || [...views.values()].some(view => view.operations?.length)) {
    ensure(extensions.has('operations'),'extensions','含 operations 的定义必须声明 {"key":"operations","version":1}','EXTENSION');
  }
  if (own(definition,'layout')) {
    const {layout} = definition;
    shape(layout,['columns','items'],'layout'); integer(layout.columns,'layout.columns',1,12);
    const keys = list(layout.items,'layout.items',views.size,views.size).map(item => {
      shape(item,['view','span'],'layout.items');
      ensure(views.has(item.view),'layout.items','布局引用不存在的视图','REFERENCE');
      integer(item.span,'layout.items.span',1,layout.columns);
      return item.view;
    });
    unique(keys,'layout.items');
  }
  const primaryViews = new Map();
  for (const v of views.values()) if (!primaryViews.has(v.table)) primaryViews.set(v.table,v);
  for (const view of views.values()) {
    const visited = new Set();
    for (let v = view; v?.link; v = primaryViews.get(v.link.table)) {
      ensure(!visited.has(v),`views.${view.key}.link`,'主从选择存在循环引用','CYCLE');
      visited.add(v);
    }
  }
  return {definition,tables,views,columns,order,scans,units,commands,tools,operations:operationPlan,triggers:triggerPlan,visibility,primaryViews,
    ...(execution ? {execution} : {}),...(playbook ? {playbook} : {})};
}
