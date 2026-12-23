import { checkShape, fail, indexFields, readRows } from '../../../whale/data.mjs';
import { copyData, integer, list } from '../../scene/guard.mjs';

// Imported captions are shown for review. Do not allow control characters,
// bidi overrides or unpaired surrogates to disguise a label or button.
export function isCaption(value, limit = 64) {
  return typeof value === 'string' && value.length <= limit && !!value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value);
}

// The only instructions are arithmetic on finite numbers. There is no name
// lookup beyond the verified numeric fields, no calls and no property access.
function finite(value) {
  if (!Number.isFinite(value)) fail('计算结果超出有限数值范围');
  return value === 0 ? 0 : value;
}

function operation(op, left, right) {
  if (op === '+') return finite(left + right);
  if (op === '-') return finite(left - right);
  if (op === '*') return finite(left * right);
  if (right === 0) fail('公式不能除以零');
  return finite(left / right);
}

// Parsing checks references even for actions the recipient never clicks. Only
// evaluate() / runAction() below can execute the resulting arithmetic closures.
function compile(expression, numeric) {
  if (typeof expression !== 'string' || expression.length > 256 || !expression.trim()) fail('公式长度须为 1 至 256');
  const tokens = expression.match(/[A-Za-z][A-Za-z0-9_]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\S/g);
  let pos = 0;
  function parse(minPriority, depth) {
    if (depth > 24) fail('公式嵌套不能超过 24 层');
    const token = tokens[pos++];
    let read;
    if (token === '(') {
      read = parse(0, depth + 1);
      if (tokens[pos++] !== ')') fail('公式括号不匹配');
    } else if (token === '+' || token === '-') {
      const operand = parse(3, depth + 1);
      read = row => token === '+' ? operand(row) : finite(-operand(row));
    } else if (numeric.has(token)) {
      read = row => row[token];
    } else {
      const literal = Number(token);
      if (!Number.isFinite(literal)) fail('公式只允许数值、前置数值或公式字段和四则运算');
      read = () => literal;
    }
    while (['+', '-', '*', '/'].includes(tokens[pos])) {
      const op = tokens[pos];
      const priority = op === '+' || op === '-' ? 1 : 2;
      if (priority < minPriority) break;
      pos++;
      const left = read, right = parse(priority + 1, depth);
      read = row => operation(op, left(row), right(row));
    }
    return read;
  }
  const read = parse(0, 0);
  if (pos !== tokens.length) fail('公式含不支持的符号或缺少运算符');
  return read;
}

// Input has crossed copyData. Reuse the existing field and row contracts;
// only an explicit action can target an editable numeric field.
export function inspectBehavior(config) {
  checkShape(config, ['fields', 'actions'], '自定义模块配置');
  const { fields, actions = [] } = config;
  const columns = indexFields(fields), numeric = new Set(), formulas = new Map();
  for (const field of fields) {
    if (!isCaption(field.label)) fail('字段名须为可审阅的单行文本');
    if (field.type === 'formula') formulas.set(field.key, compile(field.expression, numeric));
    if (field.type !== 'text') numeric.add(field.key);
  }
  list(actions, 0, 12, '动作');
  const labels = new Set();
  const buttons = actions.map(action => {
    checkShape(action, ['label', 'target', 'expression'], '自定义动作');
    const { label, target, expression } = action;
    if (!isCaption(label) || labels.has(label.trim())) {
      fail('动作名须非空、不重复且不超过 64 个字符');
    }
    labels.add(label.trim());
    if (!numeric.has(target) || formulas.has(target)) fail('动作只能更新原始数值字段');
    return { target, read: compile(expression, numeric) };
  });
  return { columns, formulas, buttons, editable: fields.filter(field => field.type !== 'formula') };
}

// Internal pure operations on already copied data. A collection compiles one
// program per view or command rather than once per record.
export function evaluateFields({ columns, formulas, editable }, data) {
  checkShape(data, editable.map(field => field.key), '可编辑字段值');
  const raw = Object.keys(data).length ? readRows([data], columns, true).rows[0] : {};
  for (const { key, type } of editable) raw[key] ??= type === 'text' ? '' : 0;
  const row = { ...raw };
  for (const [key, read] of formulas) row[key] = read(row);
  return { raw, row };
}

function evaluate(input, values = {}) {
  const config = copyData(input, { bytes: 65536, nodes: 256, array: 32, depth: 4 });
  const program = inspectBehavior(config);
  const data = copyData(values, { bytes: 256 * 1024, nodes: 33, depth: 1 });
  return { program, ...evaluateFields(program, data) };
}

export function calculate(config, values) {
  return evaluate(config, values).row;
}

export function applyButton(program, { raw, row }, index) {
  const { buttons } = program;
  integer(index, 0, buttons.length - 1, '动作索引');
  const { target, read } = buttons[index];
  const next = { ...raw, [target]: read(row) };
  // Never offer to persist an edit whose dependent formulas would fail.
  return evaluateFields(program, next).raw;
}

export function runAction(config, values, index) {
  const result = evaluate(config, values);
  return applyButton(result.program, result, index);
}
