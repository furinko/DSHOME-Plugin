import { parse } from 'acorn';
import { ensure, fail, own, snapshot } from './guard.mjs';

export const PROGRAM_GUIDE = [
  '程序是受限 JS 函数体，直接 return 普通 JSON。只读 row（未选中可为 null）、rows、state，缺值用 row?.name ?? ""。支持注释、const、if/else、块、三元、模板字符串、数组/对象展开与计算键、普通标量运算。',
  '纯函数用 const f = x => x * 2，先声明后调用。数组可 map/filter/find/findIndex/some/every/reduce（内联箭头或已声明的纯函数）、slice/includes/indexOf/concat/join；字符串可 trim/split/slice/includes/indexOf/startsWith/endsWith/toLowerCase/toUpperCase。支持 String、Number、Boolean、常用 Math 函数与常量、range(n) 生成 0 到 n-1。',
  '优先用线性集合操作。size(文本) 统计 Unicode 码点，words(文本) 按连续空白分段并忽略空段，lines(文本) 按换行符分行含空行，unique(标量数组) 稳定去重。数组.groupBy(x=>标量键) 按首次出现顺序返回 [{key,items}]，适合分类和频次统计。',
  '禁止修改输入、循环、递归、原型访问、正则、外部 API。所有分支须合法。源码 ≤16384 字符，单数组 ≤8192 项，单字符串 ≤65536 字符，计算 ≤10 万步，结果 ≤128 KiB。'
].join('\n');

const MAX_ITEMS = 8192, MAX_TEXT = 65536;
const skip = Symbol(), chain = Symbol();
const math = new Set('abs acos asin atan atan2 cbrt ceil cos exp floor hypot log log2 log10 max min pow round sign sin sqrt tan trunc'.split(' '));
const callbacks = new Set(['map','filter','find','findIndex','some','every','reduce','groupBy']);
const common = new Set(['slice','includes','indexOf']);
const strings = new Set(['trim','split','startsWith','endsWith','toLowerCase','toUpperCase']);
const primitives = new Set(['Number','String','Boolean','range','words','lines','size','unique']);
const binary = {
  '+':(a,b)=>a+b, '-':(a,b)=>a-b, '*':(a,b)=>a*b, '/':(a,b)=>a/b, '%':(a,b)=>a%b, '**':(a,b)=>a**b,
  '<':(a,b)=>a<b, '<=':(a,b)=>a<=b, '>':(a,b)=>a>b, '>=':(a,b)=>a>=b,
  '===':(a,b)=>a===b, '!==':(a,b)=>a!==b, '==':(a,b)=>a==b, '!=':(a,b)=>a!=b,
  '&':(a,b)=>a&b, '|':(a,b)=>a|b, '^':(a,b)=>a^b, '<<':(a,b)=>a<<b, '>>':(a,b)=>a>>b, '>>>':(a,b)=>a>>>b,
};

function limit(ok, at, message) { ensure(ok, at, message, 'LIMIT'); }
function spend(c, at, steps = 1, bytes = 0) {
  limit((c.steps -= steps) >= 0, at, '计算超过 10 万步，请减少遍历或先筛选行');
  limit((c.bytes -= bytes) >= 0, at, '中间分配超过 512 KiB，请减少复制或拼接');
}
function scalar(c, value, at) {
  ensure(value == null || ['number','string','boolean'].includes(typeof value), at, '需要标量，请先取出具体字段');
  if (typeof value === 'string') {
    limit(value.length <= MAX_TEXT, at, '单个字符串超过 65536 字符');
    spend(c, at, Math.ceil(value.length / 16));
  }
  return value;
}
function reserveText(c, n, at) {
  limit(n <= MAX_TEXT, at, '拼接结果超过 65536 字符');
  spend(c, at, 1, 2 * n);
}
function reserveList(c, n, at) {
  limit(n <= MAX_ITEMS, at, '数组超过 8192 项');
  spend(c, at, n, n * 8);
}
// A whole input record may be returned without constructing its members here.
// Walk only the bounded, accessor-free snapshot, never the program's raw graph.
function checkResult(value, at) {
  if (typeof value === 'string') limit(value.length <= MAX_TEXT, at, '单个字符串超过 65536 字符');
  if (Array.isArray(value)) limit(value.length <= MAX_ITEMS, at, '数组超过 8192 项');
  if (value && typeof value === 'object') {
    for (const name of Object.keys(value)) checkResult(value[name], at);
  }
}
function key(value, at) {
  ensure(typeof value === 'string' || Number.isFinite(value), at, '属性键须为文字或有限数字');
  const name = String(value);
  limit(name.length <= 256, at, '属性名超过 256 字符');
  ensure(name !== 'prototype' && !own(Object.prototype, name), at, '禁止访问原型属性');
  return name;
}
function read(value, name, at) {
  ensure(value != null, at, '无法读取空值，请使用 ?. 或 ??');
  const d = Object.getOwnPropertyDescriptor(value, name);
  if (!d) return undefined;
  ensure(own(d, 'value') && typeof d.value !== 'function', at, '只能读取普通数据属性');
  return d.value;
}
// Copy indexed data only. Never invoke an input's methods, iterators or species.
function list(c, value, at) {
  ensure(Array.isArray(value), at, '这里需要数组');
  reserveList(c, value.length, at);
  const items = [];
  for (let i = 0; i < value.length; i++) items.push(read(value, i, at));
  return items;
}
function method(c, target, name, args, callback, at) {
  if (typeof target === 'string') {
    ensure(strings.has(name) || common.has(name), at, '该方法不支持字符串');
    scalar(c, target, at);
    for (const arg of args) scalar(c, arg, at);
    if (name === 'split') {
      const n = args[1] === undefined ? MAX_ITEMS + 1 : Math.min(args[1] >>> 0, MAX_ITEMS + 1);
      reserveText(c, target.length, at);
      const parts = target.split(args[0], n);
      reserveList(c, parts.length, at);
      return parts;
    }
    const result = target[name](...args);
    if (typeof result === 'string') reserveText(c, result.length, at);
    return result;
  }
  // Only callback traversal can reuse an array produced by the interpreter.
  // Never trust rows, returned elements or caller-provided array methods.
  const items = callback && c.local.has(target) ? target : list(c, target, at);
  if (callback) {
    if (name === 'groupBy') {
      const groups = new Map();
      for (const [i,item] of items.entries()) {
        const key = scalar(c, callback(c,[item,i]), at);
        if (!groups.has(key)) {
          spend(c, at, 1, 64);
          groups.set(key, {key,items:[]});
        }
        spend(c, at, 1, 8);
        groups.get(key).items.push(item);
      }
      return [...groups.values()];
    }
    if (name === 'reduce') ensure(items.length || args.length, at, '空数组 reduce 需要初始值');
    if (name === 'map' || name === 'filter') reserveList(c, items.length, at);
    return items[name]((...params) => callback(c, params), ...args);
  }
  if (name === 'concat') {
    for (const arg of args) {
      const extra = Array.isArray(arg) ? list(c, arg, at) : [arg];
      limit(items.length + extra.length <= MAX_ITEMS, at, '数组超过 8192 项');
      items.push(...extra);
    }
    return items;
  }
  for (const arg of args) scalar(c, arg, at);
  if (name === 'join') {
    const sep = args[0] === undefined ? ',' : String(args[0]);
    let n = Math.max(0, items.length - 1) * sep.length;
    for (const value of items) n += value == null ? 0 : String(scalar(c, value, at)).length;
    reserveText(c, n, at);
    return items.join(sep);
  }
  ensure(common.has(name), at, '该方法不支持数组');
  if (name !== 'slice' && typeof args[0] === 'string') spend(c, at, items.length * Math.ceil(args[0].length / 16));
  return items[name](...args);
}

function primitive(c, name, input, at) {
  if (name === 'unique') {
    const items = list(c, input, at);
    reserveList(c, items.length, at);
    const values = new Set();
    for (const item of items) values.add(scalar(c, item, at));
    return [...values];
  }
  const value = scalar(c, input, at);
  if (name === 'String') return String(value);
  if (name === 'Number') return Number(value);
  if (name === 'Boolean') return Boolean(value);
  if (name === 'range') {
    ensure(Number.isInteger(value) && value >= 0, at, 'range 需要非负整数');
    reserveList(c, value, at);
    return Array.from({length:value}, (_, i) => i);
  }
  ensure(typeof value === 'string', at, name + ' 需要文本');
  if (name === 'size') {
    let count = 0;
    for (const _ of value) count++;
    return count;
  }
  reserveText(c, value.length, at);
  const text = value.trim();
  const parts = name === 'lines' ? value.split(/\r\n?|\n/u, MAX_ITEMS + 1) :
    text ? text.split(/\s+/u, MAX_ITEMS + 1) : [];
  reserveList(c, parts.length, at);
  return parts;
}

function returns(n) {
  if (n.type === 'Program' || n.type === 'BlockStatement') return n.body.some(returns);
  return n.type === 'ReturnStatement' || (n.type === 'IfStatement' && n.alternate && returns(n.consequent) && returns(n.alternate));
}
const location = (path, loc) => loc ? path + ':' + loc.line + ':' + (loc.column + 1) : path;

// Acorn only parses the source. Bind names to private slots in declaration order.
// A function cannot refer to itself or to a later declaration, or escape as data.
export function compileProgram(source, path = 'program') {
  ensure(typeof source === 'string', path, '程序应为包含 return 的函数体字符串');
  limit(source.length <= 16384, path, '程序超过 16384 字符');
  let ast;
  try { ast = parse(source, { ecmaVersion: 2022, allowReturnOutsideFunction: true, locations: true }); }
  catch (err) {
    if (err instanceof RangeError) fail('LIMIT', path, '程序嵌套过深');
    fail('INVALID', location(path, err.loc), '程序语法错误，请检查括号、引号和逗号');
  }
  let nodes = 0, slots = 3;
  function build(n, scope, depth = 0) {
    const at = location(path, n.loc.start);
    limit(++nodes <= 4096 && depth <= 32, at, '程序过于复杂，请减少表达式或嵌套');
    const next = (node, names = scope) => build(node, names, depth + 1);
    const identifier = id => {
      ensure(id.type === 'Identifier' && id.name !== 'Math', at, '请使用普通变量名，不要覆盖 Math');
      return id.name;
    };
    function arrow(node) {
      if (node.type === 'Identifier') {
        const fn = scope.get(node.name);
        ensure(typeof fn === 'function', at, '回调请用箭头函数或已声明的纯函数');
        return fn;
      }
      ensure(node.type === 'ArrowFunctionExpression' && !node.async, at, '请使用同步箭头函数');
      limit(node.params.length <= 16, at, '每个函数最多 16 个参数');
      const names = new Map(scope);
      const params = node.params.map(id => {
        const index = slots++;
        names.set(identifier(id), index);
        return index;
      });
      const run = next(node.body, names);
      ensure(node.body.type !== 'BlockStatement' || returns(node.body), at, '函数须在所有路径返回值');
      return (c, values) => {
        limit(++c.depth <= 32, at, '函数调用过深');
        spend(c, at, params.length);
        for (let i = 0; i < params.length; i++) c.vars[params[i]] = values[i];
        const result = run(c);
        c.depth--;
        return result;
      };
    }
    function property(node, computed) {
      if (computed && node.type !== 'Literal') {
        const get = next(node);
        return c => key(get(c), at);
      }
      const name = key(node.type === 'Literal' ? node.value : node.name, at);
      return () => name;
    }
    function sequence(elements) {
      const parts = elements.map(item => {
        ensure(item, at, '请勿使用稀疏数组');
        const spread = item.type === 'SpreadElement';
        return { spread, get: next(spread ? item.argument : item) };
      });
      return c => {
        const values = [];
        reserveList(c, parts.length, at);
        for (const { spread, get } of parts) {
          const value = get(c);
          if (spread) {
            const items = list(c, value, at);
            limit(values.length + items.length <= MAX_ITEMS, at, '数组展开超过 8192 项');
            values.push(...items);
          } else {
            limit(values.length < MAX_ITEMS, at, '数组超过 8192 项');
            values.push(value);
          }
        }
        return values;
      };
    }
    function call() {
      const callee = n.callee;
      if (callee.type === 'Identifier') {
        const name = callee.name, fn = scope.get(name);
        ensure(typeof fn === 'function' || (fn === undefined && primitives.has(name)), at, '仅允许调用内置函数或先声明的局部纯函数');
        const args = sequence(n.arguments);
        if (typeof fn === 'function') return c => fn(c, args(c));
        ensure(n.arguments.length === 1 && n.arguments[0].type !== 'SpreadElement', at, '内置函数只接受一个参数');
        return c => primitive(c, name, args(c)[0], at);
      }
      ensure(callee.type === 'MemberExpression' && !callee.computed, at, '仅支持固定名称的方法，例如 rows.map(...)');
      const name = callee.property.name;
      if (callee.object.type === 'Identifier' && callee.object.name === 'Math') {
        ensure(math.has(name), at, '请使用确定性的 Math 数学函数');
        const args = sequence(n.arguments);
        return c => Math[name](...args(c).map(value => scalar(c, value, at)));
      }
      const object = next(callee.object), iter = callbacks.has(name);
      ensure(iter || common.has(name) || strings.has(name) || name === 'join' || name === 'concat', at, '不支持该方法，请使用指南列出的数组或字符串方法');
      ensure(name === 'concat' || (n.arguments.length <= (iter && name !== 'reduce' ? 1 : 2) &&
        !n.arguments.some(a => a.type === 'SpreadElement')), at, '请检查方法参数数量，只有 concat 和函数调用接受展开参数');
      const fn = iter && arrow(n.arguments[0] ?? {});
      const args = sequence(n.arguments.slice(iter ? 1 : 0));
      return c => {
        const target = object(c);
        if (target === chain || callee.optional && target == null) return chain;
        return method(c, target, name, args(c), fn, at);
      };
    }
    function expression() {
      switch (n.type) {
        case 'Literal':
          ensure(!n.regex && n.bigint === undefined && (typeof n.value !== 'number' || Number.isFinite(n.value)), at, '字面量仅支持有限数字、文本、布尔和 null');
          return () => n.value;
        case 'Identifier': {
          const index = scope.get(n.name);
          ensure(Number.isInteger(index), at, '未知变量 ' + n.name.slice(0, 64) + '，请先用 const 声明或从 row/rows/state 读取');
          return c => c.vars[index];
        }
        case 'ChainExpression': {
          const get = next(n.expression);
          return c => { const value = get(c); return value === chain ? undefined : value; };
        }
        case 'MemberExpression': {
          if (n.object.type === 'Identifier' && n.object.name === 'Math') {
            const name = n.property.name;
            ensure(!n.computed && own(Math, name) && Number.isFinite(Math[name]), at, '请使用 Math.PI 等数值常量');
            return () => Math[name];
          }
          const object = next(n.object), name = property(n.property, n.computed);
          return c => {
            const target = object(c);
            return target === chain || n.optional && target == null ? chain : read(target, name(c), at);
          };
        }
        case 'ArrayExpression': return sequence(n.elements);
        case 'ObjectExpression': {
          const parts = n.properties.map(p => {
            if (p.type === 'SpreadElement') return { get: next(p.argument) };
            ensure(p.kind === 'init' && !p.method, at, '对象不得定义方法或访问器');
            return { name: property(p.key, p.computed), get: next(p.value) };
          });
          return c => {
            spend(c, at, 1, 24);
            const out = {};
            const put = (k, v) => { spend(c, at, 1, 16 + k.length * 2); out[k] = v; };
            for (const {name, get} of parts) {
              if (name) put(name(c), get(c));
              else {
                const value = get(c);
                ensure(value && typeof value === 'object' && !Array.isArray(value), at, '对象展开只接受数据对象');
                for (const k of Object.keys(value)) put(key(k, at), read(value, k, at));
              }
            }
            return out;
          };
        }
        case 'TemplateLiteral': {
          const parts = n.expressions.map(e => next(e));
          return c => {
            const text = [n.quasis[0].value.cooked];
            for (let i = 0; i < parts.length; i++) text.push(String(scalar(c, parts[i](c), at)), n.quasis[i+1].value.cooked);
            reserveText(c, text.reduce((length, part) => length + part.length, 0), at);
            return text.join('');
          };
        }
        case 'ConditionalExpression': {
          const test = next(n.test), yes = next(n.consequent), no = next(n.alternate);
          return c => test(c) ? yes(c) : no(c);
        }
        case 'LogicalExpression': {
          const a = next(n.left), b = next(n.right);
          return c => n.operator === '&&' ? a(c) && b(c) : n.operator === '||' ? a(c) || b(c) : a(c) ?? b(c);
        }
        case 'UnaryExpression': {
          ensure(['!', '+', '-', '~'].includes(n.operator), at, '只允许 !、+、-、~ 一元运算');
          const get = next(n.argument);
          return c => {
            if (n.operator === '!') return !get(c);
            const value = scalar(c, get(c), at);
            return n.operator === '+' ? +value : n.operator === '-' ? -value : ~value;
          };
        }
        case 'BinaryExpression': {
          ensure(own(binary, n.operator), at, '不支持该运算符');
          const a = next(n.left), b = next(n.right);
          return c => {
            const left = scalar(c, a(c), at), right = scalar(c, b(c), at);
            if (n.operator === '+' && (typeof left === 'string' || typeof right === 'string')) {
              reserveText(c, String(left).length + String(right).length, at);
            }
            return binary[n.operator](left, right);
          };
        }
        case 'CallExpression': return call();
        default: fail('INVALID', at, '不支持该语法，请使用 const、if、return 和纯表达式');
      }
    }
    switch (n.type) {
      case 'Program':
      case 'BlockStatement': {
        const names = new Map(scope);
        const steps = n.body.map(s => next(s, names));
        return c => {
          spend(c, at, steps.length);
          for (const run of steps) {
            const value = run(c);
            if (value !== skip) return value;
          }
          return skip;
        };
      }
      case 'EmptyStatement': return () => skip;
      case 'VariableDeclaration': {
        ensure(n.kind === 'const', at, '请使用 const 声明不可变局部量');
        const steps = [];
        for (const {id, init} of n.declarations) {
          const name = identifier(id);
          if (init.type === 'ArrowFunctionExpression') scope.set(name, arrow(init));
          else {
            const get = next(init), index = slots++;
            scope.set(name, index);
            steps.push(c => { c.vars[index] = get(c); });
          }
        }
        return c => { for (const step of steps) step(c); return skip; };
      }
      case 'IfStatement': {
        const test = next(n.test), yes = next(n.consequent), no = n.alternate && next(n.alternate);
        return c => test(c) ? yes(c) : no ? no(c) : skip;
      }
      case 'ReturnStatement':
        ensure(n.argument, at, 'return 后需要 JSON 结果');
        return next(n.argument);
      default: {
        const run = expression();
        const returnsList = n.type === 'CallExpression' && (n.callee.type === 'Identifier'
          ? !scope.has(n.callee.name) && primitives.has(n.callee.name)
          : ['map','filter','split','slice','concat','groupBy'].includes(n.callee.property.name));
        return c => {
          spend(c, at);
          const result = run(c);
          if (returnsList && Array.isArray(result)) c.local.add(result);
          ensure(typeof result !== 'number' || Number.isFinite(result), at, '计算结果不是有限数字，请检查除数和输入');
          return result;
        };
      }
    }
  }
  const run = build(ast, new Map([['row',0],['rows',1],['state',2]]));
  ensure(returns(ast), path, '程序须在所有路径用 return 返回 JSON');
  return ({row, rows, state}) => {
    const result = run({vars:[row,rows,state], steps:100000, bytes:512*1024, depth:0, local:new WeakSet()});
    ensure(result !== undefined, path, 'return 结果缺失，请使用 ?? null 或提供默认值');
    const output = snapshot(result, path, 128*1024);
    checkResult(output, path);
    return output;
  };
}
