import { check, plain, bytes } from '../host/requests.mjs';
import { emptyTables, needed } from './tables.mjs';

const structured = path => typeof path === 'string' && /\.(csv|json|xlsx)$/iu.test(path);

export async function inspectBinding(board, source, path) {
  check(emptyTables(board).length, 'INVALID', '没有可绑定的空表。');
  check(structured(path), 'INVALID', '请选择 CSV、JSON 或 XLSX 文件。');
  // The picker has no capability to access rows. Bind must inspect again in
  // its own grant and compare the content version the user actually reviewed.
  const result = await source.run({action:'inspect', path});
  const sheets = result.sheets.filter(sheet => sheet.columns.length)
    .map(({name, columns, count, firstRow, formulaCount}) => ({name, columns, count, firstRow, formulaCount}));
  check(sheets.length, 'INVALID', '未找到包含表头的工作表。');
  return { path:result.path, version:result.version, sheets };
}

function plan(board, mappings) {
  const free = new Map(emptyTables(board).map(t => [t.key, t]));
  check(Array.isArray(mappings) && mappings.length && mappings.length <= free.size,
    'INVALID', '只可绑定无记录、无基线且尚未关联来源的空表。');
  return mappings.map(item => {
    check(plain(item) && Object.keys(item).every(k => ['table','path','version','sheet','fields'].includes(k)));
    const { table:key, path, sheet, version, fields } = item;
    const table = free.get(key);
    check(table && free.delete(key), 'INVALID', '每张可绑定的空表只能选择一次。');
    check(structured(path) && typeof version === 'string' && version && (sheet === undefined || typeof sheet === 'string'));
    const raw = table.fields.filter(f => !f.formula);
    check(plain(fields) && Object.keys(fields).length && Object.keys(fields).length <= raw.length);
    check(raw.every(f => !needed(table,f) || Object.hasOwn(fields,f.key)), 'INVALID', '请为主键和必填字段选择来源列。');
    const types = Object.fromEntries(Object.entries(fields).map(([k, column]) => {
      const field = raw.find(f => f.key === k);
      check(field && typeof column === 'string' && column.trim(), 'INVALID', '仅可映射原始字段到来源列。');
      return [k,field.type === 'richtext' ? 'longtext' : field.type];
    }));
    return { table, path, version, fields:{...fields}, types, sheet };
  });
}

export async function bindDraft(board, source, mappings) {
  const data = {...board.data}, bindings = {...board.bindings};
  const warnings = new Set(board.warnings), inspected = new Map();
  let size = bytes(data);
  for (const {table,path,version,fields,types,sheet} of plan(board,mappings)) {
    if (!inspected.has(path)) inspected.set(path, await source.run({action:'inspect', path}));
    const header = inspected.get(path);
    check(header.version === version, 'STALE', '来源已更新，请重新读取表头并确认列映射。');
    const {receipt} = header;
    const mapped = await source.materialize({receipt, fields, types, ...(sheet !== undefined && {sheet})});
    if (table.singleton) check(mapped.rows.length <= 1, 'INVALID', '单例表最多只能绑定一条记录。');
    if (!table.primary && !table.singleton) warnings.add('绑定表未设置唯一主键，此工作台无法按来源刷新。');
    if (mapped.evidence.formulaCount) warnings.add('工作簿包含公式，请核对缓存结果；此处不会执行工作簿公式。');
    const rows = mapped.rows.map((row,i) => ({...row,_id:String(table.primary ? row[table.primary] : i+1)}));
    size += bytes(rows);
    check(size <= 32 * 1024 * 1024, 'CAPACITY');
    data[table.key] = rows;
    bindings[table.key] = {...mapped.evidence, receipt};
  }
  // The host validates the full revision and keeps receipts private through
  // the final source recheck. Old test results do not apply to new data.
  return {definition:board.definition, data, bindings, evidence:board.evidence ?? [],
    assumptions:board.assumptions ?? [], checks:[], warnings:[...warnings]};
}
