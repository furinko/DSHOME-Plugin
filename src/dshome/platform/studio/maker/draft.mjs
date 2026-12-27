import { evaluate, createEngine, validateDefinition, waitingForInput, checkToolViews } from '../engine/index.mjs';
import { check, fail, object, own, shape, line, texts, patch, conceal } from './contract.mjs';
import { reviewSuite } from './review.mjs';
import { sameData } from '../../core/data.mjs';

const tableOf = (def, key) => def?.tables.find(t => t.key === key);
const fieldOf = (t, key) => t?.fields.find(f => f.key === key);
const viewOf = (def, key) => def?.views.find(v => v.key===key);
const unique = items => [...new Set(items)];
const bare = ({receipt, ...rest}) => rest;
const status = (def, revision) => ({revision,name:def.name,tables:def.tables.map(t=>t.key),views:def.views.map(v=>v.key)});
const scalar = value => value === null || Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string';

// Unknown inputs stay blank. Computation failures are not missing inputs and
// must never be promoted to a successful test or delivered as a valid result.
const hard = code => ['DIV_ZERO','NON_FINITE','RANGE'].includes(code);
// A removed target is inactive, not forgiven. Restoring its key restores its
// outstanding fault. Effects fail fast, so a run failure covers the command,
// not just the first effect that happened to throw.
function applicable(definition,{action,table,field}) {
  if (action) return definition.actions?.some(a=>a.key===action && a.table===table);
  return !!fieldOf(tableOf(definition,table),field);
}
function requireSound(run, sandbox, scenario, definition) {
  const issue = run.issues.find(i=>hard(i.code));
  if (sandbox && !issue) {
    // Only a complete, sound rerun of these exact inputs and actions clears
    // calculation faults. Independent expectation failures remain untouched.
    for (const [key,item] of sandbox) if (item.scenario === scenario && item.code && applicable(definition,item)) sandbox.delete(key);
  }
  // issues is a bounded display page. The engine also supplies one entry per
  // affected formula column, even when all its faults fell beyond that page.
  if (sandbox && issue) for (const {table,field,code} of run.hardFaults) {
    sandbox.set(`${scenario}:${table}.${field}`,{scenario,table,field,code});
  }
  if (issue) fail(`${sandbox ? `沙盘 #${scenario}：` : ''}${issue.code} · ${issue.path}：${issue.message}。请修正计算或缩小范围后重试。`);
}
const truncated = run => run.issues.some(i=>i.code === 'TRUNCATED');
function diagnostics(run) {
  const marker = run.issues.find(i=>i.code === 'TRUNCATED');
  const issues = run.issues.slice(0,marker ? 7 : 8);
  if (marker) issues.push(marker);
  return {issues,issueCount:run.issues.length,...(marker ? {truncated:true} : {})};
}
// Distinct sandbox inputs/actions are distinct tests even when their target
// cell is identical. Canonicalize object order but not row/action order.
function signature(input) {
  return JSON.stringify(input,(_,v)=>object(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
}
function compare(run, expect, failures, history, correction, scenario = 0, definition) {
  const {rows} = run;
  check(Array.isArray(expect) && expect.length >= 1 && expect.length <= 32,'请提供 1–32 个预期单元格 {table,id,field,value}。');
  const mismatches = [], results = new Map();
  for (const [i, test] of expect.entries()) {
    const keys = ['table','id','field','value'];
    shape(test,keys,keys);
    const {table,id,field,value} = test;
    const row = typeof table === 'string' && own(rows,table) && rows[table].find(r=>r._id === id);
    check(row,`第 ${i+1} 项找不到记录：检查表 key，id 必须是主键字符串；无主键时从 "1" 起。`);
    check(typeof field === 'string' && field !== '_id' && own(row,field) && scalar(value),`第 ${i+1} 项字段不存在或预期不是标量。`);
    const actual = row[field], key = JSON.stringify([scenario,table,id,field]);
    check(!results.has(key),`第 ${i+1} 项重复；同一格只能有一个预期。`);
    const corrected = history.values.has(key) && history.values.get(key) !== value;
    results.set(key,{value,corrected,target:{scenario,table,id,field},failed:actual !== value});
    if (actual === value) continue;
    const detail = scenario && typeof actual !== 'string' ? `沙盘结果 ${String(actual)}` :
      actual === null ? '结果为空，检查依赖值' : `结果类型 ${typeof actual}，核对取数、单位及精度`;
    mismatches.push(`第 ${i+1} 项 ${table}.${field}：${detail}`);
  }
  // An engine fault stops the run *before* any expectation can be tested.
  // It is not a previous expectation to correct on the first sound rerun.
  requireSound(run,scenario ? failures : undefined,scenario,definition);
  for (const [key,{corrected,target}] of results) {
    if (!corrected) continue;
    if (typeof correction !== 'string' || !correction.trim() || correction.length > 320 || /[\u0000-\u001f\u007f]/u.test(correction)) {
      failures.set(key,target);
      fail(`${target.table}.${target.field} 预期变更。请复测原预期；若原预期有误，请用 correction 说明更正依据。`);
    }
  }
  if (correction !== undefined) line(correction);
  for (const [key,{value,corrected,target,failed}] of results) {
    history.values.set(key,value);
    if (corrected) history.corrected = true;
    if (failed) failures.set(key,target);
    else failures.delete(key);
  }
  check(!mismatches.length,`${scenario ? `沙盘 #${scenario}：` : ''}${mismatches.length} 项预期不一致。${mismatches.slice(0,3).join('；')}`);
  return expect.length;
}

// A design change never mutates a previously committed table or reinterprets
// mapped values. Host/Store do the final revision check against persistent state.
function preserves(old, next) {
  return next && old.primary === next.primary && !!old.scan === !!next.scan && !!old.singleton === !!next.singleton &&
    old.fields.filter(f=>!f.formula).every(f=>{
      const n = fieldOf(next,f.key);
      return n && !n.formula && n.type === f.type && n.unit === f.unit;
    });
}
function mapped(table, fields) {
  check(table && !table.scan && object(fields) && Object.keys(fields).length, '仅可绑定已定义的非扫描表；必须指定映射。');
  if (table.primary) check(own(fields, table.primary), '主键必须来自源列。');
  return Object.fromEntries(Object.keys(fields).map(key=>{
    const field = fieldOf(table,key);
    check(field && !field.formula && typeof fields[key] === 'string','映射必须是已声明的原始字段 key → 源列名。');
    return [key,field.type === 'richtext' ? 'longtext' : field.type];
  }));
}

// This closure holds ONLY the ephemeral draft. Real rows may come from the
// trusted host's prior state or materialize(), never tool arguments. A separate
// scratch evaluation is used for model-proposed fixtures, never for publication.
export function workspace({source, draft, active, seedDefinition, seedReview, requireReview}) {
  const prior = draft?.definition;
  const suite = reviewSuite(draft?.rehearsals,seedReview);
  const needsReview = () => requireReview || suite.planned || draft?.rehearsals?.length ||
    definition?.views.some(v => v.extension === 'tool');
  let review;
  let definition = prior;
  let revision = 0, validated = -1, terminal, checked = 0, simulated = 0, issueCount;
  const citations = new Set();
  const scenarios = new Map(), failedTrials = new Map(), failedComparisons = new Map();
  const history = {values:new Map(),corrected:false,truncated:false};
  const bindings = {...draft?.bindings};
  const pendingData = {}, pendingBindings = {};
  let evidence = [...draft?.evidence ?? []];
  if (!source) {
    for (const k of Object.keys(bindings)) bindings[k] = bare(bindings[k]);
    evidence = evidence.map(bare);
  }
  function changed({calculations = true} = {}) {
    revision++; validated = -1; issueCount = undefined;
    review = undefined;
    suite.invalidate();
    if (calculations) checked = simulated = 0;
    return status(definition,revision);
  }
  function requireDef() {
    check(definition,'先调用 workbench_define。');
    return definition;
  }
  function checkCandidate(input) {
    const next = validateDefinition(input);
    for (const t of prior?.tables ?? []) {
      check(preserves(t, tableOf(next,t.key)), '修订须保留原始表、主键以及原始字段键、类型与单位；结构迁移请另存新台。');
    }
    return next;
  }
  function commitCandidate(next) {
    for (const key of Object.keys(pendingBindings)) {
      const table = tableOf(next,key);
      if (!preserves(tableOf(definition,key),table)) {
        delete pendingBindings[key]; delete pendingData[key];
      }
    }
    evidence = evidence.filter(e=>e.view ? sameData(viewOf(next,e.view),viewOf(definition,e.view)) :
      !e.field || (fieldOf(tableOf(next,e.table),e.field)?.formula &&
      fieldOf(tableOf(next,e.table),e.field).formula === fieldOf(tableOf(definition,e.table),e.field)?.formula));
    for (const citation of citations) if (!evidence.includes(citation)) citations.delete(citation);
    const calculations = !definition || !sameData(definition.tables,next.tables) || !sameData(definition.actions,next.actions);
    definition = next;
    return changed({calculations});
  }
  function update(input) {
    return commitCandidate(checkCandidate(input));
  }
  if (seedDefinition !== undefined && seedDefinition !== null) {
    definition = checkCandidate(seedDefinition);
  }
  function patchIncremental(args) {
    check(Array.isArray(args?.changes) && args.changes.length >= 1 && args.changes.length <= 64, '一次提交 1–64 个局部改动。');
    requireDef();
    const results = [];
    let applied = 0, latest = status(definition, revision);
    for (const [index, change] of args.changes.entries()) {
      const changePath = typeof change?.path === 'string' ? change.path.slice(0, 160) : undefined;
      try {
        const next = checkCandidate(patch(definition, [change]));
        latest = commitCandidate(next);
        applied++;
        results.push({ index, ok: true, ...(changePath ? { path: changePath } : {}), revision: latest.revision });
      } catch (error) {
        const knownCode = typeof error?.code === 'string' && /^[A-Z_]{2,32}$/.test(error.code);
        const code = knownCode ? error.code : 'INVALID';
        const rawMsg = typeof error?.publicMessage === 'string' ? error.publicMessage : (knownCode && typeof error?.message === 'string' ? error.message : null);
        const detail = rawMsg ? conceal(rawMsg).slice(0, 200) : '该补丁项未通过定义或保留约束校验。';
        results.push({
          index, ok: false, ...(changePath ? { path: changePath } : {}), code, error: detail,
          ...(typeof error?.path === 'string' && error.path !== changePath ? { fieldPath: String(conceal(error.path)).slice(0, 160) } : {}),
        });
      }
    }
    const failedCount = results.length - applied;
    const firstFail = results.find(r => !r.ok);
    return {
      ...latest, ok: failedCount === 0, appliedCount: applied, failedCount, results,
      ...(failedCount ? {
        partial: applied > 0, code: firstFail?.code ?? 'INVALID',
        error: `${failedCount} 项未应用（首项 index=${firstFail.index} [${firstFail.code}]：${firstFail.error}）`,
      } : {}),
      note: failedCount === 0
        ? '本批改动已全部生效。改动后版本已变更，请调用 workbench_validate（或 workbench_submit({validate:true})）后再提交。'
        : `已保留 ${applied} 项成功改动，未应用 ${failedCount} 项；当前草案本身合法。只针对 results 中 ok:false 的 index 按 error 修正后单独重发这些失败项，不要重发已成功项。`,
    };
  }
  async function bind({table:key,receipt,sheet,fields}, signal) {
    const table = tableOf(requireDef(),key);
    const types = mapped(table,fields);
    const result = await source.materialize({receipt,fields,types,...(sheet === undefined ? {} : {sheet})});
    active(signal);
    const rows = result.rows.map((r,i)=>({...r,_id:table.primary ? String(r[table.primary]) : String(i+1)}));
    // Validate independently of existing private data; don't expose old values
    // or read full imported tables back out through the model-facing tools.
    evaluate(definition,{[key]:rows});
    pendingData[key] = rows;
    pendingBindings[key] = {...result.evidence,receipt,fields,types};
    return {...changed(),table:key,count:rows.length,formulaCount:result.evidence.formulaCount ?? 0};
  }
  function cite({table,field,view,receipt,line:at}) {
    const def = requireDef();
    if (view !== undefined) check(table === undefined && field === undefined && viewOf(def,view),'请单独指定一个现有视图。');
    else check(fieldOf(tableOf(def,table),field)?.formula,'请指定存在的计算字段。');
    const e = source.evidence(receipt);
    check(Number.isSafeInteger(at) && at > 0 && ((e.action === 'search' && e.line === at) ||
      (e.action === 'read' && at >= e.startLine && at <= e.endLine)), '行号必须在本次实际读取或检索的范围内。');
    const matches = item => view ? item.view === view : item.table === table && item.field === field;
    for (const old of citations) if (matches(old)) {
      if (old.receipt === receipt && old.line === at) return {...status(definition,revision),alreadyCited:true};
      citations.delete(old);
    }
    evidence = evidence.filter(item=>!matches(item));
    const citation = {...(view ? {view} : {table,field}),path:e.path,version:e.version,kind:e.kind,receipt,line:at};
    evidence.push(citation);
    citations.add(citation);
    return changed({calculations:false});
  }
  function simulate({data:fixture = {},actions = [],expect,correction}) {
    requireDef();
    check(correction === undefined || expect !== undefined,'correction 需要对应的 expect。');
    check(Array.isArray(actions) && actions.length <= 16,'每次至多模拟 16 个动作。');
    const key = signature([fixture,actions]);
    if (!scenarios.has(key)) scenarios.set(key,scenarios.size+1);
    const scenario = scenarios.get(key);
    const engine = createEngine(definition);
    let run = engine.evaluate(fixture);
    for (const action of actions) {
      try { run = engine.applyAction(run.data,run.ui,action); }
      catch (error) {
        if (action?.type !== 'run' || !hard(error.code)) throw error;
        const command = definition.actions?.find(a=>a.key === action.key);
        const field = error.path?.split('.')[1];
        if (!command || !command.effects.some(e=>e.field === field)) throw error;
        failedTrials.set(`${scenario}:action:${command.table}.${command.key}`,
          {scenario,action:command.key,table:command.table,field,code:error.code});
        fail(`沙盘 #${scenario}：${error.code} · 动作 ${command.key}.${field} 计算失败。请修正后复测。`);
      }
    }
    let count = 0;
    if (expect === undefined) requireSound(run,failedTrials,scenario,definition);
    else count = compare(run,expect,failedTrials,history,correction,scenario,definition);
    if (truncated(run)) history.truncated = true;
    const sample = Object.fromEntries(Object.entries(run.rows).slice(0,8).map(([k,v])=>[k,v.slice(0,3)]));
    simulated += count;
    return {simulated:true,scenario,passed:count,firstRows:sample,...diagnostics(run)};
  }
  // Do not use original board data in model-visible comparisons or diagnostics.
  function notices() {
    const assumptions = [], warnings = [];
    for (const table of definition.tables) {
      const binding = pendingBindings[table.key] ?? bindings[table.key];
      if (binding && !table.primary && !table.singleton) warnings.push(`${table.label}：无唯一主键，不支持自动合并刷新。`);
      if (binding?.formulaCount) warnings.push(`${table.label}：工作簿包含公式格，缓存或缺失值不能视为已独立验证。`);
      if (source && !binding && !table.scan && !tableOf(prior,table.key)) warnings.push(`${table.label}：没有来源绑定，需手工录入。`);
      const pending = table.fields.filter(f=>f.formula && !evidence.some(e=>e.table===table.key && e.field===f.key));
      if (pending.length) assumptions.push(`${table.label}：请核对 ${pending.map(f=>f.key).join('、')} 的计算假设，未关联规则原文。`);
    }
    return {assumptions,warnings};
  }
  function outstanding(failures) {
    return [...failures.values()].filter(item=>applicable(definition,item));
  }
  function pendingFailure() {
    const pending = outstanding(failedComparisons)[0] ?? outstanding(failedTrials)[0];
    if (!pending) return;
    const target = pending.action ? `动作 ${pending.action}` : `${pending.table}.${pending.field}`;
    const origin = pending.scenario ? `沙盘 #${pending.scenario}（原 data 及 actions）` : '已映射数据';
    fail(`${origin} ${target} ${pending.code ?? `id=${pending.id}`} 未通过。请复测或提问。`);
  }
  function validate() {
    const run = evaluate(requireDef(),pendingData);
    requireSound(run);
    checkToolViews(run,definition.views);
    pendingFailure();
    if (needsReview()) review = suite.verify(definition);
    const notes = prior ? null : notices();
    validated = revision; issueCount = run.issues.length;
    return {revision,validated:true,...(review && {review}),...diagnostics(run),
      // No derived output from pre-existing bindings or evidence is released.
      ...(notes ? {warnings:notes.warnings.slice(0,8),assumptions:notes.assumptions.slice(0,4)} : {})};
  }
  async function submit(args,signal) {
    requireDef();
    if (own(args,'validate')) {
      check(args.validate === true,'validate 只能传 true 执行完整校验；不可关闭校验。');
      validate();
    }
    check(validated === revision,'当前修订尚未校验。调用 workbench_submit({validate:true})，或先执行 workbench_validate。');
    pendingFailure();
    const receipts = unique([...Object.values(bindings),...Object.values(pendingBindings),...evidence].map(e=>e.receipt).filter(Boolean));
    if (source) {
      check(receipts.length,'已授权项目必须有实际来源绑定或真实规则引用。请先调查并使用 data_bind / data_cite，资料不足则 workbench_ask。');
      check(await source.verify(receipts) === true,'来源未通过复核。');
      active(signal);
    }
    const remarks = notices();
    const warnings = unique([...remarks.warnings,...suite.warnings,...texts(args.warnings)]);
    if (history.corrected) warnings.push('助手更正过同一场景的断言预期，请独立核对预期依据。');
    if (history.truncated) warnings.push('沙盘有大量缺失值，诊断列表已截断，请复核未显示的部分。');
    const retired = failedTrials.size + failedComparisons.size; // active failures blocked above
    if (retired) warnings.push(`修订移除了 ${retired} 个未通过的目标，未计入通过记录，请核对替代字段或动作。`);
    if (source && !Object.keys(bindings).length && !Object.keys(pendingBindings).length) warnings.push('仅定位到规则行，未导入任何原始表数据。');
    const assumptions = unique([...draft?.assumptions ?? [],...remarks.assumptions,...texts(args.assumptions)]);
    terminal = {kind:'draft',draft:{definition,evidence,warnings,assumptions,checks:[],
      ...(review && {rehearsals:suite.cases})},...(review && {review})};
    return {submitted:true,revision,validated:true,issueCount};
  }
  function finish() {
    if (!terminal) fail('制作助手未通过工具提交有效草案或问题，未采纳文本输出。','INCOMPLETE');
    if (terminal.kind === 'question') return terminal;
    for (const key of Object.keys(pendingBindings)) {
      if (own(bindings,key) || draft?.data?.[key]?.length || draft?.base?.[key]?.length) {
        fail('首次取数仅适用于无记录、无历史基线且未绑定的表。已有来源请刷新，换源请另存新台。','DENIED');
      }
    }
    const data = {...draft?.data,...pendingData};
    terminal.draft.data = data;
    terminal.draft.bindings = {...bindings,...pendingBindings};
    const result = evaluate(definition,data);
    requireSound(result);
    const {checks,warnings} = terminal.draft;
    checks.push(`结构校验通过，已本地重算：${definition.tables.length} 张表，${definition.views.length} 个视图。`);
    for (const c of review?.cases ?? []) checks.push(`交互回放「${c.name}」：${c.steps} 步，${c.assertions} 项断言通过。合成输入已隔离。`);
    if (simulated) checks.push(`独立沙盘：${simulated} 个模拟断言通过，不含正式录入。`);
    if (checked) checks.push(`已映射数据：${checked} 个单元格与助手预期一致。`);
    if (truncated(result)) warnings.push('大量缺失值导致重算诊断截断，请复核未显示的部分。');
    else if (result.issues.length && !waitingForInput(result)) warnings.push(`引擎发现 ${result.issues.length} 个数据问题，请在预览中核对。`);
    if (evidence.length) warnings.push('已定位规则行，请核对工作台是否准确反映原规则。');
    // Passing new checks does not settle previously disclosed limitations.
    const historyLabel = '历史提醒，待复核 · ';
    for (const previous of draft?.warnings ?? []) {
      const note = previous.startsWith(historyLabel) ? previous.slice(historyLabel.length) : previous;
      if (!warnings.includes(note) && !warnings.includes(historyLabel+note)) warnings.push(historyLabel+note);
    }
    return terminal;
  }
  return {
    finish,
    get done() { return !!terminal; },
    get outcome() { return terminal?.kind; },
    get definition() { return definition; },
    get catalog() { return suite.catalog; },
    snapshotForResume: () => definition ? structuredClone(definition) : null,
    get reviewState() { return suite.checkpoint(); },
    get progress() {
      const trials = outstanding(failedTrials).length, comparisons = outstanding(failedComparisons).length;
      return {revision,defined:!!definition,validated:validated===revision && !trials && !comparisons,
        ...(needsReview() && {designed:suite.planned,pendingCases:suite.pending}),
        ...(issueCount === undefined ? {} : {issueCount}),
        bound:Object.keys(pendingBindings).length,citations:citations.size,compared:checked,simulated,
        ...(trials ? {failedTrials:trials} : {}),
        ...(comparisons ? {failedComparisons:comparisons} : {})};
    },
    data_bind:bind,
    data_cite: cite,
    workbench_design:args=>{
      const result = suite.plan(args);
      validated = -1;
      return result;
    },
    workbench_test:args=>{
      validated = -1;
      return suite.test(requireDef(),args);
    },
    workbench_define:args=>update(args.definition),
    workbench_patch:patchIncremental,
    workbench_layout:args=>update({...requireDef(),layout:args.layout}),
    workbench_validate:validate,
    workbench_simulate:simulate,
    workbench_compare:({expect,correction})=>{
      check(Object.keys(pendingBindings).length,'请先用 data_bind 映射本次获准的来源。');
      const run = evaluate(requireDef(),pendingData);
      const passed = compare(run,expect,failedComparisons,history,correction);
      checked += passed;
      return {passed,...(truncated(run) ? {truncated:true} : {})};
    },
    workbench_ask:(args)=>{
      const {question,gaps}=args, kind=args.kind ?? 'ambiguity';
      check(['ambiguity','missing_source','capability_gap'].includes(kind),'workbench_ask.kind 仅支持 ambiguity、missing_source 或 capability_gap。');
      check(gaps === undefined || (Array.isArray(gaps) && gaps.length <= 8),'gaps 须为最多 8 项的具体缺口说明。');
      const list = gaps?.map(item => line(item,200));
      check(kind !== 'capability_gap' || !list || list.length > 0,'capability_gap 的 gaps 不能为空；无内容时省略 gaps 并在 question 说明。');
      const explicit = args.kind !== undefined ? {questionKind:kind} : {};
      terminal = {kind:'question',question:line(question,500),...explicit,...(list?.length?{gaps:list}:{})};
      return {asked:true,...(args.kind !== undefined?{kind}:{}),...(list?.length?{gaps:list}:{})};
    },
    workbench_submit:submit,
  };
}
