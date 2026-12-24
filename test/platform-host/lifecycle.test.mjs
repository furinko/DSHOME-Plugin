import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState, affectedBoardIds } from '../../src/dshome/platform/core/index.mjs';
import { createCatalog, applyPlatform } from '../../src/dshome/platform/host.mjs';
import { createApi } from '../../src/dshome/platform/bridge.mjs';

const app = name => ({ name, modules: [{ key: 'notes', kind: 'notes', title: '便笺' }] });

function facility(initial, { putFailure = false } = {}) {
  let durable = initial;
  let puts = 0;
  return {
    async open() {
      return {
        table() {
          return {
            get() { return durable; },
            async put(key, value) {
              puts++;
              durable = structuredClone(value);
              if (putFailure) throw Error('unknown');
            },
          };
        },
        close() {},
      };
    },
    get durable() { return durable; },
    get puts() { return puts; },
  };
}

test('平台目录在写入成功后回调生命周期命令，put 失败/未授权不回调', async () => {
  const calls = [];
  const store = facility(emptyState());
  const catalog = createCatalog(store, (state, command) => calls.push({ revision: state.revision, command: structuredClone(command) }));
  const dispatch = (command, expectedRevision) => catalog.run({ action: 'dispatch', command, expectedRevision }, () => true);
  const created = await dispatch({ type: 'createSpace', app: app('根'), project: 'A' }, 0);
  assert.equal(created.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].revision, 0);
  const rootId = created.state.active, spaceId = created.state.spaces[0].id;
  const child = await dispatch({ type: 'create', app: app('子'), spaceId }, 1);
  assert.equal(child.ok, true);
  const childId = child.state.active;
  // 回调收到命令前状态：可以直接枚举该空间的根与全部成员
  await dispatch({ type: 'archiveSpace', spaceId, value: true }, 2);
  const affected = calls.at(-1);
  assert.deepEqual(affected.command, { type: 'archiveSpace', spaceId, value: true });
  assert.equal(affected.revision, 2);
  const before = applyCommand(emptyState(), { type: 'createSpace', app: app('根'), project: 'A' });
  const before2 = applyCommand(before, { type: 'create', app: app('子'), spaceId });
  assert.deepEqual(affectedBoardIds(before2, affected.command), [rootId, childId]);
  // 失败 put：uncertain，不回调
  const failing = facility(store.durable, { putFailure: true });
  const failingCatalog = createCatalog(failing, () => calls.push({ failed: true }));
  const count = calls.length;
  const result = await failingCatalog.run({ action: 'dispatch', expectedRevision: 3,
    command: { type: 'favorite', boardId: rootId, value: true } }, () => true);
  assert.equal(result.code, 'uncertain');
  assert.equal(calls.length, count);
  // 未授权不写入也不回调
  const denied = await catalog.run({ action: 'dispatch', expectedRevision: 3,
    command: { type: 'favorite', boardId: rootId, value: true } }, () => false);
  assert.equal(denied.ok, false);
  assert.equal(calls.length, count);
  await catalog.close();
  await failingCatalog.close();
});

test('PlatformService dispatch 成功后 best-effort 调 studio.cancelLegacy(ids)，失败不影响结果', async () => {
  let durable = emptyState();
  let cleanup, activeService;
  const studio = { calls: [], fail: null, loadOptions: null };
  const peerSignal = new AbortController().signal;
  const ctx = {
    provide(name, value) { if (name === 'dshomePlatform') activeService = value; },
    typert: { register() {} },
    inject(deps, fn) {
      fn({
        storageDomain: { async open() {
          return { table() { return { get() { return durable; }, put(key, value) { durable = structuredClone(value); } }; }, close() {} };
        } },
        effect(fn2) { cleanup = fn2(); },
      });
    },
    invocation: { peer: { principal: { kind: 'owner' }, signal: peerSignal } },
  };
  const createStudioHost = (child, options) => {
    studio.loadOptions = options;
    return {
      cancelLegacy(ids) {
        studio.calls.push([...ids]);
        if (studio.fail === 'throw') throw Error('studio unavailable');
        if (studio.fail === 'reject') return Promise.reject(Error('studio unavailable'));
        return undefined;
      },
      dispose() { return Promise.resolve(); },
      revoke() {},
    };
  };
  applyPlatform(ctx, createStudioHost);
  assert.ok(activeService);
  const run = (command, expectedRevision) => activeService.run(
    { action: 'dispatch', command, expectedRevision }, new AbortController().signal);
  const rev0 = await run({ type: 'createSpace', app: app('根'), project: 'A' }, 0);
  assert.equal(rev0.ok, true);
  const rootId = rev0.state.active, spaceId = rev0.state.spaces[0].id;
  const rev1 = await run({ type: 'create', app: app('子'), spaceId }, 1);
  assert.equal(rev1.ok, true);
  const childId = rev1.state.active;
  assert.equal(studio.calls.length, 0);
  const rev2 = await run({ type: 'archiveSpace', spaceId, value: true }, 2);
  assert.equal(rev2.ok, true);
  assert.deepEqual(studio.calls.at(-1), [rootId, childId]);
  // cancelLegacy 抛错/拒绝不影响 dispatch 成功，也不阻断事务
  studio.fail = 'throw';
  const rev3 = await run({ type: 'archiveSpace', spaceId, value: false }, 3);
  assert.equal(rev3.ok, true);
  studio.fail = 'throw';
  const rev4 = await run({ type: 'purge', target: { kind: 'board', boardId: childId } }, 4);
  assert.equal(rev4.ok, true);
  assert.equal(rev4.state.boards.some(board => board.id === childId), false);
  assert.deepEqual(studio.calls.at(-1), [childId]);
  studio.fail = 'reject';
  const rev5 = await run({ type: 'purge', target: { kind: 'space', spaceId } }, 5);
  assert.equal(rev5.ok, true);
  assert.deepEqual(studio.calls.at(-1), [rootId]);
  assert.equal(rev5.state.boards.length, 0);
  // 非生命周期命令不调用 cancelLegacy
  const rev6 = await run({ type: 'create', app: app('新台'), project: null }, 6);
  assert.equal(rev6.ok, true);
  const count = studio.calls.length;
  await run({ type: 'favorite', boardId: rev6.state.active, value: true }, 7);
  assert.equal(studio.calls.length, count);
  // 业务规则拒绝（invalid）返回 invalid，不调用 cancelLegacy
  const count2 = studio.calls.length;
  const invalid = await run({ type: 'purge', target: { kind: 'module', boardId: rev6.state.active, key: 'missing' } }, 8);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid');
  assert.equal(studio.calls.length, count2);
  // loadLegacy 选项仍能读取最新状态（升级路径使用）
  assert.equal(typeof studio.loadOptions.loadLegacy, 'function');
  const legacy = await studio.loadOptions.loadLegacy(new AbortController().signal);
  assert.equal(legacy.revision, 8);
  await cleanup?.();
});

test('bridge.isDirty(key) 只读返回布尔，不影响 setDirty/close', () => {
  const generation = { getSnapshot: () => ({}), subscribe: () => () => {} };
  const { api, dispose } = createApi({ connection: { generation } });
  assert.equal(api.isDirty('modules:b1'), false);
  api.setDirty('modules:b1', true);
  assert.equal(api.isDirty('modules:b1'), true);
  assert.equal(api.isDirty('record:b1'), false);
  assert.equal(api.isDirty('center:queue'), false);
  api.setDirty('modules:b1', false);
  assert.equal(api.isDirty('modules:b1'), false);
  api.setDirty('record:b1', true);
  dispose();
  assert.equal(api.isDirty('record:b1'), false);
});
