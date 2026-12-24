import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState, assistantStamp } from '../../src/dshome/platform/core/index.mjs';
import { assistantTarget } from '../../src/dshome/platform/ai/client.mjs';

const app = { name: '助手测试', modules: [{ key: 'notes', kind: 'notes', title: '便笺' }] };

test('平台助手目标/授权在台归档与空间归档时都失效，恢复后须重新取得', () => {
  let s = applyCommand(emptyState(), { type: 'createSpace', app, project: 'A' });
  const rootId = s.active, spaceId = s.spaces[0].id;
  assert.equal(assistantTarget(s, rootId, 'notes').board.id, rootId);
  assert.equal(typeof assistantStamp(s, { boardId: rootId, key: 'notes' }), 'string');
  // 单独归档台：助手目标为 null，stamp 拒绝
  const archived = applyCommand(s, { type: 'archive', boardId: rootId, value: true });
  assert.equal(assistantTarget(archived, rootId, 'notes'), null);
  assert.throws(() => assistantStamp(archived, { boardId: rootId, key: 'notes' }), /工作台未打开/);
  // 空间归档：Board 自身 archived=false 但有效归档，同样失效
  const spaceArchived = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  assert.equal(spaceArchived.boards[0].archived, false);
  assert.equal(assistantTarget(spaceArchived, rootId, 'notes'), null);
  assert.throws(() => assistantStamp(spaceArchived, { boardId: rootId, key: 'notes' }), /工作台未打开/);
  // 恢复空间不自动打开，仍不可用；重新打开后恢复可用
  let restored = applyCommand(spaceArchived, { type: 'archiveSpace', spaceId, value: false });
  assert.equal(assistantTarget(restored, rootId, 'notes'), null);
  restored = applyCommand(restored, { type: 'open', boardId: rootId });
  assert.equal(assistantTarget(restored, rootId, 'notes').board.id, rootId);
  assert.equal(typeof assistantStamp(restored, { boardId: rootId, key: 'notes' }), 'string');
});
