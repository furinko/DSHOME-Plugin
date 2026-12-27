import { createEngine, selectedRow, viewRows, viewVisible, cellFocusAction, recordControls, isRecordView,
  actionEnabled, toolFrame, toolGesture, isDisplay, checkToolViews } from '../engine/index.mjs';
import { snapshot } from '../engine/guard.mjs';
import { TOOL_TEXT_LIMIT } from '../engine/tool.mjs';
import { sameData } from '../../core/data.mjs';
import { stageDefinitionsFor, resolveStageInputs, resolvePlaybookTransition } from '../host/playbook-graph.mjs';
import { check, fail, shape, line, own } from './contract.mjs';

const limit = 128 * 1024;
const isTool = view => view.extension === 'tool';

function checkOrdinaryAction(run, view, action) {
  check(action && (!isTool(view) || action.type === 'run'),'自定义工具请操作真实控件 key。');
  const {type,id,field} = action;
  if (type === 'run') check(view.actions?.includes(action.key),'该视图未展示此动作。');
  else check(view.table === action.table,'只能操作视图绑定的表。');
  if (type === 'add' || type === 'remove') check(recordControls(run,view).rows,'此视图没有增删入口，请使用同表的工具控件或录入表单。');
  if (type === 'filter') check(recordControls(run,view).search,'该视图未展示筛选框，请使用同表的首个集合视图。');
  if (type === 'edit' || type === 'transition') {
    const writable = view.kind === 'board' ? field === view.group && recordControls(run,view).picker :
      isRecordView(view) && view.kind !== 'list' && (!view.fields || view.fields.includes(field));
    check(writable,'请通过展示了此字段的可编辑视图输入。');
  }
  if (type !== 'add' && type !== 'filter') {
    check(viewRows(run,view).some(r=>r._id===id),'目标记录不可见。');
    const inline = ['edit','transition'].includes(type) && ['table','board'].includes(view.kind);
    if (inline) return cellFocusAction(run,view,id);
    if (type !== 'select') check(selectedRow(run,view)?._id===id,'请先选中目标记录。');
  }
  return null;
}

function readOnly(definition) {
  return definition.views.every(view=>{
    if (view.actions?.length) return false;
    const table = definition.tables.find(t=>t.key===view.table);
    return (!isTool(view) && !isRecordView(view)) || table.scan || table.readonly ||
      table.fields.every(f=>f.formula || f.readonly);
  });
}

function sound(run) {
  const fault = run.hardFaults[0];
  if (fault) fail(fault.code + ' · ' + fault.table + '.' + fault.field + ' 计算失败。');
  return run;
}

// Resolve the actual runner's targets and branches on synthetic rows only.
// This neither starts a task nor claims to verify model output.
function previewStage(definition, run, test) {
  const board = {definition,data:run.data};
  const {stages,templates} = stageDefinitionsFor(board);
  const stage = stages.find(s=>s.key===test.stage);
  check(stage,'找不到指定阶段。');
  const pins = Object.fromEntries(Object.entries(run.ui.selected ?? {}).map(([table,id])=>[table,[id]]));
  if (own(test,'ready')) {
    shape(test,['stage','ready']);
    return resolveStageInputs({board,stage,template:templates.get(stage.taskKey),pins}).ok;
  }
  shape(test,['stage','next'],['stage','next']);
  const transition = resolvePlaybookTransition({board,stages,stage,pins});
  return transition.blocked ? undefined : transition.nextKey;
}

// Keep large, repetitive test inputs out of model replies and saved fixtures.
// Expand only at the gesture boundary, subject to the real control's limit.
function gesture(step) {
  shape(step,['view','key','value','repeat'],['view','key']);
  if (!own(step,'repeat')) return step;
  const {key,value,repeat} = step;
  check(typeof value==='string' && value.length && Number.isSafeInteger(repeat) &&
    repeat>0 && value.length*repeat<=TOOL_TEXT_LIMIT,'repeat 需要非空文本和正整数次数，展开后不得超过 ' + TOOL_TEXT_LIMIT + ' 字符。');
  return {key,value:value.repeat(repeat)};
}

// Only synthetic rows from the test enter the replay. The objects kept here
// must never reference a live board, credentials, an agent session or the DOM.
export function rehearse(definition, spec) {
  const {name,steps,expect,data={}} = spec;
  const engine = createEngine(definition);
  let run = sound(engine.evaluate(data)), serial = 0;
  const states = new Map(), writes = [], views = new Set(), exercised = new Set();
  const writers = new Map(), frames = new Map();
  function frame(view, result=run) {
    const key = view.key, state = states.get(key), last = frames.get(key);
    if (last && last.run===result && last.state===state) return last.frame;
    const frame = toolFrame(result,key,state);
    frames.set(key,{run:result,state,frame});
    return frame;
  }
  const lookup = key => {
    const view = definition.views.find(v=>v.key === key);
    check(view && viewVisible(run,view),'视图 ' + key + ' 不存在或当前不可见。');
    views.add(key);
    return view;
  };
  function read(test, result) {
    if (own(test,'stage')) return previewStage(definition,result,test);
    if (own(test,'table')) {
      shape(test,['table','id','field','value'],['table','field','value']);
      const rows = own(result.rows,test.table) && result.rows[test.table];
      const row = rows && (own(test,'id') ? rows.find(r=>r._id === test.id) : rows.at(-1));
      return row && own(row,test.field) && test.field !== '_id' ? row[test.field] : undefined;
    }
    const view = definition.views.find(v=>v.key === test.view);
    if (!view || !viewVisible(result,view)) return undefined;
    if (own(test,'count')) {
      shape(test,['view','count'],['view','count']);
      return viewRows(result,view).length;
    }
    if (own(test,'field')) {
      shape(test,['view','field','value'],['view','field','value']);
      const field = test.field;
      check(!view.extension && field!=='_id' && (!view.fields || view.fields.includes(field)) &&
        (view.kind!=='chart' || field===view.x || view.series.some(s=>s.field===field)), '该字段未在视图中展示。');
      const row = selectedRow(result,view);
      return row && own(row,field) ? row[field] : undefined;
    }
    if (own(test,'enabled') && view.actions?.includes(test.key)) {
      shape(test,['view','key','enabled']);
      const selected = selectedRow(result,view);
      return selected ? actionEnabled(result,test.key,selected._id) : undefined;
    }
    check(isTool(view),'控件断言只适用于交互工具。');
    const control = frame(view,result).controls.get(test.key);
    if (own(test,'visible')) {
      shape(test,['view','key','visible']);
      return !!control;
    }
    if (own(test,'enabled')) {
      shape(test,['view','key','enabled']);
      return control && !isDisplay(control) ? !control.disabled : undefined;
    }
    shape(test,['view','key','value']);
    return isDisplay(control) ? control.value : undefined;
  }
  // For read-only tools compare a loaded display against an empty cold open.
  // Static labels, unchanged counters and empty fields cannot pass by themselves.
  const inspection = steps.length === 1 && steps[0].reopen === true && readOnly(definition);
  const empty = inspection && definition.views.some(isTool) ? engine.evaluate({}) : null;
  const baseline = expect.map(test=>read(test,empty && test.key && own(test,'value') ? empty : run));
  for (const [i,step] of steps.entries()) {
    if (step.reopen === true) {
      shape(step,['reopen']);
      run = sound(engine.evaluate(run.data));
      states.clear();
      continue;
    }
    const view = lookup(step.view);
    try {
      let actions;
      if (own(step,'action')) {
        shape(step,['view','action']);
        const focus = checkOrdinaryAction(run,view,step.action);
        if (focus) {
          run = engine.applyAction(run.data,run.ui,focus);
          check(viewVisible(run,view),'选中目标记录后该视图不可见。');
          checkToolViews(run,definition.views,states);
        }
        actions = [step.action];
      } else {
        const change = toolGesture(frame(view),gesture(step),()=> 'trial_' + (++serial));
        states.set(view.key,change.state);
        actions = change.actions;
        if (actions.some(a=>a.type!=='select')) writers.set(view.key,view.table);
      }
      for (const action of actions) {
        run = engine.applyAction(run.data,run.ui,action);
        if (!['select','filter'].includes(action.type)) writes.push(action);
      }
      sound(run);
      if (actions.length) checkToolViews(run,definition.views,states);
      else frame(view);
    } catch (error) {
      const target = [view.key,step.key ?? step.action?.field ?? step.action?.key].filter(Boolean).join('.');
      fail('第 ' + (i+1) + ' 步 · ' + target + ' · ' + (error.publicMessage ?? error.message));
    }
  }
  // Replay writes as the store does, from a fresh selection. Check durable
  // values in a newly compiled engine, without the view's transient inputs.
  const saved = writes.reduce((r,a)=>engine.applyAction(r.data,r.ui,a),engine.evaluate(data));
  const reopened = sound(createEngine(definition).evaluate(saved.data));
  check(sameData(run.data,reopened.data),'模拟重开后的记录与操作结果不一致。');
  checkToolViews(reopened,definition.views);
  let observed = false, calculated = false;
  for (const [i,test] of expect.entries()) {
    const view = own(test,'view') ? lookup(test.view) : null;
    const value = own(test,'next') ? test.next : test.ready ?? test.count ?? test.enabled ?? test.visible ?? test.value;
    const actual = read(test,own(test,'table') ? reopened : run);
    const target = [test.view ?? test.table ?? test.stage,test.key ?? test.field].filter(Boolean).join('.');
    const label = '第 ' + (i+1) + ' 项 · ' + target;
    check(actual !== undefined,label + ' 找不到输出或记录，请核对字段与显示控件。');
    check(value === actual,label + ' 与预期不符，实际为 ' + String(actual).slice(0,100) + '。请核对实现。');
    const table = own(test,'field') && definition.tables.find(t=>t.key===(test.table ?? view?.table));
    const field = table && table.fields.find(f=>f.key===test.field);
    if (inspection ? actual !== null && (field || actual !== baseline[i]) : actual !== baseline[i]) {
      observed = true;
      if (field?.formula && actual !== null) calculated = true;
      if (test.view && own(test,'value')) exercised.add(test.view);
      for (const [view,table] of writers) if (test.table===table) exercised.add(view);
    }
  }
  check(observed,'请验证操作引起的结果变化，不能只断言静态文字或原有值。');
  return {name,steps:steps.length,assertions:expect.length,views:[...views],exercised:[...exercised],calculated};
}

function testSpec({name,steps,expect,data}) {
  check(Array.isArray(steps) && steps.length > 0 && steps.length <= 32,'请给出 1–32 个真实交互步骤。');
  check(Array.isArray(expect) && expect.length > 0 && expect.length <= 24,'请给出 1–24 个成果断言。');
  return snapshot({name,steps,expect,...(data ? {data} : {})},'case',limit);
}

export function reviewSuite(prior = [], resume = {}) {
  const tests = new Map((resume.cases ?? prior).map(test=>[test.name,test]));
  const passed = new Map(), failed = new Set(resume.failed), corrections = new Map(resume.corrections);
  let {design, repairs = 0} = resume;

  function plan({goal,approach,cases}) {
    check(!design,'本轮场景已确定，请在此基础上研发并复测。');
    check(Array.isArray(cases) && cases.length && cases.length <= 8,'请设计 1–8 个验收场景。');
    const names = cases.map(item=>line(item,80));
    check(new Set(names).size === names.length,'请为不同场景取不同名称。');
    design = {goal:line(goal,240),approach:line(approach,480),cases:names};
    return {designed:true,cases:names};
  }
  function test(definition,args) {
    const name = line(args.name,80);
    check(design,'先用 workbench_design 明确交付目标、交互取舍与验收场景。');
    check(design.cases.includes(name) || tests.has(name),'请使用已设计的场景名。');
    const former = args.supersedes === undefined ? name : line(args.supersedes,80);
    const old = tests.get(former);
    if (former !== name) check(old && !tests.has(name) && !design.cases.includes(former) && args.steps,
      '只能将未列入本轮计划的一条历史用例合并到新的已计划场景。');
    if (args.steps || args.expect || args.data) {
      const spec = testSpec({...args,name});
      const replacing = old && !sameData(spec,old);
      if (replacing) {
        check(args.correction,'替换旧用例须用 correction 说明独立依据。修复实现后仅传 name 可原样复测。');
      }
      const copy = new Map(tests);
      copy.delete(former);
      copy.set(name,spec);
      check(copy.size<=16,'工作台最多保留 16 个用例。请用 supersedes 指定合并覆盖的旧场景，并提供 correction 说明。');
      snapshot([...copy.values()],'cases',limit);
      if (replacing) corrections.set(name,(former===name?'':'合并「'+former+'」。') + line(args.correction,240));
      if (former !== name) {
        tests.delete(former);
        failed.delete(former);
        passed.delete(former);
      }
      tests.set(name,spec);
    }
    const spec = tests.get(name);
    check(spec,'首次验证请提供 steps 和 expect。');
    passed.delete(name);
    let result;
    try { result = rehearse(definition,spec); }
    catch (e) {
      failed.add(name);
      const why = e.publicMessage ?? (e.path && e.message);
      fail('场景「' + name + '」未通过。' + (why || '请检查交互路径与参数。'));
    }
    if (failed.delete(name)) repairs++;
    passed.set(name,result);
    const {calculated,...receipt} = result;
    return receipt;
  }

  function verify(definition) {
    check(design,'请先用 workbench_design 确定目标和验收场景。');
    for (const name of design.cases) check(tests.has(name),'请用 workbench_test 验证场景「' + name + '」。');
    for (const name of tests.keys()) if (!passed.has(name)) test(definition,{name});
    // Raw data persistence is a valid separate scenario. It cannot establish
    // the correctness of a calculated result elsewhere on the board.
    if (definition.tables.some(t=>t.fields.some(f=>f.formula))) {
      check([...passed.values()].some(c=>c.calculated),'请用 workbench_test 至少核对一项变化且非空的公式结果。纯只读台可用合成 data 和 [{reopen:true}] 核对计算值。');
    }
    const exercised = new Set([...passed.values()].flatMap(c=>c.exercised));
    for (const view of definition.views.filter(isTool)) {
      check(exercised.has(view.key),'工具 ' + view.key + ' 尚未核验，请用 workbench_test 检查变化的输出或写入结果。');
    }
    return {
      goal:design.goal, approach:design.approach, repairs,
      cases:[...passed.values()].map(({exercised,calculated,...summary})=>summary),
    };
  }
  return {
    plan,test,verify,
    // Only the design and synthetic inputs survive a lost turn. No cached
    // pass, source receipt, model message or board data crosses this boundary.
    checkpoint:()=>design && structuredClone({design,cases:[...tests.values()],failed,corrections,repairs}),
    invalidate:()=>passed.clear(),
    get planned() { return !!design; },
    get catalog() { return {design,previous:[...tests.keys()]}; },
    get cases() { return [...tests.values()]; },
    get warnings() { return [...corrections].map(([name,why])=>'验收用例有更正，请复核依据。' + name + ' · ' + why); },
    get pending() { return design ? [...new Set([...design.cases.filter(k=>!tests.has(k)),...failed])] : []; },
  };
}
