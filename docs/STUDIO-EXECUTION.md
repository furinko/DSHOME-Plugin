# Studio 受控执行契约（`execution@1`，S0–S4 已接线）

适用范围：本仓库 `dshome-plugin@0.5.0-preview.33-whale.8`、DSH `0.3.0-rc.5`。本文记录 **S0–S4 已实现与验证的范围**；设计基线为 `d_155b1779_1317d82b`（P0 受控执行内核设计 v1）与 `d_6ccacd7f_75839fd2`（rc.5 离线可行性证据）。
**当前状态**：适配器参数化、任务步数预算、`execution@1` 定义契约、台账/草稿/提案纯逻辑、任务内核与 7 个确定性工具、真实 `dshome_tasks`/`dshome_task_drafts` 存储域、Host 任务 RPC、owner 审批后单次 `store.edit` 原子提交与显式 reconcile、controller archive/purge 清理均已实现并有确定性测试与离线 rc.5 探针。**任务面板 UI（S5）未实现**、S6 全量验收与真实模型小预算验收未执行；`CAPABILITIES.execution` 为 `scope:'host-runtime-without-ui'`、`hostWired:true`、`runtimeSupported:true`、`uiWired:false`。不得把 Host RPC/离线探针当作已有桌面任务界面或真实 provider 已验收。

## S0 适配器参数化与任务预算

- `studio/agent/index.mjs` 仍是唯一宿主 Agent 接入点，内部仍只走 `ctx.agents.createFromData(transientData(...))`；`execution/kernel.mjs` 不实现第二套 Agent loop。
- `runAgent(ctx, options)`（maker）只接受显式 allowlist（`prompt/provider/model/signal/tools/onProgress/onUsage/budget/timeoutMs/maxSteps`），task-only 覆盖项（`role/title/source/budgetKind/maxCalls/allowEmptyFinal/hasOutput/allowRetry`）一律 `AGENT_INPUT`；maker 默认值保持不变：角色/标题/来源 `whale-studio`、`budgetKind:'maker'`、`maxSteps` 默认 24（硬顶 24）、`maxCalls` 默认/硬顶 64、要求非空最终文本、允许宿主请求重试、超时上限 300000ms。
- `runTaskAgent(ctx, options)` 是同一核心的薄封装：要求显式 `role`；来源默认 `whale-task`、标题默认 `鲸鱼工作台任务`、`budgetKind:'task'`、`maxSteps` 默认 16（硬顶 24）、`maxCalls` 默认 32（硬顶 64）、`timeoutMs` 默认 180000（硬顶 300000）；强制不自动重试；允许空最终文本但要求注入的 `hasOutput()` 明确证明本轮已产出草稿或提案，否则 `AGENT_FAILED`。`hasOutput` 缺失按 `AGENT_INPUT` 拒绝。
- 注入的 `provider/model` 是唯一模型路线；`onUsage` 按已提交阶段回报 usage（缺失为 `{available:false}`，不造零）；`onProgress` 多步间逐 step 发送 `started/step/tool/result/completed`（工具事件带当前 `step`）。
- `engine/budget.mjs`：`MODEL_BUDGET_DEFAULTS.maxTaskStepsPerHour` 默认 30，可配置；`reserve('task')` 与 operation/trigger/maker 共用一小时调用槽、token 与 `maxActiveCalls`，同时单独计数 `taskSteps`；`snapshot()` 含 `used.taskSteps`、`remaining.taskSteps`、`limits.maxTaskStepsPerHour`；保留 `makerSteps`；无任何货币字段。
- `execution/contract.mjs`：任务运行默认/硬顶与任务级预算默认（`maxRuns=8,maxCalls=96,maxTokens=200000`），`resolveRunLimits`/`resolveTaskBudget` 只允许收紧，超出 `OVER_BUDGET`，非法/未知键 `INVALID`。

## S1 `execution@1` 定义契约

- `extensions` 允许 `{key:'execution',version:1}`；仅当声明该精确版本扩展时允许顶层 `execution`（否则 `EXTENSION`）。声明扩展但省略 `execution` 合法且无运行时效果；旧纯 v3 与 `operations@1` 定义的字节、行为和能力事实不变。
- 严格白名单：`execution` 仅 `{roles,tasks}`；角色仅 `{key,label,instructions,grants,limits}`；任务仅 `{key,label,role,goal,inputs,allowRoot}`；授权仅 `read/projectRead/draftWrite/propose`，`propose` 仅 `{create,update}`，条目仅 `{table,fields}`；`autonomy/autoCommit/schedule/webhook/script/model/provider/credentials/runs/drafts` 等未知键 `INVALID`。
- 限额：roles 1–8、tasks 1–16、instructions/goal 1–4000 字符并拒绝不可见控制符/URL/本机路径/脚本/凭据；`read` 每角色最多 12 表、每授权项显式 fields 1–64 且同表/同字段不重复。`read` 可显式包含公式、主键与只读列；`propose.create` 允许主键，排除公式与只读字段；`propose.update` 排除主键、公式与只读字段，允许带 `transitions` 的枚举字段（编译为 `transition`）。
- 任务 inputs 0–4 项 `{key,label,table,multiple?,required?}`，表必须存在且非扫描表；`allowRoot` 默认 false；角色 `limits` 仅 `maxSteps(1–16)/maxCalls(1–32)/timeoutMs(1–180000)/maxTokensPerRun(1–80000)`，只能收紧。
- `CAPABILITIES.execution` 为独立对象（schema 限额、预算默认/硬顶、`autonomy:'propose'`、autoSubmit/autoRetry/autoResume/background/scheduling/webhook/scripts/currencyCost 均为 false、`hostWired:true`、`runtimeSupported:true`、`uiWired:false`、`fixedTools` 7 项、`taskStorageDomains` 两项、`uiNote` 注明 S5 未做）；原有 `CAPABILITIES.operations`、`writeback`、`modelExecution`、`scheduling`、`unsupported` 未改动。
- `portable`：`exportPackage`/`importPackage` 仍只接受三键外壳并保留完整 `execution` 定义；不携带任务、Run、草稿、提案、台账、来源路径、模型或凭据。`composeDefinitions` 对含 `execution`/`execution@1` 的定义明确拒绝；`addInputViews` 保留 `execution`。

## S2 纯逻辑模块

模块目录：`src/dshome/platform/studio/execution/`；纯逻辑模块无 Host/存储单元接线/模型调用/定时器。

- `model.mjs`：定义校验/归一化 plan + 状态机唯一来源。Task 状态 `queued/running/awaiting_review/paused/completed/failed/cancelled`；Run `queued/running/completed/failed/timed_out/budget_exhausted/cancelled/interrupted`；Proposal `pending/committing/uncertain/committed/rejected/stale/withdrawn`；Plan 项 `pending/in_progress/done/blocked`；Step/Tool 状态；`PAUSE_REASONS`。导出边表检查、`canPauseTask/canCancelTask`、`resumeTaskBlocker`、`taskStatusAfterRunEnd`、`canReconcileProposal`、`proposalBlockerForApprove`、`normalizeStatusesAfterReopen`。
- `ledger.mjs`：`BoardLedger` v1、`Task/Run/StepRecord/Plan/DraftMeta/Proposal/Approval/Receipt` 严格形状校验；`usageSummary` 复用 `aggregateUsage`；审批人固定 `owner`，草稿标签固定 `AI 草稿`。配额：终态任务 100、未终态任务 8、每板开放提案 16、每任务开放 4/历史 8、草稿 8/修订 8、Run 20、Step 24、回执 256 FIFO、操作 16、字面量 8192、finalText 16000、默认 4 MiB。`trimLedgerForCapacity` 不裁未终态任务、active Run 或被任何保留提案引用的 Run/提案；仍超限返回 `CAPACITY`。`openBoardLedger` 对未知版本/非法台账统一 `UNAVAILABLE` 且不触碰原字节；`normalizeLedgerOnOpen` 归一化且不重跑。**t-92 回归修复**：提案 `runId` 必须属于 `task.runs` 且 `baseRevision` 等于来源 Run；Step 号不得超过 `run.maxSteps`；唯一活跃 Run 与 `activeRunId` 不一致拒绝、缺失时仅在验证副本归一（不改输入）；回执满额 `addReceipt` 始终保留新回执并淘汰既有最旧条目，绝不静默丢弃新回执仍报成功。
- `drafts.mjs`：内容寻址 `{sha256,kind,title,chars,bytes,content,createdAt}`，`kind ∈ markdown/text/json`；`writeDraftRevision` 支持 `create|append|replace`、`expectedRevision`、限额与 provenance；**append 空文本拒绝**；blob 缺失/摘要不符 fail-closed；`readDraftSlice` 每页 ≤16000；`garbageCollectDrafts` 只删未被任何台账草稿或开放提案引用的 blob。
- `proposals.mjs`：`compileProposal` 由当前定义/角色 grants 重新解析，字面量或 `{draftId,revision}` 引用，`create→add`、普通 `update→edit`、带 transitions 的 `update→transition`；在引擎 `evaluate/applyAction` 深拷贝上顺序预演，任何越权/主键/公式/只读/非法迁移/类型/范围/必填/空操作拒于 stage；`materializeProposalActions` 从持久化提案与台账 draftRefs 重建同一组 store actions，摘要/字符/key 不符即 `STALE`；**仅 pending/committing/uncertain 提案可重建**（committed/rejected/stale/withdrawn 拒绝）。
- `contract.mjs`：冻结默认/硬顶与限额常量，无货币费用字段。

## S3 内核、工具与真实存储（t-92）

### 存储域（`execution/storage.mjs`）

- `dshome_tasks` v1：`{name:'dshome_tasks', version:1, layout:'single', tables:{ ledgers:{ valueSchema: BoardLedgerSchema }}}`，表键 = `boardId`；仅保存治理台账，不保存 Board 正式数据副本、模型完整 transcript 或项目文件原文。
- `dshome_task_drafts` v1：`{name:'dshome_task_drafts', version:1, layout:'per-record', tables:{ blobs:{ valueSchema: DraftBlobSchema }}}`，表键 = `sha256(content)`；blob 不可变，先写 blob 后写台账引用；未被引用的孤儿 blob 在任务裁剪/purge/恢复清理时 GC。
- Board 的 `dshome_studio`/`dshome_studio_pages` 格式与用户台不迁移、不改写。每个存储操作在同一队列内打开/关闭领域句柄；未知版本/损坏记录映射 `UNAVAILABLE` 且保留原字节；写入未知结果映射 `UNCERTAIN` 并 fail-closed。
- 不改 DSH 核心、`dsh-mind`、候选/profile/用户台/桌面；本仓库只改自身源码与文档。

### 内核（`execution/kernel.mjs`）

- `createTaskKernel({ctx, store, facility, budget, runTask?, authorizeModel?, openSources?, maxConcurrentRuns?, maxQueue?, monitorMs?, now?, newId?})`；`run(request, access)` 提供 `taskList/taskGet/taskDraft/taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide`；另供 controller 调用 `stopBoard(boardId, reason)`、`purgeBoard(boardId)`、`revoke(peer)`、`dispose()`。
- 复用唯一 `runTaskAgent`（注入 `ctx` 透明传递）与唯一 `runTaskAgent` 的任务预算；运行一个 transient 会话，不恢复宿主 JSONL；每任务同一时刻至多 1 个活跃 Run；全局并发默认 1（可配 1–4），其余 FIFO 队列默认上限 8；队列满 `CAPACITY`。
- 任务发起要求：工作台存在、未归档、`expectedRevision` 匹配、定义声明有效 `execution@1`、模板/角色存在、inputs 严格匹配模板（必填、multiple、行存在、≤8 行）、`root` 仅模板 `allowRoot===true` 且显式同意才可带；否则 `UNSUPPORTED/INVALID/DENIED/STALE`。provider/model 由 owner 显式选择并在发起时经 `authorizeModel` 校验（不可用时 `NO_MODEL/ROUTE`）。`autonomy` 固定 `propose`。
- 任务冻结 `templateKey/roleKey/title/goalSnapshot/inputs/sourceRoot?/provider/model`；每个新 Run 固定 `baseRevision`（新 run 取当前 Board 修订）；Run 默认/收紧后的 `maxSteps/maxCalls/maxTokens/timeoutMs` 写台账；任务级总预算按默认 `maxRuns=8/maxCalls=96/maxTokens=200000` 检查（超限 `OVER_BUDGET`）。
- Run 开始前重新读取 Board 与当前定义，模板/角色不存在或归档则不调用模型并失败；项目目录仅在 `projectRead===true` 且任务有授权 `sourceRoot` 时经既有 `openSources({root,signal,authorized})` 打开，失败 `SOURCE_UNAVAILABLE` 不调用模型；Run 结束/中止必 `revoke()`。不向模型/台账写入 root 路径、凭据或完整文件正文。
- 每个 Run 进度（step/tool/result/usage）经串行事件队列及时落台账；usage 缺失为 `{available:false}` 不造零，Step 内多次尝试按字段求和；Run/任务用量用 `usageSummary` 归一。工具调用计数记入 `Run.calls`；每 run/task token 超额或共享预算是耗尽时中止并落 `budget_exhausted/OVER_BUDGET`，不自动重试。
- 结束分类：正常完成（允许空最终文本仅当本轮已有草稿或提案）→ `completed`，有开放提案则任务 `awaiting_review` 否则 `completed`；`AGENT_TIMEOUT → timed_out/TIMEOUT`；`AGENT_LIMIT/AGENT_OVER_BUDGET → budget_exhausted`；模型/上下文/隔离错误 → `failed`；用户暂停 → run `cancelled(PAUSED)`；用户取消 → run `cancelled(CANCELLED)` 且 pending 提案 `withdrawn`、任务 `cancelled`；stopAll → run `cancelled(HALTED)`、任务 `paused/awaiting_review`、`halted=true`；归档 → run `cancelled(ARCHIVED)`、任务暂停并保留台账/草稿/提案；断线/降权/卸载/重载 → run `interrupted(INTERRUPTED)`、任务暂停。无待审提案的失败任务 `failed`，有待审提案则 `awaiting_review`。
- 断线（当前 peer 稳定 AbortSignal）、owner 降权（monitor 与工具/写前 alive 检查）、显式 `revoke(peer)`、`dispose()` 均立即 abort 适配器并等待收敛；不自动续跑。新内核/新 Host 打开台账时把无本进程控制的活跃 Run 归一为 `interrupted`、`committing` 归一为 `uncertain`、非活跃任务归一为 `paused/awaiting_review` 并 `pauseReason:'restart'`；不自动调用模型或 store 写。恢复只能由 owner 显式 `taskResume` 发起新 `attempt+1` Run（不恢复旧宿主会话）。旧台（无 `execution@1`）`taskStart/taskStopAll` 返回 `UNSUPPORTED`、`taskList` 返回空且不创建台账。

### 固定工具（`execution/tools.mjs`）

一次性定义、按角色 grants 条件注册并传给唯一适配器；无 bash/pwsh/fs/web/MCP/脚本/任意路径/密钥/审批工具。参数在工具层按严格白名单二验；错误只回固定码与安全文案，不回传 root/堆栈/其他任务 ID。所有工具先检查 `alive()`，已取消/失权即 `CANCELLED` 且不写。

| 工具 | 暴露条件 | 输入（严格） | 行为与负控 |
|---|---|---|---|
| `board_describe` | 所有角色 | `{}` | 返回角色可读/可创建/可更新表字段、pinned `baseRevision`、draft/project 布尔能力、run 限额与工具限额；不含凭据/路径/未授权表。 |
| `board_query` | `grants.read` 非空 | `{table, fields?, where?:[{field,op:'eq'|'in'|'contains',value}], limit?≤50, offset?}` | 仅授权表/字段，公式由引擎求值；返回 `_id`、允许字段、`total/truncated/baseRevision/nextOffset?`；结果 ≤48000 字符且 ≤131072 字节，超出截断/分页；越权表/字段 `FORBIDDEN`。 |
| `project_read` | `grants.projectRead===true` 且任务显式授权 root | `{action:'list'|'find'|'search'|'read'|'inspect'|'sample'|'query', path?, query?, offset?, limit?, sheet?, columns?, where?}` | 仅经 `openSources.run` 的只读相对路径策略；拒绝绝对路径/`..`/敏感文件/越界/超限；固定安全错误码，不泄漏 root/外部内容；当前 run 记录发出的 receipts 供 `proposal_stage.sources` 核验。 |
| `draft_read` | `grants.draftWrite===true` | `{draftId, revision?, offset?, limit?≤16000}` | 仅本任务草稿；返回片段、sha256、长度、页尾 `nextOffset`；不读 Board/文件。 |
| `draft_write` | `grants.draftWrite===true` | `{action:'create'|'append'|'replace', draftId?, expectedRevision?, kind?, title?, text}` | 内容寻址修订、先写 blob 后台账引用、来源固定 `AI 草稿`；`expectedRevision` 不符 `STALE`；append 空文本 `INVALID`；单次 >64000/单草稿 >262144/数量超限固定 `LIMIT/CAPACITY`。 |
| `proposal_stage` | `propose.create/update` 非空 | `{summary, reason?, drafts?, sources?, operations}` | summary 1–1000、reason ≤2000、drafts ≤8 且必须属本任务、sources ≤64 且必须是本 run `project_read` 发出的 receipt；operations 1–16；调用 `stageProposal` 重新校验/预演；只持久化 pending 提案，不写 Board；越权/主键/公式/只读/非法迁移/空操作/超限 `FORBIDDEN/READONLY/TRANSITION/TYPE/INVALID/LIMIT/STALE/REFERENCE/CAPACITY`。 |
| `plan_update` | 所有角色 | `{items:[{title,status}]}` ≤16 项，title 1–200 单行，status `pending/in_progress/done/blocked` | 仅更新任务展示计划快照，不授予权限、不触发提交/审批。 |

`hasOutput()` 仅由成功的 `draft_write` 或 `proposal_stage` 置真；读取与计划更新不算产出。`proposal_run`/审批/拒绝/对账均不作为模型工具注册。

## S4 Host RPC、审批、原子提交、对账与清理（t-92）

### Host RPC 契约（`host/requests.mjs`、`host/controller.mjs`、`host/CONTRACT.md`）

仅 owner 经既有 `dshomePlatform.run` studio 通道调用；全部严格字段白名单与类型/长度校验，额外键 `INVALID`。`taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide` 属于 `STUDIO_WRITE_ACTIONS`（授权丢失按 `UNCERTAIN`，不误报 CANCELLED/DENIED）；读写均按请求信号鉴权。新增动作：

- `taskList {id}` → `{ok,boardId,boardRevision,archived,halted,haltedAt?,tasks:[TaskSummary],budget}`；`TaskSummary` 含状态/最近 Run/用量/开放提案/待审数/草稿数，不含草稿正文。
- `taskGet {id,taskId}` → `{ok,task,boardId,boardRevision,archived,halted,haltedAt?,budget}`；`task` 为完整台账快照（无草稿正文/roots 以外无文件内容）。
- `taskDraft {id,taskId,draftId,revision?,offset?,limit?}` → `readDraftSlice` 结果 + `title,label:'AI 草稿'`；缺草稿/修订 `NOT_FOUND`，越权/超限 `INVALID`。
- `taskStart {id,expectedRevision,requestId,templateKey,inputs?,provider,model,consent:true,root?,title?,limits?}` → `{ok,task,replayed?}`；`consent` 非 true `DENIED`；`limits` 仅 `RUN_LIMIT_KEYS` 正整数（只能收紧）；旧台 `UNSUPPORTED`；`root` 不被模板允许 `DENIED`。
- `taskResume {id,taskId,expectedRevision,requestId,limits?}` → `{ok,task}`；要求任务 `paused|failed|completed`、无开放提案、board 未归档/未 halted、模板/角色仍存在、任务总预算未耗尽；否则 `STALE/UNCERTAIN/CANCELLED/INVALID/OVER_BUDGET`；新 Run `attempt+1`，新 baseRevision 取当前 Board。
- `taskPause {id,taskId,requestId}`；`taskCancel {id,taskId,requestId}`；`taskStopAll {id,requestId}`（可预置 halt，无任务也可）→ `{ok,halted,haltedAt?,replayed?}`；`taskEnable {id,requestId}`；`taskDecide {id,expectedRevision,requestId,proposalId,decision:'approve'|'reject'|'reconcile',feedback?}`（feedback 仅 reject，≤2000）。
- 同一写请求 `requestId` 重放使用台账 `receipts`：同摘要返回当前状态/`replayed:true` 不再执行；同 `requestId` 不同摘要 `STALE`。回执满 256 时保留新回执并淘汰既有最旧条目。

### 审批、原子提交与 reconcile（`execution/kernel.mjs`）

- 仅 owner；`reject` 仅 `pending`：写 `Approval{decision:'rejected',actor:'owner',feedback?}`，提案 `rejected`，不调用 store；若任务 `awaiting_review` 且无其它开放提案 → `paused`。`feedback` 在下次 `taskResume` 的新 run prompt 中注入。
- `approve` 仅 `pending`：要求 board 未归档、账本未 halted、board 当前修订等于 `proposal.baseRevision` 且等于请求 `expectedRevision`；否则前置 `STALE/INVALID/CANCELLED`，不进入 committing、不调用 store。`baseRevision` 不一致时提案持久标 `stale` 并写回执后报 `STALE`。已 `committing/uncertain/committed` 的重复 approve 只返回当前状态，不再发新 store 请求。
- `approve` 待审通过：从持久化提案 + 台账 `draftRefs` 调 `materializeProposalActions` 重建同一组 actions；`requestId = "tc_" + proposalId`、`expectedRevision = proposal.baseRevision`、`payloadDigest = sha256(canonical({boardId,requestId,expectedRevision,actions}))`。先在台账写 `Proposal.status='committing'`、`commit{requestId,payloadDigest,startedAt}`、`Approval{decision:'approved',actor:'owner',payloadDigest,requestId(rpc)}` 与回执，并等待持久化完成；**随后只调用一次** 既有 `store.run({action:'edit',id,expectedRevision,requestId,actions})`。
- 提交成功：提案 `committed` + `resultRevision`；Approval 记录 `resultRevision`；无其它开放提案且无活跃 Run 时任务 `completed`（有其它开放提案则 `awaiting_review`）。旧修订完整保留在 Board 历史；`store.restore` 可回退 Board，台账审计保留原 `resultRevision`。
- 确定性拒绝（store 未写）：`STALE` → 提案 `stale` + error，保留 commit/审批审计并抛出 `STALE`；`INVALID/CAPACITY` → 提案恢复 `pending`、移除 commit/审批/回执，抛原错误可重试；`DENIED/CANCELLED` → 恢复 `pending`、移除 commit/审批/回执、任务 `paused` + `pauseReason:'authorization-lost'`，抛原错误，重新授权后可再审。
- 结果不确定（store 抛 `UNCERTAIN/UNAVAILABLE/FAILED/TIMEOUT` 等或发布后失联）：提案 `uncertain` + error（保留 `commit` 与预写审批/回执），任务 `awaiting_review`，抛 `UNCERTAIN`；绝不自动重试或换 requestId。
- `reconcile` 仅 `committing/uncertain`（重开后 committing 已归一 uncertain）：按台账 `commit.requestId` 调 store `receipt`。
  - 命中且 `id`/`revision===baseRevision+1` 且能由持久化提案+草稿重建并匹配回执 Board 的每个 action 效果 → `committed` + `resultRevision`；不重发写。
  - receipt 存在但不匹配/无法重建 → 保持 `uncertain`，抛 `UNCERTAIN`，绝不重发。
  - 无 receipt 且当前 Board 已前进（或已不存在）→ 标 `stale` + error 并报告需重新规划；不重发写、不覆盖当前 Board。
  - 无 receipt 且当前 Board 仍为 `baseRevision`、未归档/未 halted/授权仍在：重新从持久化提案+草稿重建 actions、重算 `payloadDigest` 必须等于预写值，否则保持 `uncertain` 抛 `UNCERTAIN`；一致则用**相同 requestId、expectedRevision、actions** 重发一次 store.edit，由 store `requestId` 幂等保证至多一次效果；成功/STALE/其他不确定按上述规则落台账。halted 期间不重发（`CANCELLED`），归档不重发（`INVALID`），失权 `DENIED`；均保留 uncertain。
  - reconcile 成功/失败的每个持久结果写回执（仅成功或 stale 的终态落回执供同 requestId 重放；未决失败保留 uncertain 可再次显式 reconcile）。
- 并发：同一提案并发 approve 由内核串行队列与 store 幂等/版本校验保证至多一个新 revision；不同提案基于同一 baseRevision 先后批准，后者前置或 store `STALE` 并持久标 stale；外部并发编辑导致 Board 修订前进时，不进入 committing、不调用 store。

### 清理钩子

- `controller.mjs` 的 `archive`：当 `value===true` 时先 `tasks.stopBoard(id,'archive')`（中止活跃 Run、清空该板队列、把活动 Run 归一为归档中止/暂停），再调用 store archive；归档期间内核拒绝 start/approve；取消归档不自动恢复/续跑。
- `purge`：先 `tasks.stopBoard(id,'purge')` 中止任务并清空队列；store purge 成功后调用 `tasks.purgeBoard(id)` 删除该 board 的 `dshome_tasks` 台账并对全部剩余台账引用集合做 GC，仅删除未被任何台账草稿修订或开放提案 draftRefs 引用的 `dshome_task_drafts` blob（共享内容保留、孤儿清理），其他 board 不受影响。store purge 失败不删台账。
- `dispose`：先中止任务内核并等待活跃 Run 落 `interrupted`，再关闭 store/jobs/ops 与释放共享预算；不自动恢复。`revoke(peer)` 同时撤销该 peer 的任务运行。

## 明确未做 / 边界

- **未实现（S5+）**：Studio 任务面板 UI（`client/tasks.mjs`、preview 挂载、i18n、轮询/差异/确认界面）；S6 全量验收报告；真实模型小预算验收（需另行明确授权，不在本轮）。当前无任何桌面任务界面可操作。
- 真实 provider/model 调用、真实 usage 口径/错误码/速率限制/计费、桌面 GUI/真实 profile 断网重连/重启的端到端行为：**未验证**（本轮零真实模型调用，未操作桌面/未重启）。已用离线 rc.5 真实 AgentLoop + 确定性假 provider 探针验证协议/治理链路。
- 真实 DSH JSON 后端下大台账/大草稿写入性能、跨进程多窗口并写、真实 storage `unknown-state` 恢复时序：未在桌面环境验证；本仓库以内存存储域语义等价测试与故障注入覆盖逻辑。
- 解释性取舍：不持久化任务原始 grants 快照，resume 时以当前定义重新校验模板/角色存在并使用当前角色 grants（owner 更新定义即生效；模型不能放宽定义）；任务级请求 budget 未入台账结构，`taskResume` 可再次收紧当前 run limits，任务总预算按默认常量与已入库用量检查；`dshome_tasks` 台账全文与 `dshome_task_drafts` 单次读取以真实后端为准。
- 预算只到 token/调用/步数/超时/并发维度，不设也不显示任何货币费用。

## 验证（t-92）

- 单测：`node --test "test/studio-execution/*.test.mjs" "test/studio-agent/agent.test.mjs"` 覆盖原有 S0–S2 47 项 + t-92 回归修复、内核/工具/场景 A/B/生命周期/队列/预算/断线/重启归一化、审批/reject/提交 STALE/幂等/结果不确定→reconcile/篡改/并发、Host RPC/校验/归档/purge GC/卸载重载。
- 回归：`node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"`。
- 打包：`node test/dshome/entry/package.mjs`（`identical:true`）。
- 离线 rc.5 探针（需 `ELECTRON_RUN_AS_NODE=1` 与 `DSH_NODE_EXECUTABLE`）：`test/studio-execution/sdk-proof.mjs`（任务适配器）、`test/studio-execution/sdk-tasks.mjs`（Host→真实 AgentLoop→内核工具→台账→单次 store.edit 提交与重载）、`test/studio-agent/sdk-proof.mjs`、`test/studio-hostproof/run.mjs`。
