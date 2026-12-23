import { ENGINE_LIMITS as L, ensure, fail, key, own, round } from './guard.mjs';

// One lexer for compilation and composition. Quoted text never names a table.
function tokenize(text, path) {
  ensure(typeof text === 'string' && text.trim() && text.length <= L.formula, path, `表达式须为 1 至 ${L.formula} 字符`);
  const re = /\s+|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|"(?:[^"\\\x00-\x1f]|\\["\\])*"|'(?:[^'\\\x00-\x1f]|\\['\\])*'|==|!=|>=|<=|&&|\|\||[(),.+*/^!<>-]/y;
  const out = [];
  for (let i = 0; i < text.length;) {
    const match = re.exec(text);
    if (!match) fail('FORMULA', path, `第 ${i + 1} 字符不是合法记号`);
    const token = match[0];
    if (token.trim()) out.push({ token, i });
    ensure(out.length <= L.tokens, path, '表达式过长', 'LIMIT');
    i = re.lastIndex;
  }
  return out;
}
const identifier = token => typeof token === 'string' && /^[a-zA-Z]/.test(token);
function tableTokens(text) {
  const tokens = tokenize(text, 'formula');
  return tokens.filter(({token}, i) => identifier(token) && tokens[i + 1]?.token === '.');
}
export function formulaTables(text) { return [...new Set(tableTokens(text).map(t => t.token))]; }
export function renameFormulaTables(text, mapping) {
  for (const {token,i} of tableTokens(text).reverse()) {
    if (own(mapping, token)) text = text.slice(0,i) + key(mapping[token], 'mapping') + text.slice(i + token.length);
  }
  return text;
}

const precedence = new Map([['||',1], ['&&',2], ['==',3], ['!=',3], ['<',4], ['>',4], ['<=',4], ['>=',4], ['+',5], ['-',5], ['*',6], ['/',6], ['^',8]]);
function parse(text, path) {
  const tokens = tokenize(text, path);
  let pos = 0;
  const peek = () => tokens[pos]?.token;
  function take(expected) {
    const token = peek();
    if (!token || (expected && expected !== token)) fail('FORMULA', path, `第 ${(tokens[pos]?.i ?? text.length) + 1} 字符需要 ${expected || '表达式'}`);
    pos++;
    return token;
  }
  function expr(priority, depth) {
    ensure(depth <= L.depth, path, '表达式嵌套过深', 'LIMIT');
    const word = take();
    let node;
    if (word === '(') {
      node = expr(0, depth + 1);
      take(')');
    } else if (word === '-' || word === '+' || word === '!') {
      node = {op: `u${word}`, args: [expr(7, depth + 1)]};
    } else if (word === 'true' || word === 'false') {
      node = {value: word === 'true'};
    } else if (word.startsWith('"') || word.startsWith("'")) {
      node = {value: word.slice(1,-1).replace(/\\(.)/g, '$1')};
    } else if (identifier(word)) {
      if (peek() === '(') {
        pos++;
        const args = [];
        if (peek() !== ')') {
          args.push(expr(0, depth + 1));
          while (peek() === ',') { pos++; args.push(expr(0, depth + 1)); }
        }
        take(')');
        node = {op: word.toLowerCase(), args, call: true};
      } else if (peek() === '.') {
        pos++;
        node = {table: key(word,path), field: key(take(),path)};
      } else node = {field: key(word,path)};
    } else {
      ensure(Number.isFinite(Number(word)), path, '需要数字、文字、字段或函数', 'FORMULA');
      node = {value: Number(word)};
    }
    while (precedence.has(peek()) && precedence.get(peek()) >= priority) {
      const op = take();
      node = {op, args: [node, expr(precedence.get(op) + (op === '^' ? 0 : 1), depth + 1)]};
    }
    return node;
  }
  const tree = expr(0, 0);
  ensure(pos === tokens.length, path, `多余的记号 ${peek()}`, 'FORMULA');
  return {tree, cost: tokens.length};
}

// A unit is a product of dimension labels with signed integral exponents.
export function dimension(unit, path) {
  const parts = new Map();
  if (unit === undefined || unit === '1') return parts;
  ensure(typeof unit === 'string' && unit.length <= 160 && /^(?:1|[\p{L}%$€¥°]+(?:\^-?\d{1,2})?)(?:[*/][\p{L}%$€¥°]+(?:\^-?\d{1,2})?)*$/u.test(unit), path, '单位须用名称、*、/、^ 表示', 'UNIT');
  for (const term of unit.matchAll(/([*/]?)([\p{L}%$€¥°]+)(?:\^(-?\d{1,2}))?/gu)) {
    const name = term[2], power = (parts.get(name) || 0) + (term[1] === '/' ? -1 : 1)*Number(term[3] ?? 1);
    ensure(Math.abs(power) <= 32,path,'单位幂次过大','UNIT');
    if (power) parts.set(name, power); else parts.delete(name);
  }
  return parts;
}
function combine(a, b, factor, path) {
  const result = new Map(a);
  for (const [k,v] of b) {
    const power = (result.get(k) || 0) + v * factor;
    ensure(Math.abs(power) <= 32, path, '单位幂次过大', 'UNIT');
    if (power) result.set(k,power); else result.delete(k);
  }
  ensure(result.size <= 16, path, '单位过于复杂', 'UNIT');
  return result;
}
export function notation(unit) {
  const above = [], below = [];
  for (const [name, power] of unit) {
    const part = Math.abs(power) === 1 ? name : `${name}^${Math.abs(power)}`;
    (power > 0 ? above : below).push(part);
  }
  return [above.join('*') || (below.length ? '1' : ''), ...below].join('/');
}
export function compatible(a,b,path) {
  ensure(a.type === b.type, path, `类型不匹配 ${a.type} 和 ${b.type}`, 'TYPE');
  ensure(a.unit.size === b.unit.size && [...a.unit].every(([k,v]) => b.unit.get(k) === v), path,
    `单位不一致 ${notation(a.unit) || '无'} 和 ${notation(b.unit) || '无'}`, 'UNIT');
}
const scalar = (type, unit = new Map()) => ({type,unit});
const numeric = scalar('number'), bool = scalar('boolean'), text = scalar('string');
export function typeOf(field, path) {
  return scalar(['enum','text','longtext','richtext'].includes(field.type) ? 'string' : field.type, dimension(field.unit,path));
}
const aggregateOps = ['sum','avg','count','min','max'];
const functions = [...aggregateOps,'lookup','abs','round','floor','ceil','if','coalesce','convert'];
const compareOps = ['<','>','<=','>=','==','!='];
export function compile(textValue, table, resolve, path) {
  const {tree,cost} = parse(textValue, path);
  const locals = new Set(), external = new Set();
  function ref(node, column = false) {
    ensure(node.field && (!column || node.table), path, '需要 table.field 列引用', 'FORMULA');
    const source = node.table || table.key;
    node.source = source;
    const meta = resolve(source, node.field);
    if (node.table) {
      ensure(column || meta.table.singleton, path, `非单例列 ${source}.${node.field} 需查表或聚合`, 'RELATION');
      external.add(`${source}.${node.field}`);
    } else locals.add(node.field);
    return meta;
  }
  function infer(node, depth = 0) {
    ensure(depth <= L.depth, path, '公式嵌套超限', 'LIMIT');
    if (node.field) return ref(node).kind;
    if (own(node,'value')) return scalar(typeof node.value);
    const {op,args} = node, n = args.length;
    const arity = (...ns) => ensure(ns.includes(n), path, `${op} 参数数量错误`, 'FORMULA');
    const number = a => ensure(a.type === 'number', path, `${op} 需要数字`, 'TYPE');
    if (node.call) ensure(functions.includes(op), path, `不支持函数 ${op}`, 'FORMULA');
    if (op === 'lookup' || (aggregateOps.includes(op) && n !== 2)) {
      const lookup = op === 'lookup';
      if (lookup) arity(3); else arity(1,3);
      node.aggregate = true;
      node.valueRef = args[lookup ? 2 : 0];
      const source = ref(node.valueRef,true);
      if (n === 3) {
        node.group = args[lookup ? 0 : 1];
        node.criterion = args[lookup ? 1 : 2];
        const group = ref(node.group,true);
        ensure(source.table === group.table, path, '查表或分组必须在同一来源表', 'RELATION');
        ensure(!lookup || group.field.key === group.table.primary, path, 'lookup 首参须为唯一主键列', 'RELATION');
        compatible(group.kind, infer(node.criterion,depth+1),path);
      }
      if (!lookup && op !== 'count') number(source.kind);
      return op === 'count' ? numeric : source.kind;
    }
    const [a,b,c] = args.map(arg => infer(arg, depth + 1));
    if (op === 'if') { arity(3); compatible(a,bool,path); compatible(b,c,path); return b; }
    if (op === 'coalesce') { arity(2); compatible(a,b,path); return a; }
    if (compareOps.includes(op)) { compatible(a,b,path); return bool; }
    if (op === '&&' || op === '||' || op === 'u!') {
      compatible(a,bool,path); if (b) compatible(b,bool,path); return bool;
    }
    if (op === 'convert') {
      arity(3); number(a); compatible(b,numeric,path); compatible(c,text,path);
      ensure(typeof args[2].value === 'string', path, '换算目标单位必须是字符串常量', 'UNIT');
      return scalar('number',dimension(args[2].value,path));
    }
    if (op === 'round') {
      arity(1,2); number(a);
      if (b) ensure(Number.isInteger(args[1].value) && args[1].value >= 0 && args[1].value <= 12, path, 'round 精度须为整数常量 0–12');
      return a;
    }
    if (['u+','u-','abs','floor','ceil'].includes(op)) { arity(1); number(a); return a; }
    ensure(!['sum','avg','count'].includes(op), path, `${op} 需要 1 或 3 个参数`, 'FORMULA');
    arity(2); number(a); number(b);
    if (op === '*' || op === '/') return scalar('number',combine(a.unit,b.unit,op === '*' ? 1 : -1,path));
    if (op === '^') {
      compatible(b,numeric,path);
      if (!a.unit.size) return numeric;
      const power = args[1].op === 'u-' ? -args[1].args[0].value : args[1].value;
      ensure(Number.isInteger(power), path, '有单位数量的乘方需要整数常量', 'UNIT');
      return scalar('number',combine(new Map(),a.unit,power,path));
    }
    compatible(a,b,path);
    return a;
  }
  return { tree, cost, kind: infer(tree), locals, external };
}

export function calculate(tree, context, row) {
  function run(node) {
    if (own(node,'value')) return node.value;
    if (node.field) return context.read(node.source,node.table ? context.rows[node.table][0] : row,node.field);
    const {op,args} = node;
    if (node.aggregate) {
      const criterion = node.group ? run(node.criterion) : undefined;
      return criterion === null ? null : context.reduce(node,criterion);
    }
    const a = run(args[0]);
    if (op === 'coalesce') return a ?? run(args[1]);
    if (a === null) return null;
    if (op === 'if') return run(args[a ? 1 : 2]);
    if (op === '&&') return a && run(args[1]);
    if (op === '||') return a || run(args[1]);
    const b = args.length > 1 ? run(args[1]) : undefined;
    if (b === null) return null;
    let value;
    switch (op) {
      case 'u!': return !a;
      case '==': return a === b;
      case '!=': return a !== b;
      case '>=': return a >= b;
      case '<=': return a <= b;
      case '<': return a < b;
      case '>': return a > b;
      case 'u+': return a;
      case 'u-': return -a;
      case 'abs': return Math.abs(a);
      case 'ceil': return Math.ceil(a);
      case 'floor': return Math.floor(a);
      case 'round': return round(a,b ?? 0);
      case 'max': return Math.max(a,b);
      case 'min': return Math.min(a,b);
      case '+': value = a + b; break;
      case '-': value = a - b; break;
      case '*': case 'convert': value = a * b; break;
      case '/': if (b === 0) return context.fault('DIV_ZERO'); value = a / b; break;
      case '^': value = a ** b; break;
      default: fail('FORMULA','formula','未知表达式');
    }
    return Number.isFinite(value) ? value : context.fault('NON_FINITE');
  }
  return run(tree);
}
