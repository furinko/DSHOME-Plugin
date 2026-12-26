import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { trialData } from '../../src/dshome/platform/studio/scenarios/model.mjs';
import { create, edit, latest, memory } from './fixtures.mjs';

const stale = { code: 'STALE' };
const invalid = { code: 'INVALID' };
const list = board => ({ action:'scenarios', id:board.id });
const scenario = (name = '价格假设') => ({ id:randomUUID(), version:0, name, baselineRevision:1,
  deltas:[{table:'prices',id:'one',field:'value',value:8}] });
const save = (board, item) => ({ action:'saveScenario', id:board.id, expectedRevision:board.revision, scenario:item });
const remove = (board, item) => ({ action:'deleteScenario', id:board.id, expectedRevision:board.revision, scenarioId:item.id, version:item.version });

test('named deltas remain local to one board and one immutable baseline; edits and deletes use independent CAS', async () => {
  const db = memory(), store = createStore(db);
  const a = await store.run(create()), other = await store.run(create(undefined, 'b'));
  const before = structuredClone(db.manifests), pages = structuredClone(db.chunks);
  const item = scenario();
  const first = (await store.run(save(a,item))).scenarios[0];
  assert.deepEqual(first,{...item,version:1});
  assert.deepEqual(await store.run(list(other)),{scenarios:[]});
  await assert.rejects(store.run(save(a,item)),stale);
  await assert.rejects(store.run(save(a,scenario())),invalid);
  const updates = await Promise.allSettled(['试算 A','试算 B'].map(name => store.run(save(a,{...first,name}))));
  assert.deepEqual(updates.map(x => x.status), ['fulfilled','rejected']);
  assert.equal(updates[1].reason.code,'STALE');
  assert.deepEqual(db.manifests,before);
  assert.deepEqual(db.chunks,pages);
  assert.deepEqual(await store.run(latest(a.id)),a);
  const b = await store.run(edit(a));
  const current = (await createStore(db).run(list(b))).scenarios[0];
  assert.equal(current.version,2);
  assert.equal(current.baselineRevision,1);
  assert.deepEqual(trialData(a,current).prices.map(row => row.value),[8,10]);
  assert.throws(() => trialData(b,current),stale);
  await assert.rejects(store.run(save(b,{...current,baselineRevision:2})),stale);
  await assert.rejects(store.run(remove(a,current)),stale);
  await assert.rejects(store.run(remove(b,first)),stale);
  assert.deepEqual(await store.run(remove(b,current)),{scenarios:[]});
  await assert.rejects(store.run(save(b,{...item,baselineRevision:2})),stale);
  assert.deepEqual(await store.run(latest(a.id)),b);
});

test('UUID case cannot fork an active scenario or revive its deletion tombstone', async () => {
  const store = createStore(memory()), board = await store.run(create());
  const item = {...scenario(),id:'39a60c51-1af5-405e-8602-47039eee282f'};
  const alias = {...item,id:item.id.toUpperCase(),name:'重放'};
  const saved = (await store.run(save(board,item))).scenarios[0];
  await assert.rejects(store.run(save(board,alias)),stale);
  await store.run(remove(board,saved));
  await assert.rejects(store.run(save(board,alias)),stale);
  assert.deepEqual(await store.run(list(board)),{scenarios:[]});
});

test('reject arbitrary effects, formula writes, invalid names, non-deltas and excess scenarios', async () => {
  const store = createStore(memory()), a = await store.run(create()), item = scenario();
  const delta = item.deltas[0];
  for (const patch of [{ name:'   ' },{ name:'x'.repeat(65) },{ id:'not-a-uuid' },{ data:a.data },{ deltas:[] },
    { deltas:[delta,delta] },{ deltas:Array(101).fill(delta) },{ deltas:[{...delta,value:5}] },{ deltas:[{...delta,value:null}] },
    { deltas:[{...delta,field:'result'}] },{ deltas:[{...delta,id:'missing'}] },{ deltas:[{...delta,type:'run'}] }]) {
    await assert.rejects(store.run(save(a,{...item,...patch})),invalid);
  }
  for (let n = 0; n < 20; n++) await store.run(save(a,scenario('s' + n)));
  await assert.rejects(store.run(save(a,scenario())),{ code:'CAPACITY' });
  assert.equal((await store.run(list(a))).scenarios.length,20);
});

test('a silently ignored scenario write cannot report success', async () => {
  const db = memory(), store = createStore(db), board = await store.run(create());
  db.experiments.set = () => false;
  await assert.rejects(store.run(save(board, scenario())), { code: 'UNCERTAIN' });
  assert.deepEqual(await store.run(list(board)), { scenarios: [] });
  assert.deepEqual(await store.run(latest(board.id)), board);
});

test('ambiguous scenario commit can be checked by list after reopening; no blind replay', async () => {
  const db = memory(), store = createStore(db), a = await store.run(create()), item = scenario();
  db.after = name => { if (name === 'experiments') throw Error('dropped'); };
  await assert.rejects(store.run(save(a,item)),{code:'UNCERTAIN'});
  assert.equal(db.opened.size,0);
  const fresh = createStore(db);
  assert.deepEqual(await fresh.run(list(a)),{scenarios:[{...item,version:1}]});
  await assert.rejects(fresh.run(save(a,item)),stale);
  await assert.rejects(fresh.run(list(a),() => false),{code:'DENIED'});
  assert.deepEqual(await fresh.run(latest(a.id)),a);
});
