// Data-only boundary shared by the renderer and the host. No coercion or code generation.
export const ENGINE_LIMITS = Object.freeze({
  tables: 64, fields: 128, columns: 1024, views: 128, actions: 128, effects: 32,
  formula: 1024, tokens: 256, depth: 48, dependencies: 128, scan: 4096,
  rows: 100000, cells: 500000, operations: 5000000, issues: 2000,
  definitionBytes: 512 * 1024, dataBytes: 32 * 1024 * 1024,
});
export const own = (object, key) => Object.hasOwn(object, key);
export function fail(code, path, message) {
  throw Object.assign(new Error(`${path}: ${message}`), { code, path });
}
export function ensure(ok, path, message, code = 'INVALID') {
  if (!ok) fail(code, path, message);
}
const blocked = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
export function key(value, path) {
  ensure(typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value) &&
    !blocked.has(value) && value !== 'true' && value !== 'false', path, '标识须以字母开头，仅用字母数字下划线，最长 48；禁保留字及原型键');
  return value;
}
export function line(value, path, max = 160) {
  ensure(typeof value === 'string' && value.length <= max && value.trim() && !/[\u0000-\u001f\u007f]/.test(value), path, `须为非空单行文字，最长 ${max}`);
  return value;
}
export function shape(object, allowed, path) {
  ensure(object !== null && typeof object === 'object' && !Array.isArray(object), path, '需对象');
  if (allowed) for (const k of Object.keys(object)) ensure(allowed.includes(k), `${path}.${k}`, '不支持的字段');
}
export function list(value, path, max, min = 1) {
  ensure(Array.isArray(value) && value.length >= min && value.length <= max, path, `数组长度须为 ${min} 至 ${max}`);
  return value;
}
export function unique(values, path) {
  ensure(new Set(values).size === values.length, path, '存在重复键', 'DUPLICATE');
}
export function integer(value, path, min, max) {
  ensure(Number.isInteger(value) && value >= min && value <= max, path, `须为 ${min} 至 ${max} 之间的整数`);
}
export function finite(value, path) {
  ensure(Number.isFinite(value), path, '须为有限数字');
}

// Check descriptors before copying. JSON.stringify would silently drop undefined,
// call getters/toJSON, or expand a DAG exponentially before checking length.
export function snapshot(input, path, max = ENGINE_LIMITS.definitionBytes) {
  let nodes = 0, budget = max;
  const stack = new Set();
  function copy(value, depth) {
    ensure(++nodes <= 1000000 && --budget >= 0 && depth <= 24, path, '结构或容量超限', 'LIMIT');
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      budget -= value.length;
      ensure(budget >= 0, path, '文字容量超限', 'LIMIT');
      return value;
    }
    ensure(value !== null && typeof value === 'object' && !stack.has(value), path, '仅接受无环纯 JSON');
    const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
    ensure(array ? proto === Array.prototype : proto === Object.prototype || proto === null, path, '仅接受 JSON 数组和普通对象');
    const keys = Reflect.ownKeys(value);
    if (array) ensure(keys.length === value.length + 1, path, '不接受稀疏数组或附加属性');
    const target = array ? [] : {};
    stack.add(value);
    for (const name of keys) {
      if (array && name === 'length') continue;
      ensure(typeof name === 'string' && !blocked.has(name) && (!array || name === String(target.length)), path, '存在非法键');
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      ensure(descriptor.enumerable && own(descriptor, 'value'), path, '不接受属性访问器或隐藏属性');
      budget -= name.length;
      target[name] = copy(descriptor.value, depth + 1);
    }
    stack.delete(value);
    return target;
  }
  const safe = copy(input, 0);
  ensure(new TextEncoder().encode(JSON.stringify(safe)).length <= max, path, `内容须小于等于 ${max} 字节`, 'LIMIT');
  return safe;
}

export function validScalar(field, value) {
  if (value === null) return !field.required && !field.transitions;
  switch (field.type) {
    case 'number': return Number.isFinite(value) && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max);
    case 'boolean': return typeof value === 'boolean';
    case 'enum': return field.options.includes(value);
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
    case 'text': case 'longtext': case 'richtext': return typeof value === 'string' && value.length <= (field.type !== 'text' ? 1048576 : 8192) && (!field.required || !!value.trim());
    default: return false;
  }
}
export function round(value, digits) {
  if (digits === undefined || value === 0) return value;
  if (value < 0) return -round(-value,digits);
  const [mantissa, exponent = '0'] = String(value).split('e');
  const shifted = Number(`${mantissa}e${Number(exponent) + digits}`);
  if (!Number.isFinite(shifted)) return value;
  const [whole, exp = '0'] = String(Math.round(shifted)).split('e');
  return Number(`${whole}e${Number(exp) - digits}`);
}

// Tick generation uses a common decimal scale. Repeated binary addition
// would turn a zero crossing into a tiny positive number (or vice versa).
export function decimalAxis(scan, path) {
  const parts = [scan.min,scan.max,scan.step].map(val => {
    const [base,exponent='0'] = String(val).split('e');
    const [left,right=''] = base.split('.');
    return {mantissa:BigInt(left + right),exponent:Number(exponent) - right.length};
  });
  const e = Math.min(...parts.map(p => p.exponent));
  const [min,max,step] = parts.map(p => p.mantissa * BigInt(10) ** BigInt(p.exponent - e));
  const count = Number((max-min)/step) + 1;
  ensure(count <= ENGINE_LIMITS.scan,path,`扫描上限 ${ENGINE_LIMITS.scan} 点`,'LIMIT');
  let previous = -Infinity;
  return Array.from({length:count},(_,i) => {
    const value = Number(`${min+step*BigInt(i)}e${e}`);
    ensure(value > previous && Number.isFinite(value),path,'扫描步长不足以区分相邻点');
    previous = value;
    return value;
  });
}
