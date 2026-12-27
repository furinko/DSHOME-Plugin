# Studio RPC 契约（鲸鱼 owner 专用）

Host 入口为 `createStudioHost(ctx, options)`。`run(request, signal, peerSignal?, isOwner?)` 逐次检查 owner 和请求权限。`signal` 只覆盖单次 RPC，`peerSignal` 标识稳定连接，`revoke(peerSignal)` 使该连接的授权失效。`dispose()` 释放宿主资源。浏览器关闭未必撤销凭证，长任务另有活动和预算限制。平台迁移后可用 `cancelLegacy(ids)` 释放相关内存草案。

请求必须是安全 JSON，单次至多 8 MiB，响应至多 64 MiB。错误含 `code` 和 `publicMessage`。`host/requests.mjs` 列出 67 个动作及字段白名单，`store/resolve.mjs` 的 `STUDIO_WRITE_ACTIONS` 由两端共用。每个动作均在 `test/studio-host/lifecycle.test.mjs` 核对分类。

| 影响 | 丢失回复后的核对方式 |
|---|---|
| 列表、状态、详情、历史、导出、模型预检与回执 | 可重新读取。`list` 也会尝试完成此前已发布的删除清理。 |
| 制作草案、作业排队与触发器等临时状态 | 先查相应 Job、作业列表或武装状态。发起、重试或武装可能消耗模型额度，不能据此假定还没执行。 |
| 正式保存、归档、删除、作业确认、情景写入 | 返回 `UNCERTAIN` 时用原请求号查 `receipt`。情景按 `scenarios` 的实际版本对账。 |
| 任务与流程命令 | 核对任务、待审列表、当前运行及流程授权。任务提交用 `taskDecide/reconcile`，启动重放沿用原请求号。 |
| 助手会话与审批命令 | 新建、发送、停止先检查宿主会话。卡片、档位、重置和关联任务先读 `assistantGet`，未决写入查原回执，不盲重发。 |

## 读取与正式记录操作

- `{action:'preflight',provider,model,withSource:boolean}` → `{ok:true}`。只检查本地已注册提供方、模型标识格式、Agent 系统装配和对应工具声明；不枚举模型目录，正式制作才校验具体路由。withSource 仅决定是否检查项目工具的结构，不是目录授权。没有提示词、来源访问、推理请求、工具执行、后台任务或存储写入。每个 Host 同时仅一次，20 秒截止。失败返回标准错误和固定阶段码；成功不代表提供商可用或制作一定成功。
- `{action:'list'}` → `{boards:Summary[]}`（含已归档台，由客户端按 `archived` 过滤；平台 Hub/侧栏只接收客户端上报的未归档台）；`{action:'get',id,revision?}` → Board；`{action:'history',id}` → `{boards:Summary[]}`。`Summary` 与 Board 均带 `archived:boolean`。
- `{action:'receipt',requestId}` → 正常写/归档/恢复命中 live 条目返回 `{board:Board}`；完全未知返回 `{board:null}`；命中 purge 墓碑返回 `{board:null,purged:{id,revision,updatedAt},cleanup:'pending'|'done'}`。回执只读，不写库、不触发 GC、不返回已删 Board 的任何内容。回执不明查此方法，禁止盲重发。
- `{action:'edit',id,expectedRevision,requestId,actions:[engineAction,...]}` → Board。用户主动保存；selection/filter 为视图现场，无需持久化。
- `{action:'restore',id,expectedRevision,requestId,revision,confirm:true}` → Board。指定回退修订，保留历史。
- `{action:'archive',id,expectedRevision,requestId,value:boolean}` → Board。归档（true）/取消归档（false）各发布一个新的生命周期修订并返回 Board；内容字段不变。同 requestId 重放同一快照，异请求 STALE。取消归档是唯一恢复入口，内容 `restore` 不是取消归档。
- `{action:'purge',id,expectedRevision,requestId,confirm:true}` 接受活跃或已归档台。发布后返回 `{purged:{id,revision,updatedAt}}`。已删除的台立即从界面关闭。回执含 `cleanup:'pending'` 时显示清理未完成，`done` 表示该删除记录下的数据页、情景、台账和孤立草稿均已确认清理。其他工作台、共享块、来源文件和导出包不受影响。
- 同台生命周期操作先检查原回执和当前版本，再阻止新任务并处理在途任务。等待任务退出时释放 Store 队列，正式发布前再次核对版本。旧命令重放保留新任务及授权。发布后清理中断可凭删除标记在后续列表、写入或原请求重放时补偿。详见 [Store 契约](../store/CONTRACT.md)。
- `{action:'export',id,revision}` → `{text}`，仅分享定义。
- `Board={id,name,project,revision,updatedAt,archived,definition,data,base,bindings,evidence,assumptions,checks,...}`；`Summary={id,name,project,revision,updatedAt,archived,...}`，旧数据缺 `archived` 视为 false。requestId 用浏览器 `crypto.randomUUID()`，每次新的保存操作更换；所有带 requestId 的写同时在 live entries 与 purge 墓碑中查重。编辑和确认版本号用正整数。
- 归档冻结：最新 Board `archived===true` 时，`edit/revise`（含带 id 的 start/manual/bind/refresh 修改型 Job 创建）被拒 INVALID；只读 list/get/history/previewRefresh/scenarios/export/receipt 与 compose 只读复制允许（UI 来源选择器不列归档源）；`archive`/`purge` 不受冻结。`saveScenario/deleteScenario` 被拒，情景仍可读；取消归档后保留。

## 独立情景

- `{action:'scenarios',id}` / `{action:'saveScenario',id,expectedRevision,scenario}` / `{action:'deleteScenario',id,expectedRevision,scenarioId,version}` → `{scenarios:Scenario[]}`。只登记与相应版本绑定的差量，不修改 Board，不随定义分享。写入不明时只读重查 scenarios，不自动重试。
- 归档台拒绝 `saveScenario/deleteScenario`（INVALID）；`scenarios` 读取仍允许。`purge` 会整张删除该台的实验文档（scenarios 与 retired 墓碑），其他台文档不动。既有单条 `deleteScenario` 语义保持。
- `Scenario={id,name,baselineRevision,deltas:[{table,id,field,value}],version}`，创建时指定 UUID 与 version:0，更新/删除使用原情景 id 和当前 version。基线必须对应当前台版本才可保存。每组 1–100 项有限数值，具体可改字段由 store 对照正式台和引擎校验。

## 建立草案，以下全部 → Job

- `{action:'start',prompt,provider,model,consent:true,root?,project?,id?,expectedRevision?}`，授权模型处理描述和原台定义；传 root 表示本次同时明确授权真实目录的只读调查，必须现存绝对目录。`project` 是分区名，非权限。已有台修改传 id + expectedRevision，沿用原分区；不继承旧目录授权。
- `{action:'manual',definition,data?,project?,id?,expectedRevision?}` 手工新建；已有台改结构传 id + expectedRevision，使用原数据做兼容映射，手改已有记录走 edit；不接受伪造来源。
- `{action:'upgrade',boardId,project?}` 旧版升级副本；`{action:'compose',name,selections:[{id,revision,keys?}],project?}` 组合/另存定义；`{action:'import',text,project?}` 可分享包导入（只接受 `{format:'whale-app',version:3,definition}` 三键外壳并返回校验后的定义；裸定义被拒，错误消息说明该外壳），均不直接发布。
- `{action:'refresh',id,expectedRevision,root,consent:true}` 手动重新授权，读取原绑定文件；成功 Job 加 `refresh:{changes,conflicts,data}`，冲突解决见 store/CONTRACT.md。无根、无绑定、无稳定键不做自动刷新。
- `{action:'bind',id,expectedRevision,root,consent:true,bindings:[{table,path,version,sheet?,fields}]}`：无模型的首次来源绑定，仅允许空且未绑定的表。单独的表头 RPC `{action:'inspectBinding',id,expectedRevision,root,path,consent:true}` → `{path,version,sheets:[{name,columns,count,firstRow,formulaCount}]}`，一次读完撤权；bind 要复核同一版本且重新获授权。
- 修订已有台用 `draft.base`，刷新用 `refresh.base` 表示本次预览的原始基线。基线由存储端生成，不从浏览器接收，也不授权给模型。

## 观察、修改、确认

- `{action:'poll',jobId}` / `{action:'stop',jobId}` → Job。start/refresh 后轮询到非 running。`poll` 遇到刚到期的活动任务会先就地 `sweepJob` 再返回终态快照（`failed`/`stopped` 且带原因 `error`），不抛 `CANCELLED` 吞掉原因；其他动作对过期任务仍抛 `CANCELLED` 拒绝执行。停止即撤权且不可再确认；切换草案/关闭时 stop 未完成任务。
- `{action:'renew',jobId}` → `{alive:true}`。start/refresh/bind 的 running、question、ready 须在 300 秒（5 分钟）内续租；轮询也算续租。过期不接受迟到的续租、修改或发布，须重新授权（前台每秒轮询天然持续续租，5 分钟无任何轮询/续期只用于回收断连或孤儿任务）。默认 `taskTimeout:null`（无墙钟超时）且 `expiry:null`（无绝对过期），不再因时长自动取消；中止手段是用户手动「停止」、连接断开撤销或上述孤儿租约。显式传数值 `taskTimeout`（毫秒）或 `expiry` 时仍按数值执行（`taskTimeout` 同时传给 `ports.make` 的 `timeoutMs` 与 `jobs` 定时器）。Host 调 `ports.make` 另显式传 `maxSteps:null`：Maker 制作轮不设单轮步数/工具数硬顶，持续小步推进直至显式 `workbench_submit`（或业务歧义 `workbench_ask`），`space.finish()` 显式交付闸与全量校验保留。手工、升级、组合和导入不获得项目或模型权限，无需续租。
- 续改入口：`start` 可选 `retryOf`（64 字符内任务 jobId）。仅允许同 `peer` 下状态为 `failed`/`stopped` 且服务端留有 `savedDefinition` 快照的任务；Host 不接受客户端上传定义，只按 jobId 取服务端快照，并要求目标 `id`/`expectedRevision` 与原任务完全一致（不一致抛 `STALE`）、重新执行 `consent:true` 模型与来源授权及最新 `load` 校验后作为 `seedDefinition` 续改。工作草案快照只含定义（不含来源凭据/receipt 与私有源行）；`committed` 后清除，`poll` 在 `failed`/`stopped` 且快照存在时下发 `hasWorkDraft:true`。
- Maker `workbench_patch` 为逐条顺序结算：按顺序对当前合法草案逐条 `patch` + 全量 `validateDefinition` + `preserves` 校验，通过的条目立即提交保留（后续条目可见前序成功改动），失败的条目只跳过并记入逐项 `results[{index,ok,path?,code,error,...}]`，绝不回滚已成功项；因此工作区草案任何时刻本身都是合法定义，`workbench_submit` 的版本绑定全量校验闸门不变（草案每次生效变动后仍需重新 `workbench_validate` 或 `workbench_submit({validate:true})`）。整批 0 成功时顶层 `ok:false`，部分成功顶层 `ok:false, partial:true` 并附汇总 `error`，全部成功 `ok:true`。`workbench_define` 与 `workbench_layout` 仍为整对象原子替换。到期/超时/停止统一由 `sweepJob` 幂等收口：多个截止时间同时到期时按最早到期的截止时间归类（同刻并列依次取租约、单轮超时、绝对上限），单轮超时一律落 `failed`（`error` 为 `制作超时，任务已取消。`），租约到期/绝对过期/手动停止/连接断开/授权失效落 `stopped` 且必带可读原因 `error`（不因 monitor/timer/RPC 谁先触发而不同）。
- 鲸鱼助手宿主会话接口（跨 peer 一律 `NOT_FOUND`）：`assistantOpen {boardId, sessionId?, projectId?, context?, cwd?, provider?, model?}`、`assistantGet`、`assistantSend`、`assistantStop`、`assistantConfirmCard`、`assistantDismissCard`、`assistantReset`、`assistantCardDetail`、`assistantSetApproval {sessionId,mode}`、`assistantTaskDecide`、`assistantStopTasks`。
  - 普通对话的 `assistantOpen` 传 `sessionId` 绑定既有未归档宿主会话，省略则新建 `standard` 预设宿主会话；默认写入 `<DSH_HOME || ~/.dsh>/whale-assistant-workspace/README.md`（`wx` 不覆盖），优先经 `workspaceRegistry` 幂等挂入「鲸鱼助手工作区」侧栏分组，失败回退普通目录 `cwd`，显式 `cwd` 优先。
  - `assistantSend` 薄转发 `sessionController.prompt`（`mode:'queue'`），用户文本伪造 `[系统事件]`/`[工作台回执]` 前缀会被改写为 `用户补充：…`。`ctx.tools` 注册 14 个 `wb_*` 工具并注入 `whale:assistant` 动态提示词段；确认卡与草案落盘 `.session-state/<sessionId>.json` 跨重启恢复，`committing` 恢复为 `pending`。
- **确认卡审批档（只管确认卡，不管任务提案）**：会话内存 `approvalMode` 三档（默认 `manual`）：`manual` 数据卡/改台卡都手点；`data` 自动落表不含 `remove` 删行的数据卡（改台卡手点）；`all` 额外自动应用改台卡，移除表、字段或原始存储值时仍需手动确认。**含 `remove` 的数据卡（`card.actions` `type:'remove'` 或 `previewOps` `op:'remove'`）在任何档位都永不自动批**。自动批仅处理 pending 卡，遇自动写入未成功即切回 `manual` 并写 `linkageNotice`。同卡的并发确认共享在途结果，未知写入只核对回执。`assistantStopTasks` 只取消本会话跟踪的活跃任务（`queued/running/awaiting_review`），不再改动 `approvalMode`。
- **受控任务提案审批规则（B 方案统一）**：任务提案只由三条路径处理——owner 在界面亲手点批（阶段面板 `playbookDecide`、任务面板 `taskDecide`、抽屉 `assistantTaskDecide`）、本台「自动批准提案」开关（`playbookAutoApprove`）或阶段托管推进（`playbookRun` `mode:'auto'`）。抽屉 `approvalMode` 不审批、也不拦截任务提案；模型侧**不提供** `wb_decide_proposals` 工具，杜绝模型绕过本台开关自行批提案。所有批量/单条审批逻辑只有一份实现：`host/task-batch.mjs`（纯分类 `pickBatchProposals`、CRUD 判定、CAS 执行器 `executeTaskBatch` 与统一计数/文案），`playbookDecide`、Runner `pump` 与抽屉 `decideProposals` 全部共用。
- **普通对话确认卡落表后的模型唤醒**：`confirmCard` 落表/失效/失败、用户暂不应用后走 `wakeHostSession` 投递 `[工作台回执]`（`mode:'queue'`），详见下文统一唤醒原语；`systemNotes` 的 `[系统事件]` 同步保留。

## 本机项目与原生 Agent

| 动作 | 参数与语义 |
| --- | --- |
| `assistantProjects` | `boardId`。返回项目文档的 `version` 和 `items`，不创建会话。 |
| `assistantBindProject` | `boardId, expectedRevision, version, scope, roots, goal, consent:true`。整台用 `scope:null`，同一张非扫描表的分行绑定用 `{table,rowId}`。一至六个 `{label,path}`，目标最多 2,000 字。 |
| `assistantOpen` | 项目对话传 `boardId, projectId, context?`，不能指定会话 ID 或工作目录。宿主只复用绑定的会话，首次创建使用主目录或同路径工作区和 `standard` 预设。 |
| `assistantRunProject` | `boardId, expectedRevision, version, projectId, mode, requestId, context?, consent:true`。先持久化受理记录，再把一次 `plan`、`execute` 或 `sync` 请求交给原生会话。近期同请求号只返回状态。旧版请求不能重复执行。 |
| `assistantUnbindProject` | `boardId, expectedRevision, version, projectId, confirm:true`。运行中或正在提交的项目不能解绑。 |

项目操作复用 owner 校验与归档门禁，写入前同时核对工作台修订和项目文档版本。项目会话 ID 由 Host 生成。打开及指令入模前复核本机目录身份、会话工作目录和项目行。项目标识不能用于普通会话恢复。规划只展示调查、原生计划和资料工具。执行沿用 DSH 工具与权限。项目所在对话不接收自动唤醒。

整理回填默认只用工作台工具。上次执行的确认卡已经写入、修订号匹配且没有待审卡时，若原生任务树中的同一步仍受阻，`reviewId` 指向该步。用户主动整理时可读取原生进度。工具门禁仅允许在当前树上用 `id`、`status`、`note` 将这一步标为完成。切换任务树、暂停、插入新规划或新对话都使该核对目标失效。回填期间不提供文件和终端工具。

`session/event` 与 `tools/result` 提供计划投影和实际执行记录。仅接收可归属的任务、命令与相对路径。执行时固定提交请求时的目标步骤。计划缺失、有执行记录却未回填或目标仍处于待办时，当前轮至多补一次核对提醒。业务写入沿用 `wb_propose_data_change` 与确认卡，确认前保持原修订，状态不明时遵循回执核对流程。

## 任务审批与回执通知

- `host/task-batch.mjs` 处理单个任务。单条只操作 `proposalId` 对应的待审提案。批量先核对工作台修订、任务和完整提案 ID 集合，再于内核串行写入前复核剩余集合及预览版本。托管还要匹配本轮 Run。普通 RPC 不能传入 `review`、`stage`、`launch` 或内部工作台快照。
- 先关闭已预览的过期提案，再批准唯一可提交项。若同一版本存在多个候选，保持原样并返回 `CHOICE_REQUIRED`，用户需逐项选择。自动路径只处理新增和修改。任何不确定结果都停止本批，已完成项不回滚，剩余项须重读。
- 抽屉的 `assistantTaskDecide` 限当前台可见且已跟踪的任务。单条传 `proposalId`。批量批准传 `expectedRevision` 和 `batches:[{taskId,proposalIds}]`，逐任务核对，整批至多一项可提交。`assistantStopTasks` 仍覆盖本会话跟踪的任务。确认卡、重开与恢复见[鲸鱼助手说明](../../../../../docs/WHALE-ASSISTANT.md)。
- **唯一落表观察出口（`controller.mjs`）**：Host 对共享内核 `tasks` 包一层薄代理 `run`，拦截 `taskDecide` 且 `decision` 为 `approve`/`reconcile` 且结果为 `committed` 并携带顶层 `resultRevision` 的返回（重放或重复批准仅返回历史提案，不触发新的通知），按 `boardId` 去抖合并（`options.taskNotifyDebounceMs` 默认 200ms，`dispose` 清空未发定时器）后调用 `assistant.notifyBoardTaskCommitted(boardId,{revision,count,titles})`。因此无论是手动点批（面板/任务面板/抽屉）、本台自动批准泵还是托管推进落表，甚至 reconcile 成功落表，都走同一通知出口。
- `assistant.notifyBoardTaskCommitted`：对绑定该台（或跟踪该台任务）的存活未归档会话，刷新跟踪任务列表与 `boardDigest` 缓存，递增 `lastTaskCommit.seq`（客户端据此回调 `onBoardCommitted(boardId)` 自动刷新工作台表格），写一条 `items` 通知与 `systemNotes` 记录，并调用 `wakeHostSession` 投递 `[工作台回执]`（含最新 revision 与先核对数据再推进的指引）。
- `wakeHostSession` 统一原语：`requestId = 'wr_' + sha256(sessionId+'|'+dedupeKey).slice(0,32)` 由宿主 `sessionController.prompt` 幂等去重；任务落表 `dedupeKey = task-commit:${boardId}:v${revision}` 并配 45 秒滑窗 `wakeRecent` 去重，故同一 Board 修订绝不重复唤醒；每次调用前检查会话存活、未关闭、未归档；滑窗熔断（默认 120 秒最多 6 次，超限冷却并写 `turnNotice.kind='circuit'`）；`signal` 传真实非中止 `AbortSignal`。

## 阶段流程 RPC

定义可声明 `playbook@1`。只有 `execution.tasks` 时按模板顺序生成默认阶段。流程状态和授权保存在 Host 内存，来源、运行和写入回执随任务台账持久化。

| 动作 | 请求及约束 |
|---|---|
| `playbookStatus` | `id, focusStageKey?, selected?`。同一份已读工作台和台账投影全部阶段、输入行名、分支、提案摘要、版本及提示。状态查询不启动任务或批准提案。 |
| `playbookRun` | `id, requestId, consent:true, expectedRevision?, stageKey?, mode?, selected?, provider?, model?, root?`。面板带所见版本。`step` 发起当前阶段，`auto` 另授予本轮接力权限。模型路线成对提交。 |
| `playbookDecide` | `id, requestId, decision, stageKey?, taskId?, expectedRevision?, proposalId?, proposalIds?, continueNext?, feedback?, selected?`。单条按 `proposalId` 批准或驳回。整批只允许批准，必须带阶段、任务、所见修订及 `proposalIds`。只有成功落表且已无待审项才能按请求继续。 |
| `playbookAutoApprove` | `id, requestId, enabled, focusStageKey?, selected?`。开启会立即检查本台受控任务，包括普通任务，自动处理已收尾的新增和修改提案。提交前在内核复核全台候选和来源运行的成功状态。多项冲突或结果不明时关闭开关。显式关闭或撤销连接也会取消尚未完成的开启请求。此授权不发起下一阶段，也不批准声明式作业或助手卡。 |
| `playbookStop` | `id, requestId, focusStageKey?, selected?`。撤销托管、取消等待受理的启动，并仅停止来源明确的在途阶段运行。保留自然结束时已生成的提案。无法核实取消结果时返回 `UNCERTAIN`。本台自动批准开关独立控制。 |

开关和停止命令的 `focusStageKey`、`selected` 只用于返回对应预览。重放相同请求可换用当前选择，不会重新执行命令。

### 身份与授权

1. 只有 Host 创建阶段任务时可写入 `stage:{key,definition,chainId}`。阶段键、模板键和完整定义摘要须一致。任务标题只作展示。缺少来源的历史任务留在任务面板人工核对。展示时优先未决、在途、当前版本待审，再查本轮跟踪项和最近记录。
2. 同板串行受理启动和审批。执行内核写入前核查在途阶段、未决结果和当前版本待审项。首阶段使用稳定的启动请求号与原命令摘要，重开后重放仍沿用原任务，不重新激活托管。同号异参返回 `STALE`。开关和停止只在本次 Host 生命周期保留最近的控制命令记录。
3. 托管只处理本轮实际启动的任务和 Run，提交前复核提案来源。任务排队后、调用模型前会再核对定义与选行，定义改变或缺行时返回 `STALE`。启动失败不能接管旧任务或改变其他连接的授权。托管和本台自动批准独立绑定开启者。开关已开启时重复设置为开不会转移授权。撤权、归档、卸载或重启后均须重新授权。`playbookStatus` 与 `assistantGet` 只供观察。命令、宿主定时器和任务完成通知独立于面板运作。

### 目标与停止条件

- 单目标优先使用明确选择或已锁定的行。没有指定且仅一行时可默认选中。指定行丢失或多个候选无法唯一确定时，展示行名并等待补选。可选输入和 `allowEmptyInputs` 仅在未指定时可跳过。多目标输入每项上限 8 行。
- 已提交的输出可成为后续目标。条件分支按配置顺序对同一目标求值。目标失效时暂停。切换目标、角色授权、任务模板、表结构或回环规则会影响预览。运行中定义摘要发生变化时暂停并要求重新确认，普通数据写入可正常接力。
- `onNoChange` 默认 `continue`，可设 `pause`。连续三个无落表阶段暂停。回环按阶段和必填单目标计数，默认最多三次，可在 `loop.maxVisits` 设为 1 至 20。达到上限后可人工开始新一轮。遇到模型失败、版本冲突或待核对写入时停止托管，禁止盲重试。

## 声明式 AI 作业、用量预算与显式武装触发器（operations@1）

- 手动运行、触发运行都只产出字段级 diff 提案；`approval` 仅 `required`，人工确认才经 store edit 原子写回；无自动审批/自动提交、无自动重试、无工具调用、无新建记录/跨表写入、无后台常驻进程。运行、提案与武装状态仅在 Host 进程内存；重启/卸载/断连即丢弃，不进入 Board、定义、分享包或持久化存储。定义本身不携带 provider/model/API key/base URL/工具/脚本/URL；provider/model 与 consent 由 owner 显式选择。旧 Board 仅用纯 v3 时完全不受影响。
- `{action:'operationStart',id,expectedRevision,operation,rowId,provider,model,consent:true}` → Run 快照（status 可能已是 running）。`{action:'operationBatch',id,expectedRevision,operation,rowIds:string[1..32],provider,model,consent:true}` → `{runs:[Run...]}`；每行独立运行/提案。Start/Batch 先复核 owner/连接、台修订、未归档、作业存在、行存在与 `when`、待处理容量/小时预算与共享模型预算，再以 Host 模型目录校验 provider/model；拒绝时不入队也不启动模型。`operations` 默认：每 Host 同时 2 个模型作业、每台 1 个、每台 queued/running/proposed 合计 ≤4、Host ≤32；每 owner 每小时最多 60 次运行、输出合计 ≤200000 字符；可在 `createStudioHost(ctx,{operations})` 覆盖。待审提案 30 分钟过期（status=expired）；每次运行超时取定义 `limits.timeoutMs ?? 60000` 与 Host 上限的较小值，默认上限 120000ms；输出上限取定义 `limits.maxOutputChars ?? 16000` 与 Host 上限较小值，默认上限 32000。
- **模型用量**：`ai/llm.mjs` 的 `completeTextDetailed` 在流中捕获恰好一个 `usage` chunk（provider 未返回或字段不合法 → `{available:false}`，不编造 token/费用；只保留 provider 上报的 `inputTokens/outputTokens/totalTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens`）。只要流里已经出现合法 usage chunk，之后无论以 `finish reason=error/aborted`、原始非 `AiError` 异常、AbortError、流内异常结束，还是流已结束但 post-loop 完整性/非空校验失败（缺 block-end、无 block、正文 trim 后为空）或已取消，归一化 usage 都附在固定脱敏错误上，供调用方按实际用量结算；没有 usage 的失败仍只返回固定码，不带原始异常文本。`completeText` 仍返回纯文本以兼容旧调用。Operations 每次真实 completion 把归一化 usage 写入 `Run.usage` 并追加 `{status:'usage',...,usage}` 事件；`Run.events` 不含原始输出、prompt、provider 异常或密钥。Maker 每个模型 step 的 `assistant/message`（成功）或 `assistant/attempt`（失败/重试）都记录 usage 并回调 Host；Job 快照带 `usage:{available,calls:[{step?,attempt?,usage}],unavailableCalls,totals}` 与 `budget`。provider 未返回 usage 时明确 `available:false`；不可用不计入 token，但真实调用仍受调用次数预算约束。预算 token 结算规则：正的 `totalTokens` 为 provider 权威值；否则已知下界 = `inputTokens + cacheReadTokens + cacheWriteTokens + max(outputTokens, reasoningTokens)`（`reasoningTokens` 是 DSH 定义的 `outputTokens` 子集，不计两次；provider 未给 `outputTokens` 时按 `reasoningTokens` 下界；`totalTokens:0` 但组件非零时取该下界），因此 `available:true` 的部分 usage 不会按 0 token 结算，也不会因重复计算 reasoning 而高估。
- **共享硬预算**：`createStudioHost(ctx,{budget})` 在 Host 创建单一 `createModelBudget`，手动/批量/触发运行、制作助手每个模型 step 与 provider 重试共用。默认 `maxCallsPerHour:null`、`maxMakerStepsPerHour:null`、`maxTaskStepsPerHour:null`、`maxTokensPerHour:null`（四项小时配额默认 `null` 表示无上限，不再自动触发 `OVER_BUDGET`）、`maxTokensPerCall:16384`、`maxActiveCalls:4`（并发上限保留）；四项小时配额显式传 `null` 无上限、`0` 禁用该池（仍抛 `OVER_BUDGET`）、正整数为有限上限，`maxTokensPerCall/maxActiveCalls` 只接受正整数，拒绝未知键；运行/武装请求不能修改或绕过 Host 预算。每次真实调用前在同一同步临界段检查并预扣：调用者先 `reserve(kind,arm?)`（调用次数、maker 步数、arm 预算及 `maxTokensPerCall` 的 token 预留），随后在实际启动 provider 前 `start()` 取得活动并发名额；拒绝返回 `OVER_BUDGET`（次数/token/arm 预算）或 `CAPACITY`（活动并发）且不启动/不耗模型。`start()` 因 `CAPACITY` 拒绝时必须立即 `release()` 该预占，预算状态与调用前完全一致（不泄漏名额、maker 步数或 token 预留）。预留未开始调用即失败/取消（含排队取消、路由失败、CAPACITY 拒绝）全额退还调用次数与 token 预留；provider 调用已开始但未返回可结算 completion（含未上报 usage 的 raw 异常）就失败/取消/超时，释放活动并发名额并退还调用/token 预留；provider 返回错误但已上报合法 usage（含 raw 异常/AbortError 路径）时消耗一次调用/步数并按上述规则结算实际 token。成功返回 completion 的调用消耗一次调用/步数并结算实际 token（provider 未上报则 token 0、usage 不可用）；仅当配置了有限 `maxTokensPerHour` 且实际 token 超过上限时，该 run 才以 `OVER_BUDGET` 失败且不产生提案。`BudgetSnapshot.used/reserved/remaining` 透出到 operations 列表/触发状态/Job 快照/UI：四项 `remaining` 在对应上限为 `null` 时返回 `null`（UI 显示「不限」，token 项标「含缓存读」），`used` 照常累计供用户查看，无小时 token 上限时 `reserved.tokens` 为 0；UI 预算耗尽提示保留具体原因并去重 `OVER_BUDGET`/`WH-A-BUDGET` 双标签。超限不自动重试。
- 模型调用：Host 只以 `ports.authorizeModel` 验证路由后调用一次无工具 completion（标准 `llm.stream`，不带 tools/历史/文件/网络/凭据）。系统提示固定；用户消息是声明字段的子集快照 JSON（仅 `input.fields` 当前行值 + 字段标签/类型元数据 + `instruction` 作为 task + `outputFields` 约束），不发送 `_id`、其他行、其他列、整表或项目文件。运行前重新读取 Board 并复核修订、归档、条件与 owner/连接；模型无工具面。
- 输出校验：只接受一个 JSON 对象，键必须与 `output.fields` 完全一致（缺键/多键/非 JSON/类型/枚举/范围错 → `OUTPUT_INVALID`；超长或超 `limits.maxOutputChars` → `OUTPUT_TOO_LARGE`）。通过后只记录字段级 diff `[{table,id,field,old,new}]`（按声明字段保留，旧值来自运行时读取的 Board），状态置 `proposed`。提案阶段不调用 store 写命令，Board/data/revision 不变。任何运行失败/取消/丢弃/超时/过期均不写回。
- `{action:'operationPoll',runId}` → Run 快照；`{action:'operationList',id?}` → `{runs:[Run...],budget:BudgetSnapshot}`（仅当前 peer 的最近 20 条，按创建时间倒序）。`Run` 含 `runId,boardId,operation,rowId,baseRevision,provider,model,status,createdAt,updatedAt,elapsedMs,events[],diff[],usage,source:'manual'|'trigger',trigger?,triggerId?,error?:{code,message},uncertain?,resultRevision?,expiresAt?`；事件带 `{status,at,operation,rowId,code?,usage?}`。Run 绑定创建它的 peer 信号（触发运行为发起武装的 peer）与 owner 回调；不同 peer 读取/停止/确认得到 NOT_FOUND。
- `status`：`queued → running → proposed → confirmed | discarded | failed | cancelled | expired`。`{action:'operationStop',runId}` 停止 queued/running/proposed（→ cancelled）；`{action:'operationDiscard',runId}` 丢弃 active 提案/运行（→ discarded；已确认 STALE；写回不明 UNCERTAIN）。`operationStop` 在写回不明时也返回 UNCERTAIN，避免抹掉回执线索。
- `{action:'operationConfirm',runId|runIds,expectedRevision,requestId}`：仅 `proposed`、未过期、与 `expectedRevision` 同一 base revision 的提案可确认；批量 `runIds` 的所有提案必须同台同 base revision、无重复目标字段，合并为**一次** `store.run({action:'edit',...})` 原子写回。成功返回写入后的当前 Board（若写入后又有后续修订或归档，按原 requestId 核对 receipt 后返回**当前最新 Board**，不重放写入、不回退到 receipt 旧修订），各提案转 confirmed；历史保留旧修订可用 `restore` 回退。同 `requestId` 且同 runIds/expectedRevision 幂等返回当前最新 Board；不同 requestId 对已确认提案 STALE；并发保存导致版本变化或归档时返回 STALE 且不覆盖、不部分写。任一 store 拒绝则整体不写。`STORE` 写回结果不明（UNCERTAIN）时提案保留 `proposed` 并标 `uncertain:true`，同 requestId 再次确认只通过 `receipt` 核对：命中则转 confirmed 并返回当前最新 Board，未命中仍返回 UNCERTAIN；不同 requestId 不重发写入。授权丢失/取消/断连/撤权/归档/插件卸载或 `dispose` 会中止模型流并取消/丢弃活跃运行，不得写回。
- **显式武装**：`{action:'triggerArm',id,expectedRevision,trigger,provider,model,consent:true,budget:{maxCalls,maxTokens}}` → `{trigger:ArmedSnapshot,budget}`。仅 owner/有效连接；目标台必须未归档且版本匹配，trigger 必须是定义中声明在 operations@1 下的 edit/interval 触发器；`consent:true`、provider/model 必须在 Host 当前目录且经 `authorizeModel`；budget 两项为正整数且不得超过 Host 预算上限（试图上调拒绝 `OVER_BUDGET`）。同一 peer/台/触发器已在武装中再武装拒绝 `INVALID`；不同 peer 可各自武装同一 trigger（各自持有独立武装预算与触发归属），但一次已发布提交对同一 trigger 在 Host 级只入队一次（见 Edit 触发）。武装记录创建时的 Board 修订为基线 `armedRevision`。武装不调用模型、不写 Board；返回的 triggerId 是本次内存武装的身份。
- `ArmedSnapshot={triggerId,boardId,trigger,operation,table,provider,model,armedAt,condition,nextAt?,lastTriggeredAt?,lastSkip?:{code,at},lastRun?:{runId,status,error?},budget:{maxCalls,maxTokens,callsUsed,callsReserved,tokensUsed,tokensReserved,remainingCalls,remainingTokens}}`。`{action:'triggerStatus',id?}` → `{armed:ArmedSnapshot[],budget,pending:{[boardId]:proposedCount},runs:[Run...]}`，只返回当前 peer 仍存活的武装；`runs` 与 `armed/budget/pending` 取自同一同步快照（当前 peer 的最近 20 条、按创建时间倒序，范围同 `operationList` 的 board 过滤），供客户端原子地更新运行列表、预算条、武装计数与待审数，避免把两次独立读取拼成混合状态；旧 Host 无 `runs` 时客户端回退到 `operationList` 并在待审数与可见提案不一致时做一次有界 follow-up。`{action:'triggerDisarm',triggerId}` 或 `{action:'triggerDisarm',id,all:true}` → 同一状态（含 `runs`），撤防并取消该触发器/该台当前 peer 的活跃 trigger run（普通手动 run 不受影响：无 `triggerId` 的手动运行/提案不会被取消，仍保持 `proposed` 与 diff，可继续人工确认或丢弃）。受 K2 写回安全保护的 `uncertain/confirming` run 不由撤防取消，保持 `proposed`/`uncertain` 并等待原 requestId receipt，这是显式撤防取消语义的例外。被显式撤防取消的触发 run 为 `status:'cancelled'`、`error:{code:'DISARMED',message:固定本地化安全文案}`、`diff:[]`，不写回、不自动重试、不触发额外模型调用；`DISARMED` 仅作为这类 run 的 `error.code`，Host 不把它作为 RPC 异常抛出。`nextAt` 为已武装 interval 的下一次到期时间（客户端据此在到期后只读刷新一次状态，不改变 Host 调度）。其他 peer 不能查看/撤防，未知得到 NOT_FOUND。
- 武装仅保存在内存并绑定发起 peer 的 AbortSignal 与 owner 回调；peer abort/revoke、owner 降权、台归档/彻底删除、Host dispose/卸载/重启即自动撤防，不恢复、不持久化。`triggerTick()` 是内部受控时钟钩子（monitor 自动调用；测试可 fake clock 调用），不是客户端 RPC；未武装/失效/owner 离线/已归档/定义变化的 arm 不触发。interval 最小 60 秒，arm 后从 `now+seconds` 起算；到期时重新读最新未归档 Board，校验触发器定义未变，只对同表满足 operation.when 的行触发，并跳过该 trigger 已有活跃运行的同一行。edit 只在成功 `edit` 或 `operationConfirm` 提交后同步检查：只处理本次 store 调用**真正发布新修订**返回的 Board（store 只把 `publish` 返回的新 Board 记入内部 `WeakSet`，Host 以 `wasPublished(board)` 判定；幂等重放/历史 receipt/get 返回的解码旧 Board 永不在集合内，因此无论其间又发生多少次写入、重放多早的旧提交，都不会触发或改写 arm 状态），并同时要求 `board.revision > arm.armedRevision`；必须实际触及 trigger.on.field（edit/transition 动作字段、run 动作 effects 字段或 add 的值字段）且提交后的目标行字段等于 `to`（省略 to 表示触及即可）；同一 Board 修订/同一提交对同一 trigger 在 Host 级（跨 arm/跨 peer）只入队一次，重复 requestId 重放不重复触发，一次提交命中多个字段也至多一次；多个 peer 武装同一 trigger 时该次触发归属先声明且存活的 arm。触发只产生普通 `queued` run（`source:'trigger'`、绑定发起武装的 peer/owner/arm），与手动启动共用 `checkAdmission`、同一同步临界段内的预算预扣/入队/容量检查及小时预算；容量/预算不足时记录该 arm 的固定 `lastSkip.code`（`CAPACITY`/`OVER_BUDGET`等）并跳过，不改写 Board、不自动重试。单 arm 的 `budget.maxCalls/maxTokens` 由共享预算按实际调用扣减：每次调用预扣 `maxCalls` 1 次、token 预留取 `min(maxTokensPerCall, 当前 arm 剩余 token 额度)`（剩余额度必须为正）；预扣不会被 arm 上限截成不可继续的小额，实际结算按 provider usage 扣减，累计实际 token 超过 arm 上限时该 run 以 `OVER_BUDGET` 失败，之后 arm 剩余 0 的新触发被跳过（`lastSkip.code=OVER_BUDGET`）。
- `revoke(peer)`/`dropTarget(boardId)` 由 Host 在撤权、归档、彻底删除并发生效：取消活跃运行、撤防相应武装。新增固定错误码：`NO_MODEL / ROUTE / TIMEOUT / OUTPUT_INVALID / OUTPUT_TOO_LARGE / OVER_BUDGET / UNSUPPORTED`；所有错误只返回固定码与安全消息，不透传 provider 原始异常。写动作分类补充：`operationConfirm` 走 `STUDIO_WRITE_ACTIONS`，`platform/wire.mjs` 的 `studioCode` 同时允许上述新固定码。
- **制作助手用量/失败可见性**：每个模型 step（含工具纠错后的下一步与 provider 重试）都走同一共享预算并在调用前预扣；`assistant/message`/`assistant/attempt` 捕获 usage 后回调 Host。Job 失败时 `snapshot` 增加 `errorCode` 与 `error` 固定消息；预算/并发错误分别映射到 `OVER_BUDGET`/`CAPACITY` 带 `[WH-A-BUDGET]`/`[WH-A-CAPACITY]`，不泄漏 raw provider 异常。工具调用未完成时进度事件 `result` 带固定脱敏 `code`（如 `INVALID`/`TOOL_FAILED`/`AGENT_LIMIT`，不含异常文本/栈/密钥），Host 事件日志显示“`<工具名>未完成 [CODE]`”；制作助手最终 `TOOL_INCOMPLETE` 使用 `[WH-A-TOOL-INCOMPLETE]`。
- `code`：INVALID / UNAVAILABLE / DENIED / STALE / CANCELLED / NOT_FOUND / FAILED / CAPACITY / UNCERTAIN / NO_MODEL / ROUTE / TIMEOUT / OUTPUT_INVALID / OUTPUT_TOO_LARGE / OVER_BUDGET / UNSUPPORTED。断线、授权过期、版本冲突、不明写回不允许直接重放；既有台需要重新读取并比较，不覆盖未保存编辑。

## 受控任务 RPC（`execution@1`）

- 入口仍只经 `dshomePlatform.run` 的 studio 通道并校验 owner；以下均为严格白名单字段请求，额外键 `INVALID`。`taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide` 属于写动作（`STUDIO_WRITE_ACTIONS`）。旧台（定义未声明 `execution@1` 或省略 `execution`）`taskList` 返回空列表且不创建台账，`taskStart/taskStopAll` 返回 `UNSUPPORTED`，旧台/maker/operations 行为不变。
- 只读：`{action:'taskList',id}` → `{ok,boardId,boardRevision,archived,halted,haltedAt?,tasks:[TaskSummary],budget}`（摘要含 `status/runCount/openProposals/pendingProposals/currentBasePending/committedProposals/uncertainProposals/draftCount`、最近 Run 的 `id/attempt/status/calls/stepCount/baseRevision/usage/error?` 与任务累计 `usageTotals`，不含草稿正文）；`{action:'taskGet',id,taskId}` → `{ok,task,boardId,boardRevision,archived,halted,haltedAt?,budget}`（完整 owner-only 台账快照，含 `Task.sourceRoot` 供 resume，仅本地台账保存，不向模型工具结果/草稿/提案/来源 locator/Board/分享包写入）；`{action:'taskDraft',id,taskId,draftId,revision?,offset?,limit?}` → `{ok,draftId,revision,sha256,chars,offset,text,nextOffset?,title,label:'AI 草稿'}`（每页 ≤16000 字符）。
- `{action:'taskStart',id,expectedRevision,requestId,templateKey,inputs?,provider,model,consent:true,root?,title?,limits?}` → `{ok,task,replayed?}`。`inputs` 为 `[{key,rowIds:[rowId]}]` 1–4 项、每项 1–8 行且存在/符合模板 multiple/required；`limits` 中 `maxSteps/maxCalls` 为正整数且只能收紧，`timeoutMs/maxTokensPerRun` 可为 `null`（不限，默认值）或 ≤`TASK_RUN_HARD` 的正整数（显式数值 role 上限请求不可放宽为 null）；`root` 仅模板 `allowRoot:true` 才允许，否则 `DENIED`；`provider/model` 经 Host `authorizeModel` 目录校验；台账/草稿写 `dshome_tasks`/`dshome_task_drafts`，Board 不变。**幂等重放在 Board 修订/归档/halted/定义检查之前**：已成功请求同 requestId 同摘要返回当前任务与 `replayed:true`，不重新执行；同 requestId 不同摘要 `STALE`。
- `{action:'taskResume',id,taskId,expectedRevision,requestId,limits?}` 仅适用于无开放提案的 `paused/failed/completed` 任务。重放先查持久回执。新一轮按当前修订、当前角色授权和剩余预算执行，保留任务历史，独立创建 Run。显式恢复不会继承之前的托管授权。
- `{action:'taskPause',id,taskId,requestId}` / `{action:'taskCancel',id,taskId,requestId}` → `{ok,task,replayed?}`；`taskCancel` 置 `cancelled` 并撤回 pending 提案（历史/草稿保留，不可 resume）。`{action:'taskStopAll',id,requestId}`（可无任务预置 halt）→ `{ok,halted,haltedAt?,replayed?}`，中止该板活跃 Run（cancelled/HALTED）、清空队列、`halted=true`，期间拒绝 start/resume/approve（CANCELLED）；`{action:'taskEnable',id,requestId}` 解除，不自动续跑。
- `{action:'taskDecide',id,expectedRevision,requestId,proposalId,decision:'approve'|'reject'|'reconcile',feedback?}`（feedback 仅 reject，≤2000）→ 审批/对账结果 `{ok,outcome,proposal,task,resultRevision?,reconciled?,stale?,replayed?}`。reject 仅 pending、不调 store、反馈保存并进入下次 resume prompt；approve 仅 owner 且 pending、未归档/未 halted、当前 Board 修订===提案 `baseRevision`===请求 `expectedRevision`；否则前置 `STALE/INVALID/CANCELLED` 不写。待审通过先持久写 `committing + commit{requestId:'tc_'+proposalId,payloadDigest,startedAt} + Approval + 回执`，再由内核从持久化提案与草稿重建同一 actions 调用一次既有 `store.edit`（requestId 幂等、expectedRevision=baseRevision）；成功 `committed+resultRevision`，确定性 `STALE` 标 stale、`INVALID/CAPACITY/DENIED/CANCELLED` 恢复 pending（不改提案内容），结果未知 `uncertain` 并抛 `UNCERTAIN`。重复 approve（同/异 requestId）不双写。
- reconcile 仅 committing/uncertain：按 `commit.requestId` 调 store `receipt`；匹配（id/revision===base+1 且重建 actions 与回执 Board 效果一致）→ committed 不重发；receipt 不匹配或无法重建 → 保持 uncertain 抛 `UNCERTAIN`；无 receipt 且 Board 已前进/不存在 → 标 stale；无 receipt 且 Board 仍为 baseRevision 且未归档/未 halted/有授权 → 重建 actions、校验 `payloadDigest` 一致后以相同 requestId/expectedRevision/actions 重发一次（store 幂等），否则保持 uncertain。halted 中 reconcile 不重发（CANCELLED），归档不重发（INVALID），失权 DENIED，均保留 uncertain。
- 断线、降权、卸载或重启后，孤立运行归为 `interrupted`，任务进入 `paused` 或 `awaiting_review`，提交中提案归为 `uncertain`。重开不会发起模型调用或自动重提。归档保留台账和草稿，彻底删除后按台账全部引用清理孤立草稿。同一存储实例的新旧 Host 共享运行登记和队列，串行处理台账、草稿写入和回收。未知版本和损坏记录返回 `UNAVAILABLE`。每任务审批历史上限 64 条，达到上限后仍可核对已有批准。
- 暂停与取消在同一次台账写入中保存终态和回执。重启恢复会结束遗留的活跃步骤和工具调用。紧急停止保留目标与待审提案，设置 `halted` 并撤回本台托管和自动批准。解除停止不恢复授权。两种请求都会持久化回执，重放返回当前状态。已确认过期的提案会转为 `stale`。批审预览失效只拒绝本次请求，不据此改写提案状态。核对期间 Store 已无回执且工作台已前进或已删除时，任务结果为 `stale`，无需重发。
- 模型用量/预算：沿用唯一 `engine/budget.mjs` 共享预算（task 小时步数池默认 `null` 无上限，仍可显式配置）。单轮 `limits` 默认取 `TASK_RUN_DEFAULTS`：`maxSteps:16`、`maxCalls:32`、`timeoutMs:null`（无墙钟硬顶）、`maxTokensPerRun:null`（无 token 硬顶）；硬顶 `TASK_RUN_HARD`：`maxSteps:24`、`maxCalls:64`、`timeoutMs:600000`、`maxTokensPerRun:1000000`（`timeoutMs/maxTokensPerRun` 也可传 `null`）。任务总预算默认 `maxRuns:8`、`maxCalls:96`、`maxTokens:null`。缺失 usage 记 `{available:false}` 不造零；token 计费包含缓存读但单轮比较只按实际新用量（不重复累加 `cacheReadTokens` 进输入比较）；无货币费用字段；除 owner 开启的本台自动批准或托管推进外不自动审批/重试。

## 固定验收门禁入口

- 离线状态机不变量门禁：`test/studio-host/playbook-invariants.test.mjs`（自动进 `npm test` 与离线门禁；单跑 `npm run test:playbook-invariants`；随机 soak 用 `PB_INV_EXTRA_COUNT`/`PB_INV_SEED_START`/`PB_INV_STEPS` 环境变量显式开启，不进默认套件）。
- `npm run test:integrity` 覆盖 19 条审查回归、2 个正常对照和一次查询成本检查。`npm run test:build` 校验入口与重复构建。两者均不依赖桌面。
- 真实桌面和模型单独验收。仅在明确允许后设置 `ALLOW_REAL_MODEL_SMOKE=1` 并运行 `npm run test:playbook-real-model`。只清理可核实归属的合成台。桌面、插件链接或活动任务归属不明时保留现场并写恢复状态。详见[受控执行验收](../../../../../docs/STUDIO-EXECUTION.md)。
