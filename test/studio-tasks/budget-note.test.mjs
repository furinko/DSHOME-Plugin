import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBoard, makeApi, mountTasks } from './fixtures.mjs';

function budgetNoteText(runtime) {
  const node = runtime.find(n => typeof runtime.textOf(n) === 'string'
    && runtime.textOf(n).includes('每任务护栏')) || runtime.find(n => typeof runtime.textOf(n) === 'string' && runtime.textOf(n).startsWith('Task guards:'));
  assert.ok(node, 'budget note node rendered');
  return runtime.textOf(node);
}

test('task start budget note interpolates run limits in zh and leaves no raw placeholders', async t => {
  const board = makeBoard();
  const api = makeApi({ board });
  const { runtime } = mountTasks(t, { board, api, locale: 'zh' });
  const start = runtime.buttons().find(n => runtime.textOf(n).trim() === '发起任务');
  assert.ok(start, 'start button');
  runtime.click(start);
  await runtime.settle();
  const sel = runtime.find(n => n.type === 'select' && n.props['aria-label'] === '任务模板');
  assert.ok(sel, 'template select zh');
  runtime.change(sel, 'review_contract');
  await runtime.settle();
  const text = budgetNoteText(runtime);
  assert.match(text, /每任务护栏：8 轮、96 次调用、任务总 token 不限/);
  assert.match(text, /单 Run 默认 16 步\/32 次调用、token 不限、超时 不限/);
  assert.ok(!text.includes('null') && !text.includes('NaN'));
  assert.doesNotMatch(text, /%[a-zA-Z0-9_]+%/, 'no un-interpolated placeholder remains');
});

test('task start budget note interpolates run limits in en and leaves no raw placeholders', async t => {
  const board = makeBoard();
  const api = makeApi({ board });
  const { runtime } = mountTasks(t, { board, api, locale: 'en' });
  const start = runtime.buttons().find(n => runtime.textOf(n).trim() === 'Start task');
  assert.ok(start, 'start button en');
  runtime.click(start);
  await runtime.settle();
  const sel = runtime.find(n => n.type === 'select' && String(n.props['aria-label'] || '').match(/任务模板|Task template/));
  assert.ok(sel, 'template select en');
  runtime.change(sel, 'review_contract');
  await runtime.settle();
  const text = budgetNoteText(runtime);
  assert.match(text, /Task guards: 8 runs, 96 calls, Unlimited total tokens/);
  assert.match(text, /Run defaults: 16 steps\/32 calls, Unlimited tokens, Unlimited timeout/);
  assert.ok(!text.includes('null') && !text.includes('NaN'));
  assert.doesNotMatch(text, /%[a-zA-Z0-9_]+%/, 'no un-interpolated placeholder remains');
});
