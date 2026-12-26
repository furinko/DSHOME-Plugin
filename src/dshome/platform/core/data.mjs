// Shared by the wire and the reducer. Never let stringify silently coerce a
// non-JSON value or invoke an accessor while calculating the storage budget.
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);

export function assertData(value, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw Error('JSON 容量限制无效');
  const invalid = () => { throw Error('包含不支持的 JSON 数据、字段或嵌套'); };
  const capacity = () => { throw Object.assign(Error('JSON 数据超出容量限制'), { code: 'CAPACITY' }); };
  const ancestors = new Set();
  // Cheap lower bound before serialization also bounds repeated references.
  let remaining = maxBytes;
  function visit(item, depth) {
    if (depth > 48) invalid();
    if (--remaining < 0) capacity();
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) return;
    if (typeof item === 'string') {
      if ((remaining -= item.length) < 0) capacity();
      return;
    }
    if (typeof item !== 'object' || ancestors.has(item)) invalid();
    const array = Array.isArray(item);
    const proto = Object.getPrototypeOf(item);
    if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) invalid();
    if (array && item.length > remaining) capacity();
    const keys = Reflect.ownKeys(item);
    if (array && keys.length !== item.length + 1) invalid();
    ancestors.add(item);
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || forbidden.has(key)) invalid();
      if (array) {
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0 || index >= item.length || String(index) !== key) invalid();
      } else if ((remaining -= key.length) < 0) capacity();
      const desc = Object.getOwnPropertyDescriptor(item, key);
      if (!desc.enumerable || !Object.hasOwn(desc, 'value')) invalid();
      visit(desc.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > maxBytes) capacity();
}

// Compare validated JSON records independently of transport key order.
export function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameData(a[k], b[k]));
}
