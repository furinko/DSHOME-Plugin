import { PROGRAM_GUIDE } from '../engine/program.mjs';

export const TOOL_GUIDE = [
  '需要独特工作流时，声明 extensions:[{key:"tool",version:1}]，并写视图 {key,title,kind:"extension",extension:"tool",table,config:{program,initial?,accent?}}。initial 为临时输入初值对象，accent 可设 #RRGGBB。可与现成视图、公式和任务组合，布局由本台自己决定。',
  'program 是一个函数体字符串。必须返回非空控件数组，render 时只读 row（当前行，无则 null）、rows（排序和关联后的本表行，忽略其他视图的文字筛选，最多 1024 行且投影 ≤512 KiB）及 state（本视图临时状态 ≤64 KiB，键同字段命名）。每行含 _id，若视图有 fields 则只能读写列出的字段。空表也要能工作。不依赖临时状态保留成果，用户显式点击才增改记录。',
  PROGRAM_GUIDE,
  '每个节点是对象。key 为视图内唯一稳定英文标识，字母开头，后接字母数字下划线，最长 48。交互节点必填 key 和非空 label。布局 {type:"stack"|"row"|"grid"|"panel",children:[...非空],label?}，grid 必填 columns:1..24。空集合请渲染引导。整个视图最多 768 节点，嵌套至多 10 层。',
  '输出 {type:"heading"|"text"|"note"|"badge"|"metric"|"progress", value:标量或null, key?,label?}。可复制多行文本用 {type:"output",key,label,value,rows?}，只读，聚焦时全选。进度条另需 max>0，0≤value≤max。需测试的结果给 key。色调优先用 tone:"accent"|"positive"|"warning"|"negative"|"muted"（自动适配深浅主题）；按钮与输出另可给 color:"#RRGGBB"，但同一节点不要同时写 tone 和 color（内联 --tone 会盖掉 tone 配色，而 accent 按钮底色仍按主题 accent 算，导致边框与底色不一致）。config.accent 省略即跟随宿主主题色；自定义时避免浅黄/纯白等浅色（tone:"accent" 主按钮文字固定白色，浅底白字看不清）与近黑深色。每个界面最多一个 tone:"accent" 实心主按钮，其余按钮用默认样式或非 accent 的浅底 tone。禁止 HTML、样式串或链接。',
  '输入 {type:"input"|"textarea"|"number"|"range"|"toggle"|"select"|"date",key,label,disabled?,placeholder?}。输入值同步写入 state[key]，在 config.initial 设置初值（select 默认第一项，range 默认 min），勿给输入节点 value。空数值为 null，文本最长 16384 字。textarea 与 output 可加 rows:2..40 指定行数。number、range 可设 min、max、step，滑块范围必填。toggle 是布尔，select 另需非空 options:string[]，date 为 YYYY-MM-DD。',
  '按钮 {type:"button",key,label,disabled?,tone?,set?,add?,edit?,select?}。点击后 set:{键:值} 浅合并临时输入。可另选一个动作：add:{字段:值} 新增本表记录（系统分配 _id），edit:{字段:值} 更新已选行非主键字段，select:目标行._id 选择行。按钮至少要有一种效果。条件不符时禁用。只准写原始可写字段，不能删除记录或调用宿主。正式台仍需用户保存更改。',
  '最小示例（仅展示语法，自主设计具体界面）：表有数值列 amount，config.initial={x:0}，program 为：',
  'const sum = rows.reduce((s,r)=>s+(r.amount??0),0); return [{type:"number",key:"x",label:"输入"},{type:"button",key:"save",label:"记录",add:{amount:state.x},set:{x:0},disabled:state.x==null,tone:"accent"},{type:"metric",key:"total",label:"合计",value:sum}];',
  '若视图 key 为 main，表为 items，则 workbench_test({name:"…",steps:[{view:"main",key:"x",value:7},{view:"main",key:"save"}],expect:[{view:"main",key:"total",value:7},{table:"items",field:"amount",value:7}]})。默认从空台开始，断言中省略 id 取本表末行。',
].join('\n');

export const DESIGN_GUIDE = [
  '先理解用户每天真正要完成的工作、交付物与验收标准。权衡至少两种交互方案，在 workbench_design({goal,approach,cases:[场景名]}) 记录选定方案、取舍与必测场景。优先交付一条完整可用的核心路径，避免功能清单、重复视图、静态样例与无意义仪表盘。',
  '根据工作本身选择信息架构、视觉层级与工具，视图个数不设下限配额。简单工作可以只有一个专注的界面。先复用现有组件；需要动态工具、自定义算法或专用界面时，workbench_inspect({part:"tool"}) 读取 tool@1 语法，用受限程序自主开发。不能用一张登记表代替用户要执行的操作。',
  '同一表共用筛选与选中行。筛选框优先显示在首个 table、board 或 list 上。增删优先放在 form，其次是首个编辑视图。绑定 tool 后由工具负责录入，普通增删须显式放 form 或单例 controls。table 可直接改值，只需查阅时用 list。看板有推进分组的动作时，fields 省略分组字段可隐藏直接改状态的下拉框。',
  '布局给核心工作让位：主视图放 layout.items 前部（未写 layout 时放 views 前部）并给足 span（12 列下宽屏主视图 8–12、侧栏详情或筛选 4–6，避免多视图等宽平分挤成窄条；窄屏会自动堆叠为单列）。首屏只放当前核心动作需要的视图，有 playbook 时每阶段 views 聚焦 2–4 个本阶段视图；条件性视图用 visibleWhen 按本表字段布尔表达式收起（只支持本表字段，不支持跨表或跨视图条件）。metrics 只放 2–4 个直接服务决策的指标，chart 只在确有趋势或对比维度时建并选对 series.kind，不为充实首屏堆指标卡与图表。',
  '视觉层级靠结构而非颜色堆砌：每个界面只设一个主行动按钮（tool@1 中唯一的 tone:"accent"，其余按钮不用 accent），避免一排实心高亮按钮。tool@1 配色优先 tone 且不与 color 同写；非用户指定颜色时不设 config.accent 与 color，让界面跟随宿主主题。空台不靠静态示例文字充数，在表单旁或工具内给一句简短的下一步操作指引。',
  '每个场景都要 workbench_test({name,steps,expect})。只用合成输入，测试会保存在此工作台的本地版本中，不进业务数据或分享包。普通视图每步 {view,action}，工具视图每步 {view,key,value?}。普通新增例 {view:"v",action:{type:"add",table:"t",id:"r",values:{x:4}}}。有公式必核对实际计算值，例如 {table:"t",id:"r",field:"y",value:8}。缺省从空台开始。纯只读台可给合成 data 和 steps:[{reopen:true}] 核对展示值。',
  '断言操作改变的输出或记录，输入回显不能作断言。拒绝路径可通过按钮 enabled 和提示变化核验。长文本用 repeat 重复短样本，不在交付界面放测试逻辑。可插入 {reopen:true} 核验重开。每个工具都要试用。失败先修实现，传 name 原样复测。历史用例自动复测，仅需求变化或测试有误才用 correction 说明依据并替换同名用例。不得把无关验证换到旧名称下。不要冒称模型、外部服务、文件或像素效果已经实测。',
].join('\n');
