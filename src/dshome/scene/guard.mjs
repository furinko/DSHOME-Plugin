import { byteLength, fail, isKey, isRecord, MIB } from '../../whale/data.mjs';

export function key(value, what) {
  if (!isKey(value)) fail(`${what} 必须是非保留的英文字母开头标识符，最长 48 位`);
}

export function integer(value, lo, hi, what) {
  if (!Number.isSafeInteger(value) || value < lo || value > hi) fail(`${what} 须为 ${lo} 至 ${hi} 的整数`);
}

export function list(value, lo, hi, what) {
  if (!Array.isArray(value) || value.length < lo || value.length > hi) fail(`${what} 须为 ${lo} 至 ${hi} 项的数组`);
}

// Copy the JSON boundary before interpreting names or expressions. Never call
// an accessor or toJSON on the input. Count repeated subtrees against budget.
export function copyData(value, { bytes = 2 * MIB, nodes = 100000, depth = 32, array = 2000 } = {}) {
  let chars = bytes;
  function copy(item, level) {
    if (--nodes < 0 || level > depth) fail('数据超过节点或深度预算');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('只接受有限数值');
      return item === 0 ? 0 : item;
    }
    if (typeof item === 'string') {
      if (item.length > 2048 || (chars -= item.length) < 0) fail('文本长度或数据大小超出限制');
      return item;
    }
    const sequence = Array.isArray(item);
    if (sequence) {
      if (item.length > array || Object.getPrototypeOf(item) !== Array.prototype) fail('数组长度或类型不合法');
    } else if (!isRecord(item)) fail('只接受普通 JSON 数据');
    const names = Reflect.ownKeys(item);
    if (sequence ? names.length !== item.length + 1 : names.length > 64) fail('属性过多或数组不连续');
    const out = sequence ? [] : {};
    for (const name of names) {
      if (sequence && name === 'length') continue;
      if (sequence ? name !== String(out.length) : !isKey(name)) fail('对象属性或数组索引无效');
      const slot = Object.getOwnPropertyDescriptor(item, name);
      if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) fail('不接受访问器或隐藏属性');
      out[name] = copy(slot.value, level + 1);
    }
    return out;
  }
  const data = copy(value, 0);
  if (byteLength(JSON.stringify(data)) > bytes) fail('数据超过字节预算');
  return data;
}
