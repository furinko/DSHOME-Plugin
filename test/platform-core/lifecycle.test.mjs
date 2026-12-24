import test from 'node:test';
import assert from 'node:assert/strict';
import {
  affectedBoardIds, applyCommand, assistantStamp, emptyState, isArchived, readModule, readSource, validateState,
} from '../../src/dshome/platform/core/index.mjs';

const mod = (key, kind = 'notes', title = key, source) => ({ key, kind, title, ...(source ? { config: { source } } : {}) });
const appOf = (...modules) => ({ name: '测试台', modules });
const notes = (...keys) => appOf(...keys.map(key => mod(key)));
const pair = appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'),
  mod('cast', 'cast', '人物'));
const graph = appOf(mod('params', 'params', '参数'), mod('chart', 'chart', '曲线', 'params'));
const start = (app = notes('notes'), project = 'A') =>
  applyCommand(emptyState(), { type: 'createSpace', app, project });
const run = (state, ...commands) => commands.reduce((current, command) => applyCommand(current, command), state);
const write = (state, boardId, key, data) => ({ type: 'write', boardId, key, ...readModule(state, boardId, key), data });
const stale = fn => assert.throws(fn, error => error.code === 'STALE');
const rejects = (state, command, pattern) => {
  const before = structuredClone(state);
  if (pattern === undefined) assert.throws(() => applyCommand(state, command));
  else assert.throws(() => applyCommand(state, command), pattern);
  assert.deepEqual(state, before, '拒绝的命令不得污染原状态');
};
const boardOf = (state, id) => state.boards.find(board => board.id === id);

test('平台 Board 归档/恢复：保留全部数据、幂等、不自动打开、归档态冻结写入', () => {
  let s = start(pair);
  const id = s.active;
  s = run(s, write(s, id, 'chapters', { items: [{ id: 'c1', title: '第一章', text: '初稿' }], selected: 'c1' }),
    { type: 'bind', boardId: id, key: 'cast', project: 'B' },
    { type: 'prefs', boardId: id, prefs: { widths: { editor: 40 }, focus: 'editor' } },
    { type: 'favorite', boardId: id, value: true },
    { type: 'archive', boardId: id, value: true });
  const board = boardOf(s, id);
  assert.equal(board.archived, true);
  assert.equal(isArchived(s, board), true);
  assert.deepEqual(s.open, []);
  assert.equal(s.active, null);
  assert.equal(board.app.modules.length, 3);
  assert.equal(board.instances.length, 3);
  assert.equal(readModule(s, id, 'chapters').data.items[0].text, '初稿');
  assert.deepEqual(readSource(s, id, 'editor').data.items, [{ id: 'c1', title: '第一章', text: '初稿' }]);
  assert.equal(readModule(s, id, 'cast').project, 'B');
  assert.deepEqual(board.prefs, { widths: { editor: 40 }, focus: 'editor' });
  assert.equal(board.favorite, true);
  // 重复归档：不重复关闭、不改 epoch、不改数据，仍 revision+1
  const frozen = structuredClone(board);
  const revision = s.revision;
  s = applyCommand(s, { type: 'archive', boardId: id, value: true });
  assert.equal(s.revision, revision + 1);
  assert.deepEqual(boardOf(s, id), frozen);
  // 归档态冻结：打开/修订/回退/改名/绑定/偏好/写入/助手全部拒绝
  rejects(s, { type: 'open', boardId: id }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'close', boardId: id }, /工作台未打开/);
  rejects(s, { type: 'revise', boardId: id, app: pair }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'rename', boardId: id, name: '改名' }, /请先恢复已归档的工作台/);
  assert.throws(() => applyCommand(s, { type: 'rollback', boardId: id, version: 1 }));
  rejects(s, { type: 'bind', boardId: id, project: 'C' }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'bind', boardId: id, key: 'cast', project: 'C' }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'prefs', boardId: id, prefs: { widths: {} } }, /请先恢复已归档的工作台/);
  const pending = write(s, id, 'chapters', { items: [], selected: null });
  stale(() => applyCommand(s, pending));
  assert.throws(() => assistantStamp(s, { boardId: id }));
  // 全局偏好、收藏、只读复制/另存/组合仍允许
  s = applyCommand(s, { type: 'prefs', prefs: { display: 'list' } });
  s = applyCommand(s, { type: 'favorite', boardId: id, value: true });
  const copy = applyCommand(s, { type: 'copy', boardId: id });
  assert.equal(copy.boards.length, 2);
  assert.equal(readModule(copy, copy.active, 'chapters').data, null);
  const compose = applyCommand(s, { type: 'compose', name: '组合', selections: [{ boardId: id }] });
  const composed = compose.boards.at(-1);
  assert.equal(composed.app.modules.length, 3);
  assert.equal(readModule(compose, compose.active, composed.app.modules[0].key).data, null);
  // 恢复：不自动打开，数据和历史原样，恢复后可打开
  s = applyCommand(s, { type: 'archive', boardId: id, value: false });
  const restored = boardOf(s, id);
  assert.equal(restored.archived, false);
  assert.equal(isArchived(s, restored), false);
  assert.deepEqual(s.open, []);
  assert.equal(s.active, null);
  assert.deepEqual(restored.app, frozen.app);
  assert.deepEqual(restored.history, frozen.history);
  assert.deepEqual(restored.prefs, frozen.prefs);
  assert.equal(readModule(s, id, 'chapters').data.items[0].text, '初稿');
  // 重复恢复（已 false）：无操作成功
  const repeat = applyCommand(s, { type: 'archive', boardId: id, value: false });
  assert.equal(repeat.revision, s.revision + 1);
  assert.equal(repeat.boards[0].archived, false);
  s = applyCommand(s, { type: 'open', boardId: id });
  assert.equal(s.active, id);
  assert.equal(assistantStamp(s, { boardId: id }).length > 0, true);
});

test('平台 Space 归档/恢复：关闭成员、不改成员标志、幂等、冻结空间操作', () => {
  let s = start(pair);
  const rootId = s.active, spaceId = s.spaces[0].id;
  s = run(s, { type: 'create', app: notes('child'), spaceId, project: null },
    { type: 'create', app: notes('solo') });
  const childId = s.boards[1].id, soloId = s.boards[2].id;
  // 单独归档子台，再从根台打开、恢复后仍保留其自身归档
  s = run(s, { type: 'archive', boardId: childId, value: true }, { type: 'open', boardId: rootId },
    { type: 'open', boardId: soloId });
  const rootEpoch = boardOf(s, rootId).epoch;
  const soloEpoch = boardOf(s, soloId).epoch;
  assert.deepEqual(s.open, [rootId, soloId]);
  assert.equal(s.active, soloId);
  const beforeSpace = structuredClone(s.spaces[0]);
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  assert.equal(s.spaces[0].archived, true);
  assert.equal(isArchived(s, boardOf(s, rootId)), true);
  assert.equal(isArchived(s, boardOf(s, childId)), true);
  assert.equal(isArchived(s, boardOf(s, soloId)), false);
  // 只关闭该空间成员；根台 epoch 更新，自身 archived 仍 false；子台保持自身 archived=true
  assert.deepEqual(s.open, [soloId]);
  assert.equal(s.active, soloId);
  assert.equal(boardOf(s, rootId).archived, false);
  assert.equal(boardOf(s, rootId).epoch, s.revision);
  assert.equal(boardOf(s, childId).archived, true);
  assert.equal(boardOf(s, soloId).epoch, soloEpoch);
  assert.notEqual(boardOf(s, rootId).epoch, rootEpoch);
  // 重复归档 Space：不再关闭、不再改 epoch、不改数据
  const spaceState = structuredClone(s);
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  assert.equal(s.revision, spaceState.revision + 1);
  assert.deepEqual(s.spaces, spaceState.spaces);
  assert.deepEqual(s.boards, spaceState.boards);
  assert.deepEqual(s.open, spaceState.open);
  // 空间归档期冻结：成员打开、新建、绑定、模块操作、成员 archive 自身都拒绝
  rejects(s, { type: 'open', boardId: rootId }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'create', app: notes('new'), spaceId }, /请先恢复空间后再添加/);
  rejects(s, { type: 'bind', spaceId, project: 'X' }, /请先恢复已归档的工作空间/);
  rejects(s, { type: 'bind', boardId: rootId, project: 'X' }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'archive', boardId: rootId, value: true }, /请先恢复或删除整个工作空间/);
  rejects(s, { type: 'archive', boardId: rootId, value: false }, /请先恢复或删除整个工作空间/);
  rejects(s, { type: 'archive', boardId: childId, value: false }, /请先恢复或删除整个工作空间/);
  rejects(s, { type: 'archiveModule', boardId: rootId, key: 'cast', value: true }, /请先恢复已归档的工作台/);
  // 恢复空间：不自动打开任何台；单独归档的子台仍保持归档；根台有效可见
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: false });
  assert.equal(s.spaces[0].archived, false);
  assert.deepEqual(s.open, [soloId]);
  assert.equal(boardOf(s, rootId).archived, false);
  assert.equal(isArchived(s, boardOf(s, rootId)), false);
  assert.equal(boardOf(s, childId).archived, true);
  assert.equal(isArchived(s, boardOf(s, childId)), true);
  assert.equal(isArchived(s, boardOf(s, soloId)), false);
  s = applyCommand(s, { type: 'archiveSpace', spaceId, value: false });
  assert.equal(s.spaces[0].archived, false);
  assert.equal(s.spaces[0].epoch, beforeSpace.epoch);
  // 恢复后可再次打开根台、向空间添加
  s = run(s, { type: 'open', boardId: rootId }, { type: 'create', app: notes('added'), spaceId });
  assert.equal(isArchived(s, boardOf(s, rootId)), false);
});

test('平台模块归档/恢复：保留实例分区与位置、依赖与最后模块拒绝、幂等、对账', () => {
  let s = start(appOf(mod('one'), mod('two'), mod('three')));
  const id = s.active;
  s = applyCommand(s, { type: 'bind', boardId: id, key: 'two', project: 'B' });
  s = run(s, write(s, id, 'two', { text: '第二份' }),
    { type: 'prefs', boardId: id, prefs: { widths: { two: 30, one: 20 } } });
  const twoInstance = boardOf(s, id).instances[1].id;
  const archive = key => ({ type: 'archiveModule', boardId: id, key, value: true });
  const restore = key => ({ type: 'archiveModule', boardId: id, key, value: false });
  // 归档中间模块
  s = applyCommand(s, archive('two'));
  let board = boardOf(s, id);
  assert.deepEqual(board.app.modules.map(m => m.key), ['one', 'three']);
  assert.deepEqual(board.moduleArchive.map(e => [e.key, e.index, e.instanceId]),
    [['two', 1, twoInstance]]);
  assert.equal(board.moduleArchive[0].module.kind, 'notes');
  assert.equal(board.history.length, 1);
  assert.equal(board.history[0].version, 1);
  assert.deepEqual(board.history[0].instanceIds, ['m1_0', twoInstance, 'm1_2']);
  assert.equal(board.version, 2);
  assert.equal(board.retired.length, 1);
  assert.equal(board.retired[0].id, twoInstance);
  assert.equal(board.retired[0].project, 'B');
  assert.deepEqual(board.retired[0].partitions.map(p => p.data), [{ text: '第二份' }]);
  assert.deepEqual(board.prefs.widths, { two: 30, one: 20 });
  assert.equal(readModule(s, id, 'one').data, null);
  // 重复 true：无操作成功，不追加历史、不升 epoch、不改版本
  const frozen = structuredClone(board);
  const revision = s.revision;
  s = applyCommand(s, archive('two'));
  assert.equal(s.revision, revision + 1);
  assert.deepEqual(boardOf(s, id), frozen);
  // 恢复：同 key 同 instanceId、同位置、分区与项目绑定回来，epoch 更新，新增历史版本
  s = applyCommand(s, restore('two'));
  board = boardOf(s, id);
  assert.deepEqual(board.app.modules.map(m => m.key), ['one', 'two', 'three']);
  assert.equal(board.instances[1].id, twoInstance);
  assert.equal(board.instances[1].epoch, s.revision);
  assert.equal(board.instances[1].project, 'B');
  assert.deepEqual(board.instances[1].partitions.map(p => p.data), [{ text: '第二份' }]);
  assert.equal(board.epoch, s.revision);
  assert.deepEqual(board.moduleArchive, []);
  assert.equal(board.version, 3);
  assert.equal(board.history.length, 2);
  assert.equal(board.retired.length, 0);
  assert.equal(readModule(s, id, 'two').data.text, '第二份');
  // 重复 false（已 active）：无操作成功
  const activeAgain = structuredClone(board);
  s = applyCommand(s, restore('two'));
  assert.deepEqual(boardOf(s, id), activeAgain);
  // 不存在/未归档的 key
  rejects(s, archive('missing'), /模块不存在或未归档/);
  rejects(s, restore('missing'), /模块不存在或未归档/);
  // 位置 clamp：归档 three(2)、two(1) 后先恢复 three 到长度 1 的布局
  s = run(s, archive('three'), archive('two'));
  assert.deepEqual(boardOf(s, id).app.modules.map(m => m.key), ['one']);
  s = applyCommand(s, restore('three'));
  assert.deepEqual(boardOf(s, id).app.modules.map(m => m.key), ['one', 'three']);
  s = applyCommand(s, restore('two'));
  assert.deepEqual(boardOf(s, id).app.modules.map(m => m.key), ['one', 'two', 'three']);
  // 最后模块与依赖拒绝
  s = start(notes('only'));
  rejects(s, { type: 'archiveModule', boardId: s.active, key: 'only', value: true }, /至少保留一个模块/);
  s = start(pair);
  rejects(s, { type: 'archiveModule', boardId: s.active, key: 'chapters', value: true }, /仍被其他模块引用/);
  // 归档有来源的模块允许；来源模块随后归档/恢复依赖
  s = start(appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('notes')));
  const bid = s.active;
  s = applyCommand(s, { type: 'archiveModule', boardId: bid, key: 'editor', value: true });
  s = applyCommand(s, { type: 'archiveModule', boardId: bid, key: 'chapters', value: true });
  assert.deepEqual(boardOf(s, bid).app.modules.map(m => m.key), ['notes']);
  rejects(s, { type: 'archiveModule', boardId: bid, key: 'editor', value: false }, /请先恢复来源模块 chapters/);
  s = applyCommand(s, { type: 'archiveModule', boardId: bid, key: 'chapters', value: false });
  s = applyCommand(s, { type: 'archiveModule', boardId: bid, key: 'editor', value: false });
  assert.deepEqual(boardOf(s, bid).app.modules.map(m => m.key), ['chapters', 'editor', 'notes']);
  // 回退到含归档 key 的版本，对账会移除归档项
  s = start(appOf(mod('one'), mod('two'), mod('three')));
  const bid2 = s.active;
  s = applyCommand(s, { type: 'archiveModule', boardId: bid2, key: 'two', value: true });
  s = applyCommand(s, { type: 'rollback', boardId: bid2, version: 1 });
  assert.deepEqual(boardOf(s, bid2).moduleArchive, []);
  assert.deepEqual(boardOf(s, bid2).app.modules.map(m => m.key), ['one', 'two', 'three']);
  // rename 走 revise 对账，不影响归档项
  s = start(appOf(mod('one'), mod('two')));
  const bid3 = s.active;
  s = applyCommand(s, { type: 'archiveModule', boardId: bid3, key: 'two', value: true });
  s = applyCommand(s, { type: 'rename', boardId: bid3, name: '新名字' });
  assert.equal(boardOf(s, bid3).moduleArchive.length, 1);
  assert.equal(boardOf(s, bid3).name, '新名字');
});

test('平台模块彻底删除：历史去 key 重编号、实例分区清理、依赖/最后模块/归档态拒绝', () => {
  let s = start(appOf(mod('notes'), mod('cast'), mod('params', 'params'), mod('chart', 'chart', '曲线', 'params')));
  const id = s.active;
  s = run(s, write(s, id, 'cast', { items: [{ id: 'p1', name: '甲', role: '', bio: '' }], selected: 'p1' }),
    write(s, id, 'params', { base: 100, gain: 10, rate: 20, level: 60 }),
    { type: 'prefs', boardId: id, prefs: { widths: { chart: 25, cast: 35 }, other: 'keep' } });
  const chartInstance = boardOf(s, id).instances[3].id;
  // 归档 chart，再归档 params（chart 的归档项依赖 params）
  s = run(s, { type: 'archiveModule', boardId: id, key: 'chart', value: true },
    { type: 'archiveModule', boardId: id, key: 'params', value: true });
  assert.deepEqual(boardOf(s, id).app.modules.map(m => m.key), ['notes', 'cast']);
  assert.deepEqual(boardOf(s, id).moduleArchive.map(e => e.key), ['chart', 'params']);
  // 归档项之间的依赖：先删 params 被 chart 引用而拒绝
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: id, key: 'params' } }, /仍被以下模块引用.*chart/);
  const castInstance = boardOf(s, id).instances[1].id;
  const paramsInstance = boardOf(s, id).moduleArchive[1].instanceId;
  // 删除归档 chart（不在当前 app）
  s = applyCommand(s, { type: 'purge', target: { kind: 'module', boardId: id, key: 'chart' } });
  let board = boardOf(s, id);
  assert.deepEqual(board.app.modules.map(m => m.key), ['notes', 'cast']);
  assert.deepEqual(board.moduleArchive.map(e => e.key), ['params']);
  // 两个保留历史版本：v1 [notes,cast,params,chart]→[notes,cast,params]；v2 [notes,cast,params]
  assert.equal(board.history.length, 2);
  assert.deepEqual(board.history.map(e => e.version), [1, 2]);
  for (const entry of board.history) {
    assert.deepEqual(entry.app.modules.map(m => m.key), ['notes', 'cast', 'params']);
    assert.ok(!entry.instanceIds.includes(chartInstance));
  }
  assert.equal(board.version, 3);
  assert.deepEqual(board.retired.map(i => i.key), ['params']);
  assert.ok(![...board.instances, ...board.retired].some(i => i.id === chartInstance));
  assert.deepEqual(board.prefs.widths, { cast: 35 });
  assert.equal(board.prefs.other, 'keep');
  assert.equal(board.epoch, s.revision);
  assert.ok(board.instances.every(i => i.epoch === s.revision));
  // 其他模块实例与分区不变
  assert.equal(board.instances.find(i => i.id === castInstance).partitions[0].data.items[0].name, '甲');
  const castData = readModule(s, id, 'cast').data;
  assert.equal(castData.items[0].name, '甲');
  // 再删归档 params
  s = applyCommand(s, { type: 'purge', target: { kind: 'module', boardId: id, key: 'params' } });
  board = boardOf(s, id);
  assert.deepEqual(board.app.modules.map(m => m.key), ['notes', 'cast']);
  assert.deepEqual(board.moduleArchive, []);
  assert.equal(board.history.length, 2);
  for (const entry of board.history) assert.deepEqual(entry.app.modules.map(m => m.key), ['notes', 'cast']);
  assert.equal(board.retired.length, 0);
  assert.equal(board.version, 3);
  assert.ok(![...board.instances, ...board.retired].some(i => i.id === paramsInstance));
  assert.deepEqual(board.prefs.widths, { cast: 35 });
  assert.equal(board.instances.find(i => i.id === castInstance).partitions[0].data.items[0].name, '甲');
  // 不存在的模块
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: id, key: 'missing' } }, /模块不存在/);
  // 活跃模块可直接彻底删除（无需先归档），不额外写归档历史版本
  {
    let direct = start(notes('alpha', 'beta'));
    const directId = direct.active;
    direct = applyCommand(direct, { type: 'revise', boardId: directId, app: notes('alpha', 'beta', 'gamma') });
    direct = applyCommand(direct, { type: 'purge', target: { kind: 'module', boardId: directId, key: 'beta' } });
    const directBoard = boardOf(direct, directId);
    assert.deepEqual(directBoard.app.modules.map(m => m.key), ['alpha', 'gamma']);
    assert.deepEqual(directBoard.history.map(h => [h.version, h.app.modules.map(m => m.key)]), [[1, ['alpha']]]);
    assert.deepEqual(directBoard.moduleArchive, []);
    assert.equal(directBoard.version, 2);
  }
  // 依赖历史版本：active cast 被历史版本中的引用拒绝；删除无依赖的 active notes 重写历史
  s = start(notes('notes'));
  const solo = s.active;
  // 先归档再删最后一个? 归档最后模块被拒；直接删最后一个活动模块也被拒
  rejects(s, { type: 'archiveModule', boardId: solo, key: 'notes', value: true }, /至少保留一个模块/);
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: solo, key: 'notes' } }, /至少保留一个模块/);
  // 历史版本依赖：app [chapters, editor, notes] -> revise 去掉 editor -> purge chapters 被历史 editor 引用拒绝
  s = start(appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('notes')));
  const hid = s.active;
  s = applyCommand(s, { type: 'revise', boardId: hid, app: appOf(mod('chapters', 'chapters', '章节'), mod('notes')) });
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: hid, key: 'chapters' } }, /仍被以下模块引用.*editor/);
  // 归档其他模块后再删 chapters 仍被当前 editor 拒绝
  s = start(pair);
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: s.active, key: 'chapters' } }, /仍被以下模块引用.*editor/);
  // 归档 Board 后禁止模块操作（须先恢复 Board）
  s = start(notes('one', 'two'));
  const arc = s.active;
  s = applyCommand(s, { type: 'archive', boardId: arc, value: true });
  rejects(s, { type: 'archiveModule', boardId: arc, key: 'two', value: true }, /请先恢复已归档的工作台/);
  rejects(s, { type: 'purge', target: { kind: 'module', boardId: arc, key: 'two' } }, /请先恢复已归档的工作台/);
  // 含目标的空历史版本被丢弃，其余版本重编号
  s = applyCommand(emptyState(), { type: 'create', app: appOf(mod('cast', 'cast', '人物')) });
  const single = s.active;
  s = applyCommand(s, { type: 'revise', boardId: single, app: appOf(mod('notes'), mod('cast', 'cast', '人物')) });
  assert.equal(boardOf(s, single).history.length, 1);
  s = applyCommand(s, { type: 'purge', target: { kind: 'module', boardId: single, key: 'cast' } });
  assert.deepEqual(boardOf(s, single).app.modules.map(m => m.key), ['notes']);
  assert.deepEqual(boardOf(s, single).history, []);
  assert.equal(boardOf(s, single).version, 1);
  // 32 模块边界：归档一个再恢复回来
  const many = appOf(...Array.from({ length: 32 }, (_, i) => mod(`m${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + i % 26)}`)));
  const wideKey = many.modules[10].key;
  s = start(many);
  const wide = s.active;
  s = applyCommand(s, { type: 'archiveModule', boardId: wide, key: wideKey, value: true });
  assert.equal(boardOf(s, wide).app.modules.length, 31);
  assert.equal(boardOf(s, wide).moduleArchive.length, 1);
  // 当前 31 + 归档 1 时仍可新增第 32 个当前模块（归档定义不套 32 上限）
  s = applyCommand(s, { type: 'revise', boardId: wide, app: { ...boardOf(s, wide).app, modules: [...boardOf(s, wide).app.modules, mod('newone')] } });
  assert.equal(boardOf(s, wide).app.modules.length, 32);
  assert.equal(boardOf(s, wide).moduleArchive.length, 1);
  validateState(s);
  // 当前 32 + 归档 1：恢复归档模块被明确拒绝，状态不变
  rejects(s, { type: 'archiveModule', boardId: wide, key: wideKey, value: false }, /最多支持 32 个模块/);
  // 彻底删除归档项后当前 32 保持合法，含该 key 的历史版本被重写
  s = applyCommand(s, { type: 'purge', target: { kind: 'module', boardId: wide, key: wideKey } });
  assert.equal(boardOf(s, wide).app.modules.length, 32);
  assert.equal(boardOf(s, wide).app.modules.some(module => module.key === 'newone'), true);
  assert.equal(boardOf(s, wide).app.modules.some(module => module.key === wideKey), false);
  assert.deepEqual(boardOf(s, wide).moduleArchive, []);
  assert.equal(boardOf(s, wide).history.length, 2);
  for (const entry of boardOf(s, wide).history) {
    assert.equal(entry.app.modules.some(module => module.key === wideKey), false);
    assert.equal(entry.app.modules.length, 31);
  }
  // 不新增模块时：归档一个再从归档恢复回 32
  s = start(many);
  const wide2 = s.active;
  s = applyCommand(s, { type: 'archiveModule', boardId: wide2, key: wideKey, value: true });
  s = applyCommand(s, { type: 'archiveModule', boardId: wide2, key: wideKey, value: false });
  assert.equal(boardOf(s, wide2).app.modules.length, 32);
  assert.equal(boardOf(s, wide2).app.modules[10].key, wideKey);
});

test('平台 Board 彻底删除：活跃/已归档皆可、根台与归档空间拒绝、原子清理 open/active/recent', () => {
  let s = start(pair);
  const rootId = s.active, spaceId = s.spaces[0].id;
  s = run(s, { type: 'create', app: notes('child'), spaceId, project: null },
    { type: 'create', app: notes('solo', 'other'), project: 'SoloProject' },
    { type: 'prefs', prefs: { projects: ['A', 'SoloProject'], note: 'keep' } });
  const childId = s.boards[1].id, soloId = s.boards[2].id;
  // 根台禁止直接 purge
  rejects(s, { type: 'purge', target: { kind: 'board', boardId: rootId } }, /组合台随工作空间处理/);
  // 活跃独立台在 open 中：purge 后 open/active/recent 清理，其他台不动
  s = run(s, { type: 'close', boardId: childId }, { type: 'close', boardId: soloId },
    { type: 'open', boardId: rootId }, { type: 'open', boardId: soloId },
    { type: 'favorite', boardId: soloId, value: true });
  assert.deepEqual(s.open, [rootId, soloId]);
  assert.equal(s.active, soloId);
  const soloData = structuredClone(s.boards.find(b => b.id === soloId));
  s = applyCommand(s, { type: 'purge', target: { kind: 'board', boardId: soloId } });
  assert.equal(boardOf(s, soloId), undefined);
  assert.deepEqual(s.open, [rootId]);
  assert.equal(s.active, rootId);
  assert.ok(!s.prefs.recent.includes(soloId));
  assert.ok(!s.boards.some(b => b.id === soloId));
  assert.deepEqual(s.prefs.projects, ['A', 'SoloProject']);
  assert.equal(s.spaces.length, 1);
  assert.equal(boardOf(s, rootId).app.modules.length, 3);
  // 删除后无法通过旧 id 打开/回退/恢复
  rejects(s, { type: 'open', boardId: soloId }, /工作台已不存在/);
  rejects(s, { type: 'archive', boardId: soloId, value: false }, /工作台已不存在/);
  rejects(s, { type: 'purge', target: { kind: 'board', boardId: soloId } }, /工作台已不存在/);
  assert.equal(soloData.favorite, true);
  // 活跃子台 purge（非根），Space 与根台保留
  s = applyCommand(s, { type: 'purge', target: { kind: 'board', boardId: childId } });
  assert.equal(s.boards.some(b => b.id === childId), false);
  assert.equal(s.spaces[0].id, spaceId);
  assert.ok(boardOf(s, rootId));
  assert.ok(!s.open.includes(childId));
  // 归档空间内成员不允许单台 purge；空间归档后只能整空间删
  s = run(s, { type: 'create', app: notes('kid'), spaceId },
    { type: 'archiveSpace', spaceId, value: true });
  const kidId = s.boards.find(b => b.name === '测试台' && b.spaceId === spaceId && b.id !== rootId).id;
  rejects(s, { type: 'purge', target: { kind: 'board', boardId: kidId } }, /请先恢复或删除整个工作空间/);
  rejects(s, { type: 'purge', target: { kind: 'board', boardId: rootId } }, /组合台随工作空间处理/);
  // 已归档独立台可直接 purge（无需恢复）
  s = applyCommand(s, { type: 'create', app: notes('toArchive'), project: null });
  const archivedId = s.active;
  s = applyCommand(s, { type: 'archive', boardId: archivedId, value: true });
  const revBefore = s.revision;
  s = applyCommand(s, { type: 'purge', target: { kind: 'board', boardId: archivedId } });
  assert.equal(s.revision, revBefore + 1);
  assert.equal(s.boards.some(b => b.id === archivedId), false);
  assert.ok(!s.prefs.recent.includes(archivedId));
});

test('平台 Space 彻底删除：活跃/已归档皆可，级联根台与全部子台，保留其他空间与独立台', () => {
  let s = start(pair);
  const root1 = s.active, space1 = s.spaces[0].id;
  s = run(s, { type: 'create', app: notes('c1'), spaceId: space1, project: null },
    { type: 'create', app: notes('c2'), spaceId: space1, project: null },
    { type: 'createSpace', app: notes('otherSpace'), project: 'P2' },
    { type: 'create', app: notes('solo'), project: null },
    { type: 'prefs', prefs: { projects: ['A', 'P2'] } });
  const space2 = s.spaces[1].id, root2 = s.spaces[1].boardId, soloId = s.boards.at(-1).id;
  const members1 = s.boards.filter(b => b.spaceId === space1).map(b => b.id);
  assert.equal(members1.length, 3);
  // 活跃空间（根台在 open 且 active）直接 purge
  s = run(s, { type: 'close', boardId: soloId }, { type: 'open', boardId: root2 }, { type: 'open', boardId: root1 });
  assert.equal(s.active, root1);
  s = applyCommand(s, { type: 'purge', target: { kind: 'space', spaceId: space1 } });
  assert.ok(!s.spaces.some(space => space.id === space1));
  assert.ok(!s.boards.some(b => members1.includes(b.id)));
  assert.deepEqual(s.open, [root2]);
  assert.equal(s.active, root2);
  for (const id of members1) assert.ok(!s.prefs.recent.includes(id));
  assert.ok(boardOf(s, root2));
  assert.ok(boardOf(s, soloId));
  assert.deepEqual(s.prefs.projects, ['A', 'P2']);
  // 已归档空间整空间 purge：删除自身已归档的子台与根台
  s = run(s, { type: 'create', app: notes('z'), spaceId: space2, project: null },
    { type: 'archiveSpace', spaceId: space2, value: true });
  const members2 = s.boards.filter(b => b.spaceId === space2).map(b => b.id);
  assert.equal(members2.length, 2);
  s = applyCommand(s, { type: 'purge', target: { kind: 'space', spaceId: space2 } });
  assert.equal(s.spaces.length, 0);
  assert.ok(!s.boards.some(b => members2.includes(b.id)));
  assert.deepEqual(s.boards.map(b => b.id), [soloId]);
  assert.deepEqual(s.open, []);
  assert.equal(s.active, null);
  rejects(s, { type: 'purge', target: { kind: 'space', spaceId: space2 } }, /空间已不存在/);
});

test('命令形状封闭、旧 state 兼容与新增校验不变量', () => {
  let s = start(pair);
  const id = s.active, spaceId = s.spaces[0].id;
  // 旧 state：无 space.archived、无 board.moduleArchive，validateState 通过；首次生命周期写补全
  assert.equal(Object.hasOwn(s.spaces[0], 'archived'), false);
  assert.equal(Object.hasOwn(boardOf(s, id), 'moduleArchive'), false);
  validateState(s);
  const archivedSpace = applyCommand(s, { type: 'archiveSpace', spaceId, value: true });
  validateState(archivedSpace);
  assert.equal(archivedSpace.spaces[0].archived, true);
  const restored = applyCommand(archivedSpace, { type: 'archiveSpace', spaceId, value: false });
  const withArchive = applyCommand(restored, { type: 'archiveModule', boardId: id, key: 'cast', value: true });
  validateState(withArchive);
  assert.ok(Array.isArray(boardOf(withArchive, id).moduleArchive));
  // 形状封闭
  for (const command of [
    { type: 'archiveSpace', spaceId, value: 'yes' }, { type: 'archiveSpace', spaceId, value: true, extra: 1 },
    { type: 'archiveSpace', value: true },
    { type: 'archiveModule', boardId: id, key: 'notes', value: true, extra: 1 },
    { type: 'archiveModule', boardId: id, key: 'notes', value: 1 },
    { type: 'archive', boardId: id, value: 'true' },
    { type: 'archive', boardId: id, value: true, spaceId },
    { type: 'purge' }, { type: 'purge', target: null }, { type: 'purge', target: [] },
    { type: 'purge', target: { kind: 'board' } }, { type: 'purge', target: { kind: 'board', boardId: id, extra: 1 } },
    { type: 'purge', target: { kind: 'space' } }, { type: 'purge', target: { kind: 'module', boardId: id } },
    { type: 'purge', target: { kind: 'unknown', boardId: id } },
  ]) rejects(s, command);
  // 校验：Space.archived 必须布尔；open 不能含有效归档成员；moduleArchive 严格
  const bad = patch => { const copy = structuredClone(s); patch(copy); assert.throws(() => validateState(copy)); };
  bad(state => { state.spaces[0].archived = 'yes'; });
  bad(state => { state.spaces[0].archived = true; }); // open 含已归档空间成员
  let archivedModule;
  {
    const base = applyCommand(s, { type: 'archiveModule', boardId: id, key: 'cast', value: true });
    archivedModule = base;
  }
  const entry = archivedModule.boards[0].moduleArchive[0];
  const badArchive = patch => {
    const copy = structuredClone(archivedModule);
    patch(copy);
    assert.throws(() => validateState(copy));
  };
  badArchive(state => { state.boards[0].moduleArchive = {}; });
  badArchive(state => { state.boards[0].moduleArchive.push(structuredClone(entry)); }); // 重复 key
  badArchive(state => { state.boards[0].moduleArchive[0].index = 33; });
  badArchive(state => { state.boards[0].moduleArchive[0].index = -1; });
  badArchive(state => { state.boards[0].moduleArchive[0].index = 1.5; });
  badArchive(state => { state.boards[0].moduleArchive[0].instanceId = state.boards[0].instances[0].id; }); // 当前实例
  badArchive(state => { state.boards[0].moduleArchive[0].instanceId = 'm1_999'; });
  badArchive(state => { state.boards[0].moduleArchive[0].key = 'notes'; state.boards[0].moduleArchive[0].module.key = 'notes'; });
  badArchive(state => { state.boards[0].moduleArchive[0].key = 'other'; state.boards[0].moduleArchive[0].module.key = 'other'; });
  badArchive(state => { state.boards[0].moduleArchive[0].module = { key: 'cast', kind: 'notes', title: 'cast' }; }); // kind 不符实例
  badArchive(state => { delete state.boards[0].moduleArchive[0].module.title; });
  badArchive(state => { state.boards[0].moduleArchive[0].extra = true; });
  badArchive(state => { state.boards[0].moduleArchive.push({ ...structuredClone(entry), key: 'editor', module: { ...entry.module, key: 'editor' } }); });
});

test('affectedBoardIds 返回生命周期命令涉及的工作台，取消旧升级任务用', () => {
  let s = start(pair);
  const root = s.active, spaceId = s.spaces[0].id;
  s = run(s, { type: 'create', app: notes('child'), spaceId, project: null },
    { type: 'create', app: notes('solo') });
  const child = s.boards[1].id, solo = s.boards[2].id;
  assert.deepEqual(affectedBoardIds(s, { type: 'archive', boardId: solo }), [solo]);
  assert.deepEqual(affectedBoardIds(s, { type: 'archiveModule', boardId: solo, key: 'notes', value: true }), [solo]);
  assert.deepEqual(affectedBoardIds(s, { type: 'archiveSpace', spaceId, value: true }), [root, child]);
  assert.deepEqual(affectedBoardIds(s, { type: 'purge', target: { kind: 'board', boardId: solo } }), [solo]);
  assert.deepEqual(affectedBoardIds(s, { type: 'purge', target: { kind: 'module', boardId: solo, key: 'notes' } }), [solo]);
  assert.deepEqual(affectedBoardIds(s, { type: 'purge', target: { kind: 'space', spaceId } }), [root, child]);
  assert.deepEqual(affectedBoardIds(s, { type: 'open', boardId: solo }), []);
  assert.deepEqual(affectedBoardIds(s, { type: 'favorite', boardId: solo, value: true }), []);
  assert.deepEqual(affectedBoardIds(s, null), []);
});

test('状态逐字不变：失败命令不污染状态；归档与删除互不混淆、状态上限校验', () => {
  let s = applyCommand(emptyState(), { type: 'create', project: 'A',
    app: appOf(mod('chapters', 'chapters', '章节'), mod('editor', 'editor', '正文', 'chapters'), mod('notes')) });
  const id = s.active;
  s = run(s, { type: 'archiveModule', boardId: id, key: 'editor', value: true });
  const snapshot = structuredClone(s);
  for (const command of [
    { type: 'archiveModule', boardId: id, key: 'editor', value: true },
    { type: 'purge', target: { kind: 'module', boardId: id, key: 'chapters' } },
    { type: 'archiveModule', boardId: id, key: 'missing', value: false },
  ]) {
    if (command.type === 'archiveModule' && command.key === 'editor') {
      // 重复 true 是成功无操作，另测
      continue;
    }
    rejects(s, command);
  }
  assert.deepEqual(s, snapshot);
  // 归档不会删除数据或历史；purge 后旧 revision 不可能被带墓碑找回
  const purged = applyCommand(s, { type: 'purge', target: { kind: 'board', boardId: id } });
  assert.equal(purged.boards.length, 0);
  assert.equal(purged.spaces.length, 0);
  assert.equal(JSON.stringify(purged).includes('chapters'), false);
  // 大状态：删除后释放容量可继续写入
  let big = start(notes('notes', 'other'));
  const bid = big.active;
  big = applyCommand(big, { type: 'create', app: notes('second') });
  const second = big.active;
  big = applyCommand(big, { type: 'close', boardId: second });
  big = run(big, { type: 'prefs', boardId: bid, prefs: { blob: '鲸'.repeat(100000) } });
  validateState(big);
  const freed = applyCommand(big, { type: 'purge', target: { kind: 'board', boardId: second } });
  validateState(freed);
  assert.equal(boardOf(freed, bid).prefs.blob.length, 100000);
});
