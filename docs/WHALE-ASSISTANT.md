# 鲸鱼助手（第一期：右侧常驻抽屉实时协作）

适用版本：`dshome-plugin@0.5.0-preview.33-whale.8`、DSH `0.3.0-rc.5`。本文记录第一期已实现与验证的范围、权限与安全模型、界面渲染约定、已知边界和验证证据。鲸鱼助手是跨工作台的通用协作入口：不局限于声明 `execution@1` 的台，旧版/普通 v3 工作台同样可以使用。

## 1. 定位与入口

- 入口：Studio 顶栏标签栏最右侧的「鲸鱼助手」（`data-assistant-toggle`）开关按钮，打开右侧常驻抽屉（`data-assistant-drawer`，覆盖在工作台库与 Desk 右侧，不遮挡左侧区域，支持 Escape 收起）。
- 上下文：抽屉自动跟随当前激活标签页的工作台（`boardId`、名称、revision）与用户当前选中行（`ui.selected` 归一化为 `selectedRowsByTable` 行 `_id` 列表，字符串单选与数组多选均兼容）。每张工作台各自记忆自己的助手会话（切换标签不串话）。关联台名与版本显示在头部下方的固定上下文条（`data-assistant-context`），不随消息列表滚动，工作台确认改台后实时刷新版本号。
- 会话模型：抽屉与 Host 侧助手会话管理器通过既有 `api.studio` 桥通信（8 个子动作：`assistantOpen`、`assistantSend`、`assistantGet`、`assistantStop`、`assistantConfirmCard`、`assistantDismissCard`、`assistantReset`、`assistantCardDetail`）。**未修改** `wire.mjs` 的 zod envelope、`STUDIO_WRITE_ACTIONS` 或 `bridge.mjs` 的写栅栏。
- 多轮模型循环：助手在 Host 侧使用自己的多轮工具循环（`host/assistant-core.mjs` 的 `runAssistantLoop`），直接调用宿主 `llm.stream` 流式接口（携带 `messages` 历史与 `tools` 声明），支持文字增量预览（前端运行期每 400ms 拉取快照渲染 `streamText`）。**不修改也不复用单轮隔离契约的 `runMaker` / `runTaskAgent` / `agent.runAgent`**。

## 2. 第一期范围（明确做与不做的）

- **做**：
  - 实时多轮对话与插话：助手运行时用户可以继续发送消息（插话进入 `session.inbox`，在当前工具批次全部结果落盘到历史后、下一次模型调用前注入，绝不插入到未闭合的工具调用与结果之间）；「停止生成」中止模型流并保留半截回复，未发出的插话退回输入框。
  - 只读查台：工作台结构概览（表/字段/transitions/公式/权限/视图）、分页读完整定义 JSON、查询表行（含公式计算值，支持 `_id`、投影、eq/in/contains 与分页）、读 `ENGINE_GUIDE` / `CAPABILITIES` 切片、只读列出受控任务摘要（不启动/暂停/批准任务）。
  - 会话内临时草稿：`wb_write_draft`（`create`/`append`/`replace`，单次 ≤60,000 字、单篇 ≤262,144 字，支持长章节分段追加）与 `wb_read_draft` 分页读取。草稿只存在会话内存，不落正式表。
  - 对话改台 + 确认卡：会话级改台草案（`patch` 原子 JSON 补丁 + `validateDefinition` 白名单），`wb_validate_definition` 用 `revisionOf` 在保留现有行数据的投影上预演并试算公式，`wb_stage_design_card` 生成改台确认卡（含变更 diff、统计与 `execution@1` 权限摘要卡 `buildExecutionSummaryModel`）。用户点击「确认应用」才调用 `store.run('revise', { expectedRevision, requestId })` 单次写入。
  - 数据修改确认卡：`wb_propose_data_change` 支持 `add`/`edit`/`transition`/`remove`（自动识别带 `transitions` 字段的更新用 `transition`），值可以是字面量或 `{draftId, revision}` 引用本助手草稿（写入时解析为草稿正文快照）。先在内存里 `editData` 完整预演类型、约束、主键唯一、状态迁移边（失败直接把错误码/原因返回给模型自纠、绝不生成卡片），通过后才生成卡片。同一工作台未确认的多次数据修改**累积到同一张卡**，用户一次点击确认后经一次 `store.edit` 原子写入（Board 只 `+1` 修订）。
- **不做（第一期明确排除）**：
  - 不代发起后台 `taskStart` 任务、不代跑批次任务；
  - 不让 AI 自主批准提案（绝不调用 `taskDecide approve` 冒充 owner；`actor` 审批账本保持真实）；
  - 不做沙箱无人值守全托管直写；
  - 不接入任意 shell、任意网络、任意脚本工具；不授予目录文件读取工具（`project_read` 不在助手工具集中）。

## 3. 界面渲染、布局与安全约定

- **安全 Markdown 子集（仅助手回复与流式预览，用户消息保持纯文本）**：`client/assistant-markdown.mjs` 零外部依赖，先用纯函数解析为 JSON AST（`parseAssistantMarkdown`），再由 `createMarkdownRenderer` 只用 `React.createElement` 文本子节点渲染；不使用 `dangerouslySetInnerHTML`，不生成 `a`/`img`/`script` 等标签或 `href`/`src`/`on*` 属性，原始 HTML/脚本一律按字面文本显示。支持 `**粗体**`（不解析 `__` 以免误伤 `__proto__` 等标识符）、`` `行内代码` ``、围栏代码块（含流式未闭合围栏、语言标签白名单清洗）、1–4 级标题、连续无序/有序列表与段落内换行；未闭合的 `**` 或 `` ` `` 原样保留字面字符，线性扫描无回溯爆炸。
- **滚动跟随**：消息滚动体（`data-assistant-body`）默认在距底部 80px 内跟随新消息/流式文字/卡片状态变化自动滚到底；用户上翻超过阈值即暂停跟随并浮出「↓ 回到最新」按钮（`data-assistant-scroll-bottom`，使用不透明的 `--dsw-alias-bg-layer-1` 背景与加深阴影，避免叠在文字上透底），点击后回到最新并恢复跟随；用户主动发消息时自动回到最新。切换工作台或「新对话」重置为跟随状态。
- **紧凑确认卡与满步提示**：改台确认卡默认折叠详细角色权限矩阵，但常显权限摘要条（`受控执行权限摘要（execution@1）` 标题 + `propose-only` 标签 + 「展开权限明细」按钮，`data-assistant-exec-toggle`）；展开后渲染完整 `renderExecutionSummaryNode`（含各角色读写授权与 `propose-only` 黄框说明）。确认/暂不应用按钮在默认折叠态下首屏即可点击。若单轮达到 `maxStepsPerTurn` 步数上限暂停、且本轮已成功发出确认卡且卡片仍为 `pending`，Host 将结尾助手文案替换为明确的「确认卡已生成并放在上方（尚未写入工作台）…无需回复『继续』」指引（仍保留 `pause` 标记如实记录循环触顶），避免用户误以为尚未生成卡片而误点「继续」多花模型调用；本轮未发卡而触顶时保留原通用暂停文案。
- **确认后目录与外层标签同步**：确认卡写回成功后，若当前标签干净且不忙，`onAssistantBoardCommitted` 同时调用 `current.load()` 刷新 Desk 详情与 `session.reload()` 刷新目录摘要 `snap.boards`——后者驱动 `onCatalog` 把最新 `revision` 投影给外层导航（`center/session.mjs` 的 `studioBoards`），使外层左侧栏工作台标签的版本号后缀与 Studio 主区同步更新。
- **防挤压底栏**：底栏自上而下为「模型下拉整行 +（运行中）停止生成」、输入框、「左侧快捷键/运行提示 + 右侧发送/插话发送按钮」操作行（发送按钮 `flex:none; white-space:nowrap; min-width:76px`，不会竖排换行）、独立小字内存/确认提示行。

## 4. 安全、生命周期与预算模型

- **确认卡与防覆盖**：
  - 改台/数据卡在 Host 侧保存完整执行载荷（`draftDefinition` / `actions`），快照轮询只下发轻量预览投影（权限摘要、`diff`、截断预览与字数），用户点「查看详情」才按需调 `assistantCardDetail` 取全文。
  - 确认前重新 `store.get` 检查 `board.revision === card.baseRevision`；不一致则卡片标 `stale` 失效，**绝不覆盖外部修改**，并向后续对话注入 `[系统事件]` 说明。`store.run` 内部还有 `expectedRevision` CAS 二次把关。
  - 幂等：卡片首次确认后 `status='committed'`，重复点击直接返回现状不再写；单次写回使用确定性 `requestId = 'asrc_' + cardId`（同一卡多次/并发提交由 store 的 `requestId` + digest 幂等去重），Host 侧 `card.promise` 单飞合并并发确认，前端另有同步 `confirmingRef` 锁保证双击只发 1 次确认 RPC。数据修改写回后清理会话内 `dataDraft`，改台写回后清理对应 `designDraft` 并使同板其他待确认改台卡作废。
  - 用户点击「暂不应用」使卡片 `dismissed` 并注入 `[系统事件]` 告知模型未写入，模型不会在下一轮重复推同一张卡。用户在普通输入里伪造以 `[系统事件]` 开头的文本会被改写为 `用户补充：…` 前缀，不能冒充宿主可信状态事件。
- **Peer 归属与生命周期**：会话创建时绑定 `peer`（连接 `AbortSignal`，与 `jobs.mjs` 的 `peer` 语义一致），所有会话 RPC（包括确认、详情读取、取消）都校验 `session.peer === access.peer`，跨连接/跨会话一律 `NOT_FOUND`（不泄露存在性）。后台模型轮不使用单次 RPC 的请求 signal（RPC 返回即失效），而是使用会话自身的 `turnCtrl` + `peer` 信号，并在每步与每个工具前后检查 `owner()`、`!closed`、`generation` 一致；断连、`revoke(peer)`、降权或 Host `dispose` 都会中止全部在途模型流。
- **历史完整性与重置隔离**：`repairToolHistory` 在轮次异常/中止后补齐所有未应答的 `tool-call` 对应的 `CANCELLED` 工具结果，确保下一轮发给 `LlmRuntime` 的历史永远没有悬空工具调用；`projectHistory` 按「assistant + 连续 tool 结果」原子单元做尾部窗口裁剪，绝不把工具结果与它的调用拆散。`assistantReset` 通过 `generation++` 与整体替换数组/Map 隔离旧异步轮的迟到写入（旧轮 `finally` 不会污染新会话的 `status`/`streamText`）。
- **`llm.stream` 消息契约（已核对宿主 rc.5 asar 源码并由 Electron 探针验证）**：
  - `assistant` 历史消息携带 `source: { kind: 'model', provider, model }`（宿主 `LlmRuntime.forAdapter` 会读取 `message.source.replayState`，缺 `source` 会抛错），`tool` 消息携带 `toolCallId` 与 `source: { kind: 'tool', callId }`，`content` 为非空 `{type:'text',text}` 块；工具参数以 JSON 对象字符串放在 `tool-call` 的 `arguments`。
  - 流块处理遵循 `StreamChunk`：支持 `text`/`reasoning`（reasoning 不进历史、不外传）/`tool-call` 的 `block-start`/`delta`/`block-end`；兼容无参 `{}` 工具仅有空 `argumentsDelta` 而 `block-end` 为 `'{}'` 的适配器行为；`finish.kind` 非 `stop`/`tool-calls`（如 `max-tokens`/`aborted`/`error`）一律拒绝采用并映射到安全错误码，绝不回显 provider 原始错误里的 URL/请求头/密钥。
- **用量记账与预算默认值（默认不设人为配额，手动停止为主刹车）**：
  - 助手每次模型调用用 `budget.reserve('operation')` 占用共享预算槽。共享池四项小时配额（调用、制作步、任务步、token）默认全为 `null`（无上限，不自动抛 `OVER_BUDGET`），`remaining` 对应为 `null`；保留最大并发（默认 4，`CAPACITY`）保护。已启动调用即使失败/中止只要拿到 provider 上报 usage 也会 `settle` 结算并计入 `used`，不静默退账；`used` 与 token 用量照常展示供用户判断消耗。
  - 助手共享调用以 `kind:'operation'` 记账，不计入 `makerSteps`/`taskSteps` 计数；`budget.mjs` 快照形状保持不变（仅 `remaining` 在对应上限为 `null` 时取 `null`）。
  - 助手管理器的四项配额——滚动一小时步数 `maxStepsPerHour`、滚动一小时 token `maxTokensPerHour`、单会话累计 token `maxSessionTokens`、单轮最大模型步数 `maxStepsPerTurn`——默认全为 `null`（不设自动配额、不自动暂停），允许显式传正整数或 `null`；显式设为正整数时仍在 `llm.stream` 之前拦截或在单轮到达步数后干净暂停（暂停提示区分未发卡可回复「继续」与已发卡直接点确认）。
  - 保留单步输出 `maxTokensPerStep:8192`（单次模型响应 `max_tokens` 参数）与单步工具数（默认 8 个，超出部分不执行但补 `LIMIT` 工具结果保证工具链闭合）、上下文/载荷大小上限——这些防单次请求畸形膨胀，不是小时/会话配额。用户的「停止生成」按钮、断连与撤权会立即中止在途模型流；所有写入仍走 `propose-only` 确认卡 + `baseRevision` CAS 人工确认。

## 5. 构建与文件位置

新增文件均在 `scripts/build-dshome.mjs` 白名单规则内（未修改、未放宽构建脚本；`assistant-markdown.mjs` 位于 `client` 目录、零外部导入，符合 `client` 面无内建/外部依赖约束）：
- Host：`studio/host/assistant-core.mjs`、`studio/host/assistant-tools.mjs`、`studio/host/assistant.mjs`（host 面仅用 `node:crypto` 外部依赖）。
- 共享纯模型：`buildExecutionSummaryModel` 位于共享 `studio/execution/model.mjs`；`studio/client/execution-summary.mjs` 为单行 re-export。
- Client：`studio/client/assistant.mjs`、`studio/client/assistant-markdown.mjs`（纯 AST 解析 + React 文本节点渲染 + 滚动阈值判断）、`studio/client/assistant-locale.mjs`（中英键集合一致，独立于 `studioZh`/`studioEn` 不改变原词典形状）；`studio/client/index.mjs` 挂载顶栏开关与右侧抽屉。
- 改台卡确认后通知父级 Studio：`onBoardCommitted` 在当前打开的就是该台且**无未保存编辑、不忙**时调用 `tab.load()` 刷新 Desk，否则只刷新列表目录（绝不静默丢弃用户在 Desk 未保存的手工编辑）。

## 6. 已验证与未验证边界（诚实清单）

- **离线已验证（零真实模型、零网络）**：
  - Node 单元/集成/UI 测试：`test/studio-host/assistant.test.mjs`、`test/studio-client/assistant-drawer.test.mjs`（抽屉 / `createStudio` + 真实 Host 管理器 + 真实内存 store 的端到端组件流）与 `test/studio-client/assistant-markdown.test.mjs`（纯 AST 解析、未闭合标记字面保留、原始 HTML/脚本按字面转义、零 `dangerouslySetInnerHTML`/`href`/`src`/`on*` 属性断言、滚动阈值边界）。覆盖权限明细默认折叠/点击展开与收起、Markdown 在助手气泡内渲染而用户气泡保持纯文本、固定上下文条不在滚动体内、流式智能跟随与上翻暂停及回到最新（含不透明背景样式断言）、发送按钮防竖排、满步发卡专属提示与确认闭环（对照组无卡满步保留原提示）、以及确认后 `tab`/`session.reload`/`onCatalog` 外层投影三处版本同步刷新。
  - 真实 rc.5 `LlmRuntime` Electron 离线探针：`test/studio-host/sdk-assistant.mjs`（`ELECTRON_RUN_AS_NODE=1` + 本地脚本 `LlmAdapter`）。
  - 全量离线套件、打包字节一致性、既有 rc.5 Electron 探针与内存变异负控（本地审计证据目录见 `audits/` 下各轮报告）。
- **桌面真机与小预算真模型已验证**：
  - 通过官方 `pluginManager` 部署候选后，在桌面真实 GUI（可信鼠标点击与输入）完成了 0 模型抽屉开关/上下文绑定/模型选择检查，以及三环节真模型试用（只读查台问答 → 对话改台确认卡含权限摘要并确认应用 → 临时草稿引用生成数据确认卡并确认写入），事后用 `restore` 将工作台恢复至试用前内容并复核磁盘分块哈希。具体模型、预算数字与版本号以本地审计目录 `audits/whale-assistant-live-20261226/` 与后续审计目录的报告为准。
- **仍未验证 / 限制（如实说明）**：
  - 长篇连续多轮写作（几十轮、多章节成稿）的质量与 token 成本稳定性、完全开放式模糊需求下的工具规划泛化成功率（仅小样本验证）；
  - 屏幕阅读器全流程、跨进程多窗口同时操作同一助手会话的并发一致性；
  - 助手对话历史跨宿主重启持久化（第一期为内存会话，重启清空，UI 已明示）；后台任务代跑、批次预授权与沙箱全托管属于第二期及以后。
