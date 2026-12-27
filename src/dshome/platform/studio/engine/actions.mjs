import { ENGINE_LIMITS as L, ensure, line, own, shape, snapshot, validScalar } from './guard.mjs';
import { makeContext } from './runtime.mjs';

const live = new WeakMap();
export function associate(result, plan, cache) {
  live.set(result,{plan,indexes:cache.indexes,context:makeContext(result.rows,cache.errors),buttons:new Map(),selections:new Map(),visibility:new Map()});
  return result;
}
function matches(result,table) {
  const rows = result.rows[table];
  const text = result.ui.filters?.[table]?.trim().toLowerCase();
  if (!text) return rows;
  return rows.filter(row => Object.keys(row).some(k => k !== '_id' && row[k] != null && String(row[k]).toLowerCase().includes(text)));
}
function choose(result,table,rows) {
  const id = result.ui.selected?.[table];
  return (id && rows.find(row => row._id === id)) || rows[0] || null;
}
// A table has one selection shared by every card. Its first declared view is
// the fallback authority. Follow that view's links recursively (acyclic by
// construction), so a stale child id can never determine a grandchild filter.
function canonical(result,table) {
  const state = live.get(result);
  if (!state) return choose(result,table,matches(result,table));
  if (!state.selections.has(table)) {
    const source = state.plan.primaryViews.get(table);
    const rows = source ? viewRows(result,source,true) : matches(result,table);
    state.selections.set(table,choose(result,table,rows));
  }
  return state.selections.get(table);
}
export function viewRows(result,view,selecting = false) {
  // A search in a neighbouring table must not change a program's inputs.
  // Selection and explicit master/detail links still follow the visible records.
  let rows = !selecting && view.extension === 'tool' ? result.rows[view.table] : matches(result,view.table);
  if (view.link) {
    const {table,field,target} = view.link;
    const parent = canonical(result,table);
    if (parent?.[target] == null) return [];
    rows = rows.filter(row => row[field] === parent[target]);
  }
  if (view.sort) {
    const {field,desc} = view.sort;
    rows = rows.slice().sort((a,b) => {
      const x = a[field], y = b[field];
      if (x === y) return 0;
      if (x === null || y === null) return x === null ? 1 : -1;
      return (desc ? -1 : 1) * (x < y ? -1 : 1);
    });
  }
  return rows;
}
export function selectedRow(result,view) {
  const selected = canonical(result,view.table);
  if (!view.link || live.get(result)?.plan.primaryViews.get(view.table)?.key === view.key) return selected;
  return viewRows(result,view).includes(selected) ? selected : null;
}
// Focusing a grid cell selects its record before an edit. Other inline
// editors (e.g. a board's status picker) don't change the selection.
export function cellFocusAction(result,view,id) {
  return view.kind === 'table' && selectedRow(result,view)?._id !== id
    ? {type:'select',table:view.table,id} : null;
}
export const isRecordView = view => !['chart','metrics','extension'].includes(view.kind);
// Collapsing a tool must not expose a second, unrestricted creation path.
// A separate form can still explicitly offer ordinary data entry.
export function recordControls(result,view,openKeys) {
  const {plan} = live.get(result), table = plan.tables.get(view.table);
  const bound = plan.definition.views.filter(v=>v.table===table.key);
  const managed = bound.some(v=>v.extension==='tool');
  const peers = bound.filter(v=>v.extension!=='tool' &&
    (openKeys ? openKeys.has(v.key) : viewVisible(result,v)));
  const search = peers.find(v=>['table','list','board'].includes(v.kind)) ?? peers[0];
  const form = v=>v.kind==='form' || table.singleton && v.kind==='controls';
  const entry = peers.find(v=>!v.link && form(v)) ?? peers.find(v=>!v.link && !managed && isRecordView(v));
  return {
    search:search?.key===view.key && !table.singleton &&
      !!(result.ui.filters?.[table.key] || !table.scan && result.rows[table.key].length>1),
    rows:view.link ? (managed ? form(view) : isRecordView(view)) : entry?.key===view.key,
    // A workflow action can change other fields along with the grouping
    // field. Only show a second, direct picker if that column is requested.
    picker:view.kind==='board' && (!view.fields || view.fields.includes(view.group) ||
      !view.actions?.some(key=>plan.commands.get(key).effects.some(e=>e.field.key===view.group))),
  };
}
export function toolFrame(result, viewKey, state) {
  const {plan} = live.get(result);
  const view = plan.views.get(viewKey), render = plan.tools.get(viewKey);
  ensure(render && viewVisible(result,view),'view','工具视图不存在或不可见','REFERENCE');
  return render(viewRows(result,view), selectedRow(result,view), state);
}
export function viewVisible(result,view) {
  const state = live.get(result);
  if (!state) return !view.visibleWhen;
  const test = state.plan.visibility.get(view.key);
  if (!test) return true;
  if (!state.visibility.has(view.key)) state.visibility.set(view.key,state.context.run(test,selectedRow(result,view) || {}).value === true);
  return state.visibility.get(view.key);
}
export function actionEnabled(result,key,id) {
  const state = live.get(result), command = state?.plan.commands.get(key);
  if (!command) return false;
  const row = state.indexes.get(command.table.key).get(id);
  if (!row || !command.when) return !!row;
  if (!state.buttons.has(key)) state.buttons.set(key,new Map());
  const enabled = state.buttons.get(key);
  if (!enabled.has(id)) enabled.set(id,state.context.run(command.when,row).value === true);
  return enabled.get(id);
}
// A declared operation is only eligible on an existing row whose optional
// predicate evaluates to true. This is a condition, never an authorization.
export function operationEnabled(result,operation,id) {
  const state = live.get(result), declared = state?.plan.operations?.get(operation);
  if (!declared) return false;
  const row = state.indexes.get(declared.table.key)?.get(id);
  if (!row) return false;
  return declared.when ? state.context.run(declared.when,row).value === true : true;
}
const signatures = new Map([
  ['select',['table','id']],['filter',['table','value']],['edit',['table','id','field','value']],
  ['transition',['table','id','field','value']],['add',['table','id','values']],['remove',['table','id']],['run',['key','id']],
]);
function setValue(row, f, value, type, fromEffect = false) {
  ensure(f && !f.formula && !f.readonly,'action.field','无法写入该字段','READONLY');
  if (fromEffect) ensure(validScalar(f,value),`action.${f.key}`,'动作结果不满足字段约束','RANGE');
  if (f.transitions) {
    ensure(type === 'transition' && f.transitions.some(([from,to]) => from === row[f.key] && to === value),'action','不允许此状态迁移','TRANSITION');
  } else ensure(type !== 'transition','action','该字段未定义状态迁移','TRANSITION');
  if (!fromEffect) ensure(validScalar(f,value),'action.value','值不符合字段类型或约束','TYPE');
  row[f.key] = value;
}
// Only mutate the private checked copy. No operation is emitted until the
// whole draft validates again. All button effects read the same pre-action row.
export function apply(result,input) {
  const action = snapshot(input,'action',L.dataBytes);
  const {plan,context,indexes} = live.get(result);
  shape(action,null,'action');
  const signature = signatures.get(action.type);
  ensure(signature,'action.type','未知动作');
  shape(action,['type',...signature],'action');
  ensure(signature.every(k => own(action,k)),'action','动作缺少必要参数');
  const {type,id,value,field} = action;
  const command = type === 'run' ? plan.commands.get(action.key) : null;
  const t = command?.table || plan.tables.get(action.table);
  ensure(t,'action','未找到表或动作','REFERENCE');
  const {data,ui} = result;
  if (type === 'filter') {
    ensure(typeof value === 'string' && value.length <= 512,'action.value','筛选条件过长');
    (ui.filters ??= {})[t.key] = value;
    return;
  }
  line(id,'action.id',256);
  const before = indexes.get(t.key).get(id);
  if (type === 'select') {
    ensure(before,'action.id','记录不存在','REFERENCE');
    (ui.selected ??= {})[t.key] = id;
    return;
  }
  ensure(!t.readonly && !t.scan,'action.table','该表只读','READONLY');
  const rows = data[t.key] ??= [];
  if (type === 'add' || type === 'remove') ensure(!t.fields.some(f => !f.formula && f.readonly),'action.table','含只读源字段，禁止增删','READONLY');
  if (type === 'add') {
    ensure(!before,'action.id','记录已存在','DUPLICATE');
    const fields = t.fields.filter(f => !f.formula);
    shape(action.values,fields.map(f => f.key),'action.values');
    const row = {_id:id};
    for (const f of fields) {
      const val = own(action.values,f.key) ? action.values[f.key] : f.default ?? null;
      ensure(!f.transitions || val === f.default,'action.values','新行必须处于初态','TRANSITION');
      row[f.key] = val;
    }
    rows.push(row);
    (ui.selected ??= {})[t.key] = id;
    return;
  }
  ensure(before,'action.id','记录不存在','REFERENCE');
  const index = rows.findIndex(row => row._id === id), row = rows[index];
  if (type === 'remove') { rows.splice(index,1); return; }
  if (type === 'run') {
    ensure(actionEnabled(result,action.key,id),'action.when','未满足动作执行条件','CONDITION');
    for (const effect of command.effects) {
      const computed = context.run(effect.formula,before);
      ensure(!computed.code,`action.${effect.field.key}`,'动作结果缺失或无效',computed.code);
      setValue(row,effect.field,computed.value,effect.field.transitions ? 'transition' : 'set',true);
    }
  } else setValue(row,t.fields.find(f => f.key === field),value,type);
}
