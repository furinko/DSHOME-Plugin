import { check, fail, LIMITS, plain } from './policy.mjs';
import { decode, isSensitive } from './project.mjs';
import { parseXlsx } from './xlsx.mjs';

const blocked = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
function allowedKey(value) {
  const normalized = value.normalize('NFKC').replace(/[\s._\-\u200b-\u200f\ufeff]/gu,'');
  check(!/(?:password|passwd|secret|credential|token|apikey|accesskey|privatekey|cookie|authorization|密码|密钥|令牌|凭据)/i.test(normalized),'CONTENT');
}
function representable(raw) {
  const n = Number(raw);
  // A zero mantissa with any valid exponent is exactly zero. A nonzero
  // mantissa producing zero means the source is outside the engine range.
  return Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) &&
    (n !== 0 || !/[1-9]/.test(raw.split(/[eE]/,1)[0]));
}
function name(value) {
  check(typeof value === 'string' && value.length <= 128 && value.trim() &&
    !/[\x00-\x1f\x7f]/.test(value) && !blocked.has(value),'TABLE');
  allowedKey(value);
  return value;
}
function scalar(value) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    check(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)), 'TABLE');
    return value;
  }
  check(typeof value === 'string' && value.length <= LIMITS.text && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),'TABLE');
  if (isSensitive(value)) fail('CONTENT');
  return value === '' ? null : value;
}

// RFC 4180 doubled quotes and embedded line breaks; line numbers for CSV evidence
// refer to logical records, not physical lines in a multiline string.
function csv(text) {
  const rows = [];
  let cells = [], quoted = false, closed = false, value = '', count = 0;
  function finishCell() {
    if (++count > LIMITS.cells || cells.length >= LIMITS.columns) fail('LIMIT');
    cells.push(value);
    value = '';
    closed = false;
  }
  function finishLine() {
    finishCell();
    if (rows.length > LIMITS.rows) fail('LIMIT');
    rows.push(cells);
    cells = [];
  }
  for (let i = 0; i < text.length; ++i) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i+1] === '"') { value += '"'; ++i; }
      else { quoted = false; closed = true; }
    } else if (c === ',') finishCell();
    else if (c === '\r' || c === '\n') {
      finishLine();
      if (c === '\r' && text[i+1] === '\n') ++i;
    } else {
      check(!closed,'TABLE');
      if (c === '"') { check(!value.length,'TABLE'); quoted = true; }
      else value += c;
    }
    if (value.length > LIMITS.text) fail('LIMIT');
  }
  check(!quoted,'TABLE');
  if (value || closed || cells.length) finishLine();
  return [{name:'data',rows}];
}

// JSON.parse silently drops duplicate object keys. Inspect quoted key tokens and
// bound nesting/size before materializing arrays (including escaped key aliases).
function validateKeys(text) {
  const stack = [];
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{' || c === '[') stack.push(c === '{' ? new Set() : null);
    if (c === '}' || c === ']') stack.pop();
    if (stack.length > 64 || (c === ',' && ++tokens > LIMITS.cells + LIMITS.rows)) fail('LIMIT');
    if (c === '-' || (c >= '0' && c <= '9')) {
      const from = i;
      while (i+1 < text.length && /[.0-9eE+-]/.test(text[i+1])) i++;
      check(representable(text.slice(from,i+1)),'TABLE');
      continue;
    }
    if (c !== '"') continue;
    const from = i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++;
      i++;
    }
    let at = i+1;
    while (/\s/.test(text[at])) at++;
    if (text[at] === ':') {
      const key = JSON.parse(text.slice(from,i+1));
      allowedKey(key);
      const keys = stack.at(-1);
      check(keys && !keys.has(key),'TABLE');
      keys.add(key);
    }
  }
}
function parseJson(text) {
  try { validateKeys(text); return JSON.parse(text); }
  catch (error) { if (error.code === 'CONTENT' || error.code === 'LIMIT') throw error; fail('TABLE'); }
}
// Fully inspect sensitive keys before slicing raw text into pages/snippets.
// Nested JSON configuration is safe to read even when not a flat data table.
export function textOf(file) {
  const text = decode(file.bytes);
  if (file.kind === 'json') parseJson(text);
  if (file.kind === 'csv') tables(file);
  return text;
}
function records(text) {
  const json = parseJson(text);
  const groups = Array.isArray(json) ? [['data',json]] : plain(json) ?
    (Object.values(json).some(Array.isArray) ? Object.entries(json) : [['data',[json]]]) : [];
  check(groups.length > 0 && groups.length <= LIMITS.sheets,'TABLE');
  let count = 0;
  return groups.map(([sheet,values]) => {
    check(Array.isArray(values) && values.length <= LIMITS.rows && values.every(plain),'TABLE');
    const columns = new Set();
    for (const record of values) {
      for (const key of Object.keys(record)) columns.add(name(key));
      check(columns.size <= LIMITS.columns,'LIMIT');
    }
    if ((count += values.length * columns.size) > LIMITS.cells) fail('LIMIT');
    const fields = [...columns];
    const rows = [fields, ...values.map(row => fields.map(key => Object.hasOwn(row,key) ? row[key] : null))];
    return {name:sheet, rows};
  });
}

export function tables(file) {
  let sheets;
  if (file.kind === 'xlsx') {
    try { sheets = parseXlsx(file.bytes); }
    catch (error) { fail(error.code === 'XLSX_LIMIT' ? 'LIMIT' : 'XLSX'); }
  } else {
    const text = decode(file.bytes);
    sheets = file.kind === 'csv' ? csv(text) : records(text);
  }
  check(sheets.length > 0 && sheets.length <= LIMITS.sheets,'TABLE');
  const used = new Set();
  let cells = 0;
  return sheets.map(sheet => {
    const label = name(sheet.name);
    check(!used.has(label),'TABLE');
    used.add(label);
    const [header = [], ...records] = sheet.rows;
    // Blank sheets may coexist with real sheets. They cannot be mapped.
    const columns = Array.from(header,value => name(typeof value === 'number' ? `${value}` : value));
    check((columns.length || !records.length) && columns.length <= LIMITS.columns &&
      new Set(columns).size === columns.length,'TABLE');
    if ((cells += columns.length * records.length) > LIMITS.cells || records.length > LIMITS.rows) fail('LIMIT');
    const rows = records.map(values => {
      check(values.length <= columns.length,'TABLE');
      return columns.map((_,i) => scalar(values[i] ?? null));
    });
    return { name:label, columns, rows, count:rows.length, firstRow:file.kind === 'json' ? 1 : 2,
      formulaCells:sheet.formulaCells ?? [],formulaCount:sheet.formulaCells?.length ?? 0 };
  });
}
export function describe({name,columns,count,firstRow,formulaCount}) {
  return {name,columns,count,firstRow,formulaCount};
}
function choose(data, sheet) {
  const selected = sheet === undefined && data.length === 1 ? data[0] : data.find(item => item.name === sheet);
  check(selected && selected.columns.length,'SHEET');
  return selected;
}
function col(table,key) {
  const i = table.columns.indexOf(key);
  check(i !== -1,'SHEET');
  return i;
}
export function select(data, {sheet,columns,offset,limit,where = {}}) {
  const table = choose(data,sheet);
  if (columns === undefined) columns = table.columns;
  check(Array.isArray(columns) && columns.length > 0 && columns.length <= LIMITS.columns &&
    new Set(columns).size === columns.length && plain(where) && Object.keys(where).length <= LIMITS.columns);
  const projection = columns.map(key => col(table,key));
  const filter = Object.entries(where).map(([key,value]) => [col(table,key),scalar(value)]);
  const rows = [], rowNumbers = [];
  let count = 0, bytes = 0;
  for (const [i,values] of table.rows.entries()) {
    if (!filter.every(([pos,value]) => values[pos] === value)) continue;
    if (count++ < offset || rows.length >= limit) continue;
    const row = Object.fromEntries(columns.map((key,j) => [key, values[projection[j]]]));
    if ((bytes += Buffer.byteLength(JSON.stringify(row))) > LIMITS.result) fail('LIMIT');
    rows.push(row);
    rowNumbers.push(i+table.firstRow);
  }
  return {sheet:table.name,columns:[...columns],rows,rowNumbers,count,total:table.count,
    truncated:offset + rows.length < count,formulaCount:table.formulaCount};
}

const typesAllowed = ['number','boolean','date','text','longtext','enum'];
function convert(value,type) {
  if (value === null || type === undefined) return value;
  if (type === 'text' || type === 'longtext' || type === 'enum') return String(value);
  if (type === 'number') {
    if (typeof value === 'number') return value;
    check(typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()),'DATA_TYPE');
    check(representable(value),'DATA_TYPE');
    return Number(value);
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === '1' || value === 'true') return true;
    if (value === 0 || value === '0' || value === 'false') return false;
    fail('DATA_TYPE');
  }
  const time = typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(value) : NaN;
  check(Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value,'DATA_TYPE');
  return value;
}
export function mapTable(file, data, {sheet,fields,types = {}}) {
  const table = choose(data,sheet);
  check(plain(fields) && plain(types));
  const keys = Object.keys(fields);
  check(keys.length && keys.length <= LIMITS.columns && table.count * keys.length <= LIMITS.cells);
  check(Object.keys(types).every(key => keys.includes(key) && typesAllowed.includes(types[key])));
  const mapping = keys.map(key => {
    check(/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(key) && !blocked.has(key));
    return {key,index:col(table,fields[key]),type:types[key]};
  });
  let bytes = 0;
  const rows = table.rows.map(values => {
    const row = Object.fromEntries(mapping.map(({key,index,type}) => [key,convert(values[index],type)]));
    if ((bytes += 1 + Buffer.byteLength(JSON.stringify(row))) > LIMITS.mappedBytes) fail('LIMIT');
    return row;
  });
  const {path,kind,version} = file;
  const evidence = {path,kind,version,sheet:table.name,fields:{...fields},types:{...types},columns:table.columns,
    count:table.count,firstRow:table.firstRow,formulaCount:table.formulaCount,formulaCells:table.formulaCells};
  return {rows,evidence};
}
