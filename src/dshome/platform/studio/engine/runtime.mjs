import { ENGINE_LIMITS as L, ensure, line, own, round, shape, snapshot, validScalar } from './guard.mjs';
import { calculate } from './expression.mjs';

export function checkData(plan, input) {
  return validateData(plan,snapshot(input,'data',L.dataBytes));
}
// Batch steps mutate an engine-private snapshot() copy, so pure-JSON descriptors
// and prototypes hold by construction; full snapshot and byte cap run at batch end.
export function checkDataStep(plan, data) {
  return validateData(plan,data);
}
function validateData(plan, data) {
  shape(data,[...plan.tables.keys()],'data');
  let records = 0, cells = 0;
  for (const t of plan.tables.values()) {
    const p = `data.${t.key}`;
    if (t.scan) ensure(!own(data,t.key),p,'不能传入扫描行','READONLY');
    const source = own(data,t.key) ? data[t.key] : [];
    ensure(Array.isArray(source) && (!t.singleton || source.length <= 1),p,'需记录数组，单例最多一行');
    const size = plan.scans.get(t.key)?.length ?? source.length;
    records += size; cells += size * t.fields.length;
    ensure(records <= L.rows && cells <= L.cells,p,'记录或单元格数量超限','LIMIT');
    const ids = new Set(), keys = new Set();
    const raw = t.fields.filter(f => !f.formula);
    const allowed = new Set(['_id',...raw.map(f => f.key)]);
    for (let index = 0; index < source.length; index++) {
      const row = source[index], at = `${p}[${index}]`;
      ensure(row !== null && typeof row === 'object' && !Array.isArray(row),at,'需对象');
      for (const k of Object.keys(row)) if (!allowed.has(k)) ensure(false,`${at}.${k}`,'不支持的字段');
      if (typeof row._id !== 'string' || row._id.length > 256 || !row._id.trim() || /[\u0000-\u001f\u007f]/.test(row._id)) line(row._id,at+'._id',256);
      ensure(!ids.has(row._id),at+'._id','记录 ID 重复','DUPLICATE'); ids.add(row._id);
      if (t.primary) {
        const id = row[t.primary];
        if (id == null || (typeof id === 'string' && !id.trim())) ensure(false,at+'.'+t.primary,'主键为空','MISSING');
        if (keys.has(id)) ensure(false,at+'.'+t.primary,'主键重复','DUPLICATE');
        keys.add(id);
      }
      for (const f of raw) {
        const value = row[f.key] ?? null;
        if (!validScalar(f,value)) ensure(false,at+'.'+f.key,'字段类型、范围、选项或必填约束不符合定义','TYPE');
      }
    }
  }
  return data;
}
export function checkUI(plan, input) {
  const ui = snapshot(input,'ui');
  shape(ui,['selected','filters'],'ui');
  for (const prop of ['selected','filters']) {
    if (!own(ui,prop)) continue;
    shape(ui[prop],[...plan.tables.keys()],`ui.${prop}`);
    for (const v of Object.values(ui[prop])) {
      if (prop === 'selected') line(v,'ui.selected',256);
      else ensure(typeof v === 'string' && v.length <= 512,'ui.filters','筛选条件最长 512 字符');
    }
  }
  return ui;
}
function scanRows(plan,t) {
  return plan.scans.get(t.key).map((value,i) => ({_id:`scan:${i}`, [t.scan.field]:value}));
}

// Materialize one index per distinct (operation, value column, grouping key).
// Each lookup from subsequent rows is O(1), including misses and empty groups.
function makeIndex(rows, node, errors) {
  const groups = new Map(), group = node.group?.field, field = node.valueRef.field, op = node.op;
  const faults = errors.get(`${node.valueRef.table}.${field}`);
  const groupFaults = group && errors.get(`${node.valueRef.table}.${group}`);
  let groupError;
  let ungrouped = false;
  for (const row of rows) {
    const id = group ? row[group] : undefined;
    if (id === null) {
      ungrouped = true;
      if (hard(groupFaults?.get(row._id))) groupError = groupFaults.get(row._id);
      continue;
    }
    let cell = groups.get(id);
    if (!cell) { cell = {count:0,value:0,missing:false}; groups.set(id,cell); }
    const value = row[field];
    if (value === null) {
      cell.missing = true;
      if (hard(faults?.get(row._id))) cell.error = faults.get(row._id);
      continue;
    }
    if (op === 'lookup') cell.value = value;
    else if (op === 'min') cell.value = cell.count ? Math.min(cell.value,value) : value;
    else if (op === 'max') cell.value = cell.count ? Math.max(cell.value,value) : value;
    else if (op !== 'count') cell.value += value;
    cell.count++;
  }
  return (id,fault) => {
    if (groupError) return fault(groupError);
    const cell = groups.get(id);
    if (cell?.error) return fault(cell.error);
    if (ungrouped) return null;
    if (cell?.missing) return null;
    if (op === 'count') return cell?.count ?? 0;
    if (!cell) return null;
    return op === 'avg' ? cell.value/cell.count : cell.value;
  };
}
const faults = {
  MISSING:'计算所需的值缺失', DIV_ZERO:'除数为零', NON_FINITE:'数值溢出或无定义',
  LOOKUP:'未找到匹配记录或返回值缺失', INCOMPLETE:'汇总来源为空或含缺失数据', RANGE:'计算结果不满足字段约束',
};
function hard(code) { return code === 'DIV_ZERO' || code === 'NON_FINITE' || code === 'RANGE'; }
export function makeContext(rows, errors) {
  const cache = new Map();
  let budget = L.operations, indexEntries = 0, error = null;
  const spend = cost => { budget -= cost; ensure(budget >= 0,'evaluate','计算量超限，请减少记录、公式或扫描点','LIMIT'); };
  function fault(code) { if (!error || hard(code)) error = code; return null; }
  function reduce(node,criterion) {
    const {table,field} = node.valueRef;
    const k = `${node.op}:${table}:${field}:${node.group?.field ?? ''}`;
    if (!cache.has(k)) {
      const source = rows[table];
      spend(source.length);
      if (node.group) indexEntries += source.length;
      ensure(indexEntries <= L.cells * 2,'evaluate','分组索引容量超限','LIMIT');
      cache.set(k,makeIndex(source,node,errors));
    }
    const value = cache.get(k)(criterion,fault);
    if (value === null) return fault(node.op === 'lookup' ? 'LOOKUP' : 'INCOMPLETE');
    return typeof value === 'number' && !Number.isFinite(value) ? fault('NON_FINITE') : value;
  }
  function read(table,row,field) {
    const value = row?.[field] ?? null;
    if (value === null) {
      const code = errors.get(`${table}.${field}`)?.get(row?._id);
      if (hard(code)) fault(code);
    }
    return value;
  }
  const runtime = {rows,reduce,fault,read};
  return {
    run(expression,row) {
      spend(expression.cost);
      error = null;
      const value = calculate(expression.tree,runtime,row);
      if (hard(error)) return {value:null,code:error};
      return {value,code:value === null ? (error || 'MISSING') : null};
    },
  };
}

// The cache is private to one compiled definition. No input identity is trusted:
// compare values by stable row id. A cross-table expression additionally tracks
// whole columns (including membership and order for reductions); false-positive
// invalidations are allowed, stale joins are not.
export function materialize(plan,data,ui,previous) {
  const rows = {}, indexes = new Map(), changed = new Set(), errors = new Map();
  const stats = {computed:0,reused:0}, issues = [], hardFaults = [];
  let dropped = 0, outputText = 0;
  for (const t of plan.tables.values()) {
    const source = t.scan ? scanRows(plan,t) : data[t.key] || [];
    rows[t.key] = source.map(r => ({...r}));
    const tableIndex = new Map();
    for (const row of rows[t.key]) tableIndex.set(row._id,row);
    indexes.set(t.key,tableIndex);
    if (ui.selected && !indexes.get(t.key).has(ui.selected[t.key])) delete ui.selected[t.key];
  }
  const context = makeContext(rows,errors);
  for (const {table:t,field:f,expression} of plan.order) {
    const name = `${t.key}.${f.key}`, current = rows[t.key];
    const prior = previous?.indexes.get(t.key), oldRows = previous?.rows[t.key];
    const rescan = expression && [...expression.external].some(dep => changed.has(dep));
    let dirty = oldRows?.length !== current.length, columnFault = false;
    const local = expression && [...expression.locals];
    for (let i = 0; i < current.length; i++) {
      const row = current[i], old = prior?.get(row._id);
      if (expression) {
        let code;
        if (old && !rescan && local.every(field => old[field] === row[field] &&
          (row[field] !== null || errors.get(`${t.key}.${field}`)?.get(row._id) === previous.errors.get(`${t.key}.${field}`)?.get(row._id)))) {
          row[f.key] = old[f.key]; code = previous.errors.get(name)?.get(row._id);
          stats.reused++;
        } else {
          const computed = context.run(expression,row);
          let value = computed.value;
          code = computed.code;
          if (typeof value === 'number') value = round(value,f.precision);
          if (value !== null && !validScalar(f,value)) { value = null; code = 'RANGE'; }
          row[f.key] = value;
          stats.computed++;
        }
        if (typeof row[f.key] === 'string') {
          outputText += row[f.key].length;
          ensure(outputText <= L.dataBytes,'evaluate','计算文本结果超限','LIMIT');
        }
        if (code) {
          if (!errors.has(name)) errors.set(name,new Map());
          errors.get(name).set(row._id,code);
          const full = issues.length === L.issues;
          if (full) dropped++;
          // Keep one code per affected column, even for cache hits and omitted
          // rows. Only the first hard fault may displace a soft diagnostic.
          if (!columnFault && hard(code)) {
            if (full && !hardFaults.length) issues.pop();
            hardFaults.push({table:t.key,field:f.key,code});
            columnFault = true;
          }
          if (issues.length < L.issues) issues.push({code,path:`rows.${t.key}[${i}].${f.key}`,message:faults[code],table:t.key,row:row._id,field:f.key});
        }
      } else row[f.key] ??= null;
      if (!dirty && (oldRows[i]._id !== row._id || !old || old[f.key] !== row[f.key] ||
        (row[f.key] === null && errors.get(name)?.get(row._id) !== previous.errors.get(name)?.get(row._id)))) dirty = true;
    }
    if (dirty) changed.add(name);
  }
  if (dropped) issues.push({code:'TRUNCATED',path:'issues',message:`另有 ${dropped} 条问题未展示`});
  for (const tableRows of Object.values(rows)) {
    tableRows.forEach(Object.freeze); Object.freeze(tableRows);
  }
  Object.freeze(rows);
  const result = {data,ui,rows,issues,hardFaults,stats,units:plan.units};
  return {cache:{rows,indexes,errors},result};
}
