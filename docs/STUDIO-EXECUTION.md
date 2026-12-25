# Studio 受控执行契约（`execution@1`，S0–S5 已接线）

适用范围：本仓库 `dshome-plugin@0.5.0-preview.33-whale.8`、DSH `0.3.0-rc.5`。本文记录 **S0–S5 已实现与验证的范围**；设计基线为 `d_155b1779_1317d82b`（P0 受控执行内核设计 v1）与 `d_6ccacd7f_75839fd2`（rc.5 离线可行性证据）。
**当前状态**：适配器参数化、任务步数预算、`execution@1` 定义契约、台账/草稿/提案纯逻辑、任务内核与 7 个确定性工具、真实 `dshome_tasks`/`dshome_task_drafts` 存储域、Host 任务 RPC、owner 审批后单次 `store.edit` 原子提交与显式 reconcile、controller archive/purge 清理、Studio 客户端任务面板（`client/tasks.mjs`，仅声明 `execution@1` 的工作台显示）均已实现并有确定性测试与离线 rc.5 探针。**S6 全量验收与真实模型小预算验收未执行**；`CAPABILITIES.execution` 为 `scope:'host-and-client-without-desktop-verification'`、`hostWired:true`、`runtimeSupported:true`、`uiWired:true`。不得把客户端组件测试/离线探针当作真实桌面 GUI 或真实 provider 已验收。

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
- `CAPABILITIES.execution` 为独立对象（schema 限额、预算默认/硬顶、`autonomy:'propose'`、autoSubmit/autoRetry/autoResume/background/scheduling/webhook/scripts/currencyCost 均为 false、`hostWired:true`、`runtimeSupported:true`、`uiWired:true`、`scope:'host-and-client-without-desktop-verification'`、`fixedTools` 7 项、`taskStorageDomains` 两项、`uiNote` 注明任务面板已接线但真实桌面 GUI/真实模型未验证）；原有 `CAPABILITIES.operations`、`writeback`、`modelExecution`、`scheduling`、`unsupported` 未改动。
- `portable`：`exportPackage`/`importPackage` 仍只接受三键外壳并保留完整 `execution` 定义；不携带任务、Run、草稿、提案、台账、来源路径、模型或凭据。`composeDefinitions` 对含 `execution`/`execution@1` 的定义明确拒绝；`addInputViews` 保留 `execution`。

## S2 纯逻辑模块

模块目录：`src/dshome/platform/studio/execution/`；纯逻辑模块无 Host/存储单元接线/模型调用/定时器。

- `model.mjs`：定义校验/归一化 plan + 状态机唯一来源。Task 状态 `queued/running/awaiting_review/paused/completed/failed/cancelled`；Run `queued/running/completed/failed/timed_out/budget_exhausted/cancelled/interrupted`；Proposal `pending/committing/uncertain/committed/rejected/stale/withdrawn`；Plan 项 `pending/in_progress/done/blocked`；Step/Tool 状态；`PAUSE_REASONS`。导出边表检查、`canPauseTask/canCancelTask`、`resumeTaskBlocker`、`taskStatusAfterRunEnd`、`canReconcileProposal`、`proposalBlockerForApprove`、`normalizeStatusesAfterReopen`。
- `ledger.mjs`：`BoardLedger` v1、`Task/Run/StepRecord/Plan/DraftMeta/Proposal/Approval/Receipt` 严格形状校验；`usageSummary` 复用 `aggregateUsage`；审批人固定 `owner`，草稿标签固定 `AI 草稿`。配额：终态任务 100、未终态任务 8、每板开放提案 16、每任务开放 4/历史 8、草稿 8/修订 8、Run 20、Step 24、回执 256 FIFO、操作 16、字面量 8192、finalText 16000、默认 4 MiB。`trimLedgerForCapacity` 不裁未终态任务、active Run 或被任何保留提案引用的 Run/提案；`trimTaskCollections` 裁剪历史提案前先决定保留集合，随后保护所有保留提案（含终态历史提案）的 `runId` 对应的 Run，再裁最旧非保护 Run；仍超限返回 `CAPACITY`。`openBoardLedger` 对未知版本/非法台账统一 `UNAVAILABLE` 且不触碰原字节；`normalizeLedgerOnOpen` 归一化且不重跑。**t-92 回归修复**：提案 `runId` 必须属于 `task.runs` 且 `baseRevision` 等于来源 Run；Step 号不得超过 `run.maxSteps`；唯一活跃 Run 与 `activeRunId` 不一致拒绝、缺失时仅在验证副本归一（不改输入）；回执满额 `addReceipt` 始终保留新回执并淘汰既有最旧条目，绝不静默丢弃新回执仍报成功。**审批历史上限固定 64 条且不自动裁剪**：`taskDecide` 在 `approve`/`reject` 新增审批前若已有 64 条返回 `CAPACITY`（`reconcile` 不新增审批）；不静默丢弃旧审计记录，长任务触及上限时需由 owner 取消任务或等待后续版本的有界归档设计。
- `drafts.mjs`：内容寻址 `{sha256,kind,title,chars,bytes,content,createdAt}`，`kind ∈ markdown/text/json`；`writeDraftRevision` 支持 `create|append|replace`、`expectedRevision`、限额与 provenance；**append 空文本拒绝**；blob 缺失/摘要不符 fail-closed；`readDraftSlice` 每页 ≤16000；`garbageCollectDrafts` 只删未被任何台账草稿或开放提案引用的 blob。
- `proposals.mjs`：`compileProposal` 由当前定义/角色 grants 重新解析，字面量或 `{draftId,revision}` 引用，`create→add`、普通 `update→edit`、带 transitions 的 `update→transition`；在引擎 `evaluate/applyAction` 深拷贝上顺序预演，任何越权/主键/公式/只读/非法迁移/类型/范围/必填/空操作拒于 stage；`materializeProposalActions` 从持久化提案与台账 draftRefs 重建同一组 store actions，摘要/字符/key 不符即 `STALE`；**仅 pending/committing/uncertain 提案可重建**（committed/rejected/stale/withdrawn 拒绝）。
- `contract.mjs`：冻结默认/硬顶与限额常量，无货币费用字段。

## S3 内核、工具与真实存储（t-92）

### 存储域（`execution/storage.mjs`）

- `dshome_tasks` v1：`{name:'dshome_tasks', version:1, layout:'single', tables:{ ledgers:{ valueSchema: BoardLedgerSchema }}}`，表键 = `boardId`；仅保存治理台账，不保存 Board 正式数据副本、模型完整 transcript 或项目文件原文。
- `dshome_task_drafts` v1：`{name:'dshome_task_drafts', version:1, layout:'per-record', tables:{ blobs:{ valueSchema: DraftBlobSchema }}}`，表键 = `sha256(content)`；blob 不可变，先写 blob 后写台账引用；**孤儿 blob GC 仅在 `purgeBoard`（controller purge 成功后重算剩余全部台账引用并删除未引用 blob）触发**；任务裁剪、重开归一化与归档恢复不会 GC 孤儿 blob（内容不被误删，但会保留到该板 purge 或另有安全清理）。
- Board 的 `dshome_studio`/`dshome_studio_pages` 格式与用户台不迁移、不改写。每个存储操作在同一队列内打开/关闭领域句柄；未知版本/损坏记录映射 `UNAVAILABLE` 且保留原字节；写入未知结果映射 `UNCERTAIN` 并 fail-closed。
- 不改 DSH 核心、`dsh-mind`、候选/profile/用户台/桌面；本仓库只改自身源码与文档。

### 内核（`execution/kernel.mjs`）

- `createTaskKernel({ctx, store, facility, budget, runTask?, authorizeModel?, openSources?, maxConcurrentRuns?, maxQueue?, monitorMs?, now?, newId?})`；`run(request, access)` 提供 `taskList/taskGet/taskDraft/taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide`；另供 controller 调用 `stopBoard(boardId, reason)`、`purgeBoard(boardId)`、`revoke(peer)`、`dispose()`。
- 复用唯一 `runTaskAgent`（注入 `ctx` 透明传递）与唯一 `runTaskAgent` 的任务预算；运行一个 transient 会话，不恢复宿主 JSONL；每任务同一时刻至多 1 个活跃 Run；全局并发默认 1（可配 1–4），其余 FIFO 队列默认上限 8；队列满 `CAPACITY`。
- 任务发起要求：工作台存在、未归档、`expectedRevision` 匹配、定义声明有效 `execution@1`、模板/角色存在、inputs 严格匹配模板（必填、multiple、行存在、≤8 行）、`root` 仅模板 `allowRoot===true` 且显式同意才可带；否则 `UNSUPPORTED/INVALID/DENIED/STALE`。provider/model 由 owner 显式选择并在发起时经 `authorizeModel` 校验（不可用时 `NO_MODEL/ROUTE`）。`autonomy` 固定 `propose`。
- 任务冻结 `templateKey/roleKey/title/goalSnapshot/inputs/sourceRoot?/provider/model`；每个新 Run 固定 `baseRevision`（新 run 取当前 Board 修订）；Run 默认/收紧后的 `maxSteps/maxCalls/maxTokens/timeoutMs` 写台账；任务级总预算按默认 `maxRuns=8/maxCalls=96/maxTokens=200000` 检查（超限 `OVER_BUDGET`）。
- Run 开始前重新读取 Board 与当前定义，模板/角色不存在或归档则不调用模型并失败；项目目录仅在 `projectRead===true` 且任务有授权 `sourceRoot` 时经既有 `openSources({root,signal,authorized})` 打开，失败 `SOURCE_UNAVAILABLE` 不调用模型；Run 结束/中止必 `revoke()`。**root 路径存储边界**：owner 显式授权的绝对路径仅保存在本地 owner-only 台账 `dshome_tasks` 的 `Task.sourceRoot`（供 `taskResume` 重新打开；owner-only `taskGet` 可见），不进入模型提示/工具结果、草稿 blob/台账、提案/来源 locator、Board 数据/历史或分享包；工具结果与错误不回显 root，凭据与完整文件正文不写入台账。
- 每个 Run 进度（step/tool/result/usage）经串行事件队列及时落台账；usage 缺失为 `{available:false}` 不造零，Step 内多次尝试按字段求和；Run/任务用量用 `usageSummary` 归一。工具调用计数记入 `Run.calls`；每 run/task token 超额或共享预算耗尽时中止并落 `budget_exhausted/OVER_BUDGET`，不自动重试。注意 `maxTokensPerRun` 按各模型步上报 `totalTokens` 累计（provider 的 `totalTokens` 通常含该步全部 `cacheReadTokens` 上下文缓存），因此多步工具循环的累计值远大于非缓存输入与输出之和；超限结算发生在该模型步 `assistant/message` 之后、本步工具执行完成之前，本步正在开始/执行的工具可能被中止。被中止而未正常返回码的工具调用在台账记该中止结果码（预算 `OVER_BUDGET`、暂停 `PAUSED`、紧急停止 `HALTED`、归档 `ARCHIVED`、断线/失权/卸载 `INTERRUPTED` 等），不再把无码中止结果误标为 `TOOL_FAILED`。
- 结束分类：正常完成（允许空最终文本仅当本轮已有草稿或提案）→ `completed`，有开放提案则任务 `awaiting_review` 否则 `completed`；`AGENT_TIMEOUT → timed_out/TIMEOUT`；`AGENT_LIMIT/AGENT_OVER_BUDGET → budget_exhausted`；模型/上下文/隔离错误 → `failed`；用户暂停 → run `cancelled(PAUSED)`；用户取消 → run `cancelled(CANCELLED)` 且 pending 提案 `withdrawn`、任务 `cancelled`；stopAll → run `cancelled(HALTED)`、任务 `paused/awaiting_review`、`halted=true`；归档 → run `cancelled(ARCHIVED)`、任务暂停并保留台账/草稿/提案；断线/降权/卸载/重载 → run `interrupted(INTERRUPTED)`、任务暂停。无待审提案的失败任务 `failed`，有待审提案则 `awaiting_review`。
- 断线（当前 peer 稳定 AbortSignal）、owner 降权（monitor 与工具/写前 alive 检查）、显式 `revoke(peer)`、`dispose()` 均立即 abort 适配器并等待收敛；不自动续跑。新内核/新 Host 打开台账时把无本进程控制的活跃 Run 归一为 `interrupted`、`committing` 归一为 `uncertain`、非活跃任务归一为 `paused/awaiting_review` 并 `pauseReason:'restart'`；不自动调用模型或 store 写。恢复只能由 owner 显式 `taskResume` 发起新 `attempt+1` Run（不恢复旧宿主会话）。旧台（无 `execution@1`）`taskStart/taskStopAll` 返回 `UNSUPPORTED`、`taskList` 返回空且不创建台账。

### 固定工具（`execution/tools.mjs`）

一次性定义、按角色 grants 条件注册并传给唯一适配器；无 bash/pwsh/fs/web/MCP/脚本/任意路径/密钥/审批工具。参数在工具层按严格白名单二验；错误只回固定码与安全文案，不回传 root/堆栈/其他任务 ID。所有工具先检查 `alive()`，已取消/失权即 `CANCELLED` 且不写。

**模型可见错误返回契约**：工具失败统一返回 `{ ok:false, code, path?, error }`。`code` 一定属于 `SAFE` 白名单且全部只含大写字母与下划线（匹配适配器 `/^[A-Z_]{2,32}$/` 与台账 `/^[A-Z][A-Z0-9_]{1,39}$/`，模型看到的 `code` 与台账工具时间线 `code` 一致，不因非白名单码被折叠成 `TOOL_FAILED`）；底层非白名单码按固定映射归并（如 `NOT_FOUND→REFERENCE`、`SHEET/XLSX→TABLE`、`DATA_TYPE→TYPE`、`CYCLE/FORMULA/UNIT/EXTENSION→INVALID`、`RELATION→REFERENCE`，未知码 `TOOL_FAILED`）。当校验器给出 `path`（如 `operations[0].field`、`draftId`）时一并返回 `path` 字段并写入 `error` 前缀；`error` 采用校验器固定中文原因（过滤控制符、反斜杠与绝对路径/URL 形态、限长 200 字符），无法安全提取时使用 `SAFE[code]` 固定文案。`RECEIPT` 的文案明确 `sources` 只能填本 Run `project_read` 回执、未引用文件时省略 `sources`。工具 JSON schema 与 description 同步声明上述参数结构、示例和约束，便于模型按字段自我纠正。

| 工具 | 暴露条件 | 输入（严格） | 行为与负控 |
|---|---|---|---|
| `board_describe` | 所有角色 | `{}` | 返回角色可读/可创建/可更新表字段（表含 `label`/`primary`；字段含 `key/label/type` 及适用的 `primary/formula/readonly/required/default/options/transitions/min/max`）、pinned `baseRevision`、draft/project 布尔能力、run 限额与工具限额；不含凭据/路径/未授权表。 |
| `board_query` | `grants.read` 非空 | `{table, fields?, where?:[{field,op:'eq'|'in'|'contains',value}], limit?≤50, offset?}` | 仅授权表/业务字段加 `_id`（`_id` 可用于 `fields` 与 `where.field`，每行必带 `_id` 供 `proposal_stage` `update.id` 与匹配输入 `rowIds`），公式由引擎求值；返回 `_id`、允许字段、`total/truncated/baseRevision/nextOffset?`；结果 ≤48000 字符且 ≤131072 字节，超出截断/分页；越权表/未授权业务字段 `FORBIDDEN`。 |
| `project_read` | `grants.projectRead===true` 且任务显式授权 root | `{action:'list'|'find'|'search'|'read'|'inspect'|'sample'|'query', path?, query?, offset?, limit?, sheet?, columns?, where?}` | 仅经 `openSources.run` 的只读相对路径策略：`path` 为正斜杠相对路径（禁开头 `/` 或 `./`、`..` 段、反斜杠、盘符；`read/inspect/sample/query` 必填非空 `path`，本地预检给出明确 `path` 字段原因）；`list` 为非递归单层目录列举（返回 `entries[{path,kind}]`），`find`/`search` 递归，`find`/`search` 需非空 `query`；`list/find` 不产生 receipt；`read/inspect/sample/query` 顶层 `receipt`、`search` 的 `matches[].receipt` 会被本 Run 追踪供 `proposal_stage.sources` 核验；拒绝绝对路径/敏感文件/越界/超限，错误透传 `SourceError.publicMessage` 固定文案（`DENIED` 表示路径/授权目录策略拒绝而非连接失权），不泄漏 root/外部内容。 |
| `draft_read` | `grants.draftWrite===true` | `{draftId, revision?, offset?, limit?≤16000}` | 仅本任务草稿；`draftId` 须匹配 `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`；返回片段、sha256、长度、页尾 `nextOffset`；不读 Board/文件。 |
| `draft_write` | `grants.draftWrite===true` | `{action:'create'|'append'|'replace', draftId?, expectedRevision?, kind?, title?, text}` | `draftId` 格式同 `draft_read`（中文/空格/前导 `./` 等在工具层直接 `INVALID` 并回 `path:'draftId'`）；`create` 省略 `expectedRevision`（携带则 `INVALID`），`append/replace` 必填 `draftId` 与当前 `expectedRevision`（缺失回对应字段 `path`）；内容寻址修订、先写 blob 后台账引用、来源固定 `AI 草稿`；`expectedRevision` 不符 `STALE`；append 空文本 `INVALID`；单次 >64000/单草稿 >262144/数量超限固定 `LIMIT/CAPACITY`；失败透传 `草稿不存在`/`草稿 ID 已存在` 等固定原因。 |
| `proposal_stage` | `propose.create/update` 非空 | `{summary, reason?, drafts?, sources?, operations}` | summary 1–1000、reason ≤2000、drafts ≤8 且必须属本任务（错误回 `path:'drafts'`）、sources ≤64 且必须是本 run `project_read` 发出的 receipt（错误回 `RECEIPT`+`path:'sources'`+指引文案；无 `projectRead` 或未读文件时须省略 `sources`）；`operations` 1–16 项，schema `items` 声明 `op`（`create/update`）/`table`/`fields`/`id`/`field`/`value` 与 `additionalProperties:false`：每项 `create` 只含 `{op:'create',table,fields}`（`fields` 1–64 个授权可写字段且须含无默认值主键；不可写公式/只读/未授权字段；目标表不得含非公式 `readonly` 字段否则引擎 `add` 预演 `READONLY`），每项 `update` 只含 `{op:'update',table,id,field,value}` 改单个字段（`id` 为行 `_id`，状态迁移也用 `update` 且 `value` 为 transitions 允许的目标值，同一行改多字段拆成多个不同 `field` 的 update 项），`value` 为字面量（字符串 ≤8192，或数字/布尔/可空 null）或 `{draftId,revision}` 草稿引用（正文须满足字段类型与长度约束）；调用 `stageProposal` 重新校验/预演，失败回 `path` 与具体原因；只持久化 pending 提案，不写 Board；越权/主键/公式/只读/非法迁移/空操作/超限 `FORBIDDEN/READONLY/TRANSITION/TYPE/INVALID/LIMIT/STALE/REFERENCE/CAPACITY`。 |
| `plan_update` | 所有角色 | `{items:[{title,status}]}` ≤16 项，title 1–200 单行，status `pending/in_progress/done/blocked` | 仅更新任务展示计划快照，不授予权限、不触发提交/审批；非暂存提案前置条件。 |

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
- 同一写请求 `requestId` 重放使用台账 `receipts`：同摘要返回当前状态/`replayed:true` 不再执行；同 `requestId` 不同摘要 `STALE`。回执满 256 时保留新回执并淘汰既有最旧条目。`taskStart`/`taskResume` 在 Board 修订/归档/停止/定义检查之前先按台账回执重放：已成功发起或继续的请求即使之后 Board 修订前进、被归档或 halted，同 requestId 同摘要仍返回当前任务状态与 `replayed:true`，不重新执行、不新建 Run、不再次调用模型。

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

## S5 Studio 任务面板 UI（`client/tasks.mjs`）

- **挂载**：仅当 `board.definition.extensions` 含 `{key:'execution',version:1}` 时，`client/preview.mjs` 的 Desk 在标题操作区之后、Facts/Canvas 之前渲染任务区；未声明 `execution@1` 的旧台、maker、手工设计路径不渲染任务区、不发起任务请求，旧台行为与字节不变。
- **首页与发起**：任务区标题/当前工作台修订/`halted`/归档/断线标志、共享预算快照（复用 `usageText/budgetText`，含任务步数槽与任务预算上限/已用/剩余）、刷新、紧急停止/解除停止；可展开的模板清单（名称/角色/目标）；空态/错误态（列表与详情错误含固定码与显式刷新）；任务卡片（状态、角色/模板、最近 Run 状态/步数/调用、待审数/待核对数/草稿数、用量摘要与错误码摘要，按活动/待审优先，终态历史折叠）。修订号取列表/详情/当前工作台的最大修订，`archived`/`halted` 任一快照为真即禁用写操作（含确认按钮），断线时确认按钮同步禁用，避免较旧响应短暂启用过期按钮；该保守禁用可能在没有活动任务轮询时延续到下一次显式「刷新任务」/重选任务/重连成功读取后按新快照重算，外部解除 halted 或归档后不会自动在后台恢复写操作。发起表单选择模板、按模板 inputs 单/多选行（必填、multiple、行存在、每输入 ≤8 行校验提示）、可选标题（≤160）、仅 `allowRoot:true` 时显示只读 root 输入与独立“仅本任务只读、不改原文件”同意（root 非空未同意不可发；root 文本每次变化含清空即撤销独立同意，必须对新目录重新勾选），provider/model 复用 `api.ai({action:'models'})` 目录选择（重新加载清空已选路线与两类同意），显示任务预算/并发/隐私披露；必须显式勾选发起同意并点击「同意并开始」；请求带当前 `expectedRevision` 与幂等 `requestId`，提交中禁用防重复，失败给可读文案+固定码与下一步提示；成功选中新任务并纳入轮询。**UNCERTAIN 发起锁定**：Host 返回 `UNCERTAIN`、写请求在途被断线/网络中止（`aborted`）、`UNAVAILABLE`/`FAILED`/`TIMEOUT`/未知错误码或 `ok:true` 却缺 task id 等结果不确定时，模板/输入/标题/root/同意/模型全部只读禁用，关闭/重开、模型重新加载与所有字段 handler 同步拒绝，不会清锁、清模型选择/同意或丢弃 requestId；`loadModels` 在锁定后完成不更新目录/路线/同意。仅明确未创建的确定性拒绝码（`STALE/INVALID/DENIED/CANCELLED/CAPACITY/NO_MODEL/ROUTE/UNSUPPORTED/OVER_BUDGET`）释放 requestId；组件卸载丢弃本地状态且不写回。只有用户显式点击「我已核对，刷新任务列表」触发核对：先等待在途的单飞列表请求落定，再对同一 board/generation 成功读取列表（有选中任务则刷新详情）；核对期间仍锁定；断线、读取失败、卸载或切换工作台后旧核对不得解锁任何新状态。解锁后未改动的表单连同原 `requestId` 与原请求体（含原 `expectedRevision`）一并重放，由 Host 回执幂等返回原任务，不会用新 requestId 再发。客户端不发送 grants/actions。
- **进展**：选中任务显示目标/角色/模板/路线/计划项（`plan_update` 快照）、每次 Run 的尝试/状态/路线/基础修订/上限/调用数/用量/错误码与最终摘要、步骤与工具调用时间线（名称/状态/固定码/起止时间）、任务累计用量；用量缺失由 `usageText` 显示不可用，不造零、不显示货币金额。活跃任务（`queued/running`）单在途轮询（默认 750ms，可由 `createStudio(React,{taskPollMs})` 注入测试值），无活动即停；断线（Studio snapshot `DISCONNECTED`）或卸载/切换工作台立即 abort 在途请求、清理定时器并冻结写操作，显示断线提示；重连后/重载后的 `interrupted/paused/uncertain` 仅据台账展示，不自动继续、重试或重发。
- **草稿与提案审批**：草稿列表显示固定 `AI 草稿` 标签、修订/字符/摘要；按 `taskDraft` 分页安全读取（每页 ≤16000，可加载更多；加载更多成功清除旧错误，首屏读取失败提供显式「重试读取草稿」按钮重试同一草稿/修订），文本仅以 React 文本节点/`<pre>` 渲染，markdown/text/json 均不解析 HTML、不执行脚本/链接。提案按状态显示 summary、reason、基础修订、每项操作的表/行/字段与 before→after（旧值预览+原长度，新值字面量或草稿引用内容），来源 locator 在渲染边界再次清洗：剔除任意含 `root`/`receipt` 的键与绝对路径/UNC/控制字符值，`path` 仅接受无越界的相对路径；provenance 显示来源 Run/模型/角色与 `AI 草稿 ·` 固定标签（`人工批准`/`人工驳回`/`等待人工批准（未写入正式数据）`/`提交结果未确认`/`未提交`）。仅 `pending` 且 Board 修订匹配、未归档/halted/断线/忙时允许批准：首次点击展开确认并列出将提交的变更/新修订，再点确认才发送 `taskDecide approve`（含 proposalId/expectedRevision/requestId）；`reject` 打开反馈框（可选，≤2000 字符）确认后发送且不带 approve 字段；`committing/uncertain` 显示解释与显式「对账」按钮（发送 `decision:'reconcile'`，复用同一提交 requestId 语义），不提供重复批准；`stale`/`committed`/`rejected`/`withdrawn` 不显示可提交按钮，旧修订的 `pending` 提案标失效并禁用批准（仍可驳回）；`STALE/UNCERTAIN/DENIED/CANCELLED/CAPACITY/NO_MODEL/ROUTE` 等错误显示固定码、可读提示与下一步，并刷新任务列表/详情（不自动重发）。
- **控制**：暂停/继续（显式新 Run，说明使用当前定义与当前授权/当前修订，不续接先前对话上下文）/取消/紧急停止/解除停止全部带确认步骤、按状态启用禁用、操作后刷新；`taskResume` 用当前 `boardRevision` 作 `expectedRevision`；所有写操作经既有 `task*` Host RPC（`api.studio`），不在 UI 直接读写台账/Board/store、不新造旁路、不自动批准/提交/重试。
- **i18n/可访问性**：中英文案成对新增（`studioZh`/`studioEn` key 一致）；按钮为原生 `button type=button`，带包含任务/提案上下文的 `aria-label`，表单用 label 绑定，确认/操作提示用 `role=alert/status`，基本键盘 Tab/Enter/Space 可达；任务控制确认与批准/驳回展开区支持 Escape 取消（不发送请求）；沿用 `.wsc-*` 主题组件与已有样式，不新增外部依赖。

## 明确未做、已知限制与边界

- **S5 已接线但未做真实桌面验收**：未安装候选、未重启宿主、未操作桌面 UI、未改 profile/用户台/候选/DSH 核心；客户端仅以确定性 hooks 运行时（`test/studio-tasks/runtime.mjs`，非真实 React、无 DOM）驱动真实组件函数，并以真实 Host 控制器做组件集成验证；**真实桌面 GUI 渲染/真实 React 与 DOM 行为/键盘与屏幕阅读器/真实 profile 加载/真断网重连/真机重启仍未验证**（S6/另行授权）。
- **真实模型闭环未验收**：2026-12-25 真机曾做 10 次小预算真实模型调用，两次 Run 均在产出 pending 提案前因单 Run token 预算耗尽而停止（预算硬闸门生效、Board 未被写入）；其后定位并修复了工具 schema 欠描述、错误码/字段路径反馈缺失、预算中止工具误标 `TOOL_FAILED` 及示例 `reports` 表含非公式 `readonly` 字段阻断新增等问题（离线 rc.5 真实 AgentLoop + 确定性假 provider 已覆盖自纠错提案→批准写回、文件回执+草稿引用提案→批准写回与预算中止码归因）。**基于真实模型产出提案的「人工批准/驳回→写回/对账」闭环仍未验收**，需用户另行授权预算后复验；真实 provider 限流/计费/语义稳定性不在离线探针覆盖范围内。
- **真实 DSH JSON 后端下大台账/大草稿写入性能、跨进程多窗口并写、真实 storage `unknown-state` 恢复时序、真实崩溃/断电窗口**：未在桌面环境验证；本仓库以内存存储域语义等价测试、真实 JSON 小规模往返/冷重开与故障注入覆盖逻辑。
- **已接受的 P0 已知偏离（Lead 已明确接受，不改已批准契约结构）**：
  1. **resume 使用当前定义 grants，不锁定发起时 grants**：Task 台账无 grants 快照/摘要；新 Run 总是按当前 Board 定义重新校验模板/角色是否存在，并以当前角色 grants 注册工具。owner 暂停期间修改定义会同时约束旧任务；若为新目的放宽 `projectRead`/`allowRoot`，旧任务的 `sourceRoot` 可能在新定义下被重新打开。未来版本应在 Task 记录 grants/`projectRead` 指纹并在 resume 时要求变化后显式再确认。当前不存在“沿用旧授权”或模型放宽定义的路径。
  2. **每任务自定义总预算未持久化**：`Task` schema 无 budget 字段；`taskStart/taskResume` 的 `limits` 只收紧当前 Run，任务总预算固定默认 `maxRuns=8/maxCalls=96/maxTokens=200000` 并在运行前检查；未来可在 Task 增加可选 budget 字段。
  3. **`stopAll` 后已有 pending 提案的任务落 `awaiting_review`**（`pauseReason:'stop-all'`，`halted:true`）而非 `paused`：与状态机“有开放提案统一 awaiting_review”一致；halted 期间仍禁止 start/resume/approve，`taskEnable` 后可正常处理。
  4. **审批 `STALE` 语义**：前置 baseRevision/expectedRevision 漂移与 store 返回 `STALE` 都会持久标 stale 并抛 `STALE`（写/保留决定回执以保证重放幂等）；reconcile 无 receipt 且 Board 已前进/不存在时返回 `{ok:true,outcome:'stale',reconciled:true,stale:true}` 并持久标 stale；不会自动 rebase 或覆盖外部修改。
  5. **`project_read` receipt 仅本 Run**：只有当前 run 由 `project_read` 发出并经工具回调追踪到的 receipt 可被 `proposal_stage.sources` 使用（含 `read/inspect/sample/query` 顶层 receipt 与 `search` 的 `matches[].receipt`；`list/find` 只列名称不产生 receipt）；evidence 仅保存相对 locator，不保存 receipt 能力或 root。
  6. **孤儿草稿 blob 仅在 purge 清理** 与 **审批历史固定 64 条不裁剪**：见上文存储/台账小节；不会误删引用内容、不会无界增长，但分别可能短期保留孤儿 blob、长任务在 64 次审批后需 owner 取消或等待后续有界归档。
- 解释性取舍：`dshome_tasks` 台账全文（含 owner-only `sourceRoot`）与 `dshome_task_drafts` 单次读取以真实后端为准；预算只到 token/调用/步数/超时/并发维度，不设也不显示任何货币费用。

## 验证（t-92）

- 单测：`node --test "test/studio-execution/*.test.mjs" "test/studio-agent/agent.test.mjs"` 覆盖原有 S0–S2 47 项 + t-92 回归修复、内核/工具/场景 A/B/生命周期/队列/预算/断线/重启归一化、审批/reject/提交 STALE/幂等/结果不确定→reconcile/篡改/并发、Host RPC/校验/归档/purge GC/卸载重载。
- 回归：`node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"`。
- 打包：`node test/dshome/entry/package.mjs`（`identical:true`）。
- 离线 rc.5 探针（需 `ELECTRON_RUN_AS_NODE=1` 与 `DSH_NODE_EXECUTABLE`）：`test/studio-execution/sdk-proof.mjs`（任务适配器）、`test/studio-execution/sdk-tasks.mjs`（Host→真实 AgentLoop→内核工具→台账→单次 store.edit 提交与重载）、`test/studio-agent/sdk-proof.mjs`、`test/studio-hostproof/run.mjs`。
