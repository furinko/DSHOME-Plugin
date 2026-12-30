// Presentation utilities only. Validation and computation remain engine-owned.
import { formulaTables } from '../engine/index.mjs';

export function translate(locale) {
  return /^en\b/i.test(locale) ? (_, en) => en : zh => zh;
}

export function textOf(value, field, locale) {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? translate(locale)('是','Yes') : translate(locale)('否','No');
  if (typeof value !== 'number') return String(value);
  if (field?.precision != null) return value.toFixed(field.precision);
  return String(Number(value.toPrecision(12)));
}

export function inputValue(field, raw, t = translate('zh')) {
  if (raw === '' || raw == null) return null;
  if (field.type === 'boolean') return raw === 'true';
  if (field.type !== 'number') return raw;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw Error(t('请输入有效数字','Enter a valid number'));
  }
  const n = Number(raw);
  if (n < field.min || n > field.max) throw Error(`${t('有效范围','Range')}: ${field.min ?? '−∞'} … ${field.max ?? '∞'}`);
  return n;
}

export function isWritable(table, field) {
  return !(table.scan || table.readonly || field.readonly || field.formula);
}
export const freshRowId = () => 'r_' + Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
export function mutableRows(table) {
  return !table.scan && !table.readonly && !table.fields.some(f => !f.formula && f.readonly);
}
export function initialValues(table) {
  return Object.fromEntries(table.fields.filter(f => !f.formula && f.default != null).map(f => [f.key, f.default]));
}
export function fieldAction(table, row, field, value) {
  return { type: field.transitions ? 'transition' : 'edit', table:table.key, id:row._id, field:field.key, value };
}
export function route(view, action, readOnly) {
  if (action?.type === 'run') return !readOnly && !!view.actions?.includes(action.key);
  if (action?.table !== view.table) return false;
  return ['select','filter'].includes(action.type) || !readOnly && ['edit','transition','add','remove'].includes(action.type);
}

// A tab can outlive its mounted panel. Input belongs to that tab and
// immutable board instance only, never to a row ID or a portable definition.
const sessions = new WeakMap();
function session(owner,instance) {
  const previous = sessions.get(owner);
  if (previous && previous.instance===instance) return previous;
  const next = {instance, draft:null, tools:new Map()};
  if (owner && instance!=null) sessions.set(owner,next);
  return next;
}
export const tabTools = (owner,instance)=>session(owner,instance).tools;
export function tabDraft(owner, instance) {
  const stored = sessions.get(owner);
  if (!stored) return null;
  return stored.instance===instance ? stored.draft : null;
}
export function storeDraft(owner, instance, draft) {
  session(owner,instance).draft = draft;
}
export function draftAllows(draft,action,view) {
  if (!draft) return true;
  if (draft.view!==view || draft.table!==action.table) return false;
  if (draft.kind==='add') return action.type==='add';
  return ['edit','transition'].includes(action.type) && action.field===draft.field && action.id===draft.id;
}

export function lanes(status,rows,items) {
  const groups = new Map(status.options.map(o=>[o,{total:0,items:[]}]));
  for (const row of rows) {
    const value = row[status.key];
    if (!groups.has(value)) groups.set(value,{total:0,items:[]});
    groups.get(value).total++;
  }
  for (const row of items) groups.get(row[status.key]).items.push(row);
  return groups;
}

export function baselineIndex(data) {
  return new Map(Object.entries(data || {}).map(([key,rows]) => [key,new Map(rows.map((r,i)=>[r._id,i]))]));
}
export function cellInfo(table,row,field,base,sources,index) {
  const rows = base?.[table.key];
  const i = index ? index.get(table.key)?.get(row._id) : rows?.findIndex(r => r._id === row._id);
  const hasBase = i >= 0 && !field.formula;
  const original = hasBase ? rows[i][field.key] ?? null : undefined;
  const changed = hasBase && (row[field.key] ?? null) !== original;
  const binding = sources?.bindings?.[table.key];
  const column = hasBase && binding?.fields?.[field.key];
  if (!column) return { changed, original };
  const { path, sheet, version, firstRow } = binding;
  const line = Number.isSafeInteger(firstRow) ? firstRow + i : undefined;
  const source = { changed, original, path, sheet, column, version, line };
  if (binding.kind==='xlsx' && line && Array.isArray(binding.columns)) {
    let x=binding.columns.indexOf(column)+1, address='';
    while (x) { x--; address=String.fromCharCode(65+x%26)+address; x=Math.floor(x/26); }
    if (address) {
      source.cell=address+line;
      source.fromFormula=Array.isArray(binding.formulaCells) && binding.formulaCells.includes(source.cell);
    }
  }
  return source;
}

// Plain text leaf tokens; no HTML, link interpolation or raw-URL interpretation.
export function richLines(value) {
  return String(value ?? '').split(/\r?\n/).map(line => {
    const marker = /^(#{1,3}|[-*]|>)\s+/.exec(line);
    const kind = ({'#':'h4','##':'h5','###':'h6','-':'li','*':'li','>':'blockquote'})[marker?.[1]] || 'p';
    const raw = line.slice(marker?.[0].length || 0);
    const tokens = [];
    let pos = 0;
    for (const match of raw.matchAll(/(`[^`]{1,512}`|\*\*[^*]{1,512}\*\*|\*[^*]{1,512}\*)/g)) {
      if (match.index !== pos) tokens.push({kind:'span', text:raw.slice(pos,match.index)});
      const text = match[0], size = text.startsWith('**') ? 2 : 1;
      tokens.push({kind:text[0] === '`' ? 'code' : size === 2 ? 'strong' : 'em', text:text.slice(size,-size)});
      pos = match.index + text.length;
    }
    if (pos < raw.length || !tokens.length) tokens.push({kind:'span', text:raw.slice(pos) || '\u00a0'});
    return {kind,tokens};
  });
}

export function pages(rows, page, size) {
  const count = Math.max(1,Math.ceil(rows.length/size));
  const current = Math.min(count-1, Math.max(0,page));
  return {count,current,items:rows.slice(current*size, (current+1)*size)};
}
export const VIEW_GROUP_ALL_THRESHOLD = 8;
export function groupCardsByTable(cards, definition) {
  const labels = new Map((definition?.tables ?? []).map(tb => [tb.key, tb.label || tb.key]));
  const groups = new Map();
  for (const card of cards ?? []) {
    const tk = card?.view?.table ?? '';
    if (!groups.has(tk)) groups.set(tk, { key: tk, label: labels.get(tk) || tk || '通用', cards: [] });
    groups.get(tk).cards.push(card);
  }
  return [...groups.values()];
}
export function defaultGroupSelection(cards) {
  const groups = groupCardsByTable(cards ?? []);
  return (cards?.length ?? 0) > VIEW_GROUP_ALL_THRESHOLD && groups.length > 1 ? groups[0].key : 'all';
}

export function arrange(definition) {
  const {views,layout} = definition;
  if (layout) {
    const map = new Map(views.map(v => [v.key,v]));
    return layout.items.map(({view,span}) => ({view:map.get(view),span}));
  }
  return views.map(view => ({view,span:['chart','board','table','extension','text'].includes(view.kind) || views.length === 1 ? 2 : 1}));
}

// A sweep's axis always yields rows; whether it has a result is decided by its
// own computed formula values. Empty dependency tables alone are not an empty
// sweep (coalesce(sum(...), x) and count(...) still compute real values).
// Only a unique entry form/controls view on a dependency table is an
// unambiguous "go to inputs" target; unrelated or multiple candidates never
// produce an action.
export function scanInputs(definition, result, views) {
  const tables = new Map((definition?.tables ?? []).map(table => [table.key, table]));
  const entries = new Map();
  for (const view of views ?? []) {
    const table = tables.get(view?.table);
    if (!table || table.scan || table.readonly || view.link) continue;
    if (!(view.kind === 'form' || view.kind === 'controls' && table.singleton)) continue;
    if (!entries.has(table.key)) entries.set(table.key, []);
    entries.get(table.key).push(view);
  }
  const inputs = new Map();
  for (const scan of tables.values()) {
    if (!scan.scan) continue;
    const deps = new Set(), queue = [scan.key];
    while (queue.length) {
      const table = tables.get(queue.shift());
      for (const field of table?.fields ?? []) {
        if (typeof field.formula !== 'string') continue;
        let refs;
        try { refs = formulaTables(field.formula); } catch { continue; }
        for (const ref of refs) {
          if (ref === table.key || deps.has(ref) || !tables.has(ref)) continue;
          deps.add(ref); queue.push(ref);
        }
      }
    }
    const candidates = [...deps].flatMap(key => entries.get(key) ?? []);
    const rows = result?.rows?.[scan.key] ?? [];
    const outputs = scan.fields.filter(field => field.key !== scan.scan.field);
    const hasValue = rows.some(row => outputs.some(field => row?.[field.key] != null));
    inputs.set(scan.key, { empty: !hasValue, view: candidates.length === 1 ? candidates[0] : null });
  }
  return inputs;
}
export function recordName(v,table,row) {
  const label = v.labelField || table.primary || table.scan?.field || table.fields.find(f=>f.type==='text')?.key;
  return String(row[label] ?? (table.singleton ? table.label : row._id));
}
export function labelOf(field,units) {
  const u = units?.[field.key] ?? field.unit;
  return field.label + (u ? ` · ${u}` : '');
}

// Some accessibility bridges expose only the output's name, not its text child.
export function outputProps(value,field,units,locale) {
  const children = textOf(value,field,locale);
  const spoken = value == null || children === '' ? translate(locale)('空值','No value') : children;
  return {children, title:field.formula, 'aria-label':`${labelOf(field,units)}: ${spoken}`};
}

export function authoringNotes(sources,locale,hideAuthoringNotes=false) {
  if (hideAuthoringNotes || !sources) return [];
  const t = translate(locale);
  const suffix = t('制作时说明，非实时','At creation, not live');
  return [
    ['assumptions',t('试算假设 · 非项目事实','Assumptions · not source facts')],
    ['warnings',t('待核对','Review')],
    ['checks',t('校验说明','Checks')],
  ].flatMap(([key,label])=>{
    const messages = sources[key]?.filter(v=>typeof v==='string' && v);
    return messages?.length ? [{key,title:`${label} · ${suffix}`,messages}] : [];
  });
}

export function isHardIssueCode(code) { return code === 'DIV_ZERO' || code === 'NON_FINITE' || code === 'RANGE'; }
