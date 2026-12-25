# Studio 受控执行契约与纯逻辑（`execution@1`，S0–S2）

适用范围：本仓库 `dshome-plugin@0.5.0-preview.33-whale.8`、DSH `0.3.0-rc.5`。本文记录 **S0–S2 已实现的范围**；设计基线为 `d_155b1779_1317d82b`（P0 受控执行内核设计 v1）与 `d_6ccacd7f_75839fd2`（rc.5 离线可行性证据）。  
**当前状态**：只交付适配器参数化、任务步数预算、`execution@1` 定义契约与台账/草稿/提案/状态机纯逻辑。Host 任务运行、工具注册、`dshome_tasks`/`dshome_task_drafts` 持久写入、审批/提交、控制器 archive/purge 挂钩与任务 UI **尚未接线**；`CAPABILITIES.execution.hostWired=false`，不得把以下纯逻辑当作已可用的桌面任务。

## S0 适配器参数化与任务预算

- `studio/agent/index.mjs` 仍是唯一宿主 Agent 接入点，内部仍只走 `ctx.agents.createFromData(transientData(...))`。
- `runAgent(ctx, options)` 的 maker 默认值保持不变：角色/标题/来源 `whale-studio`、`budgetKind:'maker'`、`maxSteps` 默认 24（硬顶 24）、`maxCalls` 默认/硬顶 64、要求非空最终文本、允许宿主请求重试、超时上限 300000ms。
- 新增 `runTaskAgent(ctx, options)`（`async`，同一核心的薄封装）：要求显式 `role`；来源默认 `whale-task`、标题默认 `鲸鱼工作台任务`、`budgetKind:'task'`、`maxSteps` 默认 16（硬顶 24）、`maxCalls` 默认 32（硬顶 64）、`timeoutMs` 默认 180000（硬顶 300000）；强制不自动重试（`agent/request-error` 的 `retry` 被拒绝并停止）；允许空最终文本但要求注入的 `hasOutput()` 明确证明本轮已产出草稿或提案，否则 `AGENT_FAILED`。`hasOutput` 缺失按 `AGENT_INPUT` 拒绝。
- 注入的 `provider/model` 仍是唯一模型路线，`request/header`、`assistant/message` 与 `model.current()` 均按该路线校验；`onUsage` 按已提交阶段回报 usage（缺失为 `{available:false}`，不造零）；`onProgress` 在多步间逐 step 发送 `started/step/tool/result/completed`，工具事件携带当前 `step`。
- `engine/budget.mjs`：`MODEL_BUDGET_DEFAULTS.maxTaskStepsPerHour` 默认 30，可由 `createModelBudget(options)` 配置；`reserve('task')` 与 operation/trigger/maker 共用一小时调用槽、token 与 `maxActiveCalls`，同时单独计数 `taskSteps`。`snapshot()` 增 `used.taskSteps`、`remaining.taskSteps` 与 `limits.maxTaskStepsPerHour`；保留原 `makerSteps` 事实；没有任何货币费用字段。
- `execution/contract.mjs`：集中任务运行默认/硬顶与任务级预算默认（`maxRuns=8,maxCalls=96,maxTokens=200000`），`resolveRunLimits`/`resolveTaskBudget` 只允许收紧，超出返回 `OVER_BUDGET`，非法/未知键返回 `INVALID`。

## S1 `execution@1` 定义契约

- `extensions` 允许 `{key:'execution',version:1}`；仅当声明该精确版本扩展时允许顶层 `execution`（否则 `EXTENSION`）。声明扩展但省略 `execution` 合法且无运行时效果；旧纯 v3 与 `operations@1` 定义的字节、行为和能力事实不变。
- 严格白名单：`execution` 仅 `{roles,tasks}`；角色仅 `{key,label,instructions,grants,limits}`；任务仅 `{key,label,role,goal,inputs,allowRoot}`；授权仅允许 `read/projectRead/draftWrite/propose`，`propose` 仅 `{create,update}`，条目仅 `{table,fields}`；`autonomy/autoCommit/schedule/webhook/script/model/provider/credentials/runs/drafts` 等未知键一律 `INVALID`。
- 限额：roles 1–8、tasks 1–16、instructions/goal 1–4000 字符并拒绝不可见控制符/URL/本机路径/脚本/凭据；`read` 每角色最多 12 表、每个授权项显式 fields 1–64 且同表/同字段不重复。`read` 可显式包含公式、主键与只读列；`propose.create` 允许主键，排除公式与只读字段；`propose.update` 排除主键、公式与只读字段，允许带 `transitions` 的枚举字段（由提案编译映射为 `transition`）。
- 任务 inputs 0–4 项 `{key,label,table,multiple?,required?}`，表必须存在且非扫描表；`allowRoot` 默认 false；角色 `limits` 仅 `maxSteps(1–16)/maxCalls(1–32)/timeoutMs(1–180000)/maxTokensPerRun(1–80000)`，只能收紧。
- `CAPABILITIES.execution` 为新独立对象（含 schema 限额、预算默认/硬顶、propose-only/false 自治与后台/脚本/模型绑定/凭据/货币费用标志、`scope:'definition-and-pure-logic'`、`hostWired:false`、`runtimeSupported:false`）；原 `CAPABILITIES.operations`、`writeback`、`modelExecution`、`scheduling`、`unsupported` 未改动。`CAPABILITY_GUIDE`/`ENGINE_GUIDE` 增补执行契约指南。
- `portable`：`exportPackage`/`importPackage` 仍只接受三键外壳并保留完整 `execution` 定义；不携带任务、Run、草稿、提案、台账、来源路径、模型或凭据。`composeDefinitions` 对含 `execution`/`execution@1` 的定义明确拒绝；`addInputViews` 保留 `execution`。

## S2 纯逻辑模块

模块目录：`src/dshome/platform/studio/execution/`。无 Host、无持久化单元接线、无模型调用、无定时器；时钟/ID/blob 存储均由调用方注入。

- `model.mjs`：定义校验/归一化 plan + 状态机唯一来源。Task 状态 `queued/running/awaiting_review/paused/completed/failed/cancelled`；Run `queued/running/completed/failed/timed_out/budget_exhausted/cancelled/interrupted`；Proposal `pending/committing/uncertain/committed/rejected/stale/withdrawn`；Plan 项 `pending/in_progress/done/blocked`；步骤/工具状态；`PAUSE_REASONS`。导出边表检查（`canTransitionTask/Proposal`）、`canPauseTask`、`canCancelTask`、`resumeTaskBlocker`（未决提案 `PENDING_REVIEW`/`UNCERTAIN`、halted `HALTED`、归档/模板角色缺失 `INVALID`）、`taskStatusAfterRunEnd`（有开放提案统一 `awaiting_review`，taskCancel 优先 `cancelled`）、`canReconcileProposal`（仅 committing/uncertain）、`proposalBlockerForApprove`（pending、当前 baseRevision、未 halted/归档）与 `normalizeStatusesAfterReopen`。
- `ledger.mjs`：`BoardLedger` v1、`Task`、`Run`、`StepRecord`、`Plan`、`DraftMeta`、`Proposal`、`Approval`、`Receipt` 的严格形状校验；`usageSummary` 继续走 `ai/usage.mjs` 的 `aggregateUsage`；审批人固定 `owner`，草稿标签固定 `AI 草稿`。预留/限额：终态任务 100、未终态任务 8（台账最多 100 终态 + 8 未终态）、每板开放提案 16、每任务开放提案 4/历史提案 8、草稿 8/草稿修订 8、Run 20、Step 24、回执 256 FIFO、操作 16、单字面量 8192 字符、finalText 16000 字符；`estimateLedgerBytes` 按 UTF-8 JSON 字节计，默认 4 MiB。`trimLedgerForCapacity` 只裁剪最旧终态任务/最旧终态 Run/最旧终态历史提案/最旧回执，绝不裁剪未终态任务、active Run 或被开放提案引用的 Run/提案；仍超限返回 `CAPACITY`。`openBoardLedger` 对未知版本/非法台账统一 `UNAVAILABLE` 且不触碰原字节；`normalizeLedgerOnOpen` 将活跃 Run→interrupted、committing→uncertain、queued/running 任务→paused（有开放提案时 awaiting_review），不自动重跑。`upsertTask`/`addReceipt`/`setLedgerHalted` 返回新副本并保持输入不变。
- `drafts.mjs`：`sha256Hex`、`makeDraftBlob`/`validateDraftBlob`（Content-addressed `{sha256,kind,title,chars,bytes,content,createdAt}`，kind ∈ `markdown/text/json`）；`writeDraftRevision` 接受 `action:'create'|'append'|'replace'`、`expectedRevision`、`kind/title/text`，从可信 task/run 填充 provenance（`runId/roleKey/model/provider`），单次写入 ≤64000 字符、单草稿 ≤262144、修订 ≤8、草稿 ≤8、每任务所有保留修订字符合计 ≤1,000,000（全文摘要计数按台账保留的每个修订累加）；总是先写 blob 再返回新 task；`expectedRevision` 不匹配 `STALE`，超限 `CAPACITY`/`LIMIT`，blob 缺失/摘要不符 fail-closed；`readDraftSlice` 每页 ≤16000 字符；`referencedDraftShas`/`orphanDraftShas`/`garbageCollectDrafts` 只删除未被任何台账草稿或开放提案 draftRefs 引用的 blob（多台账并集，内容去重安全）。
- `proposals.mjs`：`compileProposal`（无 Host 接线）严格白名单输入；由 `validateDefinition` 重新解析当前定义的角色/模板/grants；新行 id 由注入的 `newRowId` 产生一次并固定写入 operation（校验格式、唯一、不与既有行冲突）；`create→add`、普通 `update→edit`、带 transitions 的 update→`transition`；值只接受字面量（≤8192 字符）或 `{draftId,revision}`（必须属本任务、修订存在、从注入 reader 读到 blob 且 sha/chars 校验通过），提案只保存引用与 `draftRefs`（不把草稿正文复制进台账）；对所有操作在引擎 `evaluate`/`applyAction` 的深拷贝上顺序预演，任何越权/主键/公式/只读/非法状态迁移/类型/范围/必填/空操作拒于 stage（`FORBIDDEN/READONLY/INVALID/TYPE/RANGE/TRANSITION/MISSING/REFERENCE/STALE/LIMIT`），Board 输入零变化；`baseRevision` 必须固定等于 Run 的 `baseRevision`；输出 `beforePreviews`（旧值预览 ≤240 字符与原长度）与 `sourceLocators`（只允许安全相对路径/纯 JSON，禁 receipt/root）。`stageProposal` 只返回带新提案的新 task（4 开放上限，超过 8 条终态历史时仅裁最旧终态）；`materializeProposalActions` 从持久化提案与台账 draftRefs 重建同一组 store actions，摘要/字符/key 不符即 `STALE`。

## 明确未做 / 与设计边界

- 未实现（后续切片）：`execution/kernel.mjs`、`tools.mjs`、Host RPC/队列/并发/halt/授权撤销、真实 storage-domain 单元、commit 预写/审批/receipt 对账、`controller.mjs` archive/purge 挂钩、任务 UI、真实模型小预算验收。当前没有产生任何新 storage 单元或用户台写入。
- 解释性取舍：`read`/`create`/`update` 的字段排除按设计 2.1 原文执行（read 允许公式列；create 允许主键、排除公式/只读；update 排除主键/公式/只读）；任务草稿总量按台账保留的所有修订字符累加（偏保守）；`propose.update` 设置与旧值相同的值按“禁止空操作”拒绝；`execution@1` 声明而省略 `execution` 允许为无运行时效果的定义。
- 预算只到 token/调用/步数/超时/并发维度，不设也不显示任何货币费用。

## 验证

- 单测：`test/studio-execution/{budget,schema,model,ledger,drafts,proposals}.test.mjs`（全部走 Node 内置 `node --test`，无真实模型/桌面/GUI）。
- 回归：`node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"`。
- 真实 rc.5 离线探针（需 `ELECTRON_RUN_AS_NODE=1` 与 `DSH_NODE_EXECUTABLE`）：`test/studio-execution/sdk-proof.mjs`、既有 `test/studio-agent/sdk-proof.mjs`、`test/studio-hostproof/run.mjs`。

