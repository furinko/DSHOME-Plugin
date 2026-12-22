import assert from 'node:assert/strict';
import { readModule } from '../../src/dshome/platform/core/index.mjs';
import { exportPackage, importPackage } from '../../src/dshome/platform/apps/index.mjs';
import { collectionView } from '../../src/dshome/platform/apps/collection.mjs';

// A definition outside the template catalog. The model is synthetic; the
// packed host, not a local reducer, executes every persisted command below.
export const tickets = { name: '报修工单', modules: [{ key: 'jobs', title: '派单', kind: 'collection', config: {
  view: 'board', fields: [
    { key: 'issue', type: 'text', label: '故障' }, { key: 'hours', type: 'number', label: '工时' },
    { key: 'cost', type: 'formula', expression: 'hours * 75', label: '工费' },
  ], actions: [{ label: '加一小时', target: 'hours', expression: 'hours+1' }],
  status: { label: '阶段', initial: 'new', options: [
    { key: 'new', label: '未处理' }, { key: 'active', label: '处理中' }, { key: 'closed', label: '已完成' },
  ] }, transitions: [{ label: '派单', from: 'new', to: 'active' }, { label: '完成', from: 'active', to: 'closed' }],
} }] };

export function checkTickets(state) {
  const board = state.boards.find(b => b.name === tickets.name);
  const data = readModule(state, board.id, 'jobs').data;
  assert.deepEqual(data.records.map(row => [row.status, row.values.hours]), [['closed', 3], ['new', 1]]);
  const config = board.app.modules[0].config;
  const view = collectionView(config, data);
  assert.deepEqual(view.groups.map(group => group.records.length), [1, 0, 1]);
  assert.equal(view.view, 'board');
  const list = collectionView(config, data, { query: '轴承', status: 'closed', view: 'list' });
  assert.equal(list.view, 'list'); assert.equal(list.records.length, 1);
  assert.equal(list.records[0].values.cost, 225);
  const json = exportPackage(board.app);
  assert.equal(JSON.parse(json).version, 2);
  assert.deepEqual(importPackage(json), tickets);
  assert.ok(!json.includes('轴承'));
}

export async function verifyTickets(api, before, app) {
  let state = await api.dispatch({ type: 'create', project: 'A', app }, before.revision);
  const boardId = state.active, key = 'jobs';
  const read = () => readModule(state, boardId, key);
  const send = command => {
    const { instanceId, project, epoch, revision } = read();
    return api.dispatch({ type: 'collection', boardId, key, instanceId, project, epoch, revision, command }, state.revision);
  };
  state = await send({ type: 'add', values: { issue: '换轴承', hours: 2 } });
  state = await send({ type: 'add', values: { issue: '修门锁', hours: 1 } });
  const id = read().data.records[0].id;
  await assert.rejects(send({ type: 'transition', id, index: 1 }), { code: 'invalid' });
  await assert.rejects(send({ type: 'edit', id, values: { cost: 0 } }), { code: 'invalid' });
  await assert.rejects(api.dispatch({ type: 'write', boardId, key, ...read() }, state.revision), { code: 'invalid' });
  assert.deepEqual(await api.load(), state);
  state = await send({ type: 'transition', id, index: 0 });
  state = await send({ type: 'action', id, index: 0 });
  state = await send({ type: 'transition', id, index: 1 });
  checkTickets(state);
  return api.dispatch({ type: 'open', boardId: before.active }, state.revision);
}
