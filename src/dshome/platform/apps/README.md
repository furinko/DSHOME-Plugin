# 鲸鱼应用定义 v1 / v2

**分享前请审阅完整定义文本。** 应用名称、模块标识和标题、字段名、公式、按钮文案及动作都会分享。不要把个人资料、密钥或业务内容填进这些位置。导出的是可复用定义，不是业务备份；接收者先预览，确认后再创建新实例。导入不会绑定项目、授予权限或执行按钮。

`index.mjs` 为浏览器与 Host 共用的纯 ESM 接口。所有非法输入均抛错，不静默丢弃未知字段，不改写入参。

- `templates()` 每次提供全新的小说创作、参数曲线、剧情规划和报价单示例。`validateApp(app)` 校验、复制并修剪名称和标题；`parseApp(text)` 严格解析**裸定义**（例如模型输出）。
- `exportPackage(app)` 和 `importPackage(text)` 的封装是 `{"format":"whale-app","version":1,"app":…}`，上限 65536 UTF-8 字节。**只要包含一个 `collection`，`version` 必须为 2；否则仍为 1。** 版本必须是相应的整数字面量。拒绝旧布局、重复 JSON 键、超过 10 层的嵌套、未知或错标版本和未声明字段。实例数据、草稿、绑定、身份、凭据、授权、自动运行和外部脚本不在协议中。`importPackage` 仅返回新定义，不分配运行实例。
- `composeApp(name, [{app, keys?}, …])` 按列表顺序组装；省略 `keys` 取整台，给出时按指定顺序选择。每一项独立重映射模块键及来源引用，同一应用可多次加入。来源必须在同一项里选中，其他项的同名模块不能补位。字段和动作只引用本模块内的字段，无需跨模块重命名。

## 定义

应用 `{name, modules}` 含 1–32 个 `{key, kind, title, config?}`。名称和标题上限 80 个 UTF-16 码元。模块 `key` 以英文字母开头，后续可用字母、数字、下划线与连字符，最长 48，不能重名或使用原型保留名。

`chapters`、`cast`、`params`、`nodes`、`notes` 不接受配置。`editor` 可独立使用，或以 `config: {source: "…"}` 引用 `chapters`。`chart` 必须用同样方式引用 `params`。这些是定义依赖，不是跨项目读取授权。

`custom` 是通用交互模块，无需注册新类型即可增减字段、公式和按钮。例如：

```json
{
  "name": "距离换算",
  "modules": [{
    "key": "distance", "kind": "custom", "title": "路程",
    "config": {
      "fields": [
        {"key":"km","label":"公里","type":"number"},
        {"key":"m","label":"米","type":"formula","expression":"km * 1000"}
      ],
      "actions": [{"label":"增加半公里","target":"km","expression":"km + 0.5"}]
    }
  }]
}
```

- `fields` 为 1–32 个 `text`、`number` 或 `formula` 字段，至少一个原始字段。字段键不允许连字符，以免与减号冲突。标签最多 64 个码元，不能与其他字段标签或标识冲突。
- 公式只读前置数值/公式字段，支持十进制数、正负号、括号和 `+ - * /`，最多 256 个码元、24 层嵌套。仅做有限数值计算；除零、非有限结果均报错。金额示例按普通浮点数计算，不提供财务舍入约定。
- `calculate(config, values = {})` 返回含计算结果的新对象。输入只接受原始字段，空数值默认为 0，空文本默认为空串。`actions` 可省略，至多 12 项；每个按钮的 `expression` 可读当前数值和公式字段。显式调用 `runAction(config, values, index)`（索引从 0 开始）更新一个原始数值字段，复核计算后仅返回可持久化的原始字段。返回值不直接写入核心状态。

## 多记录与状态流转（v2）

`collection.mjs` 独立导出 `collectionTemplate()`（藏书借阅），不会改变 `templates()` 原四项的顺序。`collection` 模块沿用 `custom` 的 `fields` 和可选 `actions`，每条记录分别计算。另有默认视图 `view`（`list` 列表或 `board` 看板）、分组列 `status` 及有向迁移 `transitions`。例如，以下是可以直接替换进应用的模块：

```json
{
  "key":"orders", "title":"委托进度", "kind":"collection",
  "config":{
    "view":"board",
    "fields":[
      {"key":"work","label":"委托","type":"text"},
      {"key":"hours","label":"工时","type":"number"},
      {"key":"rate","label":"时薪","type":"number"},
      {"key":"fee","label":"应收","type":"formula","expression":"hours * rate"}
    ],
    "actions":[{"label":"追加半小时","target":"hours","expression":"hours + 0.5"}],
    "status":{"label":"阶段","initial":"draft","options":[
      {"key":"draft","label":"制作"},{"key":"review","label":"校对"},{"key":"done","label":"交付"}
    ]},
    "transitions":[
      {"label":"送审","from":"draft","to":"review"},
      {"label":"返工","from":"review","to":"draft"},
      {"label":"验收","from":"review","to":"done"}
    ]
  }
}
```

状态选项 1–16 个，标识规则同字段，键和名称不重复。初始状态与每条迁移两端必须存在。迁移 0–64 条，同一出发状态不允许重名动作、重复边或自环；允许声明返工环路，不自动沿边执行。组合时状态和字段键留在各自集合内，即使与旧模块键同名也不改写。

`validateCollection(config, data)` 返回校验过的副本，`null` 表示未写分区，初始为 `{nextId:1, records:[]}`。单集合最多 500 条记录、512 KiB；`{id,status,values}` 只存原始字段值。`updateCollection(config, data, command)` 接受下列命令并返回新数据。核心通过专用 `collection` 命令重新校验，不接受直接覆盖整批记录。

| 命令 | 效果 |
| --- | --- |
| `{type:'add',values}` | 从初始状态开始，按递增序号生成 `r1` 等键，不复用已删除键 |
| `{type:'edit',id,values}` | 局部替换原始字段；不能直接修改状态、记录键或计算值 |
| `{type:'remove',id}` | 只移除指定记录 |
| `{type:'action',id,index}` | 执行该记录的数值按钮，复核相关计算 |
| `{type:'transition',id,index}` | 仅当当前状态等于 `from` 时变成 `to` |

动作与迁移 `index` 从 0 开始，指原定义数组，不是筛选后顺序。`collectionView(config, data, {query?,status?,view?})` 返回 `{view,records,groups}`。可对原始和计算值做不区分大小写的子串查找（最多 256 码元），按状态键筛选，临时切换视图。`groups` 按状态定义顺序保留空组。展示记录含计算字段，编辑时只提交原始字段。记录、序号、搜索条件和当前视图选择都不进入分享包。

## 扩展规则

优先组合 `custom` 的字段和按钮。如需新的原生能力，开发者在 `index.mjs` 的 `kinds` 白名单登记来源类型或纯配置校验器，配套实现视图与测试；新增引用类型必须同时处理校验和组合重映射。变更已有语义时提升包版本，旧实现拒绝未知版本。分享包不能注册代码、安装依赖或调用宿主。
