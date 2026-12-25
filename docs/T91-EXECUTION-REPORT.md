# t-91 交付报告：P0 实现 I（S0–S2）

- 任务：`t-91`（P0 实现 I：S0–S2 适配器参数化、`execution@1` 契约、台账/草稿/提案/预算纯逻辑）
- 席位：`dshome-owner`（岗位 `plugin-eng`）；项目：`dshome-migration`；日期：2026-12-25
- 依据：已验收设计 `d_155b1779_1317d82b`（P0 受控执行内核设计 v1）与证据 `d_6ccacd7f_75839fd2`（rc.5 离线可行性证据）
- 仓库基线：`DSHOME-Plugin` `main = origin/main = e01f47d`（工作树干净）；本轮直接本地 `main` 提交，未建分支/worktree、未 push。
- 交付性质：**S0–S2 已实现并确定性验证；Host 运行接线（S3+）未在本次范围**。未调用真实模型/付费 provider，未安装候选、未重启、未操作桌面 UI，未改 DSH 核心/dsh-mind、候选/profile/用户台。

## 1. 提交

| 切片 | 提交 | 标题 |
|---|---|---|
| S0 | `0769df2` | `feat(studio): parameterize isolated agent and task step budget (t-91 S0)` |
| S1 | `4f61dcf` | `feat(studio): add execution@1 definition contract and state machine (t-91 S1)` |
| S2 | `9659745` | `feat(studio): add execution ledger, drafts and proposal pure logic (t-91 S2)` |
| 报告 | 本次报告文件单独提交（`git log -1`） | `docs: add t-91 S0-S2 delivery report` |

## 2. 验证命令、计数与退出码

全部命令在 `C:\Users\kuro\.dsh\repos\DSHOME-Plugin` 执行；Node 使用自带运行时 `C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.22.3）。以下均为实测数字。

| 验证 | 命令 | 结果 | 退出码 |
|---|---|---|---|
| 改前全量基线 | `node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"` | tests 556 / pass 555 / fail 0 / skipped 1 / cancelled 0 / todo 0 | 0 |
| 改后全量（最终） | 同上 | **tests 608 / pass 607 / fail 0 / skipped 1 / cancelled 0 / todo 0**（+52 个新测试全部通过；既有 1 项 skip 保留） | **0** |
| 新增 execution 单测 | `node --test test/studio-execution/*.test.mjs` | tests 47 / pass 47 / fail 0 / skipped 0（budget 4、schema 10、model 6、ledger 10、drafts 7、proposals 10） | **0** |
| S0 既有/新增回归（阶段检查） | `node --test test/studio-agent/agent.test.mjs test/studio-execution/budget.test.mjs` | tests 56 / pass 56 / fail 0（含 agent 新增 5 项） | 0 |
| 打包一致性/隔离挂载 | `node test/dshome/entry/package.mjs` | tests 1 / pass 1 / fail 0；`identical: true`（9 文件 SHA-256 报告） | **0** |
| rc.5 离线探针：既有 Agent | `ELECTRON_RUN_AS_NODE=1` + `DSH_NODE_EXECUTABLE` 跑 `test/studio-agent/sdk-proof.mjs` | 7 条 PASS（真实 rc.5 AgentLoop，离线 fixture，无 profile/网络/真实模型） | **0** |
| rc.5 离线探针：既有 Hostproof | 同环境跑 `test/studio-hostproof/run.mjs` | 12 条 PASS（maker 生产适配器/来源/隔离回归） | **0** |
| rc.5 离线探针：任务适配器（新增） | 同环境跑 `test/studio-execution/sdk-proof.mjs` | 3 条 PASS：角色/来源/路线隔离 + 真实两步 progress/usage/task 预算；空最终文本仅在产出存在时允许；`maxCalls` 超额不执行工具并释放会话 | **0** |

全量运行时间约 10.1s；探针各自在 `%TEMP%` 下临时内核目录写入并自清理。未验证项见第 5 节。

## 3. 改动文件与逐项证据

### S0（提交 `0769df2`）

改动文件：
- `src/dshome/platform/studio/agent/index.mjs`
- `src/dshome/platform/studio/engine/budget.mjs`
- `src/dshome/platform/studio/execution/contract.mjs`（新增，后续 S2 共用）
- `test/studio-agent/agent.test.mjs`（新增 5 项任务适配器测试；既有 maker 断言保持）
- `test/studio-operations/usage-budget.test.mjs`（既有快照 `used` 断言补 `taskSteps:0`，其余不变）
- `test/studio-execution/budget.test.mjs`（新增 4 项）
- `test/studio-execution/sdk-proof.mjs`（新增真实 rc.5 离线任务探针）

逐项证据：
- **复用唯一适配器**：`studio/agent/index.mjs` 仍是唯一 `ctx.agents.createFromData(transientData)` 接入；新增 `runTaskAgent(ctx, options)` 只薄封装同一 `isolatedAgent` 核心；未在 `execution/` 再造 Agent loop。探针 `test/studio-execution/sdk-proof.mjs` 在真实 rc.5 AgentLoop 上跑通两轮工具往返、返回文本、无 live session（`ctx.agents.list().length===0`）。
- **maker 默认不变**：`runAgent` 默认 role/标题/`whale-studio` 来源/预算 kind `maker`/24 步/64 调用/非空最终文本/允许重试保持原值；既有 `studio-agent/agent.test.mjs`、`studio-maker`、`studio-hostproof`、`studio-operations/usage-budget.test.mjs` 全部通过；Hostproof 12 条与既有 SDK 7 条 PASS。
- **任务选项**：`role/title/source/budgetKind='task'/maxCalls/maxSteps/timeoutMs/provider/model/onUsage/onProgress/budget/signal/tools` 全部显式传入并校验；任务默认 16 步/32 调用/180000ms，硬顶 24/64/300000ms；任务 `maxCalls` 超额在工具准入前 `AGENT_LIMIT`（探针实测 `invoked=0`、无 live agent）。
- **空最终文本**：`runTaskAgent` 强制 `allowEmptyFinal:true` 且要求注入 `hasOutput`；空/空白最终文本仅在 `hasOutput()===true` 时返回空串，否则 `AGENT_FAILED`；非空最终文本不依赖 `hasOutput`。假宿主 4 组断言 + 真实 rc.5 探针空文本 PASS/无产出 `AGENT_FAILED` PASS。
- **不自动重试**：任务 `allowRetry:false`，`agent/request-error` 下游即使返回 `{kind:'retry'}` 也被拒绝并 `run.stop(AGENT_FAILED)`，不新增预留；假宿主测试断言 action=`undefined`、calls 未增加、预算 used 全 0。maker 既有重试测试仍通过。
- **多步与用量**：真实探针断言 `onProgress` 类型序列 `started,step,tool,result,step,completed`，step 事件带 `[step,maxSteps]`，工具事件带 step；`onUsage` 两步各一条（缺失 provider usage 仍回报 `{available:false}`，无任何伪造零/费用）。`monitor` 对多步 turn/step/tool/pending 的校验保持并用于任务。
- **预算**：`MODEL_BUDGET_DEFAULTS.maxTaskStepsPerHour=30`、可配置；`reserve('task')` 与 maker/operation/trigger 共用小时 calls/tokens/active 槽并单列 taskSteps；`snapshot()` 增 `used.taskSteps/remaining.taskSteps/limits.maxTaskStepsPerHour`；无任何 money/cost 字段（单测对序列化结果匹配 `cost|price|currency|费用|金额` 为 null）。`resolveRunLimits`/`resolveTaskBudget` 仅收紧，超限 `OVER_BUDGET`。

### S1（提交 `4f61dcf`）

改动文件：
- `src/dshome/platform/studio/execution/model.mjs`（新增）
- `src/dshome/platform/studio/engine/schema.mjs`
- `src/dshome/platform/studio/engine/capabilities.mjs`
- `src/dshome/platform/studio/engine/index.mjs`
- `src/dshome/platform/studio/engine/CONTRACT.md`
- `src/dshome/platform/studio/portable/compose.mjs`
- `src/dshome/platform/studio/portable/CONTRACT.md`
- `test/studio-execution/schema.test.mjs`（新增 10 项）
- `test/studio-execution/model.test.mjs`（新增状态机 6 项，属 S2 契约同时落地）

逐项证据（`schema.test.mjs` 10/10 PASS）：
- **门禁**：仅当 `extensions` 含精确 `{key:'execution',version:1}` 时允许顶层 `execution`；无扩展带 `execution` → `EXTENSION`；版本 `2/'1'/null/true/0` → `EXTENSION`；纯 v3 定义 JSON 字节前后一致且 `evaluate` 行为不变；`execution@1` 声明而省略 `execution` 为无运行时效果合法定义。
- **严格白名单**：顶层、`execution`、role、grants、task、input、limits 各层 `autonomy/autoCommit/schedule/webhook/script/model/provider/credentials/apiKey/runs/drafts/tasksSnapshot/approval/allowAuto/background/cron/maxTokensPerCall/nesting` 等注入逐项 `INVALID`；未改旧顶层字段规则（未知顶层键仍拒）。
- **上限与引用**：roles 1–8、tasks 1–16（8/16 边界接受，9/17 拒绝）；instructions/goal 1–4000 且禁空白/不可见控制符/URL/脚本/凭据/本机路径；role/task 键唯一合法；task.role 必须引用已声明角色；inputs 0–4、表存在且非扫描、重复键拒绝；allowRoot/multiple/required 仅布尔。
- **授权字段**：`read` 显式 fields 1–64、表 ≤12、同一列表表/字段不重复，允许主键/公式/只读只读列（正例包含 `score` 公式、`code` 主键、`locked` 只读）；`propose.create` 显式字段、表可写非扫描、排除公式/只读、允许主键（正例 `report_code`）；`propose.update` 排除主键/公式/只读、允许带 transitions 的 `status`；每项字段 ≤64；`grants/propose` 省略默认空数组、`projectRead` 默认 false、`draftWrite` 默认 true，非布尔拒绝。
- **limits 只收紧**：仅 `maxSteps/maxCalls/timeoutMs/maxTokensPerRun`；超过 16/32/180000/80000 或 0/小数/字符串/未知键均 `INVALID`；合法最小 1/1/1/1 通过；未写 limits 时 plan 归一为默认值。
- **能力与文档**：`CAPABILITIES.extensions` 增 `execution@1`；新增独立 `CAPABILITIES.execution`（schema 限额、预算默认/硬顶、propose-only、autoSubmit/autoRetry/background/scheduling/webhook/scripts/model/credentials/currency 全 false、`scope:'definition-and-pure-logic'`、`hostWired:false`、`runtimeSupported:false`）；既有 `operations`（tools=false、memory-only、triggers=true 等）、`writeback.crossTable=false`、`modelExecution.toolCalling=false`、`unsupported` 旧条目均保留；`CAPABILITY_GUIDE`/`ENGINE_GUIDE` 同步；`engine/CONTRACT.md`、`portable/CONTRACT.md` 同步；maker prompt 增补如实说明（`maker/index.mjs`，在 S2 提交中一并落地）。
- **portable**：`exportPackage/importPackage` 对 execution 定义往返保留且只输出 `{format,version,definition}` 三键；不出现任务/草稿/台账/运行字段；定义或 `execution` 内塞 `runs/drafts/tasks` 被 schema `INVALID`；外层多键被三键外壳拒绝；`addInputViews` 保留 execution；`composeDefinitions` 明确拒绝 execution 定义；导出不包含敏感内容。
- **构建接入**：`scripts/build-dshome.mjs` 允许共享 `execution/contract|model`（无 Node 内置依赖）并允许 Host 面 `execution` 区域（`node:crypto`），`retired-entry-removal` 全量构建测试通过；`package.mjs` `identical:true`。

### S2（提交 `9659745`）

改动文件：
- `src/dshome/platform/studio/execution/ledger.mjs`（新增）
- `src/dshome/platform/studio/execution/drafts.mjs`（新增）
- `src/dshome/platform/studio/execution/proposals.mjs`（新增）
- `src/dshome/platform/studio/execution/model.mjs`（状态机与恢复归一化补充）
- `src/dshome/platform/ai/usage.mjs`（仅导出既有 `USAGE_FIELDS` 供台账校验引用，口径未改）
- `docs/STUDIO-EXECUTION.md`（新增能力/契约说明）、`README.md`（补新文档入口与边界）
- `test/studio-execution/fixtures.mjs`（新增测试夹具，非测试文件）
- `test/studio-execution/ledger.test.mjs`（10 项）、`drafts.test.mjs`（7 项）、`proposals.test.mjs`（10 项）

逐项证据：
- **状态机（`model.mjs`，`model.test.mjs` 6/6 PASS）**：导出唯一 Task/Run/Proposal/Plan/Step/Tool 状态常量与完整列表；Task 边表、`canPauseTask/canCancelTask/canResumeTaskStatus`、`resumeTaskBlocker`（未决 pending→`PENDING_REVIEW`、committing/uncertain→`UNCERTAIN`、halted→`HALTED`、归档/模板角色缺失→`INVALID`）、`taskStatusAfterRunEnd`（有开放提案统一 `awaiting_review`；完成→completed；取消/中断→paused；失败/超时/预算→failed；taskCancel→cancelled）、Run/Proposal 开放/终态与 `canTransitionProposal`（pending→committing/rejected/stale/withdrawn；committing→committed/uncertain/pending/stale；uncertain→committed/stale/committing；终态无出边）、`canApproveProposal/canRejectProposal/canReconcileProposal`、`proposalBlockerForApprove`（pending + 当前 baseRevision + 未 halted/归档）均按设计 2.3/5.3/5.4 正负控测试。
- **台账形状与配额（`ledger.test.mjs` 10/10 PASS）**：`BoardLedger` v1、`Task/Run/StepRecord/Plan/DraftMeta/Proposal/Approval/Receipt` 严格白名单/枚举/时间/引用校验；`usageSummary` 用唯一 `aggregateUsage`，缺失 usage 不造零；终态任务≤100 且总任务≤108（100 终态 + 8 未终态）、每板开放提案≤16、每任务开放≤4/历史≤8、Run≤20/Step≤24、Draft≤8/修订≤8、回执≤256、操作≤16、字面量≤8192、finalText≤16000 都有正负控。
- **裁剪/GC/容量**：`trimLedgerForCapacity` 保留最新 100 终态任务、每任务最新 20 Run、最新 8 历史提案、最新 256 回执；不裁剪未终态任务、active Run、开放提案及其引用 Run；单测验证被保护项保留且替换裁剪其他最旧项；`estimateLedgerBytes` 为 UTF-8 JSON 字节，默认 4 MiB；超出裁剪后仍超限返回 `CAPACITY` 且不改输入；`garbageCollectDrafts` 按多台账草稿修订 + 开放提案 refs 的并集保留共享 blob，仅删孤儿，支持注入 storage/candidates/list。
- **未知版本/损坏**：`validateBoardLedger` 对 `version!==1` 抛 `UNAVAILABLE`；`openBoardLedger` 对任意版本不符或非法记录统一 `UNAVAILABLE`，原始对象字节不变；`normalizeLedgerOnOpen` 返回新副本，`queued/running` 任务→`paused`（有开放提案→`awaiting_review`，pauseReason=`restart`）、活跃 Run→`interrupted`(endedAt/error)、`committing`→`uncertain`、pending 保留、不自动重跑；输入 raw JSON 前后完全一致。`upsertTask`/`addReceipt`/`setLedgerHalted` 均返回校验后的新副本，不改输入。
- **草稿（`drafts.test.mjs` 7/7 PASS）**：内容寻址 blob `sha256` 校验/content 不可变；create/append/replace 生成不可变修订并保留旧 blob；`expectedRevision` 不匹配 `STALE`、缺失 `INVALID`、缺失草稿 `REFERENCE`、重复 ID `DUPLICATE`；单次写入 >64000 `LIMIT`、单草稿 >262144 `LIMIT`、草稿数 9 `CAPACITY`、修订数 9 `CAPACITY`、每任务保留修订字符总量 >1,000,000 `LIMIT`，失败前不写 blob；storage 失败/摘要篡改 fail-closed 不产生任务新修订；`readDraftSlice` 分页/旧修订/边界/超限；相同内容去重；GC 只删孤儿且跨台账共享保留。所有写操作注入 `now/newId/storage`，夹具使用固定时钟与确定性 ID。
- **提案（`proposals.test.mjs` 10/10 PASS）**：场景 A（合同审阅）与 B（库存补货）在真实 `validateDefinition` + 引擎 `evaluate/applyAction` 上深拷贝预演成功：创建/编辑/状态迁移映射为 `add/edit/transition`，新行 ID 由注入生成器产生、同提案内稳定唯一且不与既有行冲突，草稿正文只以 `{draftId,revision}` 引用 + `draftRefs` 摘要登记、不复制进台账；`baseRevision` 必须等于 Run 固定修订并原样保存；`beforePreviews` 旧值/长度、相对来源定位写入；Board 输入与任务/定义在编译前后字节不变；`stageProposal` 返回新任务（4 开放上限、仅裁最旧终态历史），`materializeProposalActions` 从持久化提案重建同一组 action 并逐字节解析草稿内容。负控：越权表/字段/主键/公式/只读 → `FORBIDDEN/READONLY/REFERENCE`；非法状态迁移 → `TRANSITION`；类型/范围/缺主键 → `TYPE/MISSING`；空操作/重复更新目标/空操作列表/超 16 操作/未知键/缺字段 → `INVALID/LIMIT/REFERENCE`；字面量 >8192 → `LIMIT`；草稿引用他任务/不存在/摘要篡改 → `FORBIDDEN/STALE`；`baseRevision` 不符 → `STALE`；summary/reason/来源路径越界/receipt/root 泄漏、任务/Run 非运行态、无 execution 定义/模板缺失 → 固定码拒绝；临时篡改 storage blob 或提案 refs 后 `materialize` → `STALE`。
- **无 Host 依赖**：`ledger.mjs`、`drafts.mjs`、`proposals.mjs`、`model.mjs` 不导入任何 `studio/host`、`dshomePlatform`、DSH 服务或 UI；`proposals` 只依赖纯引擎、台账/草稿校验和注入的回调；没有新增 storage-domain 文件/控制器路由/持久写入。

## 4. 与设计的偏离/实现取舍

未发现必须偏离已批准设计才能实现的情形，未自行改动契约。以下为设计未逐字规定、在纯逻辑里明确的实现取舍（均已写入 `docs/STUDIO-EXECUTION.md`）：

1. `execution@1` 声明但顶层 `execution` 省略：接受为无运行时效果的定义（`execution` 存在而无扩展仍 `EXTENSION`）。
2. 读授权允许显式包含公式/主键/只读列；create 允许主键但排除公式/只读；update 排除主键/公式/只读并允许 transitions 枚举（映射为 transition）——按设计 2.1 原文。
3. “每任务草稿总量 ≤1,000,000 字符”按台账保留的所有草稿修订 `chars` 累加（偏保守，覆盖旧修订 blob）；单草稿 262,144 上限按正文长度。
4. “禁止空操作”落实到：空操作列表、空 create fields、以及 update 解析后值与旧值相同的 no-op 均拒绝。
5. 台账总任务数按“终态 ≤100 + 未终态 ≤8”（最多 108），不是总任务仅 100。
6. Draft 修订 provenance 字段使用 `runId/roleKey/model/provider`（其中 `runId` 即该修订由哪个 Run 产生）；`label:'AI 草稿'` 置于 DraftMeta；`Approval.actor` 固定 `owner`；`sourceLocators.path` 必须相对且不含 `..`、不接受 `receipt/root` 键。
7. 恢复归一化时 `queued/running` 任务若有开放提案（含提交中转为 uncertain）进入 `awaiting_review`，否则 `paused`；`pauseReason='restart'`，不自动调度。
8. `DRAFT_KINDS = ['markdown','text','json']`，默认 `markdown`；单次 draft_write 文本上限 64000 字符，`draft_read` 每页上限 16000。

未完成项（按设计切片属于后续 S3+，不属本次 S0–S2）：`execution/kernel.mjs`、`execution/tools.mjs`、Host RPC/队列/并发/halt/授权撤销接线、真实 `dshome_tasks`/`dshome_task_drafts` storage-domain、审批/提交/`receipt` 对账与 `controller.mjs` archive/purge 挂钩、任务 UI、真实模型小预算验收。当前 `CAPABILITIES.execution.hostWired=false` 明确标出。

## 5. 未验证（明确）

- 真实 provider/model 调用、真实 usage 口径/错误码/速率限制/费用：**未验证**（本轮零真实模型调用）。
- 桌面 GUI/任务面板/真实 profile 加载、真实断网/重连/重启/降级恢复：**未验证**（未操作桌面 UI，未重启）。
- 真实 DSH storage-domain 下台账/草稿持久化、4 MiB 文档写入性能、未知结果/崩溃窗口的端到端对账：**未验证**（S2 仅注入式纯逻辑与 fake storage；真实接线在 S3/S4）。
- 独立 reviewer 复核与 Lead 验收：**待进行**（不自审、不自行验收）。

## 6. 收工状态

- 代码提交位于本地 `main`：`0769df2` → `4f61dcf` → `9659745` → 本报告提交；未 push，`origin/main` 保持 `e01f47d`。
- 仅 `main` 分支，无新建 worktree；收工 `git status --porcelain` 为空。
- 本轮临时日志/探针目录位于 `%TEMP%\t91-*`，交付前删除；仓库内无临时产物。
- 未改 `dsh-mind`、DSH 核心、候选目录、profile、用户台；未安装/重启/操作 UI。

