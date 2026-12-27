// Only the Host can construct a maker. Nothing here accepts a root, executable script,
// arbitrary tool name, publication command, or credentials from the model.
export function fail(message, code = 'INVALID') {
  throw Object.assign(new Error(message), { code, publicMessage: message });
}
export function check(ok, message) { if (!ok) fail(message); }
export const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const own = (value, key) => Object.hasOwn(value, key);
export function shape(value, allowed, required = []) {
  check(object(value) && Object.keys(value).every(k => allowed.includes(k)) && required.every(k => own(value, k)),
    `允许的字段：${allowed.join('、') || '无'}；必填：${required.join('、') || '无'}。`);
}
export function line(value, max = 320) {
  check(typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value), `请填入不超过 ${max} 字的单行文本。`);
  return value.trim();
}
export function texts(value = []) {
  check(Array.isArray(value) && value.length <= 32, '说明须为最多 32 条的文本数组。');
  return value.map(item => line(item));
}

// A description is not an access grant. Root redaction by the Host happens
// first; this also covers stray pasted absolute paths on the model boundary.
export function conceal(text) {
  // Do not censor an infix '/' (e.g. 收入 / 耗时), decimal factors or unit
  // notation. A slash followed by whitespace cannot start a project path.
  return text.replace(/(?:file:\/\/|[a-z]:[\\/]|\\\\|(?:^|(?<=[\s"'“（【：，。；！？,;:=]))\/(?=[^\s/"'，。；！？】）]+\/|\/(?=[^\s/])))[^\n\r"'“”，。；！？】）]*/giu, '〈本机路径〉');
}

// Pure structural JSON patch on a copy. Array indices are zero-based; '-'
// appends. Callers decide atomic vs item-by-item commit; workbench_patch
// validates each item before committing it to the workspace draft.
export function patch(definition, changes) {
  check(Array.isArray(changes) && changes.length > 0 && changes.length <= 64, '一次提交 1–64 个局部改动。');
  const copy = structuredClone(definition);
  for (const change of changes) {
    shape(change, ['op','path','value'], ['op','path']);
    const { op, path, value } = change;
    check(['add','replace','remove'].includes(op) && (op !== 'remove') === own(change, 'value'), '操作为 add/replace（带 value）或 remove（不带 value）。');
    check(typeof path === 'string' && path.startsWith('/') && path.length <= 512, '路径示例：/views/0/title。');
    const parts = path.slice(1).split('/');
    let node = copy;
    for (const [i, key] of parts.entries()) {
      const last = i === parts.length - 1, array = Array.isArray(node);
      check(array || object(node), '目标不是对象或数组。');
      if (array) {
        const append = last && op === 'add';
        check((append && key === '-') || (/^(0|[1-9]\d*)$/.test(key) && Number(key) < node.length + Number(append)), '数组下标越界。');
      } else {
        check(/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) && key !== 'prototype' && !own(Object.prototype, key), '属性名非法。');
        check(last && op === 'add' ? !own(node, key) : own(node, key), '请核对属性与操作；已有属性须 replace。');
      }
      if (!last) node = node[key];
      else if (array && op === 'add') node.splice(key === '-' ? node.length : Number(key), 0, value);
      else if (array && op === 'remove') node.splice(Number(key), 1);
      else if (op === 'remove') delete node[key];
      else node[key] = value;
    }
  }
  return copy;
}

export const map = { type:'object', additionalProperties:true };
export const field = description => ({type:'string', description});
export const list = (items, maxItems) => ({type:'array', items, maxItems});
const index = {type:'integer',minimum:0};
const position = { offset:{...index,description:'从 0 起。'}, limit:{type:'integer', minimum:1} };
const path = field('本次授权目录内的相对路径，分隔符 /；列目录、查找或搜索时省略表示根。');
const query = field('字面子串。');
const sheet = field('源表名，多个工作表时必填。');
const table = field('已定义表的 key。');
const receipt = field('本次工具实际返回的 receipt，不可自填。');
const search = {path, query, ...position};
const paging = {path,sheet,columns:list(field('源列名'),128),where:{...map,description:'源字段等值条件。'},...position};
const expect = list({type:'object',properties:{table,id:field('记录 _id 字符串。'),field:field('目标字段 key。'),value:{description:'独立预期标量或 null。'}},
  required:['table','id','field','value'],additionalProperties:false},32);
const correction = field('仅当发现原预期有误并更改同一场景同一格的预期时，明确说明更正依据；不含项目内容。');
export const sourceSpecs = [
  ['project_list','列出目录的直接子项。',{path,...position},[],'list'],
  ['project_find','按名称或相对路径递归查找。',search,['query'],'find'],
  ['project_search','在文本中检索业务规则，返回相对路径、行号、片段和凭据。',search,['query'],'search'],
  ['project_read','分段阅读 UTF-8 文档或代码，返回行范围和可引用凭据。',{path,...position},['path'],'read'],
  ['data_inspect','检查 CSV、JSON、XLSX 文件的工作表、字段、行数及取数凭据。',{path},['path'],'inspect'],
  ['data_sample','抽样查看已授权表，默认 5 行；样本不是全表。',paging,['path'],'sample'],
  ['data_query','按列及等值条件查看已授权表，按页返回来源中的行号。',paging,['path'],'query'],
  ['data_bind','暂存映射并在本地提取整表，不受抽样、筛选或分页限制。限新增表或用户指定首次取数的未绑定空表；退出后本地复核，不能写回或覆写旧数据。',
    {table,receipt,sheet,fields:{...map,description:'目标原始字段 key 到源列名的对象，不含公式。'}},['table','receipt','fields']],
  ['data_cite','关联实际阅读的规则行，传 table 和 field 定位公式，或只传 view 定位视图与交互。仅验证行号，不证明推导正确。',
    {table,field:field('公式字段 key。'),view:field('视图 key。'),receipt,line:{type:'integer',minimum:1}},['receipt','line']],
];
export const designSpecs = [
  ['workbench_capabilities','读取当前引擎实际支持的能力、限制与边界（单一来源）。区分两套机制：operations@1（operations/writeback 块）是无工具、只针对同表已有行字段的建议提案；execution@1（execution 块，toolCalling/newRecords/crossTable 为 true）是受控多步任务，支持固定 7 工具、持久草稿与任务台账、新建与跨表提案，经用户手动批准或运行时授权后单次写回。unsupported 数组描述无控制基线与 operations@1 缺口（见 unsupportedNote），不要把 execution@1 已支持的能力误判为 capability_gap。',{},[]],
  ['workbench_inspect','分段阅读 guide 通用语法、tool 交互工具编程指南、definition 当前定义或 cases 历史验收目录。按 nextOffset 继续。不含原台记录。',{part:{type:'string',enum:['guide','tool','definition','cases']},offset:index,limit:{type:'integer',minimum:1,maximum:7000,default:4000}},[]],
  ['workbench_design','调查后先提出产品设计和待验证的真实使用场景。仅一次，技术方案自行权衡。',{
    goal:field('用户完成的核心工作和可检验交付物，最多 240 字。'),
    approach:field('据此选定的交互、取舍和已有成果保留方案，最多 480 字。'),
    cases:list(field('验收场景名称，最多 80 字。每项都要 workbench_test。'),8),
  },['goal','approach','cases']],
  ['workbench_test','用合成输入实际操作本版视图并核对结果。失败后修实现，再按同名重放。提交时会自动复跑。',{
    name:field('与设计场景同名。仅传 name 可重跑已登记场景。'),
    data:{...map,description:'可选合成种子数据，禁止放用户记录，省略表示从空台开始。'},
      steps:list({...map,description:'{view,key,value?} 操作工具。长文本用 {view,key,value:"ab",repeat:500} 将短文本重复 500 次作为一次输入，展开后最多 16384 字符。普通视图用 {view,action}。{reopen:true} 重开，丢弃临时输入和选择。'},32),
    expect:list({...map,description:'工具显示 {view,key,value}、可见性 {view,key,visible}，控件或常规动作 {view,key,enabled}，当前行 {view,field,value}，行数 {view,count}，重开记录 {table,id?,field,value}（省略 id 取末行）。阶段输入齐备 {stage,ready}，分支 {stage,next}，均不调用模型。'},24),
    correction:field('替换旧测试的输入、步骤或预期时，必须说明需求变化或独立更正依据。'),
    supersedes:field('本地最多 16 个场景。合并覆盖时指定一条历史场景名，并用 correction 解释新场景如何覆盖旧需求。'),
  },['name']],
  ['workbench_define','提出完整 v3 定义；失败不留半成品，须修正后重提。',{definition:{...map,description:'{version:3,name,tables,views,layout?,actions?,extensions?,operations?,triggers?,execution?,playbook?}，精确语法见 workbench_inspect 的 guide。execution 仅在 extensions 声明 {"key":"execution","version":1} 时允许；定义内不放记录。'}},['definition']],
  ['workbench_patch','局部逐条顺序修订定义（每条独立通过全量校验与保留约束才生效，已成功项不回滚；返回逐项 results 含 index/ok/path/code/error，失败只需重发 ok:false 项）；路径 /views/0/title，数组尾新增用 /views/-。',{changes:list({type:'object',properties:{op:{type:'string',enum:['add','replace','remove']},path:field('从定义根开始。'),value:{}},required:['op','path'],additionalProperties:false},64)},['changes']],
  ['workbench_layout','仅更新布局。',{layout:{...map,description:'{columns,items:[{view,span}]} 包含全部视图。'}},['layout']],
  ['workbench_simulate','仅在隔离的合成行上执行交互并试算；可按目标格断言，不持久化。',{
    data:{...map,description:'表 key → 行数组，每行含 _id 字符串及原始字段，不含公式列。不会自动填入真实记录。'},actions:list(map,16),expect,correction,
  },[]],
  ['workbench_compare','将已映射数据的实际计算结果与独立预期值比较，不写入。',{
    expect:{...expect,description:'id 为主键字符串，无主键为从 1 起的序号字符串。不同表可一起核验。'},correction,
  },['expect']],
  ['workbench_validate','单独预检当前版本，不会交付。通过后直接 workbench_submit({})；只需最终校验时可直接用 workbench_submit({validate:true})。',{},[]],
  ['workbench_ask','仅在关键歧义、资料不足或需求超出当前能力时向用户提出一个具体问题；结束本轮，不提交工作台。',
    {kind:{type:'string',enum:['ambiguity','missing_source','capability_gap'],description:'默认 ambiguity；需求超出能力清单时必须用 capability_gap。'},
      question:field('简述冲突、缺口与建议，最多 500 字单行。'),
      gaps:list(field('capability_gap 时列出的具体缺失能力，最多 8 项。'),8)},['question']],
  ['workbench_submit','提交草案供用户预览，不正式创建。传 validate:true 核验已登记场景并提交。省略时仅接受本版已校验的草案。成功即结束本轮。',{
    validate:{type:'boolean',enum:[true],description:'显式要求先执行完整的 workbench_validate，再复核来源并提交。'},
    assumptions:list(field('推测规则或需要确认的条件。'),32), warnings:list(field('未完成或缺少的资料。'),32),
  },[]],
];

// No handlers or side effects: both paths use the same declarations. Give
// each Agent its own copy so a schema normalizer cannot alter later sessions.
export function catalog(withSource) {
  const specs = withSource ? [...sourceSpecs,...designSpecs] : designSpecs;
  return structuredClone(specs.map(([name,description,properties,required])=>({
    name,description,parameters:{type:'object',properties,required,additionalProperties:false},
  })));
}
