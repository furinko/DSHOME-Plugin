import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore, prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { resolveRefresh } from '../../src/dshome/platform/studio/store/resolve.mjs';
import { evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { create, edit, initial, latest, memory, preview, receipt } from './fixtures.mjs';

const commit = (diff, resolutions = {}) => ({ ...diff, action:'refresh', requestId:'update-1', resolutions });
const change = (id, value) => ({ type:'edit', table:'prices', id, field:'value', value });
const next = () => [{ _id:'y', ore:'y', value:20 }, { _id:'x', ore:'x', value:7 }];
const invalid = { code:'INVALID' }, stale = { code:'STALE' }, denied = { code:'DENIED' };

test('isolated creation, no ticket persistence, canonical receipt, offline reopen and complete historical restore', async () => {
  const db = memory(), store = createStore(db);
  assert.deepEqual(await store.run({action:'list'}), []);
  const cmd = create(), a = await store.run(cmd);
  assert.notEqual(a.base, a.data);
  assert.equal(JSON.stringify(a).includes('private-ticket'), false);
  assert.equal(a.bindings.prices.path, 'config/prices.xlsx');
  assert.equal(a.evidence[0].line, 42);
  assert.deepEqual(await store.run({requestId:cmd.requestId, action:'create', draft:cmd.draft, project:'pA'}), a);
  await assert.rejects(store.run({...cmd, project:'other'}), stale);
  const b = await store.run(edit(a));
  assert.equal(evaluate(b.definition,b.data).rows.prices[0].result,14);
  assert.equal(b.base.prices[0].value,5);
  b.data.prices[0].value = 100;
  await store.close();
  await assert.rejects(store.run(latest(a.id)), denied);
  const fresh = createStore(db);
  assert.equal((await fresh.run(receipt('edit-1'))).data.prices[0].value,6);
  assert.deepEqual(await fresh.run(receipt('create-1')),a);
  assert.deepEqual(await fresh.run({...latest(a.id), revision:1}),a);
  const c = await fresh.run({ action:'restore', id:a.id, requestId:'restore-1',expectedRevision:2, revision:1 });
  assert.deepEqual(c.data,a.data);
  assert.deepEqual(c.bindings,a.bindings);
  assert.deepEqual((await fresh.run({action:'history',id:a.id})).map(x => x.revision),[3,2,1]);
  assert.equal((await fresh.run({action:'list'}))[0].revision,3);
  assert.equal(db.opened.size,0);
});

test('competing Host instances serialize compare-and-publish, actions fail atomically, queued inputs snapshotted', async () => {
  const db = memory(), a = createStore(db), b = createStore(db);
  const c = create(), getting = a.run(c);
  c.draft.data.prices[0].value = -100;
  const board = await getting;
  assert.equal(board.data.prices[0].value,5);
  const bad = {...edit(board),actions:[change('one',7),{...change('two',1),field:'result'}]};
  await assert.rejects(a.run(bad), invalid);
  assert.deepEqual(await b.run(latest(board.id)),board);
  const results = await Promise.allSettled([a.run(edit(board)), b.run(edit(board,7,'other'))]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled','rejected']);
  assert.equal(results[1].reason.code,'STALE');
  assert.equal(await b.run(receipt('other')),null);
});

test('source row order, three-way field merge, view/commit parity and two consecutive refreshes', async () => {
  const store = createStore(memory()), board = await store.run(create());
  const changed = await store.run({...edit(board),actions:[change('one',6),{type:'edit',table:'notes',id:'a',field:'memo',value:'保留'}]});
  const r = preview(changed,next());
  r.draft.checks = [];
  const diff = await store.run(r);
  assert.equal(diff.conflicts.length,1);
  assert.deepEqual(diff.conflicts[0],{kind:'edit',table:'prices',id:'one',field:'value',base:5,local:6,source:7,conflictId:'c1'});
  assert.deepEqual(diff.data.prices.map(x => x.value),[20,6]);
  assert.deepEqual(resolveRefresh(diff,{c1:'source'}).prices.map(x => x.value),[20,7]);
  await assert.rejects(store.run(commit(r)),stale);
  await assert.rejects(store.run(commit(r,{c1:'other'})),stale);
  await assert.rejects(store.run(commit(r,{c1:'local',c2:'source'})),stale);
  const saved = await store.run(commit(r,{c1:'local'}));
  assert.deepEqual(saved.data,diff.data);
  assert.deepEqual(saved.base,diff.base);
  assert.equal(saved.base.prices[1]._id,'one');
  assert.equal(saved.base.prices[1].value,7);
  assert.equal(saved.data.notes[0].memo,'保留');
  assert.equal(saved.bindings.prices.version,'v2');
  assert.deepEqual(saved.checks,[]);
  const unchanged = await store.run(preview(saved,next()));
  assert.deepEqual(unchanged.changes,[]);
  assert.equal(unchanged.data.prices[1].value,6);
});

test('delete vs edit from either side, local-only rows and independent addition colliding keys', async () => {
  const store = createStore(memory()), a = await store.run(create());
  const b = await store.run({...edit(a),actions:[change('one',9),{type:'remove',table:'prices',id:'two'},
    {type:'add',table:'prices',id:'z',values:{ore:'z',value:3}},{type:'add',table:'prices',id:'keep',values:{ore:'keep',value:2}}]});
  const r = preview(b,[{_id:'y',ore:'y',value:11},{_id:'zzz',ore:'z',value:5},{_id:'one',ore:'new',value:0}]);
  const diff = await store.run(r);
  assert.deepEqual(diff.conflicts.map(c => c.kind),['edit','add','remove']);
  assert.deepEqual(diff.data.prices.map(row => row.ore),['z','new','x','keep']);
  const choices = {c1:'source',c2:'source',c3:'source'};
  const saved = await store.run(commit(r,choices));
  assert.deepEqual(saved.data,resolveRefresh(diff,choices));
  assert.equal(saved.data.prices.find(row => row.ore === 'new').value,0);
  assert.deepEqual(saved.data.prices.map(row => row._id),['two','z','new_1','keep']);
  assert.equal(saved.base.prices[0]._id,'two');
});

test('refresh refuses absent or changed identities, changed mappings, duplicate keys, but accepts singleton', async () => {
  const store = createStore(memory());
  const draft = initial(); delete draft.definition.tables[0].primary;
  const a = await store.run(create(draft));
  await assert.rejects(store.run({...preview(a,next()),draft}),invalid);
  const b = await store.run(create(initial(),'second'));
  const mismatch = preview(b,next()); mismatch.draft.bindings.prices.sheet = 'other';
  await assert.rejects(store.run(mismatch),invalid);
  await assert.rejects(store.run(preview(b,[next()[0],{...next()[0],_id:'unique'}])),invalid);
  const c = await store.run({...edit(b),actions:[{...change('one','changed'),field:'ore'}]});
  await assert.rejects(store.run(preview(c,next())),invalid);
  draft.definition.tables[0].singleton = true;
  draft.data.prices.pop(); draft.bindings.prices.count = 1;
  const d = await store.run(create(draft,'singleton'));
  draft.data.prices[0].value = null;
  assert.equal((await store.run({...preview(d,[]),draft})).data.prices[0].value,null);
});

test('structural revision preserves overrides, source coordinates and local deletions; no arbitrary data replacement', async () => {
  const store = createStore(memory()), a = await store.run(create());
  const b = await store.run({...edit(a),actions:[change('one',9),{type:'remove',table:'prices',id:'two'}]});
  const proposal = initial();
  proposal.definition.name = '修订';
  proposal.definition.tables[0].fields.push({key:'detail',label:'详情',type:'text'});
  proposal.data.prices[0].value = 30; proposal.data.prices[0].detail = '新增';
  const draft = prepareRevision(b,proposal);
  const c = await store.run({action:'revise',id:b.id,expectedRevision:2,requestId:'revise',draft});
  assert.deepEqual(prepareRevision(b,proposal,{withBase:true}).base,c.base);
  assert.deepEqual(c.data,draft.data);
  assert.equal(c.data.prices.length,1);
  assert.equal(c.data.prices[0].value,9);
  assert.equal(c.data.prices[0].detail,'新增');
  assert.equal(c.base.prices.length,2);
  assert.equal(c.base.prices[0].value,5);
  assert.deepEqual(c.bindings,b.bindings);
  const restored = await store.run({action:'restore',id:c.id,revision:1,expectedRevision:3,requestId:'restore'});
  assert.deepEqual(restored.definition,a.definition);
  assert.deepEqual(restored.data,a.data);
});

test('bound columns cannot silently change unit, source type, primary or singleton identity', async () => {
  const store = createStore(memory());
  const d = initial();
  d.definition.tables[0].fields[1].unit = 'kg';
  d.definition.tables[0].fields[2].formula = 'value * 3';
  const a = await store.run(create(d));
  const b = await store.run(edit(a));
  for (const mutate of [t => t.fields[1].unit = 'g', t => delete t.primary, t => t.fields[0].type = 'longtext']) {
    const draft = structuredClone(d);
    mutate(draft.definition.tables[0]);
    assert.throws(() => prepareRevision(b,draft), invalid);
    await assert.rejects(store.run({action:'revise',id:a.id,expectedRevision:2,draft,requestId:'reinterpret'}), invalid);
  }
  assert.deepEqual(await store.run(latest(a.id)),b);
});

test('first binding accepts only an unbound table with both live rows and original snapshot empty', async () => {
  const store = createStore(memory()), blank = initial();
  blank.bindings = {}; blank.data.prices = [];
  const empty = await store.run(create(blank));
  const draft = prepareRevision(empty,initial());
  const filled = await store.run({action:'revise',id:empty.id,expectedRevision:1,draft,requestId:'first-bind'});
  assert.deepEqual(filled.data.prices,initial().data.prices);
  assert.deepEqual(filled.base.prices,filled.data.prices);
  assert.equal(filled.bindings.prices.version,'v1');
  const occupied = initial(); occupied.bindings = {};
  const b = await store.run(create(occupied,'occupied'));
  assert.throws(() => prepareRevision(b,initial()),invalid);
  const removed = await store.run({...edit(b),actions:b.data.prices.map(row => ({type:'remove',table:'prices',id:row._id}))});
  assert.equal(removed.data.prices.length,0);
  await assert.rejects(store.run({action:'revise',id:b.id,expectedRevision:2,draft,requestId:'replace'}),invalid);
});

test('new bindings cannot mix snapshots of an existing file across sheets or rule citations', async () => {
  const store = createStore(memory()), draft = initial();
  draft.data.notes = [];
  const board = await store.run(create(draft));
  const proposal = initial();
  const binding = proposal.bindings.prices;
  proposal.bindings = {notes:{path:binding.path,version:'v2',sheet:'Other',fields:{memo:'备注'},count:1}};
  const mixed = {code:'STALE',message:/先刷新/};
  assert.throws(() => prepareRevision(board,proposal),mixed);
  await assert.rejects(store.run({action:'revise',id:board.id,expectedRevision:1,requestId:'mixed',draft:proposal}),mixed);
  if (process.platform === 'win32') {
    proposal.bindings.notes.path = binding.path.toUpperCase();
    assert.throws(() => prepareRevision(board,proposal),mixed);
  }
  proposal.bindings.notes.path = board.evidence[0].path;
  assert.throws(() => prepareRevision(board,proposal),mixed);
  proposal.bindings.notes.path = binding.path;
  proposal.bindings.notes.version = binding.version;
  const valid = prepareRevision(board,proposal);
  assert.equal(valid.bindings.notes.version,valid.bindings.prices.version);
  assert.deepEqual(await store.run(latest(board.id)),board);
});

test('lost acknowledgements before/after publish are resolved through receipt; incomplete stage is invisible and reclaimed', async () => {
  for (const point of ['before','after']) {
    const db = memory(), store = createStore(db);
    db[point] = (table, key, value) => { if (table === 'manifests' && !value.pending.length) throw Error('private/path'); };
    await assert.rejects(store.run(create()),{code:'UNCERTAIN'});
    assert.equal(db.opened.size,0);
    delete db[point];
    const acknowledged = await store.run(receipt('create-1'));
    assert.equal(!!acknowledged,point === 'after');
    if (!acknowledged) {
      assert.deepEqual(await store.run({action:'list'}),[]);
      const staged = [...db.chunks.keys()];
      assert.ok(staged.length > 0);
      const published = await store.run(create(initial(),'retry'));
      assert.ok(staged.some(id => !db.chunks.has(id)));
      assert.deepEqual(await store.run(latest(published.id)),published);
    }
  }
});

for (const phase of ['staging', 'chunk', 'publication']) {
  test(`a silently ignored ${phase} write leaves the old board readable and no new receipt`, async () => {
    const db = memory(), store = createStore(db);
    const board = await store.run(create()), command = edit(board);
    db.before = (table, key, value) => {
      const step = table === 'chunks' ? 'chunk' : value.pending.length ? 'staging' : 'publication';
      if (step === phase) db[table].set = () => false;
    };
    await assert.rejects(store.run(command), { code: phase === 'publication' ? 'UNCERTAIN' : 'UNAVAILABLE' });
    delete db.before;
    delete db.manifests.set;
    delete db.chunks.set;
    await store.close();

    const fresh = createStore(db);
    assert.deepEqual(await fresh.run(latest(board.id)), board);
    assert.equal(await fresh.run(receipt(command.requestId)), null);
    const published = await fresh.run(command);
    assert.equal(published.revision, 2);
    assert.deepEqual(await fresh.run(receipt(command.requestId)), published);
    assert.deepEqual(db.manifests.get('owner').pending, []);
    await fresh.close();
  });
}

test('an ignored rollback delete keeps staged chunks journaled until verified recovery', async () => {
  const db = memory(), store = createStore(db);
  const board = await store.run(create()), command = edit(board);
  db.after = name => { if (name === 'chunks') throw Error('lost chunk acknowledgement'); };
  db.chunks.delete = () => false;
  await assert.rejects(store.run(command), { code: 'UNAVAILABLE' });
  delete db.after;
  assert.ok(db.manifests.get('owner').pending.some(id => db.chunks.has(id)));
  assert.deepEqual(await store.run(latest(board.id)), board);
  assert.equal(await store.run(receipt(command.requestId)), null);
  await assert.rejects(store.run(command), { code: 'UNCERTAIN' });
  delete db.chunks.delete;
  assert.equal((await store.run(command)).revision, 2);
  assert.deepEqual(db.manifests.get('owner').pending, []);
});

test('denial, cancellation during staging, invalid paths and unsupported values never publish', async () => {
  const db = memory(), store = createStore(db);
  await assert.rejects(store.run(create(),() => false),denied);
  let authorized = true;
  db.after = table => { if (table === 'chunks') authorized = false; };
  await assert.rejects(store.run(create(),() => authorized),denied);
  assert.equal(db.chunks.size,0);
  assert.equal(await store.run(receipt('create-1')),null);
  const unsafe = initial(); unsafe.bindings.prices.path = '../outside';
  await assert.rejects(store.run(create(unsafe)),invalid);
  const notJson = initial(); notJson.data.prices[0].value = Infinity;
  await assert.rejects(store.run(create(notJson)),invalid);
  const cmd = create(); let invoked = false;
  Object.defineProperty(cmd,'draft',{ get() { invoked = true; } });
  await assert.rejects(store.run(cmd),invalid);
  assert.equal(invoked,false);
});

test('revocation at final publication yields UNCERTAIN, never a false denial or second write', async () => {
  const db = memory(), store = createStore(db);
  let valid = true;
  db.after = (table,key,value) => { if (table === 'manifests' && value.entries.length) valid = false; };
  await assert.rejects(store.run(create(),() => valid), {code:'UNCERTAIN'});
  const saved = await store.run(receipt('create-1'));
  assert.equal(saved.revision,1);
  assert.deepEqual(await store.run(create()),saved);
  assert.equal(db.manifests.get('owner').entries.length,1);
});

test('reject view-only saves and hidden authority in source metadata', async () => {
  const db = memory(), store = createStore(db), cmd = create();
  cmd.draft.bindings.prices.formulaCells = [{receipt:'bad'}];
  await assert.rejects(store.run(cmd),invalid);
  const b = await store.run(create());
  await assert.rejects(store.run({...edit(b),actions:[{type:'select',table:'prices',id:'one'}]}),invalid);
  assert.equal((await store.run(latest(b.id))).revision,1);
});

test('large Unicode pages deduplicate; missing referenced pages and absent manifests fail closed', async () => {
  const db = memory(), store = createStore(db), d = initial();
  d.data.notes = Array.from({length:1100},(_,i) => ({_id:String(i),memo:'🔎文本'.repeat(250)}));
  const b = await store.run(create(d));
  assert.deepEqual((await store.run(latest(b.id))).data,d.data);
  const count = db.chunks.size;
  assert.ok(count > 20);
  const c = await store.run(edit(b));
  assert.ok(db.chunks.size - count <= 2);
  const head = db.manifests.get('owner');
  db.manifests.clear();
  await assert.rejects(store.run(create()),{code:'UNAVAILABLE'});
  db.manifests.set('owner',head);
  const id = head.entries[1].refs[0];
  db.chunks.set(id,'AAAA');
  await assert.rejects(store.run(latest(c.id)),{code:'UNAVAILABLE'});
  db.chunks.delete(id);
  await assert.rejects(store.run(latest(c.id)),{code:'UNAVAILABLE'});
});
