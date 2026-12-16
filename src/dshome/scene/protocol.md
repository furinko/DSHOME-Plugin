# 鲸鱼 Scene v2 · Host、工具与 UI 共用协议

只从 `scene/index.mjs` 引用 named exports。传普通 JSON 数据；未知键、类型、动作、失效引用均抛中文 Error。除 `runCustom` 外均同步；不修改入参、不读写外部状态。场景不含会话、源域、权限、时间或历史。

## 数据与命令

```ts
type Cell = string | number | null
type Row = Record<string, Cell>                  // 原始列，允许缺项；不可空对象
type Field = {key:string,label:string,type:'text'|'number'|'formula',expression?:string}
type Metric = {label:string,op:'sum'|'avg'|'min'|'max'|'count',key?:string}
type Scene = {schemaVersion:2,id:string,title:string,revision:number,fields:Field[],
  metrics:Metric[],rows:Row[],rowIds:string[],layout:Node,interactions:Interaction[],custom:Program[]}
type Definition = {title:string,fields:Field[],metrics?:Metric[],layout?:Node,
  interactions?:Interaction[],custom?:Program[]}
type Write = {id:string,expectedRevision:number}
type Command = {action:'create',id:string,rows?:Row[]} & Definition
  | Write & {action:'revise',patches?:Patch[]} & Partial<Definition>
  | Write & {action:'append',rows:Row[]}
  | Write & {action:'edit',rowIndex?:number,rowId?:string,row:Row}
type Patch = {op:'replace',id:string,node:Node} | {op:'remove',id:string}
  | {op:'append',id:string,node:Node}           // id 是父 group/grid
```

* `applyCommand(prev:Scene|null,cmd:Command):Scene`；create 只接受 null，生成 revision=1、与 rows 同序的 `r1,r2,…`；改写 id 和修订须精确匹配，成功 +1。edit 给 rowIndex（0 基）或 rowId，若都给必须一致，只合并提供的原始列。revise 未给项全保留，给出的数组/布局整组替换；原始列 key/type 不得变。`patches` 与 `layout` 互斥，1–16 条按顺序改树，replace 必须保留目标 id，根不可删，结果整体校验。例：`{action:'revise',id:'roles',expectedRevision:1,patches:[{op:'replace',id:'cmp',node:{id:'cmp',type:'compare',title:'同级对照',keys:['ehp']}}]}`。
* `validateScene(scene):Scene` 严格 v2；`evaluateScene`、`exportScene` 另允许 UI 回包附带 `canUndo:boolean,rowCount:number`（须与 rows 一致），其他 Host 元数据由调用方先剥离。`upgradeV1(record):Scene` 传完整旧 `{id,revision,title,fields,metrics,rows,history?}`，可含 `schemaVersion:1`；有 history 则校验但不返回。历史快照仅 `{title,fields,metrics,rows}`，数据岗逐条补旧 id 与合法 revision 再调用。撤销和新修订由数据岗管理。默认布局 `root:group` 下 `list:list,editor:editor,metrics:metrics,table:table`；不推断成长规则。
* `parseRows(text,fields):Row[]` 兼容 CSV/JSON（旧规则）。`exportScene(scene,{includeRows=false}={}):string` 只输出 `{schemaVersion:2,...Definition,rows?}` 的 JSON，不含 id/rowIds/历史。`importScene(text,newId):Command` 仅生成经校验的 **create**；UI 先预览并请用户确认，Host 拒绝重名。模板仍含标题、列、公式、布局和程序常量，导出前提示用户检查。
* 限制延续 v1：id/键为非保留 `[A-Za-z][A-Za-z0-9_]{0,47}`，标题 1–80，标签 1–64，1–32 列、≤12 指标、≤2000 行，单文本 ≤2048，旧定义及原始数据 ≤1 MiB。公式 ≤256 字符，只允许数字、前置数值/计算列、括号、四则、正负号；空值、零分母、溢出得 null，不参加数值聚合。输入数必须有限。显式曲线另支持独立词元 `$level`，不占字段名或额外列。`{layout,interactions,custom}` 合计 ≤64 KiB，去掉 rows、rowIds 后的标准定义 ≤120 KiB，场景 JSON 导入 ≤2 MiB（均按 UTF-8）。

## 布局和联动

```ts
type Node = {id:string,title?:string} & (
  {type:'group',children:Node[]} | {type:'grid',columns:2|3,children:Node[]} |
  {type:'list',labelKey?:string,programId?:string} | {type:'table',keys?:string[],programId?:string} |
  {type:'editor'|'compare',keys?:string[]} | {type:'metrics'} |
  {type:'curve',key:string,min:number,max:number,programId?:string} |
  {type:'custom',programId:string})
type Interaction = {id:string,source:string,event:'select'|'filter'|'level'|'submit'|'run',
  action:'select'|'filter'|'level'|'submit'|'run'}
type View = {selectedId?:string|null,level?:number|null,filter?:string,compareIds?:string[]}
type Result = {rows:Row[],rowIds:string[],metrics:(number|null)[],selected:Row|null,
  selectedId:string|null,selectedIndex:number,level:number|null,filter:string,compareIds:string[],
  series:{nodeId:string,rowId:string,key:string,points:{level:number,value:number|null}[]}[]}
```

* 树最多 48 节点、深度 6，id 唯一，分组/栅格不可为空。keys 省略用全部列（editor 只用原始列），list 默认首个文本列或首列。全树最多一个 curve；min/max 为 0–10000 整数、跨度 1–100，key 须为直接或间接依赖 `$level` 的公式。无 curve 不接受 `$level`。比较不要求曲线。旧视图的 level 在换修订后若已不适用，UI 传 null 复位。
* `evaluateScene(scene,viewState={}):Result`：rows 含计算列，按 filter（≤128 字符，原始列文本子串）过滤，rowIds 同序；**selectedIndex 指原始 rows 下标**，无选择 -1。无效旧选择落到首个可见行；空表 selected=null。metrics 与定义同序，统计可见行；level 默认 min，无曲线为 null。compareIds 始终先列选中行，再列指定可见行（省略时按可见行顺序自动补），合计最多 6。series 为这些行逐级采样，无 curve 为 []。表、指标、比较和曲线当前点同源。UI 写回用 rowId，切勿提交计算列。
* `dispatchInteraction(scene,viewState,{source,event,value?})` → `{viewState:View,command?:Command,program?:Program,input?:Input}`。事件白名单：list/table 的 select（value=rowId）、list/table 的 filter（字符串）、curve 的 level（整数）、editor 的 submit（选中行的原始列补丁）、custom 的 run（无 value）。默认同名动作，显式 interactions 以 source+event 唯一覆盖；额外允许 select 或 level → run（**该 source 须带 `programId`**，list/table/curve 可选此键），先联动再输出程序与投影。交互不写数据；submit 仅返回待显式用户确认的 edit 命令。

## 自定义受限程序

```ts
type Expr = Cell | boolean | {field:string} | {input:'level'|'selectedId'|'filter'} |
  {op:'add'|'sub'|'mul'|'div'|'min'|'max'|'eq'|'gt'|'lt'|'if'|'concat'|'round',args:Expr[]}
type Program = {id:string,output:Expr,actions?:({type:'edit',key:string,value:Expr} |
  {type:'level'|'filter'|'select',value:Expr})[]}
type Input = {row:Row,selectedId:string|null,level:number|null,filter:string}
```

`await runCustom(program,input,{signal}={})` → `{output:Cell|boolean,actions:[{type,key?,value}]}`。只传 `dispatchInteraction` 给的投影（只含引用列，缺项补 null，无选择时 row={}），字段仅取自身标量，输出只能按纯文本展示。round 一元、if 三元，其余二元；eq 严格相等，concat 把标量拼为文本，其他算术只接受数值。不可访问对象路径。`resolveAction(scene,viewState,action)` → `{viewState:View,command?:Command}` 再校验单个输出动作及目标；UI 必须对比会话/修订/选中/请求代次，过期丢弃，逐项展示并确认后才应用，尤其 edit 不得自动提交。Host 仍走正常命令校验。

隔离边界是进程内的纯数据语言虚拟机，不是任意代码沙箱或独立进程。程序不持有函数、时钟、DOM、文件、网络及其他宿主句柄；无循环、脚本或 HTML/样式指令，文本不作代码。程序和投影在异步让出前复制。最多 48 条交互、8 个程序；每个程序 ≤16 KiB、128 个表达式节点、深度 12、4 个动作。每次输入 ≤256 KiB、执行 ≤96 步，逐步检查取消和 50 ms 墙钟预算，中间文本 ≤2048 字符，结果 ≤8 KiB。解释器不依赖定时器强制抢占；静态预算始终生效。异常仅中止本次调用。

## 可运行示例（演示数据和成长假设，不写入用户场景）

```js
const role = {action:'create',id:'roles',title:'成长试算',fields:[
  {key:'name',label:'名称',type:'text'},{key:'hp',label:'生命',type:'number'},
  {key:'armor',label:'护甲',type:'number'},
  {key:'ehp',label:'有效生命',type:'formula',expression:'(hp+100*($level-1))*(1+armor/100)'}],
  rows:[{name:'云杉',hp:1000,armor:50},{name:'海棠',hp:800,armor:50}],
  metrics:[{op:'avg',key:'ehp',label:'平均有效生命'}],
  layout:{id:'root',type:'group',children:[{id:'pick',type:'list',labelKey:'name'},
    {id:'pair',type:'grid',columns:2,children:[{id:'edit',type:'editor'},{id:'stats',type:'metrics'}]},
    {id:'trend',type:'curve',key:'ehp',min:1,max:10},{id:'cmp',type:'compare',keys:['name','ehp']},
    {id:'proposal',type:'custom',programId:'boost'}]},
  interactions:[{id:'pickRole',source:'pick',event:'select',action:'select'}],
  custom:[{id:'boost',output:{op:'concat',args:['调整护甲：',{field:'name'}]},
    actions:[{type:'edit',key:'armor',value:{op:'add',args:[{field:'armor'},5]}}]}]}
// 初始 1500/1200，平均 1350；{selectedId:'r2',level:3} 选中 1500、均值 1650，首曲线 1200→1350→1500。
const order = {action:'create',id:'orders',title:'采购预算',fields:[
  {key:'qty',label:'数量',type:'number'},{key:'price',label:'单价',type:'number'},
  {key:'cost',label:'小计',type:'formula',expression:'qty*price'}],
  metrics:[{label:'合计',key:'cost',op:'sum'}],rows:[{qty:2,price:8},{qty:3,price:4}],
  layout:{id:'budget',type:'grid',columns:2,children:[{id:'items',type:'table'},{id:'total',type:'metrics'}]}}
// 合计 28；编辑 r2 的 qty=4 后合计 32，无等级或曲线。
```
