import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, dispatchInteraction, evaluateScene, resolveAction, runCustom, validateScene } from '../../../src/dshome/scene/index.mjs';

const input = { row: { hp: 100, armor: 20, name: '甲' }, selectedId: 'r1', level: 2, filter: '' };
const expr = (op, ...args) => ({ op, args });
const program = {
  id: 'boost', output: expr('if', expr('lt', { field: 'armor' }, 40), expr('concat', '建议加强：', { field: 'name' }), '保持原值'),
  actions: [{ type: 'edit', key: 'armor', value: expr('min', 50, expr('add', { field: 'armor' }, 5)) }],
};
const create = (extra = {}) => applyCommand(null, {
  action: 'create', id: 'dynamic', title: '试算', fields: [
    { key: 'name', label: '角色', type: 'text' }, { key: 'hp', label: '生命', type: 'number' },
    { key: 'armor', label: '护甲', type: 'number' }, { key: 'scaled', label: '有效生命', type: 'formula', expression: 'hp*(1+armor/100)*$level' }],
  rows: [input.row, { hp: 200, armor: 50, name: '乙' }],
  layout: { id: 'root', type: 'group', children: [
    { id: 'pick', type: 'list', programId: 'boost' },
    { id: 'adjust', type: 'custom', programId: 'boost' },
    { id: 'curve', type: 'curve', min: 1, max: 5, key: 'scaled', programId: 'score' },
  ] },
  custom: [program, { id: 'score', output: expr('sub', { field: 'scaled' }, { input: 'level' }) }],
  interactions: [{ id: 'onPick', source: 'pick', event: 'select', action: 'run' }, { id: 'onLevel', source: 'curve', event: 'level', action: 'run' }],
  ...extra,
});
const reject = fn => assert.throws(fn, /[\u4e00-\u9fff]/);
const refuse = (code, data = input, message = /[\u4e00-\u9fff]/) => assert.rejects(runCustom(code, data), message);

test('选择和等级触发不同程序，输入只投影引用列，提议不是提交，旧提议不能重放', async () => {
  const s = create();
  const pick = dispatchInteraction(s, {}, { source: 'pick', event: 'select', value: 'r2' });
  assert.deepEqual(pick.input, { row: { name: '乙', armor: 50 }, level: 1, selectedId: 'r2', filter: '' });
  assert.equal((await runCustom(pick.program, pick.input)).output, '保持原值');
  const level = dispatchInteraction(s, pick.viewState, { source: 'curve', event: 'level', value: 3 });
  assert.deepEqual(level.input.row, { scaled: 900 });
  assert.deepEqual(await runCustom(level.program, level.input), { output: 897, actions: [] });
  const button = dispatchInteraction(s, {}, { source: 'adjust', event: 'run' });
  const result = await runCustom(button.program, button.input);
  assert.deepEqual(result, { output: '建议加强：甲', actions: [{ type: 'edit', key: 'armor', value: 25 }] });
  const proposal = resolveAction(s, button.viewState, result.actions[0]);
  assert.deepEqual(proposal.command, { action: 'edit', id: 'dynamic', expectedRevision: 1, rowId: 'r1', row: { armor: 25 } });
  assert.equal(evaluateScene(s).selected.scaled, 120);
  const confirmed = applyCommand(s, proposal.command);
  assert.equal(evaluateScene(confirmed).selected.scaled, 125);
  assert.equal(s.rows[0].armor, 20);
  reject(() => applyCommand(confirmed, proposal.command));
  reject(() => resolveAction(s, { selectedId: 'missing' }, result.actions[0]));
});

test('仅提供四种待确认动作，二次核对类型、视图范围、行标识和原始列', async () => {
  const s = create();
  const code = { id: 'example', output: expr('round', expr('div', expr('mul', 11, 5), 2)), actions: [
    { type: 'level', value: expr('add', { input: 'level' }, 1) },
    { type: 'select', value: 'r2' }, { type: 'filter', value: '乙' }, { type: 'edit', key: 'hp', value: null },
  ] };
  const result = await runCustom(code, input);
  assert.equal(result.output, 28);
  const [level, select, filter, edit] = result.actions.map(action => resolveAction(s, {}, action));
  assert.equal(level.viewState.level, 3);
  assert.equal(select.viewState.selectedId, 'r2');
  assert.equal(filter.viewState.filter, '乙');
  assert.deepEqual(edit.command.row, { hp: null });
  for (const bad of [
    { type: 'level', value: 6 }, { type: 'level', value: 2.1 }, { type: 'select', value: 'r3' },
    { type: 'filter', value: 3 }, { type: 'filter', value: 'a'.repeat(129) }, { type: 'edit', key: 'scaled', value: 0 },
    { type: 'edit', key: 'hp', value: '100' }, { type: 'edit', key: 'unknown', value: 0 }, { type: 'edit', key: 'hp', value: {} },
    { type: 'edit', key: 'hp', value: 100, sessionId: 'ignored' }, { type: 'run', value: 'loop' }, { type: 'send', value: 'auto' },
  ]) reject(() => resolveAction(s, {}, bad));
});

test('拒绝未知操作、宿主句柄、访问器、未绑定程序和不可编辑列，惰性分支也必须验证', async () => {
  let calls = 0;
  const getter = Object.defineProperty({}, 'field', { enumerable: true, get() { calls++; return 'hp'; } });
  for (const output of [
    { input: 'sessionId' }, { input: 'window' }, { field: 'hp.value' }, { field: 'constructor' }, { field: 'absent' },
    { script: 'not a program' }, { html: '<div>' }, { css: 'display:none' }, expr('request', 'url'),
    expr('if', true, 1, expr('send', 0)), expr('if', 1, 2, 3), expr('mul', '100', 2), expr('add', 1),
    () => { calls++; }, getter, Object.create({ op: 'add' }), JSON.parse('{"__proto__":{}}'),
  ]) await refuse({ id: 'bad', output });
  for (const type of ['invoke', 'execute', 'send', 'run', 'url', 'fetch', 'host', 'session', 'terminal']) {
    await refuse({ id: 'bad', output: true, actions: [{ type, value: 'denied' }] });
  }
  await refuse({ id: 'bad', output: 1 }, { ...input, host: {} });
  await refuse({ id: 'bad', output: 1 }, { ...input, row: { hp: { nested: 'denied' } } });
  await refuse({ id: 'bad', output: 1 }, { ...input, row: { hidden: () => { calls++; } } });
  assert.equal(calls, 0);
  const s = create();
  for (const bad of [
    { ...program, output: { field: 'missing' } }, { ...program, output: expr('add', { field: 'name' }, 5) },
    { ...program, actions: [{ type: 'edit', key: 'scaled', value: 99 }] },
    { ...program, actions: [{ type: 'edit', key: 'armor', value: '99' }] },
    { ...program, actions: [{ type: 'send', value: 1 }] },
  ]) reject(() => validateScene({ ...s, custom: [bad, s.custom[1]] }));
  reject(() => create({ custom: [] }));
  reject(() => create({ custom: [program, program] }));
  reject(() => create({ interactions: [{ id: 'bad', source: 'pick', event: 'select', action: 'submit' }] }));
  reject(() => create({ interactions: [{ id: 'bad', source: 'missing', event: 'select', action: 'select' }] }));
  reject(() => create({ interactions: [{ id: 'x', source: 'pick', event: 'select', action: 'run' }, { id: 'y', source: 'pick', event: 'select', action: 'select' }] }));
});

test('资源预算限制源码、结构、深度、执行步数、中间文本和最终输出；错误局限于此次调用', async () => {
  const tree = n => n === 1 ? 1 : expr('add', tree(Math.floor(n / 2)), tree(Math.ceil(n / 2)));
  let deep = 1;
  for (let i = 0; i < 12; i++) deep = expr('round', deep);
  await refuse({ id: 'bad', output: deep }, input, /深度/);
  const cycle = expr('round', null);
  cycle.args[0] = cycle;
  await refuse({ id: 'bad', output: cycle }, input, /预算/);
  await refuse({ id: 'bad', output: tree(65) }, input, /128/);
  await refuse({ id: 'bad', output: tree(49) }, input, /96/);
  assert.equal((await runCustom({ id: 'good', output: tree(48) }, input)).output, 48);
  await refuse({ id: 'bad', output: expr('mul', 1e308, 10) }, input, /溢出/);
  await refuse({ id: 'bad', output: expr('div', 1, 0) }, input, /零/);
  await refuse({ id: 'bad', output: Number.NaN });
  await refuse({ id: 'bad', output: expr('concat', 'a'.repeat(2048), 'b') }, input, /2048/);
  await refuse({ id: 'bad', output: '字'.repeat(2048), actions: [{ type: 'edit', key: 'name', value: '字'.repeat(2048) }] }, input, /字节/);
  await refuse({ id: 'bad', output: '字'.repeat(2048), actions: Array(2).fill({ type: 'edit', key: 'name', value: '字'.repeat(2048) }) }, input, /字节/);
  await refuse({ id: 'bad', output: 1, actions: Array(5).fill({ type: 'filter', value: '' }) });
  await refuse({ id: 'bad', output: 1, actions: new Array(1e7) });
  const s = create();
  assert.equal(evaluateScene(s).selected.scaled, 120);
  assert.equal((await runCustom(program, input)).output, '建议加强：甲');
});

test('程序与投影在异步边界前复制，同步撤销和过期预算中止', async t => {
  const data = structuredClone(input), code = structuredClone(program);
  const pending = runCustom(code, data);
  code.output = '不同结果';
  data.row.armor = 200;
  assert.equal((await pending).actions[0].value, 25);
  const gate = new AbortController();
  const cancelled = runCustom(program, input, { signal: gate.signal });
  gate.abort();
  await assert.rejects(cancelled, /取消/);
  await assert.rejects(runCustom(program, input, { signal: gate.signal }), /取消/);
  let time = 0;
  t.mock.method(Date, 'now', () => (time += 20));
  await assert.rejects(runCustom(program, input), /超时/);
});
