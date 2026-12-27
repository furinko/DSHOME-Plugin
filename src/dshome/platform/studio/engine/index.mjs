import { CANVAS_GUIDE } from '../canvas/index.mjs';
import { build } from './schema.mjs';
import { ensure } from './guard.mjs';
import { checkData, checkDataStep, checkUI, materialize } from './runtime.mjs';
import { apply, associate, toolFrame, viewVisible } from './actions.mjs';
import { CAPABILITY_GUIDE } from './capabilities.mjs';
export { ENGINE_LIMITS } from './guard.mjs';
export { CAPABILITIES, CAPABILITY_GUIDE, OPERATION_LIMITS } from './capabilities.mjs';
export { viewRows, selectedRow, viewVisible, cellFocusAction, recordControls, isRecordView, actionEnabled, operationEnabled, toolFrame } from './actions.mjs';
export { toolGesture, isDisplay } from './tool.mjs';
export { formulaTables, renameFormulaTables } from './expression.mjs';
export { fieldHardChars } from './schema.mjs';

export function validateDefinition(definition) { return build(definition).definition; }
export function validateData(definition,data) { return checkData(build(definition),data); }
export function createEngine(definition) { return engineFromPlan(build(definition)); }
export function checkToolViews(result, views, states) {
  for (const view of views) {
    if (view.extension === 'tool' && viewVisible(result,view)) toolFrame(result,view.key,states?.get(view.key));
  }
}
export function waitingForInput(result) {
  return result.issues.length > 0 && result.issues.every(i=>i.code==='MISSING') &&
    !Object.values(result.data).some(rows=>rows.length);
}

// Internal callers that already resolved grants must rehearse against that same plan.
export function engineFromPlan(plan) {
  Object.values(plan.units).forEach(Object.freeze);
  Object.freeze(plan.units);
  let previous;
  function evaluate(data,ui = {}) {
    const {result,cache} = materialize(plan,checkData(plan,data),checkUI(plan,ui),previous);
    previous = cache;
    return associate(result,plan,cache);
  }
  function applyAction(data,ui,action) {
    const draft = evaluate(data,ui);
    apply(draft,action);
    return evaluate(draft.data,draft.ui);
  }
  function applyActions(data,ui,actions) {
    ensure(Array.isArray(actions),'actions','动作须为数组');
    if (!actions.length) return evaluate(data,ui);
    let draftData = checkData(plan,data);
    let checkedUi = checkUI(plan,ui);
    let state = materialize(plan,draftData,checkedUi,previous);
    previous = state.cache;
    let current = associate(state.result,plan,state.cache);
    for (let i = 0; i < actions.length; i++) {
      apply(current,actions[i]);
      draftData = i === actions.length - 1 ? checkData(plan,current.data) : checkDataStep(plan,current.data);
      checkedUi = checkUI(plan,current.ui);
      state = materialize(plan,draftData,checkedUi,previous);
      previous = state.cache;
      current = associate(state.result,plan,state.cache);
    }
    return current;
  }
  return {evaluate,applyAction,applyActions};
}
export function evaluate(definition,data,ui = {}) { return createEngine(definition).evaluate(data,ui); }
export function applyAction(definition,data,ui,action) { return createEngine(definition).applyAction(data,ui,action); }

export const ENGINE_GUIDE = [
  'v3 definition={version:3,name,tables:[Table],views:[View],layout?,actions?,extensions?,operations?,triggers?,execution?,playbook?}。? 表示可省略，未知键拒绝，不支持 automations。triggers 限 operations@1 已声明作业的 edit 或 interval，execution 须声明 execution@1。key 是 1–48 位英文字母起头的字母数字下划线，禁原型键和 true/false。label/title/name 用非空单行文字。定义内不放记录、凭据、模型绑定、宿主脚本、URL 或授权。',
  'Table={key,label,fields:[Field],primary?,singleton?,readonly?,scan?}。primary=本表唯一非空原始字段 key；singleton:true 为至多一行。scan:{field,min,max,step} 仅用于虚表，field 是本表唯一原始数字轴，其余为公式，最多 4096 点，不传入记录。',
  'Field={key,label,type,formula?,default?,readonly?,required?}。type=number/text/longtext/richtext/boolean/date/enum。date 为 YYYY-MM-DD，richtext 存安全 Markdown。number 可加 unit,precision(0–12),min,max,step；enum 必填 options:string[]，可加 transitions:[[from,to],...] 限状态转换并设 default 初态。公式列不传值也不设默认。data 为表 key 到记录数组，记录 {_id:稳定非空字符串,原始字段key:值或null}。',
  'formula 为表达式字符串：数字、带引号文字、true/false、同表字段 key、单例表 table.field、括号、+ - * / ^ == != < > <= >= && || !。if(test,a,b) abs(x) round(x[,digits]) floor(x) ceil(x) min(a,b) max(a,b) coalesce(a,b) lookup(table.primary,本行键,table.value) sum(table.value[,table.group,本行键]) avg/count/min/max 同聚合。单位用名称与 * /，相加比较及分支单位一致；标量数字无单位，必要时 convert(x,factor,"目标单位") 显式换算。数值公式可省 unit 推导。未知传播，不擅自补零。',
  'View={key,title,kind,table,fields?:字段key[],labelField?,link?:{table,field,target},sort?:{field,desc?},visibleWhen?:布尔表达式,actions?:动作key[],operations?:作业key[]}。link 使本表 field 等于已选 table 行的 target。kind=table/form/detail/metrics/list/text/controls/board/chart/extension。board 另必填 group 枚举字段；chart 另必填 x 字段和 series:[{field:数值字段,label?,kind?:line/bar/area/scatter,color?:#RRGGBB}]。layout={columns:1..12,items:[{view:视图key,span:列跨度}]} 按顺序每个视图恰一次。',
  'actions:[{key,label,table,when?:布尔表达式,effects:[{type:set或transition,field,formula:表达式字符串}]}]，同一行按旧值计算，一次提交；状态转换须符合 transitions。直接交互 type 为 select(table,id)、filter(table,value)、edit/transition(table,id,field,value)、add(table,id,values)、remove(table,id)、run(key,id)，用对象字段，不要调用脚本。',
  '绘图 canvas，交互 tool@1 见 inspect(part="tool")。',
  CAPABILITY_GUIDE,
  CANVAS_GUIDE,
  `playbook 扩展（playbook@1）：声明 extensions:[{key:"playbook",version:1}] 且已声明 execution@1 后，可写顶层 playbook:{stages:[{key,label,taskKey,views?,allowEmptyInputs?,outputTable?,next?,branches?,loop?,onNoChange?}]}（onNoChange 可选 continue（默认）或 pause：默认下某阶段 0 落表提案视为良性跳过并继续接力下游，连续 3 个阶段均 0 落表才熔断干净暂停防空转；设 pause 则该阶段 0 提案即暂停切手动）（1–16 个阶段，key 唯一）。taskKey 必须引用 execution.tasks 的模板 key；views 为本阶段首屏聚焦的 1–6 个已声明视图 key（建议 2–4 个）；allowEmptyInputs 列出该模板允许在空表时省略的参考输入 key（角色可自行用 board_query 查表）；outputTable 为本阶段产物表 key（用于行数与空态运行入口）；next 可选指定下一阶段 key（不能指向自身，省略则按数组顺序）；branches 可选 [{when,next,table?}]（最多 16 条，when 为与公式同语法的布尔表达式，table 缺省取阶段 outputTable，求值于本链锁定目标行或该单目标输入行，首个命中即跳转，都不命中走 next 再回退数组顺序，支持质量回环）；loop 可选 {maxVisits:1–20}（同一自动链内针对同一锁定目标对象（按阶段必填单目标输入的 pins 行区分，无 pin 时按整链计）该阶段最多运行次数，默认 3，到顶干净暂停并切回手动供人工决定，不报异常）。Runner 会把上游已提交提案的新建行 _id 记入内存目标游标 pins，优先传给后续单目标输入，避免下游错拿表首行旧目标；pins 不写入定义、不跨分享包导出。阶段流程在工作台首屏提供阶段流程条、自动装配行输入与一键发起/批准/继续/自动推进；正式写回仍经内核版本校验与单次 store.edit，版本冲突、写入失败或非标准提案即停并切回手动。未声明 playbook 但有 execution.tasks 的台也可使用默认阶段列表逐模板发起任务。`,
].join('\n');
