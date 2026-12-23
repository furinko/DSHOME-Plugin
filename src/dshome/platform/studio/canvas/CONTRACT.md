# 内置绘制扩展 canvas@1

共享入口 `index.mjs`：`validateCanvas(view,table)` 验证并返回纯 JSON 配置副本；`remapCanvas(config,{field?,action?})` 对字段、动作分别调用 key→key 映射，不改变输入；`defaultCanvas(table)` 返回可编辑的重复布局配置；`CANVAS_GUIDE` 由 `ENGINE_GUIDE` 引入。定义显式声明 `extensions:[{key:'canvas',version:1}]`，不提供远端加载器。Field 只能引用同表字段（包括计算列），`view.actions` 由引擎核验为同表动作。

客户端入口 `render.mjs`：`createCanvas(React)` 接收视图层标准属性以及 `canRun(key,id)`。行来自 `viewRows`，选中行来自 `selectedRow`。默认点击图形发 `select`；绑定 `action` 时只发 `run`，不附加选择事件。选择器、当前记录摘要和条件动作按钮为键盘提供等价入口；只读不阻止选择。`canvasPage(view,table,rows,selected,page=0)` 是同一几何投影的纯函数入口，输出本页 shapes（图元、文本、事件）、页码、行和忽略的无效坐标数；不执行任何动作。

示例（视图片段），假定 `points` 已声明 `name` 文本和 `start` 日期：

```json
{
  "key":"milestones", "title":"时间点", "table":"points", "kind":"extension", "extension":"canvas", "labelField":"name",
  "config":{
    "width":640,"height":240,"pageSize":5,
    "marks":[
      {"type":"line","repeat":"once","x":16,"y":18,"x2":620,"y2":18,"stroke":"#80909F"},
      {"type":"diamond","x":{"field":"start","range":[80,560]},"y":{"index":"row","scale":40,"offset":56},"r":6,"fill":"#238289"},
      {"type":"text","x":{"field":"start","range":[80,560]},"y":{"index":"row","scale":40,"offset":44},"text":{"field":"name","maxChars":8},"anchor":"middle"}
    ]
  }
}
```

- 宽高各 80–4096，`columns` 1–16（默认 1），`pageSize` 1–64（默认 64）；配置至多 64 KiB，1–32 个图层，每页至多 2048 图元。按图层顺序绘制。`repeat` 默认 `row`，`once` 只能是静态装饰，`selected` 仅选中行显示，位置索引保持页内原位。
- `rect(x,y,width,height,radius?)`、`line(x,y,x2,y2)`、`circle` 和 `diamond(x,y,r)`、`text(x,y,text,size?,anchor?)`。圆角半径 0–128，字号 8–72，锚点 start/middle/end。文本为最长 160 的单行常量或 `{field,prefix?,suffix?,maxChars?}`，`maxChars` 1–96；缺项为破折号。文本仅通过 React 文本节点显示，无 HTML 路径。
- 坐标和宽高半径使用数值、`{field,scale?,offset?}`、`{index,scale?,offset?}`，为值×倍率+偏移；index 为 item、row、column，从本页 0 开始，行优先。也可用 `{field,range:[a,b],domain?:[min,max]}` 把数值或日期字段线性映射到像素范围（允许反向）。省略 domain 则按过滤后全部行的该列有效极值自动取域，仅一个值时置中；不同字段对齐时显式给相同的递增 domain。缺坐标、异常尺寸、非有限或超出 ±16384 的几何值跳过，不回填零。
- `stroke`、`fill` 只能是 `#RRGGBB` 或 `{field,cases:[{value,color}],fallback}`，最多 16 个不同值，不从数据中直接获取颜色字符串。`strokeWidth` 0–16、`opacity` 0.05–1。动作上方的文字、装饰可用 `passThrough:true` 将点击交给底层，不能同时指定 `action`。没有自定义标签、属性、URL、脚本、CSS、递归或 HTML 接口。

离线验证：`node --test test/studio-canvas/canvas.test.mjs`。包含实际引擎选择和动作回写、空间图、时间轴和重复卡片的纯几何验证。不替代宿主内鼠标、键盘与视觉验收。
