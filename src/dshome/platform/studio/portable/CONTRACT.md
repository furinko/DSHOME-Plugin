# 制作台 · 分享、拆装和 32 版升级

`index.mjs` 是共享的纯同步 ESM 端口。输入应是普通 JSON。所有操作返回独立结果或抛错，无读写磁盘、加载扩展、模型调用、持久化和发布。由宿主鉴权并复查修订；导入、组合和升级的结果都是草案，确认后新建工作台。

## 分享

- `exportPackage(definition)` → `{format:'whale-app',version:3,definition}` 的 JSON 文本。只传定义，不能传整个 Board。`importPackage(text)` → 经校验的定义；导入只接受该三键外壳（`format:'whale-app'`、`version:3`、`definition`），裸定义或其它外壳均拒绝。超限、JSON 语法错误与外壳不符的错误消息都写明外壳形态，导入页提示与中英文 locale 同口径（不接受裸定义；导入不自动武装触发器）。旧台需先升级副本再导出。`PORTABLE_LIMIT` 是 UTF-8 文件上限 1 MiB，定义另受引擎限额约束。
- 导入检查深度、重复 JSON 成员（含转义别名）、版本字面量、非法原型键、类型和结构；进出均经 v3 引擎校验，受信扩展按本机支持版本检查，不从包内取可执行代码。
- 不传记录、绑定、授权、来源定位、历史或项目。**标题、字段、说明、公式字面量、枚举、画布文字和所有默认值仍是公开内容**，默认值不代表项目原始数据。路径、脚本或凭据的常见模式会被拒绝，但无法据内容自动识别任意业务秘密或抄入的原值。发送前须人工审阅，检查无私有信息。
- `tool@1` 的程序和初始输入属于公开定义。另对解码后的字符串及模板字面量执行分享检查。组合时重映射视图、表和字段依赖，不改写程序内的本表字段键。合成回放、临时输入和验收历史均不随包传递。

## 组合

- `composeDefinitions(name,[{definition,keys?:string[]},...])` → 仅定义。省略 `keys` 代表整台，保留未被视图引用的表、动作和扩展。给出键则只取指定视图及所需完整表、动作和扩展，跟进联动、可见条件、动作条件、效果及递归公式依赖。引用按单个来源解析，来源可重复；跨来源不按标题或同名键自动合表。
- 表、视图、动作按来源分配新键；局部字段键、扩展身份、公式文字和数据字面量不改。画布动作同步重映射。视图保留原声明顺序，若拆掉主视图会改变默认选中行的排序或上游联动，则提示同时勾选所需主视图，不擅自增卡。原布局按顺序保留，跨台按最大列数折算跨度。引擎限额无法满足时拒绝，绝不裁掉数据或引用。
- `inputs.mjs` 的 `missingInputs(definition)` 返回没有无条件录入入口的可写表。`addInputViews(definition)` 仅响应用户在设计器的显式点击，追加通用表单/表格，保留既有布局项；不解锁只读列，不新建数据，不为扫描表添加入口。缺少来源的只读表需要另行配置，组合和导入不会沿用原项目授权。
- 含 `{key:'operations',version:1}` / `operations` / `triggers` / `views[].operations` 的定义可正常导出、导入并通过 v3 引擎校验（保留全部作业、触发条件声明与扩展；不静默丢弃），但 `composeDefinitions` 当前不支持且**明确拒绝**（不静默丢作业/触发器）；`addInputViews` 保留既有 `operations`/`triggers`/`extensions`/`views[].operations`。分享包只含定义，不携带 Board 数据、provider/model 绑定、凭据、武装状态、运行记录或提案；definition 中的 `armed`/`runs` 等非白名单键、未知触发器类型/字段、凭据/模型字段被 schema 拒绝；未知扩展版本仍 `EXTENSION` 拒绝。导入不会自动武装任何触发器，武装只能由 owner 在 Host 内显式完成。
- 含 `{key:'execution',version:1}` 与顶层 `execution` 的定义可正常导出、导入并通过 v3 引擎校验（保留角色、任务、权限声明、输入选择与收紧后的 limits），`addInputViews` 保留 `execution` 与扩展；`composeDefinitions` 当前不支持且**明确拒绝**（不静默丢弃受控任务定义）。分享包仍只有 `{format:'whale-app',version:3,definition}` 三键，不携带 Task/Run/Proposal/Approval/草稿、台账、provider/model 绑定、凭据、来源路径或 Board 数据；`execution` 内的 `autonomy`/`autoCommit`/`schedule`/`webhook`/`script`/`model`/`credentials`/`runs`/`drafts` 等非白名单键被 schema 拒绝，未知扩展版本仍 `EXTENSION`。`CAPABILITIES.execution` 当前仅声明定义契约与纯逻辑已交付，Host 运行接线未启用。
- 含 `{key:'playbook',version:1}` 与顶层 `playbook` 的定义可正常导出、导入并通过 v3 引擎校验（保留 `stages` 及 `taskKey/views/allowEmptyInputs/outputTable/next` 与 `branches(when/next/table)/loop(maxVisits)` 校验，`branches` 以纯 JSON 字符串往返无损），`addInputViews` 保留 `playbook`；`composeDefinitions` 明确拒绝含 `playbook` 或 `playbook@1` 扩展声明的定义（不静默丢阶段流程或误配扩展）。分享包仍只有 `{format:'whale-app',version:3,definition}` 三键，不携带 Runner 内存状态（含 `pins` 目标游标、`loopVisits` 与 `loopPause`）、任务台账或模型绑定。

## 旧台

`previewUpgrade(state,boardId)` → `{definition,data,mappings:string[],warnings:string[]}`。只读当前有效项目分区；跨分区、已归档、损坏或超限则拒绝。保留原台、历史和其他分区，不带授权或编辑现场。宿主确认前须重读旧库修订号。

- 章节和联动编辑器共用正文表；独立正文、笔记、人物各保留原始内容。节点坐标和连线分别迁到节点表与有向边表，不承诺原拖拽交互。
- 数值输入保留显式 0、未填为未知；不完整数字原文单列保留并警告。自定义公式及按钮按旧词法改名，摘要列出旧版按 0 试算与新版未知传播造成的结果差异。记录集合保留记录 ID、初态、已存值、按钮和有向状态边；状态值改用原显示名称，空边集保持锁定。
- 旧攻击力演示只做兼容：已保存参数归入标明示例的单例表；从未保存的示例参数不写入副本。沿用旧版公式和等级 1–100 的虚拟扫描，不将其视为真实项目规则。
