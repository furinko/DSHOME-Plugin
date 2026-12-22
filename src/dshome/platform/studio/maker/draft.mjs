import { evaluate, applyAction, validateDefinition } from '../engine/index.mjs';
import { check, fail, object, own, shape, line, texts, patch } from './contract.mjs';

const tableOf = (def, key) => def?.tables.find(t => t.key === key);
const fieldOf = (t, key) => t?.fields.find(f => f.key === key);
const unique = items => [...new Set(items)];
const bare = ({receipt, ...rest}) => rest;
const status = (def, revision) => ({revision,name:def.name,tables:def.tables.map(t=>t.key),views:def.views.map(v=>v.key)});
const scalar = value => value === null || Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string';

function compare(rows, expect, synthetic = false) {
  check(Array.isArray(expect) && expect.length >= 1 && expect.length <= 32,'请提供 1–32 个预期单元格 {table,id,field,value}。');
  for (const [i, test] of expect.entries()) {
    const keys = ['table','id','field','value'];
    shape(test,keys,keys);
    const {table,id,field,value} = test;
    const row = typeof table === 'string' && own(rows,table) && rows[table].find(r=>r._id === id);
    check(row,`第 ${i+1} 项找不到记录：检查表 key，id 必须是主键字符串；无主键时从 "1" 起。`);
    check(typeof field === 'string' && field !== '_id' && own(row,field) && scalar(value),`第 ${i+1} 项字段不存在或预期不是标量。`);
    const actual = row[field];
    const detail = synthetic && typeof actual !== 'string' ? `沙盘结果 ${String(actual)}。` :
      actual === null ? '计算结果为空，请检查依赖值。' : `结果类型 ${typeof actual}，请核对取数、单位及精度。`;
    check(actual === value,`第 ${i+1} 项预期与试算不一致。${detail}`);
  }
  return expect.length;
}

// A design change never mutates a previously committed table or reinterprets
// mapped values. Host/Store do the final revision check against persistent state.
function preserves(old, next) {
  return next && old.primary === next.primary && !!old.scan === !!next.scan &&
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
export function workspace({source, draft, active}) {
  const prior = draft?.definition;
  let definition = prior;
  let revision = 0, validated = -1, terminal, checked = 0, simulated = 0, issueCount;
  const citations = new Set();
  const bindings = {...draft?.bindings};
  const pendingData = {}, pendingBindings = {};
  let evidence = [...draft?.evidence ?? []];
  if (!source) {
    for (const k of Object.keys(bindings)) bindings[k] = bare(bindings[k]);
    evidence = evidence.map(bare);
  }
  function changed({calculations = true} = {}) {
    revision++; validated = -1; issueCount = undefined;
    if (calculations) checked = simulated = 0;
    return status(definition,revision);
  }
  function requireDef() {
    check(definition,'先调用 workbench_define。');
    return definition;
  }
  function update(input) {
    const next = validateDefinition(input);
    // Do not reveal which of the original tables contains private rows.
    for (const t of prior?.tables ?? []) {
      check(preserves(t, tableOf(next,t.key)), '修订须保留原始表、主键以及原始字段键、类型与单位；结构迁移请另存新台。');
    }
    // Incompatible revisions discard only the temporary mapping, never the
    // original table or its binding (even if this attempt is later abandoned).
    for (const key of Object.keys(pendingBindings)) {
      const table = tableOf(next,key);
      if (!preserves(tableOf(definition,key),table)) {
        delete pendingBindings[key]; delete pendingData[key];
      }
    }
    evidence = evidence.filter(e=>!e.field || (fieldOf(tableOf(next,e.table),e.field)?.formula &&
      fieldOf(tableOf(next,e.table),e.field).formula === fieldOf(tableOf(definition,e.table),e.field)?.formula));
    for (const citation of citations) if (!evidence.includes(citation)) citations.delete(citation);
    definition = next;
    return changed();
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
  function cite({table,field,receipt,line:at}) {
    check(fieldOf(tableOf(requireDef(),table),field)?.formula,'请指定存在的计算字段。');
    const e = source.evidence(receipt);
    check(Number.isSafeInteger(at) && at > 0 && ((e.action === 'search' && e.line === at) ||
      (e.action === 'read' && at >= e.startLine && at <= e.endLine)), '行号必须在本次实际读取或检索的范围内。');
    for (const old of citations) if (old.table === table && old.field === field) {
      if (old.receipt === receipt && old.line === at) return {...status(definition,revision),alreadyCited:true};
      citations.delete(old);
    }
    evidence = evidence.filter(item=>item.table !== table || item.field !== field);
    const citation = {table,field,path:e.path,version:e.version,kind:e.kind,receipt,line:at};
    evidence.push(citation);
    citations.add(citation);
    return changed({calculations:false});
  }
  function simulate({data:fixture = {},actions = [],expect}) {
    requireDef();
    check(Array.isArray(actions) && actions.length <= 16,'每次至多模拟 16 个动作。');
    let run = evaluate(definition,fixture);
    for (const action of actions) run = applyAction(definition,run.data,run.ui,action);
    const count = expect ? compare(run.rows,expect,true) : 0;
    const sample = Object.fromEntries(Object.entries(run.rows).slice(0,8).map(([k,v])=>[k,v.slice(0,3)]));
    simulated += count;
    return {simulated:true,passed:count,firstRows:sample,issues:run.issues.slice(0,8),issueCount:run.issues.length};
  }
  // Do not use original board data in model-visible comparisons or diagnostics.
  function notices() {
    const assumptions = [], warnings = [];
    for (const table of definition.tables) {
      const binding = pendingBindings[table.key] ?? bindings[table.key];
      if (binding && !table.primary && !table.singleton) warnings.push(`${table.label}：无唯一主键，不支持自动合并刷新。`);
      if (binding?.formulaCount) warnings.push(`${table.label}：工作簿包含公式格，缓存或缺失值不能视为已独立验证。`);
      if (!binding && !table.scan && !tableOf(prior,table.key)) warnings.push(`${table.label}：没有来源绑定，需手工录入。`);
      const pending = table.fields.filter(f=>f.formula && !evidence.some(e=>e.table===table.key && e.field===f.key));
      if (pending.length) assumptions.push(`${table.label}：${pending.map(f=>f.key).join('、')} 的公式没有项目规则行佐证，仅供试算。`);
    }
    return {assumptions,warnings};
  }
  function validate() {
    const run = evaluate(requireDef(),pendingData);
    const notes = prior ? null : notices();
    validated = revision; issueCount = run.issues.length;
    return {revision,validated:true,issueCount,issues:run.issues.slice(0,8),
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
    const receipts = unique([...Object.values(bindings),...Object.values(pendingBindings),...evidence].map(e=>e.receipt).filter(Boolean));
    if (source) {
      check(receipts.length,'已授权项目必须有实际来源绑定或真实规则引用。请先调查并使用 data_bind / data_cite，资料不足则 workbench_ask。');
      check(await source.verify(receipts) === true,'来源未通过复核。');
      active(signal);
    }
    const remarks = notices();
    const warnings = unique([...draft?.warnings ?? [],...remarks.warnings,...texts(args.warnings)]);
    if (source && !Object.keys(bindings).length && !Object.keys(pendingBindings).length) warnings.push('仅定位到规则行，未导入任何原始表数据。');
    const assumptions = unique([...draft?.assumptions ?? [],...remarks.assumptions,...texts(args.assumptions)]);
    terminal = {kind:'draft',draft:{definition,evidence,warnings,assumptions,checks:[]}};
    return {submitted:true,revision,validated:true,issueCount};
  }
  function finish() {
    if (!terminal) fail('制作助手未通过工具提交有效草案或问题，未采纳文本输出。','INCOMPLETE');
    if (terminal.kind === 'question') return terminal;
    // Final private evaluation after the agent finished: no side channel for
    // testing predicates against old project data, including through errors.
    // Host/Store check the authoritative base again on preview and confirmation.
    for (const key of Object.keys(pendingBindings)) {
      if (own(bindings,key) || draft?.data?.[key]?.length || draft?.base?.[key]?.length) {
        fail('首次取数仅适用于无记录、无历史基线且未绑定的表。已有来源请刷新，换源请另存新台。','DENIED');
      }
    }
    const data = {...draft?.data,...pendingData};
    terminal.draft.data = data;
    terminal.draft.bindings = {...bindings,...pendingBindings};
    const result = evaluate(definition,data);
    const {checks,warnings} = terminal.draft;
    checks.push(`结构与本地重算通过：${definition.tables.length} 张表，${definition.views.length} 个视图。`);
    if (simulated) checks.push(`独立沙盘：${simulated} 个模拟断言通过，不含正式录入。`);
    if (checked) checks.push(`已映射数据：${checked} 个单元格与助手预期一致。`);
    if (result.issues.length) warnings.push(`引擎发现 ${result.issues.length} 个数据问题，请在预览中核对。`);
    if (evidence.length) warnings.push('规则行引用已定位，不代表公式解释已由项目作者确认。');
    return terminal;
  }
  return {
    finish,
    get done() { return !!terminal; },
    get definition() { return definition; },
    // Only this turn's decisions are visible. Historical bindings, data and
    // citations are never reflected in the budget or next-action guidance.
    get progress() {
      return {revision,defined:!!definition,validated:validated===revision,
        ...(issueCount === undefined ? {} : {issueCount}),
        bound:Object.keys(pendingBindings),citations:citations.size,compared:checked,simulated};
    },
    data_bind:bind,
    data_cite: cite,
    workbench_define:args=>update(args.definition),
    workbench_patch:args=>update(patch(requireDef(),args.changes)),
    workbench_layout:args=>update({...requireDef(),layout:args.layout}),
    workbench_validate:validate,
    workbench_simulate:simulate,
    workbench_compare:({expect})=>{
      check(Object.keys(pendingBindings).length,'请先用 data_bind 映射本次获准的来源。');
      const passed = compare(evaluate(requireDef(),pendingData).rows,expect);
      checked += passed;
      return {passed};
    },
    workbench_ask:({question})=>{
      terminal = {kind:'question',question:line(question,500)};
      return {asked:true};
    },
    workbench_submit:submit,
  };
}
