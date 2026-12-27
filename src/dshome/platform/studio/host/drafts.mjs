import { check, plain, problem, bytes } from './requests.mjs';
import { CAPABILITIES } from '../engine/capabilities.mjs';
import { checkToolViews } from '../engine/index.mjs';

// Draft metadata is constructed by local ports. Pass no Board, base snapshot,
// authorization token or absolute root into the model tool protocol.
export function draftOf(board) {
  const { definition, data, bindings = {}, evidence = [], assumptions = [], checks = [], warnings = [] } = board;
  return { definition, data, bindings, evidence, assumptions, checks, warnings,
    ...(board.rehearsals && {rehearsals:board.rehearsals}) };
}
const omitReceipt = ({ receipt, ...rest }) => rest;
export function clean(draft) {
  return { ...draft, bindings: Object.fromEntries(Object.entries(draft.bindings ?? {}).map(([k,v]) => [k, omitReceipt(v)])),
    evidence: (draft.evidence ?? []).map(omitReceipt) };
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

// Persisted evidence is a historical observation, not current read authority.
// Only allow a receipt-less carry-over that already belongs to this board.
export function verifyEvidence(draft, source, board) {
  const receipts = new Set();
  const verify = (entry, old) => {
    if (!entry.receipt) {
      check(old, 'DENIED', '来源不属于本次读取或原工作台。');
      return;
    }
    check(source, 'DENIED');
    const item = source.evidence(entry.receipt);
    check(item.path === entry.path && item.version === entry.version, 'STALE');
    if (entry.line != null) {
      check(entry.line === item.line || (entry.line >= item.startLine && entry.line <= item.endLine), 'DENIED');
    }
    receipts.add(entry.receipt);
  };
  for (const [key, entry] of Object.entries(draft.bindings ?? {})) verify(entry, same(board?.bindings?.[key], entry));
  for (const entry of draft.evidence ?? []) verify(entry, board?.evidence?.some(old => same(old, entry)));
  return [...receipts];
}

// Only synchronous schema/portable errors may display validation details. Never
// reflect a raw model, filesystem or storage exception to the peer.
export function validated(operation) {
  try { return operation(); }
  catch (e) {
    if (e.publicMessage) throw e;
    throw problem(e.code === 'LIMIT' ? 'CAPACITY' : 'INVALID', String(e.message).slice(0, 512));
  }
}
export async function fromSource(operation) {
  try { return await operation(); }
  catch (e) {
    if (['ROOT','FILE','RECEIPT','DATA_TYPE','ENCODING','CONTENT','TABLE','SHEET','XLSX','LIMIT','REVOKED'].includes(e.code)) {
      throw problem(e.code === 'LIMIT' ? 'CAPACITY' : e.code === 'REVOKED' ? 'DENIED' : 'INVALID', e.publicMessage);
    }
    throw e;
  }
}
export function checkedDraft(ports, proposed, board) {
  return validated(() => {
    check(plain(proposed) && plain(proposed.definition) && plain(proposed.data));
    const draft = board ? ports.prepareRevision(board, proposed, {withBase:true}) : proposed;
    const { definition, data } = draft;
    check((definition.extensions ?? []).every(x => CAPABILITIES.extensions.some(e => e.key === x.key && e.version === x.version)),
      'INVALID', '缺少此工作台依赖的受信扩展，未采用该定义。');
    const run = ports.evaluate(definition, data);
    const fault = run?.hardFaults?.[0];
    check(!fault, 'INVALID', fault && `计算失败，未接受预览。${fault.table}.${fault.field} [${fault.code}]`);
    checkToolViews(run,definition.views);
    check(bytes(draft) <= 32 * 1024 * 1024, 'CAPACITY');
    return draft;
  });
}

// A hand edit may change calculations and presentation, never reinterpret or
// silently drop existing observations. A changed upstream rule could also
// invalidate downstream formulas; discard historical claims conservatively.
export function amendDraft(prior, definition, base) {
  const tables = definition.tables;
  check(Array.isArray(tables) && tables.every(t => plain(t) && Array.isArray(t.fields) && t.fields.every(plain)));
  const data = {...prior.data};
  for (const old of prior.definition.tables) {
    const key = old.key;
    const next = tables.find(t => t.key === key);
    const occupied = data[key]?.length || base?.[key]?.length || prior.bindings?.[key];
    if (!occupied) {
      if (!next || next.scan) delete data[key];
      continue;
    }
    check(next && !next.scan && old.primary === next.primary && !!old.singleton === !!next.singleton,
      'INVALID', '已有数据的表必须保留原表键、主键和记录模式。');
    for (const f of old.fields.filter(field => !field.formula)) {
      const keep = next.fields.find(field => field.key === f.key);
      check(keep && !keep.formula && f.type === keep.type && f.unit === keep.unit,
        'INVALID', '已有原始字段不能删除、转为公式或改变类型、单位。');
    }
  }
  const warning = '已手动调整，旧验算结果已清除。请复核来源、公式、单位和假设后再确认。';
  return {...prior, data, definition, checks:[],
    evidence:same(prior.definition.tables,tables) ? (prior.evidence ?? []).filter(item=>!item.view ||
      same(prior.definition.views.find(v=>v.key===item.view),definition.views.find(v=>v.key===item.view))) : [],
    warnings:[...new Set([...(prior.warnings ?? []), warning])]};
}

export async function localDraft(ports, r, board, job, load, signal) {
  switch (r.action) {
    case 'manual': {
      if (!board) return { definition:r.definition, data:r.data ?? {} };
      check(!r.data || same(r.data, board.data), 'INVALID', '修改已有表记录请先另行保存数据。');
      return amendDraft(draftOf(board), r.definition, board.base);
    }
    case 'import': return { definition:validated(() => ports.importPackage(r.text)), data:{} };
    case 'upgrade': {
      check(ports.loadLegacy, 'UNAVAILABLE');
      const state = await ports.loadLegacy(signal);
      signal.throwIfAborted();
      job.legacyVersion = state.revision;
      return validated(() => ports.previewUpgrade(state, r.boardId));
    }
    case 'compose': {
      const selections = [];
      for (const part of r.selections) {
        const board = await load(part.id, part.revision);
        selections.push({ definition:board.definition, ...(part.keys ? {keys:part.keys} : {}) });
      }
      return { definition:validated(() => ports.composeDefinitions(r.name, selections)), data:{} };
    }
    default: throw problem('INVALID');
  }
}

export async function refreshDraft(board, source, progress) {
  const draft = draftOf(board);
  const entries = Object.entries(draft.bindings);
  check(entries.length, 'INVALID', '此台没有绑定来源，无法刷新。');
  const data = { ...board.base }, bindings = {}, inspected = new Map();
  async function inspect(path) {
    if (!inspected.has(path)) inspected.set(path, await source.run({ action:'inspect', path }));
    return inspected.get(path);
  }
  for (const [key, binding] of entries) {
    const table = draft.definition.tables.find(t => t.key === key);
    check(table && (table.primary || table.singleton), 'INVALID', '刷新需要唯一主键或单例表，未覆盖原数据。');
    progress(`正在核对数据表：${table.label}`);
    const { receipt } = await inspect(binding.path);
    const { sheet, fields, types } = binding;
    const mapped = await source.materialize({receipt, fields, ...(sheet ? {sheet} : {}), ...(types ? {types} : {})});
    data[key] = mapped.rows.map((row, i) => ({ ...row, _id:String(table.primary ? row[table.primary] : i+1) }));
    bindings[key] = { ...mapped.evidence, ...(types ? {types} : {}), receipt };
  }
  // A table update does not independently establish a new rule. Never relabel
  // an old formula citation as verified against a different program version.
  const evidence = [];
  for (const entry of draft.evidence) {
    const latest = await inspect(entry.path);
    if (latest.version === entry.version) evidence.push(entry);
    else {
      check(entry.line == null && inspected.has(entry.path) && entries.some(([,b]) => b.path === entry.path),
        'STALE', '计算依据发生变化，请重新调查规则后再更新。');
      evidence.push({ ...entry, receipt:latest.receipt, version:latest.version });
    }
  }
  return { draft:{ ...draft, data, bindings, evidence, checks:[] }, receipts:[...inspected.values()].map(x => x.receipt) };
}
