import { byteLength, checkShape, fail, isRecord } from '../../whale/data.mjs';
import { copyData, integer, key, list } from './guard.mjs';

const arity = { add: 2, sub: 2, mul: 2, div: 2, min: 2, max: 2, gt: 2, lt: 2, eq: 2, round: 1, if: 3, concat: 2 };
const programBudget = { bytes: 16384, nodes: 600, array: 4 };

export function checkAction(action) {
  checkShape(action, action?.type === 'edit' ? ['type', 'value', 'key'] : ['type', 'value'], '程序动作');
  if (!['edit', 'level', 'select', 'filter'].includes(action.type) || !Object.hasOwn(action, 'value')) fail('未知程序动作或缺少值');
  if (action.type === 'edit') key(action.key, '编辑列');
}

export function checkValue({ type, value }) {
  if (type === 'level') integer(value, 0, 10000, '等级');
  if (type === 'select') key(value, '行标识');
  if (type === 'filter' && (typeof value !== 'string' || value.length > 128)) fail('筛选文本不能超过 128 字符');
  if (type === 'edit' && value !== null && !['number', 'string'].includes(typeof value)) fail('编辑值类型错误');
}

// Structural validation is unconditional, even in an untaken branch. A scene
// also supplies real column types, so bad bindings fail before persistence.
export function inspectProgram(program, fields, curve) {
  checkShape(program, ['id', 'output', 'actions'], '程序');
  key(program.id, '程序标识');
  if (byteLength(JSON.stringify(program)) > programBudget.bytes) fail('单个程序不能超过 16 KiB');
  const references = new Set();
  let count = 0;
  function inspect(expr, depth = 1) {
    if (++count > 128 || depth > 12) fail('表达式超过 128 节点或 12 层深度预算');
    if (expr === null) return 'null';
    if (['number', 'string', 'boolean'].includes(typeof expr)) return typeof expr;
    if (!isRecord(expr)) fail('程序表达式格式错误');
    if (Object.hasOwn(expr, 'field')) {
      checkShape(expr, ['field'], '列引用');
      key(expr.field, '列引用');
      references.add(expr.field);
      if (!fields) return 'unknown';
      const field = fields.get(expr.field);
      if (!field) fail('程序引用了未知列');
      return field.type === 'text' ? 'string' : 'number';
    }
    if (Object.hasOwn(expr, 'input')) {
      checkShape(expr, ['input'], '输入引用');
      if (!['level', 'selectedId', 'filter'].includes(expr.input)) fail('未知程序输入');
      if (fields && expr.input === 'level' && !curve) fail('等级输入需要显式曲线');
      return expr.input === 'level' ? 'number' : 'string';
    }
    checkShape(expr, ['op', 'args'], '程序指令');
    const { op, args } = expr;
    if (typeof op !== 'string' || !Object.hasOwn(arity, op)) fail('未知程序指令');
    list(args, arity[op], arity[op], '指令参数');
    const types = args.map(arg => inspect(arg, depth + 1));
    if (op === 'if') {
      if (!['boolean', 'unknown'].includes(types[0])) fail('条件必须是布尔值');
      return types[1] === types[2] ? types[1] : 'unknown';
    }
    if (op === 'concat') return 'string';
    if (op === 'eq') return 'boolean';
    if (types.some(type => type !== 'number' && type !== 'unknown')) fail('程序运算参数须为数值');
    return op === 'gt' || op === 'lt' ? 'boolean' : 'number';
  }
  inspect(program.output);
  const actions = program.actions === undefined ? [] : program.actions;
  list(actions, 0, 4, '程序动作');
  for (const action of actions) {
    checkAction(action);
    const type = inspect(action.value);
    if (!isRecord(action.value)) checkValue(action);
    if (fields && action.type === 'level' && !curve) fail('等级动作需要显式曲线');
    const field = fields?.get(action.key);
    if (fields && action.type === 'edit' && (!field || field.type === 'formula')) fail('动作只能编辑原始列');
    const expected = action.type === 'edit' ? field?.type : action.type === 'level' ? 'number' : 'text';
    if (expected && type !== 'unknown' && type !== (expected === 'text' ? 'string' : expected)
        && !(action.type === 'edit' && type === 'null')) fail('程序动作值类型不匹配');
  }
  return references;
}

function inputData(input, references) {
  const data = copyData(input, { bytes: 256 * 1024, depth: 3, nodes: 48 });
  checkShape(data, ['row', 'selectedId', 'level', 'filter'], '程序输入');
  if (!isRecord(data.row) || Object.keys(data.row).length > 32) fail('程序输入需要扁平行数据');
  if (data.selectedId !== null) key(data.selectedId, '选中行');
  if (data.level !== null) integer(data.level, 0, 10000, '等级');
  checkValue({ type: 'filter', value: data.filter });
  for (const value of Object.values(data.row)) checkValue({ type: 'edit', value });
  for (const field of references) {
    if (data.selectedId !== null && !Object.hasOwn(data.row, field)) fail('输入缺少程序引用的列');
  }
  if (data.selectedId === null && Object.keys(data.row).length) fail('未选择时不能传入行数据');
  return data;
}

// Capability-free expression VM, not a JavaScript sandbox. Only the dispatcher
// sees a clock and cancellation flag. Neither is a value in the language.
export async function runCustom(program, input, { signal } = {}) {
  const start = Date.now();
  function checkpoint() {
    if (signal?.aborted) fail('程序已取消');
    if (Date.now() - start > 50) fail('程序运行超时');
  }
  checkpoint();
  const code = copyData(program, programBudget);
  const data = inputData(input, inspectProgram(code));
  await Promise.resolve(); // Cancellation after dispatch, before execution.
  let steps = 96;
  function execute(expr) {
    checkpoint();
    if (--steps < 0) fail('程序超过 96 步执行预算');
    if (!isRecord(expr)) return expr;
    if (Object.hasOwn(expr, 'field')) return data.row[expr.field] ?? null;
    if (Object.hasOwn(expr, 'input')) return data[expr.input];
    const { op, args } = expr;
    const a = execute(args[0]);
    if (op === 'if') {
      if (typeof a !== 'boolean') fail('条件必须是布尔值');
      return execute(args[a ? 1 : 2]);
    }
    const b = op === 'round' ? 0 : execute(args[1]);
    if (op === 'eq') return a === b;
    if (op === 'concat') {
      const text = String(a ?? '') + String(b ?? '');
      if (text.length > 2048) fail('程序文本超过 2048 字符');
      return text;
    }
    if (!Number.isFinite(a) || !Number.isFinite(b)) fail('程序需要有限数值');
    let result;
    switch (op) {
      case 'gt': return a > b;
      case 'lt': return a < b;
      case 'round': result = Math.round(a); break;
      case 'min': result = Math.min(a, b); break;
      case 'max': result = Math.max(a, b); break;
      case 'add': result = a + b; break;
      case 'sub': result = a - b; break;
      case 'mul': result = a * b; break;
      case 'div': result = a / b; break;
      default: fail('未知程序指令');
    }
    if (!Number.isFinite(result)) fail('程序除数为零或数值溢出');
    return result === 0 ? 0 : result;
  }
  const output = execute(code.output);
  const actions = (code.actions ?? []).map(action => {
    const proposed = { ...action, value: execute(action.value) };
    checkValue(proposed);
    return proposed;
  });
  const response = copyData({ output, actions }, { bytes: 8192, nodes: 24 });
  checkpoint();
  return response;
}
