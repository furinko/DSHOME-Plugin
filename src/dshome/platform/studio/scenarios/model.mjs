import { evaluate } from '../engine/index.mjs';
import { validScalar } from '../engine/guard.mjs';

function reject(message, code = 'INVALID') {
  throw Object.assign(new Error(message), { code, publicMessage: message });
}

export function adjustable(table, field) {
  return !!table && !!field && !table.scan && !table.readonly && field.type === 'number' &&
    !field.formula && !field.readonly && !field.transitions && table.primary !== field.key;
}

const address = ({table,id,field}) => JSON.stringify([table,id,field]);

// Shared by store and browser. The caller supplies the immutable board snapshot, never a
// baseline from a submitted draft. A scenario is neither a board nor an action program.
export function scenarioActions(board, scenario) {
  if (!Number.isSafeInteger(board.revision) || board.revision < 1 || board.revision !== scenario?.baselineRevision ||
      (scenario.boardId != null && scenario.boardId !== board.id)) reject('情景基线与工作台版本不匹配', 'STALE');
  const { deltas } = scenario;
  if (!Array.isArray(deltas) || !deltas.length || deltas.length > 100) reject('每个情景需要 1 至 100 个假设值');
  const seen = new Set(), indexed = new Map(), actions = [];
  for (const delta of deltas) {
    if (!delta || typeof delta !== 'object' || Array.isArray(delta) || Object.keys(delta).length !== 4 ||
        !['table','id','field','value'].every(k => Object.hasOwn(delta,k))) reject('假设只能指定表、记录、字段和值');
    const {table,id,field,value} = delta;
    const schema = board.definition.tables.find(t => t.key === table);
    const column = schema?.fields.find(f => f.key === field);
    if (!adjustable(schema,column) || !Number.isFinite(value) || !validScalar(column,value)) reject('不可调整该字段，或假设值超出范围');
    if (!indexed.has(table)) indexed.set(table,new Map((board.data[table] ?? []).map(row => [row._id,row])));
    const row = indexed.get(table).get(id);
    if (!row) reject('情景引用的记录不存在');
    const key = address(delta);
    if (seen.has(key)) reject('同一单元格不能重复指定');
    if ((row[field] ?? null) === value) reject('假设值与基线相同');
    seen.add(key);
    actions.push({type:'edit',table,id,field,value});
  }
  return actions;
}

// One pass over touched tables, one evaluation of the resulting data. Replaying 100
// intermediate states would unnecessarily recalculate large cross-table scans 100 times.
export function trialData(board, scenario) {
  const patches = new Map();
  for (const {table,id,field,value} of scenarioActions(board,scenario)) {
    if (!patches.has(table)) patches.set(table,new Map());
    const rows = patches.get(table);
    rows.set(id,{...rows.get(id),[field]:value});
  }
  const data = {...board.data};
  for (const [table,rows] of patches) data[table] = data[table].map(row =>
    rows.has(row._id) ? {...row,...rows.get(row._id)} : row);
  return data;
}

export function updateDeltas(board, deltas, delta) {
  const next = deltas.filter(item => address(item) !== address(delta));
  const row = board.data[delta.table]?.find(r => r._id === delta.id);
  if (!row || (row[delta.field] ?? null) !== delta.value) next.push(delta);
  if (next.length) scenarioActions(board,{baselineRevision:board.revision,deltas:next});
  return next;
}

// Only materialize one page of differences even if one parameter shifts every scan point.
export function compareInputs(board, data, reference, offset = 0, size = 12) {
  const left = evaluate(board.definition,reference), right = evaluate(board.definition,data);
  let total = 0, derived = 0;
  const items = [];
  for (const table of board.definition.tables) {
    const fields = table.fields.filter(f => f.type === 'number' || f.formula);
    if (!fields.length) continue;
    const rows = new Map(left.rows[table.key].map(row=>[row._id,row]));
    function compare(id, before, after) {
      for (const field of fields) {
        const a = before?.[field.key], b = after?.[field.key];
        if (a === b) continue;
        if (field.formula) derived++;
        if (total++ < offset || items.length >= size) continue;
        const diff = Number.isFinite(a) && Number.isFinite(b) ? b-a : null;
        items.push({table,id,field,before:a,after:b,unit:right.units[table.key][field.key],
          change:Number.isFinite(diff) ? diff : null});
      }
    }
    for (const row of right.rows[table.key]) {
      compare(row._id,rows.get(row._id),row); rows.delete(row._id);
    }
    for (const [id,row] of rows) compare(id,row,undefined);
  }
  return {total,derived,items};
}
