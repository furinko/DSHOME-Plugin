// Shared shape and value checks for platform apps and bridge payloads.
export const MIB = 1024 * 1024;
const MAX_ROWS = 2000, MAX_FIELDS = 32, MAX_TEXT = 2048;
const encoder = new TextEncoder();
export const byteLength = text => encoder.encode(text).length;
export const fail = message => { throw new Error(message); };
// DSH requires a lossless JSON round trip; JSON.stringify would silently turn -0 into 0.
export const finite = value => Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
export const isKey = key => typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(key)
  && key !== 'prototype' && !Object.hasOwn(Object.prototype, key);
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [null, Object.prototype].includes(Object.getPrototypeOf(value));
export const isLabel = value => typeof value === 'string' && value.length <= 64 && !!value.trim();

export function checkShape(value, allowed, kind) {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key) || value[key] === undefined)) {
    fail(`${kind}格式错误或含未知属性`);
  }
}

export function indexFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > MAX_FIELDS) fail('字段数须为 1 至 32');
  const columns = new Map();
  for (const field of fields) {
    checkShape(field, field?.type === 'formula' ? ['key', 'label', 'type', 'expression'] : ['key', 'label', 'type'], '字段');
    const { key, label, type } = field;
    if (!isKey(key)) fail('字段 key 须以英文字母开头，最长 48 位，不可使用保留名');
    if (!isLabel(label)) fail('列名不能为空且不能超过 64 个字符');
    if (!['text', 'number', 'formula'].includes(type)) fail('字段类型仅支持 text、number 或 formula');
    if (columns.has(key) || columns.has(label.trim())) fail('字段 key 或列名重复或冲突');
    columns.set(key, field);
    columns.set(label.trim(), field);
  }
  if (fields.every(f => f.type === 'formula')) fail('至少需要一个原始数据列');
  return columns;
}

function editable(columns, name) {
  const field = columns.get(name);
  if (!field) fail('存在未知列，请核对字段名');
  if (field.type === 'formula') fail('计算列不可直接写入，请只提供原始列');
  return field;
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function cell(value, field, index) {
  if (value === null) return null;
  if (field.type === 'number') {
    if (typeof value === 'string') {
      const token = value.trim();
      if (!token) return null;
      if (decimal.test(token)) value = Number(token);
    }
    value = finite(value);
    if (value === null) fail(`第 ${index + 1} 行 ${field.key} 须为有限数值`);
  } else if (typeof value !== 'string' || value.length > MAX_TEXT) {
    fail(`第 ${index + 1} 行 ${field.key} 须为不超过 2048 个字符的文本`);
  }
  return value;
}

// Validate even direct agent writes. Count bytes incrementally before cloning large input.
export function readRows(input, columns) {
  if (!Array.isArray(input) || input.length > MAX_ROWS) fail('数据须为不超过 2000 行的数组');
  const rows = [];
  let bytes = 2;
  for (const row of input) {
    if (!isRecord(row) || !Object.keys(row).length) fail(`第 ${rows.length + 1} 行须为非空数据对象`);
    const copy = {};
    for (const [name, value] of Object.entries(row)) {
      const field = editable(columns, name);
      if (Object.hasOwn(copy, field.key)) fail('数据行中存在重复列');
      copy[field.key] = cell(value, field, rows.length);
    }
    bytes += byteLength(JSON.stringify(copy)) + (rows.length ? 1 : 0);
    if (bytes > MIB) fail('数据超过 1 MiB');
    rows.push(copy);
  }
  return { rows, bytes };
}
