# 鲸鱼助手（宿主完整会话版：右侧并排抽屉 + 官方会话界面内嵌）

适用版本：DSH `0.3.0-rc.5` 起（`main` 最新架构）。本文说明宿主真会话架构下的鲸鱼助手能力边界、权限与安全模型、工作台布局与视图导航约定、构建位置与验证状态。鲸鱼助手是跨工作台的通用协作入口，不依赖特定领域或特定表结构。

## 1. 定位与入口

- 入口：Studio 顶栏标签栏最右侧「鲸鱼助手」（`data-assistant-toggle`）开关按钮。打开后抽屉（`aside[data-assistant-drawer]`）位于工作台主区右侧的弹性并排轨道 `.wsc-mainrow > .wsc-maincol + .wsc-asst`（宽度 `min(460px,44cqw)`），与业务面板并排排列，**不使用 absolute 覆盖层**，不再遮挡视图内容或「回到最新」按钮；窄屏（容器宽 ≤980px）自适应改为纵向排列。支持 Escape 或头部 `×` 收起。
- 上下文：抽屉自动跟随当前激活标签页的工作台（`boardId`、名称、revision）和用户当前选中行（`ui.selected` 归一化为 `selectedRowsByTable`）。选中行变化经 450ms 防抖通过 `assistantOpen(sessionId)` 更新 Host 侧会话绑定上下文，不发送用户消息、不触发模型调用。关联信息写入隐藏但可读 textContent 的 `data-assistant-context` 元素（不额外占一行高度）；抽屉顶栏收敛为两行：第一行会话切换下拉按钮（短标题+`▾`）+「新对话」+「宿主聊天 ↗」+关闭，第二行三个紧凑确认卡审批档按钮 `手动 / 数据自动 / 全托管`（`data-assistant-approval-mode` = `manual`/`data`/`all`，纯 button，只管确认卡不管任务提案）+ 不换行短提示（完整说明在 `title`）。
- 会话与消息载体：**直接借用宿主完整会话**（宿主 `SessionController` / `AgentLoop` / `LlmRuntime` / `ctx.tools` / `systemPrompt` / 持久化与压缩体系）。旧版自写的 `assistant-core.mjs` 多轮 `llm.stream` 循环已退役；`assistant-core.mjs` 只保留 `domainError`/`safeMessage`/`concealPaths`/`DOMAIN_CODES` 纯辅助函数。
- 界面内嵌：抽屉内不重画聊天气泡，而是复用宿主官方会话组件：
  - 客户端在 `'main'` 槽位注册声明专属子槽位 `whale.assistant.session`（`scope:'session'`），把 `SessionProvider`、`renderSlot`、`ctx.sessions` 与 `uiWorkspace.openSession` 经 `hostBridge` 透传给抽屉。
  - 抽屉用 `ctx.sessions.retain(sessionId, { source:'gateway', facets:{ conversation:true } })` 取得 `SessionReference`，以 `<SessionProvider session={ref}>` 包裹 `renderSlot('whale.assistant.session')`。
  - 子槽位组件（`studio/client/assistant-host.mjs`）照宿主 `ui-subagent` 的官方嵌入范式调用 `renderFactorySlot('conversation.content', { variant:'embedded', phase:'active', hero:false, onWorkspaceSelected }, { slots:{ views: FixedChatConversationView } })`（固定用活跃对话相位与底部 docked 输入条，不走主会话 hero 落地页/选工作区行，避免空白新会话触发官方 `hero && chipTitle === undefined` 的 inert 输入框规则）；`FixedChatConversationView` 固定渲染 `conversation.session` 的 `chat` 视图。
  - 因此聊天流、工具调用卡、Markdown/diff 渲染、自动滚动与回到底部按钮全部由宿主官方组件负责；输入区由官方 `conversation.composer` 链与 `conversation.composer.bar` 负责——模型选择器、权限档选择器、计划模式开关、停止/排队/插话、附件以及**审批卡/提问卡接管输入框**均原生生效，不走自写瀑布监听，无审批竞态。

## 2. 能力范围与安全边界

- **宿主原生能力（由会话当前 Agent 预设与权限档决定）**：文件读写/搜索、终端 PowerShell/bash、网络、技能、Todo、子代理、上下文自动压缩、会话 JSONL 落盘持久化等。抽屉不再要求模型「不碰本机路径」；默认创建会话使用 `agentPreset:'standard'`（确保 `wb_*` 工具不被 `chat` 预设的 `tool-registry-native allow` 白名单过滤；若预设组合不支持则回退宿主默认预设创建）。宿主权限档位由用户在官方输入框权限选择器中自行切换。
- **工作台 `propose-only` 铁律**：改工作台定义或手拼改正式表数据**绝不**通过 shell/脚本直接改存储文件，而是调用 14 个宿主注册的 `wb_*` 工具生成确认卡或发起受控任务内核提案：确认卡按「确认卡审批档」落表（`manual` 数据/改台卡手点，`data` 自动批普通数据卡，`all` 额外自动批台卡；含删行数据卡始终手点）；任务提案由用户手点、本台「自动批准提案」开关或托管推进处理：
  - 只读查台：`wb_overview`、`wb_read_definition`、`wb_query_rows`、`wb_guide`、`wb_task_list`（只读列任务，不启动/暂停/批准任务）。
  - 会话临时草稿：`wb_write_draft` / `wb_read_draft`（只存 Host 内存草稿区，不写正式表；长文支持 draftId+revision 引用，≤60,000 字/次、≤262,144 字/篇）。
  - 改台卡：`wb_patch_definition`（内存草案原子 JSON 补丁）→ `wb_validate_definition`（`revisionOf` 保留数据预演 + 全量 `validateDefinition`）→ `wb_stage_design_card`；另有 `wb_reset_design_draft`。
  - 数据卡：`wb_propose_data_change`（`add`/`edit`/`transition`/`remove`，自动识别带 `transitions` 字段用 `transition`，先在内存 `editData` 预演通过才发卡；同板未确认修改累积进同一张卡）。
  - 任务工具：`wb_start_task` 与 `wb_task_detail`（只发起与只读跟踪受控任务）。**模型侧没有 `wb_decide_proposals` 工具**（已从 `wb_*` 工具表移除），模型不能绕过本台自动批准开关自行批准任务提案；任务提案批准统一经内核 `taskDecide` CAS 原子提交。

## 3. 宿主工具注册、会话绑定与提示词段

- **`wb_*` 工具注册到宿主工具根**：`createAssistantManager` 在首次 `assistant*` RPC 时惰性通过 `hostCtx.get('tools')`（非助手 RPC 与启动阶段零 `ctx.get` 触碰） 取得宿主 `ToolsService` 并直接调用 `register` 注册 14 个 `wb_*` 工具（带 `output:{schema:{type:'string'}, render}` 原生契约，`execute` 返回 JSON 字符串），保存每个返回的释放函数并缓存每个绑定会话的 `toolMap`。`manager.dispose()` 逐个调用释放函数，工具全部注销（不额外声明 `inject`，最小无 `tools` 测试宿主自动跳过）工具名与业务处理完全复用 `assistant-tools.mjs` 的 `buildAssistantTools`（未改工具内部业务逻辑）。
- **按调用会话定位绑定**：工具 `execute(args, exec)` 从 `exec.agent.session.id` 找到 Host 侧 `sessions` 映射中的绑定记录 `s`。未绑定（非鲸鱼助手打开的会话）或绑定已失效/peer 已断开时返回 `{ok:false, code:'DENIED'|'CANCELLED'}` 字符串，**不读写任何工作台**。
- **动态 `systemPrompt` 段（会话作用域隔离）**：
  - 绑定会话的 `agent.ctx.systemPrompt.section({ name:'whale:assistant', order:40, text:() => buildAssistantSystemPrompt(s) })` 注入该会话专属动态提示词段，包含工作台实时协作搭档身份、双工具能力分工说明、工作台 `propose-only` 铁律（含向用户说明改动点与影响）、`recentSystemEvents` 用户点击驱动的下一步协作规则、专属工作区目录边界，以及实时共享上下文 JSON（`boundBoard`、实时刷新的 `boardDigest`（各表 label/rowCount/fieldKeys 与视图概览，`assistantGet` 每次轮询同步刷新）、`selectedRowsByTable`、`recentConfirmCards`、`knownBoards`、`workspaceCwd`、`workspaceIsUserSpecified`），以及通用正向协作原则（始终以用户最新的话为准、只做用户要的事/附带动作先问一句、宿主侧栏分组与会话归档交用户在界面管理、用户指定目录优先于默认目录、像并肩同事一样简明汇报）和 `recentSystemEvents`。
  - 通过 `hostCtx.get('events')`（`eventsBus.on('session/event')`）监听 `turn/start`（在 `preStep` 与 `systemPrompt.assemble` 之前同步触发，遵守项目 `index.js` 不监听 `agent/created` 的架构红线），在每次会话冷恢复/重启后的首轮组装前为当前 live Agent 自动挂接；同时 `assistantOpen`/`assistantGet` 中的 `ensurePromptSection` 幂等自愈（比对 `agent.ctx` 引用），关闭/撤销/断开时 `removePromptSection()` 注销。其它非绑定会话不会看到该段。
- **卡片结果回告模型与主动唤醒（真实可见消息 + 提示词段双通道）**：确认卡落表、失效/失败或用户暂不应用后，Host 一方面把 `[系统事件] ...` 追加到 `s.systemNotes`（最多保留最近 8 条）供下一轮动态 `systemPrompt` 段读取；另一方面主动调用宿主正式 `sessionController.prompt({requestId:'wr_…', sessionId, mode:'queue', content:[{type:'text',text:'[工作台回执] …'}]}, signal)`（`signal` 为真实 `AbortSignal`，满足网关 `signal.throwIfAborted()`；`source` 由宿主网关构造成 `{kind:'user', rpcId:requestId}`）投递**真实可见的 `[工作台回执]` 消息**到会话流，模型立即被唤醒继续推进，不再需要用户手动补一句「确认了」。`requestId` 由 `sha256(sessionId+dedupeKey)` 确定性生成并由宿主幂等去重；同一终态卡片只唤醒一次；自动批任务提案按批次合并唤醒一次。防死循环双保险：滑窗限频（默认 120 秒内最多 6 次，超限进入冷却并显示 `turnNotice.kind='circuit'` 提示用户手动继续）+ 唤醒前检查会话未关闭、存活、未归档（`workspaceRegistry.archivedSessionIds`）。用户普通输入伪造 `[系统事件]` 或 `[工作台回执]` 前缀都会被改写为 `用户补充：…`。
- **任务提案落表统一唤醒出口**：`controller.mjs` 对共享内核 `tasks.run` 包一层薄观察器，任何路径（阶段面板手点、任务面板手点、抽屉手点、本台自动批准泵、托管推进、reconcile）的 `taskDecide` 成功落表都经同一去抖合并（默认 200ms）调用 `assistant.notifyBoardTaskCommitted`，统一刷新跟踪任务与 `boardDigest`、递增 `lastTaskCommit.seq` 触发工作台表格刷新、写一条系统事件/通知，并以 `dedupeKey = task-commit:${boardId}:v${revision}` 投递一次 `[工作台回执]`（同 Board 修订 45 秒窗口内不重复唤醒，重放回执不重复唤醒）。因此不再存在「面板批了模型不知道」或「抽屉和面板各叫一次」的分裂。
- **Host RPC（沿用既有 `api.studio` 桥与 zod envelope，未改 `wire.mjs`/`bridge.mjs`）**：
  - `assistantOpen {boardId, sessionId?, context?, cwd?}`：`sessionId` 为宿主会话 ID（允许 `[A-Za-z0-9_.:-]{1,160}`）。传入 `sessionId` 则创建或复用绑定（同 peer 校验；跨 peer 一律 `NOT_FOUND`）；省略 `sessionId` 时通过宿主 `sessionController.create` 新建宿主会话（默认 `agentPreset:'standard'`，目标目录：未显式传 `cwd` 时，用 Node `fs/promises` `mkdir(recursive)` 确保默认目录 `<DSH_HOME || ~/.dsh>/whale-assistant-workspace` 存在并写入 `README.md`（`flag:'wx'` 不覆盖已有文件），优先通过 `workspaceRegistry.resolveByPath`/`create` 幂等解析或创建「鲸鱼助手工作区」侧栏分组并以 `workspaceId` 经 `sessionController.create({ agentPreset:'standard', workspaceId })` 创建会话（左侧栏「鲸鱼助手工作区」分组可见、可在宿主界面交叉打开，目录同时作为普通 `cwd`）；若宿主无 `workspaceRegistry` 或分组创建失败则回退普通目录 `cwd` 并透出 `workspaceTitle:null` 或 `workspaceSetupError`，不阻塞会话创建）；若显式传入 `cwd` 则直接使用该目录并标记 `workspaceIsUserSpecified:true`。返回 `{sessionId, hostSession:true, status:'bound', cards:[publicCard...], context, lastKnownBoard, workspaceTitle:null, workspaceCwd, workspaceSetupError?, ...}`。助手会话标题由 `sc.rename` 命名 `鲸鱼助手 · <台名>`。返回 `{sessionId, hostSession:true, status:'bound', cards:[publicCard...], context, lastKnownBoard, ...}`。
  - `assistantGet {sessionId}`：返回轻量卡片投影、选中行上下文与缓存版本信息，驱动抽屉卡片区刷新。
  - `assistantSend {sessionId, text, context?, requestId?}`：薄封装转发宿主 `sessionController.prompt({requestId, sessionId, mode:'queue', content:[{type:'text',text}]})`（抽屉内不使用它——官方输入框直接走宿主发送）。`assistantStop` 调用宿主 `sessionController.cancel`。
  - `assistantConfirmCard` / `assistantDismissCard` / `assistantReset` / `assistantCardDetail`：保留卡片确认、暂不应用、草稿重置与按需取详情。`assistantReset` 只清空当前绑定的卡片/草稿暂存区（不删宿主持久化会话历史）；抽屉「新对话」通过省略 `sessionId` 调 `assistantOpen` 创建**全新宿主会话**并切换抽屉绑定，旧会话历史完整保留在宿主聊天列表中。

## 4. 确认卡与生命周期安全模型

- **摘要与全文分离**：快照只下发 `publicCard`（`diff`、统计、`executionSummary`、截断 `ops`），用户点「查看详情」才调 `assistantCardDetail` 获取完整 `definition` 或 `detailOps`。
- **CAS 防覆盖**：确认前重新 `store.get` 校验 `board.revision === card.baseRevision`，不一致标 `stale` 绝不覆盖外部修改；`store.run` 内部 `expectedRevision` CAS 二次把关。
- **幂等与单次原子写**：`status='committed'` 后重复确认不再写；确定性 `requestId = 'asrc_' + cardId` 由 store 幂等去重；`card.promise` 单飞合并并发确认；前端 `confirmingRef` 防重复点击。改台写回清理对应 `designDraft` 并使同板其它待确认改台卡 `superseded`；数据写回清理 `dataDraft`。写回经 `store.run('revise'|'edit')` 一次原子完成。
- **Peer 归属与生命周期**：绑定记录持有 `peer`（连接 `AbortSignal`）与 `owner`；所有卡片/读取/确认/停止 RPC 校验 `s.peer === access.peer`，跨连接一律 `NOT_FOUND`。断连、`revoke(peer)` 或降权时关闭绑定、注销提示词段、从 `sessions` 移除（此后 `wb_*` 宿主工具立即拒绝该会话调用），但不删除宿主已落盘的历史会话。
- **会话 ID 记忆**：客户端按 `boardId` 把 `hostSessionId` 存于 `localStorage`（键 `whale.assistant.hostSessionByBoard.v1`）。重开抽屉优先携带保存的 `sessionId` 调 `assistantOpen` 恢复绑定；若该会话已不存在或绑定失败则自动回退创建新宿主会话；`assistantGet` 返回 `NOT_FOUND` 时清理绑定与本地映射并提供重试。

## 5. 工作台待办面板与确认后同步

- **合并待办面板**（`data-assistant-todo-panel`）：确认卡与助手跟踪任务合并为一个外框可折叠面板「工作台待办」（`max-height:28%`），内层保留 `data-assistant-cards` 与 `data-assistant-tasks` 测试/状态钩子；待确认卡片优先展示，历史已处理卡片收进默认折叠的「最近卡片记录」子组。无待办且无任务时不渲染该面板，让对话区占满剩余高度；自动批结果或异常切回原因通过 `data-assistant-linkage-notice` 横幅直接显示在抽屉中。
- 改台卡常显 `execution@1` 权限摘要条（`propose-only` 标签 + 「展开权限明细」按钮），确认/暂不应用按钮在折叠态即可直接点击。
- 确认后同步：当卡片在轮询或确认响应中新变为 `committed`（按 `cardId:resultRevision` 去重）时调用 `onBoardCommitted(card.boardId)`；Studio 在当前标签无未保存手工修改且不忙时执行 `tab.load()` 刷新 Desk 并 `session.reload()` 刷新目录与外轨标签版本号，否则只刷新目录（绝不覆盖用户未保存手工编辑）。抽屉初次恢复绑定时已有 committed 卡片只记入去重集合，不重复触发刷新。

## 6. 工作台首屏与视图导航（通用信息架构）

- **Desk 首屏归位**（`client/preview.mjs`）：第一屏依次为紧凑主标题/操作条（`wsc-desk-hero`：主操作「交给助手修改」、有改动时的「保存」和「更多操作 ⋯」菜单；归档/彻底删除收在菜单底部危险区，归档台隐藏修改与另存为等内容动作）、`execution` 台上的**阶段流程面板**（`data-playbook-panel`，见末节「工作台阶段流程面板与 `playbook@1`」）和 **业务视图 `Canvas`**。业务视图下方才是可选的 AI 作业面板以及默认收起的 `<details>` 折叠区（任务面板、情景试算、「概览与来源依据」）。「需留意」与「假设与待确认项」内层分组默认不展开。
- **视图分组与阶段聚焦**（`views/model.mjs`、`views/index.mjs`、`views/cards.mjs`）：未开启阶段视图过滤（`viewFilterKeys` 为 `null`，含点击「看全部视图」或普通旧台）时保持原行为：按 `view.table` 做结构分组，视图数 >1 显示分组标签条与「收起当前 / 展开当前」；视图总数 **>8** 且跨多表时默认选中首个分组。当 `viewFilterKeys` 为非空数组时（阶段流程面板聚焦当前阶段）只渲染这些 `View.key` 对应的卡片并显示 `data-stage-view-bar` 精简提示条（不渲染 `data-view-nav` 分组条），原 `groupSel` 状态保留以便切回全部视图后恢复；原空分组/分组过滤逻辑在未传 `viewFilterKeys` 时逐字不变。每张卡片头部有独立折叠按钮（`data-view-collapse`），折叠时不渲染卡片主体；点击「定位问题」会自动切回「全部」并展开目标卡片。分组与折叠状态只存组件本地 state，不写入 v3 `definition` 或引擎 `ui` 状态，不改 schema。
- **Maker 通用视图收敛与阶段流程引导**（`maker/index.mjs` `assignment`）：提示词保留锚点前缀「视图与布局信息架构（通用约束）：」，要求常规视图 8–20 个（极简单台 4–8 个）、分组不超过 6 个、不堆砌重复「驾驶舱」或重复套话前缀、标题直接写业务内容；有 `execution@1` 任务模板的流程型台优先声明 `playbook@1` 与 `playbook.stages`（常规 3–8 阶段、闭环需要最多 16 阶段，每阶段 `views` 2–4 个、`outputTable` 产物表、`allowEmptyInputs` 空表可省略参考输入；有「产出→审校→按结果返修/放行」闭环时用 `branches` + `loop.maxVisits` 表达条件回环）；任务参考输入尽量 `required:false` 或入 `allowEmptyInputs`，目标输入保持必填；同一任务尽量单次 `proposal_stage` 合并提交全部写入。`ENGINE_GUIDE` 冻结契约常量未改动，保持与 `CAPABILITIES` 契约测试一致。

## 7. 构建与文件位置（严格通过 `scripts/build-dshome.mjs` 白名单）

- 未修改、未放宽 `scripts/build-dshome.mjs` 与 `wire.mjs`：客户端包外部依赖仍只有 `react`，不 import 任何 `@deepseek-ai/*` 模块；宿主服务与槽位组件均经 `ctx` / 槽位 props 注入。
- Host：`studio/host/assistant.mjs`（宿主会话绑定、`wb_*` 宿主工具注册、动态提示词段、确认卡状态机、`notifyBoardTaskCommitted` 统一任务落表唤醒）、`studio/host/assistant-tools.mjs`（14 个 `wb_*` 工具实现与 `publicCard`）、`studio/host/assistant-tasks.mjs`（确认卡审批档泵与用户手动任务决策入口）、`studio/host/task-batch.mjs`（唯一提案批分类与 CAS 执行器）、`studio/host/assistant-core.mjs`（纯错误/路径脱敏辅助函数）。
- Client：`studio/client/playbook.mjs`（首屏阶段流程面板，纯 button 与 hooks）、`studio/client/assistant.mjs`（并排抽屉两行顶栏、合并待办面板、宿主会话绑定与引用生命周期）、`studio/client/assistant-host.mjs`（零导入槽位组件与纯函数，供 `'main'` 槽位声明和注册使用）、`studio/client/assistant-locale.mjs`（中英对称键）、`studio/client/preview.mjs` 与 `ui.mjs`（Desk 首屏与折叠面板样式）。
- 平台接线：`platform/client.mjs`（`'main'` 子槽位声明 + 内层槽位注册 + `hostBridge` 透传）、`platform/center/index.mjs`（透传 `hostBridge`）、`studio/client/index.mjs`（`.wsc-mainrow` 并排挂载）。`studio/client/assistant-markdown.mjs` 不再被抽屉引用（保留原纯 AST 单测），打包时自动 tree-shake。

## 8. 验证状态与已知边界（诚实清单）

- **离线已验证（零真实模型、零网络）**：
  - 全量 Node 测试覆盖宿主管理器绑定/创建/peer 隔离/`revoke`/`dispose`、14 个宿主工具直接执行、长文草稿引用确认卡单次原子写入与并发幂等、改台卡 CAS 与 superseded、暂不应用不写表、动态提示词段闭包内容与旧禁令移除、`turn/start` 与 `ensurePromptSection` 为绑定会话挂接（不监听 `agent/created`）、wire 参数校验、无自写 `llm.stream` 与无自写配额拦截。
  - 抽屉组件与嵌入槽位单元/集成测试（关闭零 RPC、挂载 `SessionProvider` 与 `whale.assistant.session`、保存会话恢复与失败回退、新对话建新会话并释放旧引用、确认卡确认/忽略/详情与单次刷新通知、`NOT_FOUND` 清理与重试、`Studio` 内并排 `.wsc-mainrow` 挂载）、视图分组阈值/切换/卡片折叠与 Desk 顺序测试。
  - 真实 rc.5 `LlmRuntime` + `AgentLoop` Electron 离线探针 `test/studio-host/sdk-assistant.mjs`：生产 `createStudioHost` 在宿主 `ctx.tools` 注册 `wb_*`，真实宿主 Agent 调用工具生成草稿引用确认卡与设计卡，验证未确认不改表、确认后单次原子写入、跨 peer 拒绝、重复确认幂等、下一轮系统提示包含确认结果、冷 dispose+resume 后提示词段自动重挂、未绑定会话工具调用被拒、`dispose` 后工具全部注销。
- **桌面已实测验证**：抽屉内嵌官方 `conversation.content` 在真实桌面窗口正常渲染正文与工具流、宿主权限内文件/终端工具可被助手调用并产出确认卡；确认/暂不应用与任务提案落表后的统一回执唤醒已在桌面实测闭环。固定上线前真模型门禁见 `STUDIO-EXECUTION.md` 末节。
- **已知边界**：`wb_*` 确认卡与临时草稿已持久化到插件专属目录 `.session-state/<sessionId>.json`（重启后 `assistantOpen` 恢复，`committing` 安全回 `pending`）；阶段 Runner 的内存自动推进状态不跨 Host 重启恢复（重启后内核将孤儿运行归一 `interrupted` 并落 `paused`，由用户在工作台手动继续）；同一张宿主会话若同时在宿主聊天与抽屉两处挂载显示，卡片在抽屉里统一展示，审批卡由各自当前可见视图按宿主原生规则呈现；`chat` 预设的 `allow` 白名单会过滤 `wb_*` 工具（新建鲸鱼会话默认指定 `standard` 预设规避）。

## 工作台任务联动与审批档位

- **生产主循环**：助手优先使用工作台自己的受控任务模板（`execution.tasks`）完成多步生产/审校；少量数据改走数据确认卡，缺表/缺模板走改台确认卡提议补齐。外部终端/文件/子代理用于读取本地参考资料，事实产出以工作台表和提案为准。
- **任务工具**：`wb_start_task`（发起内核 `taskStart`，模型路线可指定或按会话/宿主目录解析）、`wb_task_detail`（净化详情与提案预览）；模型侧不提供批准/驳回任务提案的工具。
- **确认卡审批档位三选一（只管卡片）**：`manual`（默认：数据卡、改台卡都需亲手批）、`data`（数据自动：不含删行的数据修改确认卡自动落表，改台卡与含删行的数据卡仍需手点）、`all`（数据卡与改台卡自动处理，**含删行 `remove` 的数据卡在任何档位都永远手点**）。模式仅在当前会话内存，重启或新绑定默认 `manual`；确认卡自动批只在 pending 卡片范围内执行，遇自动写入未成功切回 `manual` 并在 `linkageNotice` 说明原因（`autoCards` 防同卡重试）。抽屉第二行按钮随时切换；「停止我发起的任务」只取消本会话跟踪的活跃任务，不再重置确认卡档位。
- **任务提案怎么批（B 统一规则）**：任务提案统一由本台「自动批准提案」开关（`playbookAutoApprove`，覆盖本台全部受控任务的 CRUD 提案）或阶段托管推进自动批，未开启时由你在工作台阶段面板、任务面板或抽屉待办区亲手批准（抽屉里的单条「批准/驳回」和「一键批准全部待审」按钮对所有档位开放，走统一 `task-batch.mjs` 执行器）。任何路径落表后都经 `controller` 统一观察器触发 `onBoardCommitted` 刷新工作台并投递一次 `[工作台回执]` 唤醒助手。
- **可观测**：抽屉内嵌宿主官方 `conversation.content` 完整会话正文实时显示模型思考、工具调用与回复（`facets:{conversation:true}` 订阅投影），右上角「宿主聊天 ↗」可在宿主主聊天视图打开同一会话交叉查看；合并待办面板实时展示跟踪任务进度与提案，落表后触发 `onBoardCommitted` 与工作台刷新。

- **归档会话防护与可见反馈**：`assistantOpen` 拒绝绑定已归档宿主会话（宿主归档门禁会静默拒绝消息），`ownedSession` 在绑定会话被归档时解除绑定并返回 `NOT_FOUND`；抽屉收到 `NOT_FOUND` 自动换绑/新建未归档会话（最多自动一次不循环）。宿主回合以 `blocked`/`error`/`aborted` 结束时 `snapshot.turnNotice` 提供醒目提示条，`completed` 后清除。
- **嵌入会话正文加载前提**：`sessions.retain(sid)` 必须带 `facets: { conversation: true }`（对齐宿主 `mainView`/`sidebarChat`/`sidebarView` 官方用法），否则只挂载会话基础绑定不订阅消息正文投影，表现为「输入框可用但历史与新消息正文空白」。

- **会话切换器与按台历史**：抽屉第一行左侧提供「短标题 ▾」切换按钮（纯按钮实现，下拉浮层绝对定位不挤压聊天高度），列出本工作台历史会话与其它鲸鱼助手会话（排除子代理、空白占位与已归档会话，本台历史优先）。本地除 `SESSION_MAP_KEY` 当前指针外新增 `SESSION_HISTORY_KEY`（`whale.assistant.hostSessionHistory.v1`）按台保存最近 30 个会话 ID，点「新对话」不再丢失切回旧会话的入口；点列表项经 `assistantOpen(sessionId)` 切换并同时更新当前指针与历史顺序。

- **确认卡与草案重启持久化**：`assistant.mjs` 将确认卡（剥离运行时 `promise`）、会话文本草稿、改台/数据草案经防抖与关闭落盘写入专属目录 `.session-state/<sessionId>.json`（仅持久化纯 JSON，超大载荷时优先保留卡片与文本草稿）。`assistantOpen` 仅在管理器内存中无该会话记录时恢复（不覆盖活跃内存）；重启遗留的 `committing` 卡安全恢复为 `pending` 供重新确认（依赖既有 `baseRevision` CAS 与 `asrc_<cardId>` 幂等防重复写入）；确认、暂不应用、重置后即时落盘。

## 工作台阶段流程面板与 `playbook@1`（通用能力，不限领域）

- **为什么有它**：`execution@1` 受控任务模板原先只能在聊天里由模型逐个发起、用户再去聊天或任务折叠区跟进，工作台容易沦为「只看成果」的展示板。声明 `playbook@1` 后，引擎在 v3 `definition` 顶层接受 `playbook:{stages:[{key,label,taskKey,views?,allowEmptyInputs?,outputTable?,next?,branches?,loop?}]}`（1–16 个阶段、`taskKey` 必须引用 `execution.tasks`、`views` 1–6 个已声明视图 key、`allowEmptyInputs` 属于该任务模板输入 key、`outputTable` 非扫描表、`next` 不可自指且须指向已声明阶段、`branches` 可选 0–16 条 `{when,next,table?}` 其中 `when` 为编译期类型检查的布尔表达式、`loop` 可选 `{maxVisits:1..20}`）。分享包导出/导入保留 `playbook`，`composeDefinitions` 明确拒绝含 `playbook`/`playbook@1` 的定义以免静默丢配置。能力清单 `CAPABILITIES.extensions` 与文末 `ENGINE_GUIDE` 指南已同步（`execution 已接线` 与 `canvas` 仍在前 4000 字默认查看切片内）。
- **首屏阶段面板（`client/playbook.mjs`）**：仅声明 `execution@1` 的台挂载于业务画布之前，轮询 `playbookStatus`；未声明任务模板时隐藏。面板自上而下为：顶栏（标题、模式标签、「自动批准提案」开关、「看全部视图」切换）、阶段网格（`data-playbook-stage`，状态与 `rowCount`、待审数、轮次标签）、单行主操作按钮（「▶ 运行本阶段」「⚡ 托管推进」「■ 停止」及 `no_change` 时的「继续下一阶段」）、可选单行上下文 `data-playbook-context`（自动输入预览、锁定目标与分支去向合并一行）、**至多一个**互斥状态块 `data-playbook-status`（`data-kind` 区分 `dirty/error/stale/loop/needs_input/reason/stale-pending/notice`，由纯函数 `resolvePanelNotice` 按固定优先级选出唯一一项，错误/通知同文案只显示一次、绝不叠框；环路暂停与 stale 关闭的操作按钮内联在该块内）和可选提案操作区 `data-playbook-proposals`（逐条批准/驳回与「仅批准落表 / 批准并继续下一阶段」）。
- **聚焦视图与空态直达**：阶段面板把当前聚焦阶段的 `views` 作为 `viewFilterKeys` 传给 `StudioViews`（默认只渲染这 2–4 个核心视图，点「看全部视图」恢复全量与分组标签）；空数据且表等于当前阶段 `outputTable` 的卡片在「还没有数据」下显示「▶ 运行本阶段生成」（`data-empty-stage-run`），无需手勾行 ID。未声明 `playbook` 但有 `execution.tasks` 的台也自动获得按任务模板生成的默认阶段（`isFallback:true`），同样可一键跑任务，面板提示可配置正式 `playbook`。
- **Playbook Runner 架构（`playbook-graph.mjs` + `playbook.mjs` + `task-batch.mjs`）**：纯图函数集中在 `playbook-graph.mjs`（输入解析、分支求值 `resolvePlaybookTransition`、阶段定义、`loopVisitKey`、唯一阶段任务查找 `stageSummaryFor`）；`playbook.mjs` 内只有一个 `pump` 单飞循环与一把 `pumpPromise` 锁（`tick` 为别名），定时器与 `playbookStatus` 共用同一泵。`buildStatus` 的 `state`/`canRun` 完全由内核 `taskSummary` 摘要字段（`pendingProposals`、`currentBasePending`、`committedProposals`）确定，`taskGet` 只用于 `pendingItems` 展示预览。只有当前版本待批（`baseRevision === board.revision`）才触发 `needs_review` 与阻塞新运行；旧版本残留 pending 只计入 `stalePendingCount`，不阻塞 `canRun` 或 `playbookRun`。托管模式经 `executeTaskBatch` 批 CRUD 提案（同基线只取最新 `chosen`，旧版本标 `stale`、被覆盖标 `rejected`），全旧基线且 0 落表、非 CRUD、落表失败、任务失败/取消、`uncertain` 或步数保险丝立即停并切回 `step`；自然走完保留 `mode:'auto'`。回环受目标签名 `loop.maxVisits`（默认 3，1–20）与 0 提案良性跳过/连续 3 段熔断保护；`pins` 游标让下游单目标输入优先取上游新产出的行。自动链 `requestId` 含每次链段新生成的 UUID `chainId`，跨重启不与持久 `receipts` 撞键；启动 `STALE` 同步步同 `requestId` 重试一次。本台「自动批准提案」开关（`playbookAutoApprove`）覆盖本台全部受控任务 CRUD 提案而不只看面板任务，开启即同步泵一轮，遇非 CRUD 或落表失败自动关回 `false` 绝不后台重试风暴。显式省略 `provider/model` 时按 `st.route`/板上最近任务路线/`catalog` 解析并经内核授权。单轮 `timeoutMs`/`maxTokensPerRun` 默认 `null` 不限；`MISSING`/`INCOMPLETE` 等软提示用中性灰样式（`wsv-softnote`/`data-hard-faults=false`）。
