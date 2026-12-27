import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProgram, PROGRAM_GUIDE } from '../../src/dshome/platform/studio/engine/program.mjs';

const execute = (source, input) => compileProgram(source)({row:null, rows:[], state:{}, ...input});
const reject = (source, code = 'INVALID', input) => assert.throws(() => execute(source, input), {code}, source.slice(0,80));

test('program runs over a read-only projection with reusable local functions and fresh lexical slots', () => {
  const run = compileProgram(`
    // Prices are stored in cents.
    const cost = r => r.count * r.cents;
    const visible = rows.filter(r => r.count > 0);
    if (!visible.length) return {total:0};
    const lines = visible.map((row, i) => {
      const label = row.label?.trim().toUpperCase() ?? "—";
      if (cost(row) > state.max) return {...row, label, over:true};
      return {label, [state.index]:i};
    });
    return {lines, total:visible.map(cost).reduce((s,n) => s+n, 0)};
  `);
  const a = {count:2, cents:30, label:' one '};
  const rows = [a, {count:0}, {count:1, cents:5}];
  const result = run({rows, state:{max:50, index:'rank'}});
  assert.deepEqual(result, {lines:[{...a, label:'ONE', over:true}, {label:'—', rank:1}], total:65});
  assert.deepEqual(run({rows:[]}), {total:0});
  assert.equal(a.label, ' one ');
  assert.equal(execute('const x = row; return [x,x];', {row:a})[0].label, a.label);
  assert.notEqual(execute('return row;', {row:a}), a);
  assert.match(PROGRAM_GUIDE, /range/);
});

test('program admits a 400-cell interactive grid and calculates changes without mutating its input', () => {
  const state = {selected:51, values:{51:9}};
  const result = execute([
    'const width = 20;',
    'const cell = i => ({key:`p${i}`, x:i%width, y:Math.floor(i/width), value:state.values[i] ?? 0, active:i===state.selected});',
    'const cells = range(width**2).map(cell);',
    'return {cells, max:Math.max(...cells.map(c=>c.value)), next:{...state, selected:(state.selected+1)%cells.length}};'
  ].join('\n'), {state});
  assert.equal(result.cells.length, 400);
  assert.deepEqual(result.cells[51], {key:'p51',x:11,y:2,value:9,active:true});
  assert.equal(result.max, 9);
  assert.equal(result.next.selected, 52);
  assert.equal(state.selected, 51);
});

test('program handles nulls, lazy expressions, wrapped statements and pure list and string operations', () => {
  const source = [
    'const a = row?.text?.trim().toLowerCase().split(",") ?? [];',
    'if (!a.length) { return null; } else {',
    '  const n = a.map(x => Number(x.slice(1)));',
    '  return {ok:a.some(x=>x.startsWith("a")) && a.every(x=>x.endsWith("2") || x.includes("b")),',
    '    label:a.find(x=>x==="b4") ?? "missing", idx:a.findIndex(x=>x==="a2"),',
    '    tail:[...a.slice(1), String(n[0])].concat(["z"]).join("|"),',
    '    calc:Math.round(Math.sqrt(n[1])) + n.indexOf(4), hit:n.includes(2)};',
    '}'
  ].join('\n');
  assert.equal(execute(source), null);
  assert.deepEqual(execute(source, {row:{text:' A2,B4 '}}),
    {ok:true,label:'b4',idx:0,tail:'b4|2|z',calc:3,hit:true});
  assert.deepEqual(execute('return [false && row.x, true || row.x, 0 ?? row.x, row?.[row.x] ?? "?", !row ? 1 : row.x];'),
    [false,true,0,'?',1]);
  assert.equal(execute('const a = 2, b = 3; if (true) { const a = 7; } return a*b;'), 6);
});

test('all branches and unused helpers are checked without executing source', () => {
  for (const code of [
    'return globalThis;', 'return this;', 'return process.env;', 'return fetch("x");', 'return Math.random();',
    'return row.constructor;', 'return row["__proto__"];', 'return {prototype:1};', 'return /a+/;', 'return 2n;',
    'return (()=>1)();', 'return new Date();', 'return row.x++;', 'return rows.push(1);', 'return state.x = 1;',
    'const f = x => f(x); return 1;', 'const g = async () => 1; return 2;', 'const f=x=>x; return f;',
    'return rows.map(x => x[unknown]);', 'return rows.map(row.f);', 'return row[state.name]();',
    'return {get x(){return 1;}};', 'return {f(){return 1;}};', 'return [,,];', 'while(true) {}', 'let x=2;',
  ]) assert.throws(() => compileProgram('if (false) { ' + code + ' } return true;'), {code:'INVALID'}, code);
  for (const source of ['if (row) return 1;', 'return;', 'return rows.map(x => {if (x) return 1;});', '']) reject(source);
  assert.throws(() => compileProgram('\nreturn mystery;', 'demo'), {path:'demo:2:8', message:/mystery/});
  assert.throws(() => compileProgram('return (', 'demo'), {code:'INVALID', path:/^demo:1:/});
});

test('data cannot supply methods, accessors, prototype keys or coercion hooks', () => {
  let calls = 0;
  const trap = () => { calls++; throw Error('private-data'); };
  const row = {toString:trap, valueOf:trap, toJSON:trap, get secret(){ return trap(); }};
  const rows = [1,2];
  rows.map = trap;
  Object.defineProperty(rows, Symbol.iterator, {value:trap});
  Object.defineProperty(rows, 'constructor', {get:trap});
  assert.deepEqual(execute('return rows.map(n=>n+1);', {rows}), [2,3]);
  assert.deepEqual(execute('return [...rows];', {rows}), [1,2]);
  for (const source of [
    'return row.secret;', 'return {...row};', 'return row + "";', 'return +row;', 'return `${row}`;',
    'return [row].join();', 'return Math.max(row);', 'return "".split(row);', 'return Number(row);',
    'return row[state.key];', 'return {[state.key]:42};', 'return row;'
  ]) reject(source, 'INVALID', {row,state:{key:'__proto__'}});
  assert.equal(calls, 0);
  assert.equal({}.polluted, undefined);
});

test('non-JSON outputs and invalid or non-finite operations stop with data-free diagnostics', () => {
  for (const source of ['return 1/0;', 'return Math.sqrt(-1);', 'return Number(row.x);', 'return row.unknown;',
    'return 1e999;', 'return [].reduce((a,b)=>a+b);', 'return row.x.map(n=>n);', 'return range(-3);']) {
    assert.throws(() => execute(source, {row:{x:'private-data'}}), err =>
      err.code === 'INVALID' && !!err.path && !err.message.includes('private-data'));
  }
});

test('source, nesting, call depth, computation, intermediate allocations and expanded JSON are bounded', () => {
  const calls = Array.from({length:40}, (_,i)=>'const f'+(i+1)+'=x=>f'+i+'(x);').join('');
  for (const source of [
    ' '.repeat(16385), 'return ' + '!'.repeat(64) + 'true;', 'return ' + '('.repeat(7500) + '0' + ')'.repeat(7500) + ';',
    'const f0=x=>x;'+calls+'return f40(1);',
    'return range(8193);', 'return [...range(8192), 0];', 'return range(2048).map(i=>range(512));',
    'return range(200).map(i=>range(500).every(n=>n>=0));',
    'return range(40).reduce(s=>s+s,"xx");', 'return range(30).reduce(s=>`${s}${s}`,"a");',
    'return range(30).reduce(a=>[...a,...a],[1]);', 'return range(20).reduce(a=>[a,a],1);',
    'return range(30).reduce(a=>[a],1);', 'return range(6000).join("abcdefghijklmnop");'
  ]) reject(source, 'LIMIT');
  reject('return row.text.split("");', 'LIMIT', {row:{text:'a'.repeat(9000)}});
  reject('return [row.text,row.text,row.text];', 'LIMIT', {row:{text:'a'.repeat(48000)}});
  reject('return row.text;', 'LIMIT', {row:{text:'x'.repeat(65537)}});
  reject('return [row];', 'LIMIT', {row:{text:'x'.repeat(65537)}});
  reject('return state;', 'LIMIT', {state:{many:Array(8193).fill(1)}});
  reject('return range(4096).map(i=>row.a).includes(row.b);', 'LIMIT',
    {row:{a:'a'.repeat(65535), b:'a'.repeat(65534)+'b'}});
  assert.equal(execute('return range(8192).length;'), 8192);
  assert.equal(execute('return range(1024).map(i=>i).length;'), 1024);
});

test('Unicode, line parsing and grouping preserve order without repeated scans or input mutation',()=>{
  assert.deepEqual(execute('return [size("𠮷山🍃"),words(" 中　文  a "),lines(state.x)];',
    {state:{x:'a\r\nb\rc\n'}}),[3,['中','文','a'],['a','b','c','']]);
  assert.deepEqual(execute('return unique([1,"1",null,1,false,null]);'),[1,'1',null,false]);
  assert.deepEqual(execute('return [2,1,4].groupBy(n=>n % 2);'),
    [{key:0,items:[2,4]},{key:1,items:[1]}]);
  assert.deepEqual(execute('const a=unique(["toString","__proto__"]);return [a.concat([0]),a];'),
    [['toString','__proto__',0],['toString','__proto__']]);
  const x=Array.from({length:3000},(_,i)=>String(i===2999?3:i)).join('\n');
  assert.deepEqual(execute('const a=lines(state.x).map(s=>s.trim()).filter(s=>s);' +
    'const groups=a.groupBy(s=>s);return [groups.length,groups.filter(g=>g.items.length>1).map(g=>g.key)];',
    {state:{x}}),[2999,['3']]);
  reject('return unique([{}]);');
  reject('return [1].groupBy(x=>[x]);');
  reject('return lines(state.x);','LIMIT',{state:{x:'\n'.repeat(8192)}});
});
