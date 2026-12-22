import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState, readModule } from '../../src/dshome/platform/core/index.mjs';
import { templates } from '../../src/dshome/platform/apps/index.mjs';
import { collectionTemplate } from '../../src/dshome/platform/apps/collection.mjs';
import { evaluate, applyAction, selectedRow } from '../../src/dshome/platform/studio/engine/index.mjs';
import { exportPackage, importPackage, composeDefinitions, previewUpgrade, PORTABLE_LIMIT } from '../../src/dshome/platform/studio/portable/index.mjs';
import { addInputViews, missingInputs } from '../../src/dshome/platform/studio/portable/inputs.mjs';

function fixture() {
  return {version:3, name:'编辑部', tables:[
    {key:'author',label:'作者',primary:'name',fields:[{key:'name',label:'作者名',type:'text'}]},
    {key:'tax',label:'税率',singleton:true,fields:[{key:'rate',label:'税率',type:'number'}]},
    {key:'price',label:'单价',singleton:true,fields:[{key:'rate',label:'单价',type:'number'},
      {key:'net',label:'税后',type:'number',formula:'rate * (1 - tax.rate)'}]},
    {key:'part',label:'只供动作',singleton:true,fields:[{key:'size',label:'增量',type:'number'}]},
    {key:'guard',label:'只供判断',singleton:true,fields:[{key:'enabled',label:'启用',type:'boolean'}]},
    {key:'chapter',label:'章节',fields:[{key:'name',label:'作者名',type:'text'},{key:'count',label:'字数',type:'number'},
      {key:'fee',label:'稿费',type:'number',formula:'count * price . net'},
      {key:'memo',label:'示例',type:'text',formula:'"price.net"'}]},
    {key:'other',label:'无关',fields:[{key:'note',label:'旁注',type:'text'}]},
  ],views:[
    {key:'authors',title:'作者',kind:'list',table:'author'},
    {key:'graph',title:'分布',kind:'extension',table:'chapter',extension:'canvas',link:{table:'author',field:'name',target:'name'},
      visibleWhen:'guard.enabled',actions:['more'],config:{width:200,height:200,marks:[{type:'circle',x:{field:'count'},y:20,r:8,action:'more'}]}},
    {key:'notes',title:'旁注',kind:'form',table:'other'},
  ],extensions:[{key:'canvas',version:1}],actions:[
    {key:'more',label:'加字',table:'chapter',when:'count < part.size * 2',effects:[{type:'set',field:'count',formula:'count + part.size'}]},
    {key:'other',label:'备注',table:'other',effects:[{type:'set',field:'note',formula:'"more"'}]},
  ],layout:{columns:4,items:[{view:'graph',span:3},{view:'authors',span:1},{view:'notes',span:4}]}};
}

test('v3: round-trip a definition without sharing a board, runtime records or an authority', () => {
  const definition = fixture();
  const text = exportPackage(definition);
  assert.deepEqual(JSON.parse(text), {format:'whale-app',version:3,definition});
  const copy = importPackage(text);
  assert.deepEqual(copy,definition);
  assert.notEqual(copy,definition);
  assert.throws(() => exportPackage({definition,data:{chapter:[]}}));
  for (const key of ['project','data','bindings','evidence','permissions','source','sessionId','assistant','script']) {
    const original = JSON.parse(text);
    original[key] = {};
    assert.throws(() => importPackage(JSON.stringify(original)));
    delete original[key];
    original.definition.tables[0].fields[0][key] = 'hidden';
    assert.throws(() => importPackage(JSON.stringify(original)));
  }
  let called = false;
  Object.defineProperty(definition,'private',{get(){called = true;}});
  assert.throws(() => exportPackage(definition));
  assert.equal(called,false);
});

test('refuse aliases, rounded versions, oversized input, capabilities and active content', () => {
  const text = exportPackage(fixture());
  for (const value of [null, '', '{', '[[[[', '['.repeat(25)+']'.repeat(25), '雪'.repeat(Math.ceil(PORTABLE_LIMIT / 3)),
    text.replace('"name":','"\\u006eame":"hidden","name":'),text.replace('"version":3','"version":3.00000000000000001'),
    text.replace('"version":3','"\\u0076ersion":3e0'),text.replace('"version":3','"version":2'),text.replace('"version":3','"version":3,"version":3'),
    text.replace('"format":','"__proto__":{},"format":'),text.replace('"span":3','"span":1e333'),text.replace('"canvas"','"unknown"')]) {
    assert.throws(() => importPackage(value));
  }
  for (const bad of ['C:\\Private\\name','表 /home/private/record','.\\..\\private\\hidden','file:///hidden',
    '\\\\share\\sensitive','//server/private','sources/plan.xlsx','-----BEGIN PRIVATE KEY-----','token=a',
    '<script>alert(1)</script>', 'Bearer supersecret','javascript:alert(1)','a\u202Eb','data:text/html,unsafe']) {
    const definition = fixture();
    definition.tables[0].fields[0].default = bad;
    assert.throws(() => exportPackage(definition),undefined,bad);
    assert.throws(() => importPackage(JSON.stringify({format:'whale-app',version:3,definition})),undefined,bad);
  }
});

test('paths embedded after multilingual quotation or non-ASCII prefixes must not travel as captions', () => {
  const definition = fixture();
  for (const name of ['资料在“/home/username/project”','项目/Users/private/config.dat','資料「/srv/工作台/assets」', '路径【~/foo.bar】']) {
    definition.name = name;
    assert.throws(() => exportPackage(definition),/本地路径/,name);
    assert.throws(() => importPackage(JSON.stringify({format:'whale-app',version:3,definition})),/本地路径/,name);
  }
  definition.name = '成本（币/件）';
  assert.deepEqual(importPackage(exportPackage(definition)),definition);
});

test('transitive canonical selection: require linked or sorted primary views, preserve declaration order', () => {
  const tables = ['作者','图书','章节'].map((label,i) => ({key:`k${i}`,label,fields:[{key:'fk',label:'编号',type:'text'}]}));
  const views = tables.map(({key,label},i) => ({key:`show${i}`,table:key,title:label,kind:'list',
    ...(i ? {link:{table:`k${i-1}`,field:'fk',target:'fk'}} : {})}));
  views.push({key:'second',title:'图书全集',table:'k1',kind:'table'});
  const definition = {version:3,name:'图书资料',tables,views};
  const raw = ['A','B'].map(fk => ({_id:fk,fk})), other = raw.toReversed();
  const result = evaluate(definition,{k0:raw,k1:other,k2:other});
  assert.equal(selectedRow(result,views[2]).fk,'A');
  const compose = keys => composeDefinitions('拆用',[{definition,keys}]);
  assert.throws(() => compose(['show2']),/图书/);
  assert.throws(() => compose(['second','show2']),/图书/);
  const combined = compose(['second','show2','show1']);
  const next = evaluate(combined,{t1:raw,t2:other,t3:other});
  assert.equal(selectedRow(next,combined.views.find(v=>v.title==='章节')).fk,'A');
  views[0].sort = {field:'fk',desc:true};
  assert.throws(() => compose(['show1','show2']),/作者/);
  assert.throws(() => compose(['show2']),/图书.*作者/);
});

test('two identical source boards: transitive table, action, visibility, canvas, link and layout remaps stay local', () => {
  const definition = fixture(), before = structuredClone(definition);
  const pick = {definition, keys:['graph']};
  const combined = composeDefinitions('两个编辑部',[pick,pick]);
  assert.deepEqual(definition,before);
  assert.equal(combined.tables.length,12);
  assert.equal(combined.tables.some(t => t.label === '无关'),false);
  assert.equal(combined.actions.length,2);
  assert.deepEqual(combined.extensions,definition.extensions);
  assert.deepEqual(combined.layout,{columns:4,items:[{view:'v1',span:3},{view:'v2',span:3}]});
  const v = combined.views[1];
  assert.equal(v.link.table,'t7');
  assert.equal(v.visibleWhen,'t11.enabled');
  assert.equal(v.table,'t12');
  assert.equal(v.config.marks[0].action,'a2');
  assert.equal(combined.actions[1].when,'count < t10.size * 2');
  assert.equal(combined.tables[11].fields[3].formula,'"price.net"');
  const raw = {t8:[{_id:'i',rate:0.2}],t9:[{_id:'j',rate:10}],t10:[{_id:'k',size:2}],t11:[{_id:'g',enabled:true}],
    t12:[{_id:'p',name:'Name',count:1}],t6:[{_id:'p',name:'Name',count:6}]};
  const result = applyAction(combined,raw,{}, {type:'run',key:'a2',id:'p'});
  assert.equal(result.rows.t12[0].fee,24);
  assert.equal(result.rows.t6[0].count,6);
  assert.equal(result.rows.t6[0].fee,null);
  assert.deepEqual(importPackage(exportPackage(combined)),combined);
});

test('whole boards retain layout and unbound tables; partial selection rejects ambiguous picks', () => {
  const definition = fixture();
  const whole = composeDefinitions('副本',[{definition}]);
  assert.equal(whole.tables.length,7);
  assert.equal(whole.layout.items[0].view,whole.views[1].key);
  const excerpt = composeDefinitions('备注',[{definition,keys:['notes']}]);
  assert.equal(excerpt.tables.length,1);
  assert.equal(excerpt.extensions,undefined);
  for (const invalid of [[],[{definition,keys:[]}],[{definition,keys:['notes','notes']}],[{definition,keys:['missing']}],[{definition,data:{}}]]) {
    assert.throws(() => composeDefinitions('无效',invalid));
  }
  const broken = fixture();
  broken.tables.shift();
  assert.throws(() => composeDefinitions('无效',[{definition},{definition:broken}]));
});

const create = app => applyCommand(emptyState(),{type:'create',app,project:'甲'});

test('generic input views are an explicit, idempotent opt-in preserving layout and readonly rules', () => {
  const definition = fixture();
  definition.tables[1].readonly = true;
  definition.tables[2].fields[0].readonly = true;
  definition.tables[3].fields[0].readonly = false;
  const composed = composeDefinitions('分布',[{definition,keys:['graph']}]);
  composed.views[0].key = composed.layout.items[0].view = 'input1';
  const before = structuredClone(composed);
  assert.deepEqual(missingInputs(composed).map(t=>t.label),['作者','只供动作','只供判断','章节']);
  const result = addInputViews(composed);
  assert.deepEqual(composed,before);
  assert.equal(result.views.length,5);
  assert.deepEqual(result.layout.items[0],before.layout.items[0]);
  assert.deepEqual(result.layout.items[1],{view:'input2',span:4});
  assert.deepEqual(missingInputs(result),[]);
  assert.deepEqual(addInputViews(result),result);
  assert.deepEqual(applyAction(result,{}, {}, {type:'add',table:'t1',id:'r',values:{name:'N'}}).data.t1,[{_id:'r',name:'N'}]);
});
function write(state,key,value,collection = false) {
  const boardId = state.active;
  const {data,...stamp} = readModule(state,boardId,key);
  const operation = collection ? {type:'collection',command:value} : {type:'write',data:value};
  return applyCommand(state,{boardId,key,...stamp,...operation});
}

test('32 read-only upgrade: retain real input, empty vs zero, draft text and disclose runtime changes', () => {
  const app = templates()[3];
  const state = write(create(app),'quote',{values:{qty:' 3 ',price:''}});
  const before = structuredClone(state);
  const {definition,data,mappings,warnings} = previewUpgrade(state,state.active);
  assert.deepEqual(state,before);
  assert.match(mappings.join(' '),/qty → qty/);
  assert.match(warnings.join(' '),/旧版 0 → 新版 未知/);
  assert.equal(data.source1[0].qty,3);
  assert.equal(data.source1[0].price,null);
  assert.equal(evaluate(definition,data).rows.source1[0].total,null);
  const explicit = write(state,'quote',{values:{qty:'3',price:0}});
  const zero = previewUpgrade(explicit,explicit.active);
  assert.equal(evaluate(zero.definition,zero.data).rows.source1[0].total,0);
  const draft = write(state,'quote',{values:{qty:'1e-',price:3}});
  const incomplete = previewUpgrade(draft,draft.active);
  assert.equal(incomplete.data.source1[0].qty,null);
  assert.equal(incomplete.data.source1[0].draft,'1e-');
  assert.doesNotMatch(exportPackage(incomplete.definition),/1e-/);
});

test('v1 reserved keys and legacy decimals are remapped inside arithmetic, not exponents', () => {
  const app = templates()[3];
  const config = app.modules[0].config;
  config.fields[0].key = 'true';
  config.fields[1].key = 'e2';
  config.fields[2].expression = 'true + e2 + 1.e2';
  config.actions = [{label:'加一',target:'true',expression:'true + 1.'}];
  const s = write(create(app),'quote',{values:{true:1,e2:2}});
  const {definition,data} = previewUpgrade(s,s.active);
  assert.equal(evaluate(definition,data).rows.source1[0].total,103);
  assert.equal(applyAction(definition,data,{}, {type:'run',key:'button1',id:'main'}).rows.source1[0].total,104);
});

test('v2 statuses and actions remain constrained after upgrade without sharing actual library records', () => {
  let state = write(create(collectionTemplate()),'library',{type:'add',values:{book:'private123',days:4,rate:5}},true);
  state = write(state,'library',{type:'transition',id:'r1',index:0},true);
  const {definition,data} = previewUpgrade(state,state.active);
  assert.equal(data.source1[0].status,'已借出');
  assert.doesNotMatch(exportPackage(definition),/private123/);
  assert.equal(evaluate(definition,data).rows.source1[0].fee,20);
  const run = key => applyAction(definition,data,{}, {type:'run',key,id:'r1'}).rows.source1[0];
  assert.throws(() => run('button1'));
  assert.equal(run('button2').status,'在架');
  assert.equal(run('button3').fee,25);
});

test('legacy example is explicitly marked, matches all known anchor points and remaps reverse-order references', () => {
  const app = templates()[1];
  app.modules.reverse();
  const empty = create(app);
  const blank = previewUpgrade(empty,empty.active);
  assert.equal(blank.data.source2[0].base,null);
  assert.match(blank.warnings.join(' '),/未保存示例参数/);
  const s = write(empty,app.modules[1].key,{base:100,gain:10,rate:20,level:60});
  const {definition,data,warnings} = previewUpgrade(s,s.active);
  assert.match(warnings.join(' '),/攻击力示例/);
  const {rows} = evaluate(definition,data);
  const points = rows[definition.views[0].table];
  assert.deepEqual([0,19,39,59,99].map(i=>points[i].attack),[100,297,521,760,1288]);
  assert.equal(rows.source2[0].gainTotal,660);
  assert.equal(rows.source2[0].increase,points[59].attack - points[58].attack);
  assert.deepEqual(missingInputs(composeDefinitions('曲线',[{definition,keys:[definition.views[0].key]}])).map(t=>t.key),['t2']);
  assert.deepEqual(importPackage(exportPackage(definition)),definition);
});

test('legacy standalone manuscripts, notes and cast preserve saved content without leaking into templates', () => {
  const modules = ['editor','notes','cast'].map(kind => ({kind,key:kind,title:kind}));
  let state = create({name:'故事',modules});
  state = write(state,'editor',{items:[{id:'m1',title:'题',text:'private manuscript'}],selected:'m1'});
  state = write(state,'cast',{items:[{id:'a',name:'人物',role:'访客',bio:'private story'}],selected:'a'});
  state = write(state,'notes',{text:'private notes'});
  const draft = previewUpgrade(state,state.active);
  assert.equal(draft.data.source1[0].text,'private manuscript');
  assert.equal(draft.data.source2[0].text,'private notes');
  assert.equal(draft.data.source3[0].bio,'private story');
  assert.doesNotMatch(exportPackage(draft.definition),/private/);
});

test('collection with no allowed edges stays locked', () => {
  const app = collectionTemplate();
  app.modules[0].config.transitions = [];
  const state = write(create(app),'library',{type:'add',values:{book:'book'}},true);
  const draft = previewUpgrade(state,state.active);
  assert.throws(() => applyAction(draft.definition,draft.data,{}, {type:'transition',table:'source1',field:'status',id:'r1',value:'已借出'}));
});

test('upgrade preserves references and current partition; other projects, unrelated prefs, and drafts stay out', () => {
  let state = write(create(templates()[0]),'chapters',{items:[{id:'x',title:'old',text:'secret'}],selected:'x'});
  const boardId = state.active;
  state = applyCommand(state,{type:'bind',boardId,project:'乙'});
  state = write(state,'chapters',{items:[{id:'n',title:'new',text:'current'}],selected:'n'});
  const preview = previewUpgrade(state,boardId);
  assert.equal(preview.data.source1[0].text,'current');
  assert.equal(preview.definition.views[1].table,preview.definition.views[0].table);
  assert.doesNotMatch(JSON.stringify(preview),/secret/);
  state = applyCommand(state,{type:'bind',boardId,key:'cast',project:'甲'});
  assert.throws(() => previewUpgrade(state,boardId),/跨分区/);
  assert.throws(() => previewUpgrade(state,'missing'));
});

test('plot nodes and edges survive as explicit tables, with a fidelity warning', () => {
  const state = write(create(templates()[2]),'nodes',{nodes:['a','b'].map((id,i) => ({id,title:id,type:i,x:6,y:100,note:'text'})),
    links:[['a','b']],selected:'a'});
  const draft = previewUpgrade(state,state.active);
  assert.match(draft.warnings.join(' '),/非原拖拽画布/);
  assert.deepEqual(draft.data.source1Links,[{_id:'edge1',from:'a',to:'b'}]);
  assert.equal(draft.data.source1[0].x,6);
});
