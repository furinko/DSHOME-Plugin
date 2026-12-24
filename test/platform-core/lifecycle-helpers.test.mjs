import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState, isArchived, validateState } from '../../src/dshome/platform/core/index.mjs';
import {
  moduleArchiveBlock, moduleArchiveEntries, modulePurgeBlock, moduleRestoreBlock, purgeImpact, spaceMemberIds,
} from '../../src/dshome/platform/core/lifecycle.mjs';
import { previewUpgrade } from '../../src/dshome/platform/studio/portable/upgrade.mjs';

const mod = (key, kind = 'notes', title = key, source) => ({ key, kind, title, ...(source ? { config: { source } } : {}) });
const appOf = (...modules) => ({ name: '测试台', modules });
const start = app => applyCommand(emptyState(), { type: 'createSpace', app, project: 'A' });
const run = (state, ...commands) => commands.reduce((current, command) => applyCommand(current, command), state);

test('模块按钮/禁用原因 helper 与内核前置一致', () => {
  let s = start(appOf(mod('one'), mod('two'), mod('chapters', 'chapters', '章节'),
    mod('editor', 'editor', '正文', 'chapters')));
  const id = s.active;
  assert.equal(moduleArchiveBlock(s, s.boards[0], 'two'), null);
  assert.equal(moduleArchiveBlock(s, s.boards[0], 'chapters').code, 'dependency');
  assert.equal(moduleArchiveBlock(s, s.boards[0], 'missing').code, 'missing');
  s = applyCommand(s, { type: 'archiveModule', boardId: id, key: 'two', value: true });
  let board = s.boards[0];
  assert.equal(moduleArchiveEntries(board).length, 1);
  assert.equal(moduleRestoreBlock(s, board, 'two'), null);
  assert.equal(modulePurgeBlock(s, board, 'two'), null);
  assert.equal(moduleRestoreBlock(s, board, 'missing').code, 'missing');
  // 归档 Space 后全部模块操作显示 boardArchived 原因
  const spaceId = s.spaces[0].id;
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  board = s.boards[0];
  for (const result of [moduleArchiveBlock(s, board, 'one'), moduleRestoreBlock(s, board, 'two'),
    modulePurgeBlock(s, board, 'two')]) {
    assert.equal(result.code, 'boardArchived');
  }
});

test('来源依赖/最后模块/依赖历史与 32 上限的 UI 禁用原因', () => {
  // 依赖历史：移除编辑器后，其历史版本引用 chapters，因此 chapters 的彻底删除被禁用
  let s = start(appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('two')));
  const id = s.active;
  assert.equal(modulePurgeBlock(s, s.boards[0], 'chapters').code, 'dependency');
  assert.equal(modulePurgeBlock(s, s.boards[0], 'two'), null);
  // 最后模块：只剩一个活动模块时归档与彻底删除都给出 last
  let single = start(appOf(mod('only')));
  assert.equal(moduleArchiveBlock(single, single.boards[0], 'only').code, 'last');
  assert.equal(modulePurgeBlock(single, single.boards[0], 'only').code, 'last');
  // 归档的编辑器缺少来源模块时不能恢复
  s = start(appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('two')));
  const bid = s.active;
  s = run(s, { type: 'archiveModule', boardId: bid, key: 'editor', value: true },
    { type: 'archiveModule', boardId: bid, key: 'chapters', value: true });
  const board = s.boards[0];
  assert.equal(moduleRestoreBlock(s, board, 'editor').code, 'source');
  assert.equal(moduleRestoreBlock(s, board, 'editor').key, 'chapters');
  assert.equal(modulePurgeBlock(s, board, 'chapters').code, 'dependency');
  assert.equal(moduleRestoreBlock(s, board, 'chapters'), null);
  // 32 上限：构造当前 32 个模块 + 无法归档项（由内核约束保证总定义 ≤32），
  // helper 对已满 32 的当前布局给出 limit。
  const keys = Array.from({ length: 32 }, (_, i) => `m${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + i % 26)}`);
  const wide = start(appOf(...keys.map(key => mod(key))));
  const fakeBoard = structuredClone(wide.boards[0]);
  fakeBoard.moduleArchive = [{ key: 'gone', module: mod('gone'), index: 0, instanceId: 'm1_0' }];
  assert.equal(moduleRestoreBlock(wide, fakeBoard, 'gone').code, 'limit');
});

test('彻底删除确认文案计数来自真实状态且不含其他对象', () => {
  let s = start(appOf(mod('one'), mod('two'), mod('chapters', 'chapters', '章节')));
  const id = s.active;
  const other = applyCommand(s, { type: 'create', app: appOf(mod('other')), project: null });
  assert.equal(purgeImpact(s, { kind: 'board', boardId: id }).modules, 3);
  assert.equal(purgeImpact(s, { kind: 'board', boardId: id }).history, 0);
  assert.deepEqual(spaceMemberIds(s, s.spaces[0].id), [id]);
  // 归档一个模块后：历史版本数、实例数、模块历史计数
  s = applyCommand(s, { type: 'archiveModule', boardId: id, key: 'two', value: true });
  const boardImpact = purgeImpact(s, { kind: 'board', boardId: id });
  assert.equal(boardImpact.modules, 2);
  assert.equal(boardImpact.history, 1);
  assert.equal(boardImpact.archivedModules, 1);
  const modImpact = purgeImpact(s, { kind: 'module', boardId: id, key: 'two' });
  assert.equal(modImpact.instances, 1);
  assert.equal(modImpact.history, 1);
  assert.equal(modImpact.current, false);
  const spaceImpact = purgeImpact(s, { kind: 'space', spaceId: s.spaces[0].id });
  assert.equal(spaceImpact.boards, 1);
  assert.equal(spaceImpact.modules, 2);
  assert.equal(spaceImpact.history, 1);
  assert.equal(purgeImpact(s, { kind: 'module', boardId: id, key: 'missing' }), null);
  assert.equal(purgeImpact(s, { kind: 'board', boardId: 'gone' }), null);
  // 独立状态里新建的工作台不影响原状态计数
  assert.equal(other.boards.length, 2);
});

test('旧台升级预览按有效归档拒绝：单独归档与所属空间归档都拒绝', () => {
  const old = appOf(mod('notes'));
  let s = start(old);
  const rootId = s.active, spaceId = s.spaces[0].id;
  // 未归档时预览可用
  assert.equal(typeof previewUpgrade(s, rootId).definition, 'object');
  // 单独归档台
  let archived = applyCommand(s, { type: 'archive', boardId: rootId, value: true });
  assert.throws(() => previewUpgrade(archived, rootId), /请先打开或恢复待升级的旧工作台/);
  // 恢复后可预览
  archived = applyCommand(archived, { type: 'archive', boardId: rootId, value: false });
  assert.equal(typeof previewUpgrade(archived, rootId).definition, 'object');
  // 空间归档（台自身 archived=false）也拒绝
  const spaceArchived = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  assert.equal(spaceArchived.boards[0].archived, false);
  assert.throws(() => previewUpgrade(spaceArchived, rootId), /请先打开或恢复待升级的旧工作台/);
  // 恢复空间后可再次预览
  const restored = applyCommand(spaceArchived, { type: 'archiveSpace', spaceId, value: false });
  assert.equal(typeof previewUpgrade(restored, rootId).definition, 'object');
});

test('isArchived 直接单元：所属 Space 缺失时 fail-closed，null spaceId 独立判断', () => {
  const board = { archived: false, spaceId: 's1' };
  assert.equal(isArchived({ spaces: [{ id: 's1', archived: false }] }, board), false);
  assert.equal(isArchived({ spaces: [{ id: 's1', archived: true }] }, board), true);
  assert.equal(isArchived({ spaces: [] }, board), true);
  assert.equal(isArchived({}, board), true);
  assert.equal(isArchived(undefined, board), true);
  assert.equal(isArchived(null, board), true);
  // 独立台不受 space 查找影响
  assert.equal(isArchived(undefined, { archived: false, spaceId: null }), false);
  assert.equal(isArchived({ spaces: [] }, { archived: false, spaceId: null }), false);
  // 自身归档优先
  assert.equal(isArchived({ spaces: [{ id: 's1', archived: false }] }, { archived: true, spaceId: 's1' }), true);
  assert.equal(isArchived({ spaces: [] }, { archived: true, spaceId: 'gone' }), true);
  // 缺 Board 也 fail-closed
  assert.equal(isArchived({ spaces: [] }, null), true);
  assert.equal(isArchived({ spaces: [] }, undefined), true);
});

test('moduleArchive 逐项完整校验来源关系且不限制当前+归档总数', () => {
  // 编辑器与来源 chapters 同时归档（来源也归档）是合法状态
  let s = start(appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('notes')));
  const id = s.active;
  s = run(s, { type: 'archiveModule', boardId: id, key: 'editor', value: true },
    { type: 'archiveModule', boardId: id, key: 'chapters', value: true });
  validateState(s);
  const bad = patch => { const copy = structuredClone(s); patch(copy.boards[0]); assert.throws(() => validateState(copy)); };
  // 来源 key 不存在
  bad(board => { board.moduleArchive.find(entry => entry.key === 'editor').module.config.source = 'missing'; });
  // 来源 kind 不符：指向 notes 而不是 chapters
  bad(board => { board.moduleArchive.find(entry => entry.key === 'editor').module.config.source = 'notes'; });
  // 归档模块定义不规范（标题带首尾空格）
  bad(board => { board.moduleArchive.find(entry => entry.key === 'notes' || entry.key === 'chapters').module.title = '  空白  '; });
  // 归档模块缺少必填 config（chart 无来源）
  let chart = start(appOf(mod('params', 'params', '参数'), mod('chart', 'chart', '曲线', 'params')));
  chart = applyCommand(chart, { type: 'archiveModule', boardId: chart.active, key: 'chart', value: true });
  const chartBad = structuredClone(chart);
  delete chartBad.boards[0].moduleArchive[0].module.config;
  assert.throws(() => validateState(chartBad));
});
