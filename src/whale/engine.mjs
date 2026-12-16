import { MIB, MAX_ROWS, byteLength, checkShape, fail, finite, indexFields, isKey, isLabel, isRecord, readRows } from './data.mjs';

const MAX_HISTORY = 10, HISTORY_BYTES = 2 * MIB;
const operations = {
  '+': (a, b) => a + b, '-': (a, b) => a - b,
  '*': (a, b) => a * b, '/': (a, b) => b === 0 ? null : a / b,
};

// Parse once per field. Only numeric literals, earlier numeric columns, unary
// signs, parentheses and the four binary operators can become instructions.
function compile(expression, numeric) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > 256) fail('公式须为 1 至 256 个字符');
  const tokens = expression.match(/[A-Za-z][A-Za-z0-9_]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\S/g);
  let i = 0;
  function parse(minimum, depth) {
    if (depth > 24) fail('公式嵌套不能超过 24 层');
    const token = tokens[i++];
    let left;
    if (token === '(') {
      left = parse(0, depth + 1);
      if (tokens[i++] !== ')') fail('公式括号不匹配');
    } else if (token === '-' || token === '+') {
      const operand = parse(3, depth + 1);
      left = row => {
        const value = operand(row);
        return value === null || token === '+' ? value : finite(-value);
      };
    } else if (numeric.has(token)) left = row => row[token] ?? null;
    else {
      const literal = Number(token);
      if (!Number.isFinite(literal)) fail('公式无效，只能引用前面已定义的数值列或计算列');
      left = () => literal;
    }

    while (Object.hasOwn(operations, tokens[i])) {
      const op = tokens[i], priority = op === '+' || op === '-' ? 1 : 2;
      if (priority < minimum) break;
      i++;
      const first = left, second = parse(priority + 1, depth);
      left = row => {
        const a = first(row), b = second(row);
        return a === null || b === null ? null : finite(operations[op](a, b));
      };
    }
    return left;
  }
  const compute = parse(0, 0);
  if (i !== tokens.length) fail('公式含不支持的符号或缺少运算符');
  return compute;
}

function checkMetrics(metrics, columns, numeric) {
  if (!Array.isArray(metrics) || metrics.length > 12) fail('指标须为不超过 12 项的数组');
  const labels = new Set();
  for (const metric of metrics) {
    checkShape(metric, ['label', 'key', 'op'], '指标');
    const { label, op, key } = metric;
    if (!isLabel(label) || labels.has(label.trim())) fail('指标名须非空、不重复且不超过 64 个字符');
    labels.add(label.trim());
    if (!['count', 'min', 'max', 'sum', 'avg'].includes(op)) fail('未知指标运算');
    if (op === 'count') {
      if (key !== undefined && columns.get(key)?.key !== key) fail('计数指标引用了未知列');
    } else if (!numeric.has(key)) fail('统计指标须引用数值列或计算列的 key');
  }
}

const snapshot = ({ title, fields, metrics, rows }) => ({ title, fields, metrics, rows });
function inspectSnapshot(value) {
  checkShape(value, ['title', 'fields', 'metrics', 'rows'], '场景快照');
  const { title, fields, metrics, rows } = value;
  if (typeof title !== 'string' || !title.trim() || title.length > 80) fail('标题不能为空且不能超过 80 个字符');
  const columns = indexFields(fields), numeric = new Set(), formulas = new Map();
  for (const { key, type, expression } of fields) {
    if (type === 'formula') formulas.set(key, compile(expression, numeric));
    if (type !== 'text') numeric.add(key);
  }
  checkMetrics(metrics, columns, numeric);
  const data = readRows(rows, columns);
  const bytes = byteLength(JSON.stringify({ title, fields, metrics, rows: [] })) - 2 + data.bytes;
  if (bytes > MIB) fail('场景定义与数据合计不能超过 1 MiB');
  return { bytes, formulas, rows: data.rows };
}

// Each history entry is one flat snapshot, never a scene containing more history.
function inspectScene(scene) {
  checkShape(scene, ['id', 'revision', 'title', 'fields', 'metrics', 'rows', 'history'], '场景');
  const { id, revision, history } = scene;
  if (!isKey(id)) fail('场景 ID 无效');
  if (!Number.isSafeInteger(revision) || revision < 1) fail('场景版本无效');
  if (!Array.isArray(history) || history.length > MAX_HISTORY || history.length >= revision) fail('撤销历史无效或超过 10 步');
  const sizes = [];
  let total = 2;
  for (const entry of history) {
    const { bytes } = inspectSnapshot(entry);
    total += bytes + (sizes.length ? 1 : 0);
    if (total > HISTORY_BYTES) fail('撤销历史不能超过 2 MiB');
    sizes.push(bytes);
  }
  sizes.push(inspectSnapshot(snapshot(scene)).bytes);
  return sizes;
}

export function validateScene(scene) {
  inspectScene(scene);
  return true;
}

const commands = {
  create: ['title', 'fields', 'metrics', 'rows'],
  revise: ['expectedRevision', 'title', 'fields', 'metrics'],
  append: ['expectedRevision', 'rows'], edit: ['expectedRevision', 'rowIndex', 'row'], undo: ['expectedRevision'],
};

function update(previous, cmd) {
  const next = snapshot(previous);
  if (cmd.action === 'revise') {
    const changes = ['fields', 'metrics', 'title'].filter(key => Object.hasOwn(cmd, key));
    if (!changes.length) fail('请提供要修改的字段、指标或标题');
    for (const key of changes) next[key] = cmd[key];
    const columns = indexFields(next.fields);
    for (const { type, key } of previous.fields) {
      const field = columns.get(key);
      if (type !== 'formula' && (field?.key !== key || field.type !== type)) fail(`不可删除或改变原始列 ${key} 的类型`);
    }
  } else if (cmd.action === 'append') {
    if (!Array.isArray(cmd.rows) || !cmd.rows.length) fail('请提供至少一行追加数据');
    if (cmd.rows.length + next.rows.length > MAX_ROWS) fail('追加后数据不能超过 2000 行');
    next.rows = [...next.rows, ...cmd.rows];
  } else {
    const { rowIndex, row } = cmd;
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= next.rows.length) fail('编辑行号超出范围');
    readRows([row], indexFields(next.fields));
    next.rows = next.rows.slice();
    next.rows[rowIndex] = { ...next.rows[rowIndex], ...row };
  }
  return next;
}

export function applyCommand(previous, cmd) {
  if (!isRecord(cmd) || typeof cmd.action !== 'string' || !Object.hasOwn(commands, cmd.action)) fail('未知场景操作');
  const { id, action } = cmd;
  checkShape(cmd, ['action', 'id', ...commands[action]], '命令');
  if (!isKey(id)) fail('场景 ID 须以英文字母开头，最长 48 位，不可使用保留名');
  let next, revision = 1, history = [];
  if (action === 'create') {
    if (previous !== null) fail('该场景已存在，请改用修改操作');
    next = snapshot({ metrics: [], rows: [], ...cmd });
  } else {
    if (!previous || previous.id !== id) fail('场景不存在或 ID 不匹配');
    if (cmd.expectedRevision !== previous.revision) fail('场景版本冲突，请刷新后重试');
    const sizes = inspectScene(previous);
    revision = previous.revision + 1;
    if (!Number.isSafeInteger(revision)) fail('场景版本已达上限');
    history = previous.history.slice();
    if (action === 'undo') {
      if (!history.length) fail('没有可撤销的操作');
      next = history.pop();
    } else {
      next = update(previous, cmd);
      history.push(snapshot(previous));
      let bytes = sizes.reduce((total, n) => total + n + 1, 1);
      while (history.length > MAX_HISTORY || bytes > HISTORY_BYTES) {
        bytes -= sizes.shift() + 1;
        history.shift();
      }
    }
  }
  // readRows creates independent records even when a caller reused a row object.
  const { rows } = inspectSnapshot(next);
  const { title, fields, metrics } = next;
  return { id, title, revision, fields: structuredClone(fields), metrics: structuredClone(metrics), rows, history: structuredClone(history) };
}

function aggregate(rows, { op, key }) {
  if (op === 'count') return key === undefined ? rows.length : rows.filter(row => row[key] != null && row[key] !== '').length;
  const values = rows.map(row => row[key]).filter(Number.isFinite);
  if (!values.length) return null;
  if (op === 'min') return finite(Math.min(...values));
  if (op === 'max') return finite(Math.max(...values));
  const sum = values.reduce((a, b) => a + b, 0);
  return finite(op === 'avg' ? sum / values.length : sum);
}

export function evaluateScene(scene) {
  if (!isRecord(scene)) fail('场景格式无效');
  const { formulas, rows } = inspectSnapshot(snapshot(scene));
  for (const row of rows) {
    for (const [key, compute] of formulas) row[key] = compute(row);
  }
  return { rows, metrics: scene.metrics.map(metric => aggregate(rows, metric)) };
}
