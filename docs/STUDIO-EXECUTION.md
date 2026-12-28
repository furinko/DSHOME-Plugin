# Studio 受控执行契约（`execution@1`，S0–S5 已接线）

适用于 `dshome-plugin@0.5.0-preview.33-whale.29` 和 DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`；下文历史实测与可行性记录保留当时 rc.5 环境标记）。设计基线为 `d_155b1779_1317d82b`（P0 内核设计）和 `d_6ccacd7f_75839fd2`（rc.5 离线可行性证据）。

模型通过固定工具产出草稿和提案。Host 按用户授予的权限审核，批准后用一次 `store.edit` 写入正式表。下文区分运行契约、离线回归和桌面实测。

## S0 适配器参数化与任务预算

- `studio/agent/index.mjs` 仍是唯一宿主 Agent 接入点，内部仍只走 `ctx.agents.createFromData(transientData(...))`；`execution/kernel.mjs` 不实现第二套 Agent loop。
- `runAgent(ctx, options)`（maker）只接受显式 allowlist（`prompt/provider/model/signal/tools/onProgress/onUsage/budget/timeoutMs/maxSteps`），task-only 覆盖项（`role/title/source/budgetKind/maxCalls/allowEmptyFinal/hasOutput/allowRetry`）一律 `AGENT_INPUT`；maker 默认值：角色/标题/来源 `whale-studio`、`budgetKind:'maker'`、`maxSteps` 未传默认 24（数值上限 24），显式传 `null` 表示不设步数与工具调用次数上限（`budget.remainingSteps`/`maxSteps` 透出 `null`），`maxCalls` 未传默认/硬顶 64（`maxSteps:null` 时 `maxCalls` 默认也为 `null`）；要求非空最终文本、允许宿主请求重试；`timeoutMs` 未传默认 300000、数值硬顶 600000，允许显式传 `null` 表示不创建墙钟超时定时器（仍受外部 `signal` 取消约束）。Host `jobs` 生产路径默认 `taskTimeout:null` 并向 `runMaker` 传 `timeoutMs:null, maxSteps:null`，故桌面制作默认无墙钟/步数/工具数硬顶，由手动停止与心跳孤儿租约兜底；`runMaker` 被直接单测调用且未传 `maxSteps` 时仍默认 24/64。
- `runTaskAgent(ctx, options)` 是同一核心的薄封装：要求显式 `role`；来源默认 `whale-task`、标题默认 `鲸鱼工作台任务`、`budgetKind:'task'`、`maxSteps` 默认 16（硬顶 24）、`maxCalls` 默认 32（硬顶 64）、`timeoutMs` 默认 null（不设墙钟超时硬顶，可显式给 ≤600000 的整数）；强制不自动重试；允许空最终文本但要求注入的 `hasOutput()` 明确证明本轮已产出草稿或提案，否则 `AGENT_FAILED`。`hasOutput` 缺失按 `AGENT_INPUT` 拒绝。
- 注入的 `provider/model` 是唯一模型路线；`onUsage` 按已提交阶段回报 usage（缺失为 `{available:false}`，不造零）；`onProgress` 多步间逐 step 发送 `started/step/tool/result/completed`（工具事件带当前 `step`）。
- `engine/budget.mjs`：`MODEL_BUDGET_DEFAULTS.maxTaskStepsPerHour` 默认 `null`（无上限，与 `maxCallsPerHour`/`maxMakerStepsPerHour`/`maxTokensPerHour` 一致，可显式配置正整数或 `0` 禁用）；`reserve('task')` 与 operation/trigger/maker 共用一小时调用槽、token 与 `maxActiveCalls`，同时单独计数 `taskSteps`；`snapshot()` 含 `used.taskSteps`、`remaining.taskSteps`、`limits.maxTaskStepsPerHour`；保留 `makerSteps`；无任何货币字段。
- `execution/contract.mjs`：任务运行默认/硬顶与任务级预算默认（`maxRuns=8,maxCalls=96,maxTokens=null`）：`maxSteps/maxCalls` 只能相对默认收紧，`timeoutMs/maxTokensPerRun` 默认 `null` 不限、正整数不超过 `TASK_RUN_HARD`（600000ms/1000000），role 数值上限下请求 `null` 属放宽抛 `OVER_BUDGET`；非法/未知键 `INVALID`。

## S1 `execution@1` 定义契约

- `extensions` 允许 `{key:'execution',version:1}`；仅当声明该精确版本扩展时允许顶层 `execution`（否则 `EXTENSION`）。声明扩展但省略 `execution` 合法且无运行时效果；旧纯 v3 与 `operations@1` 定义的字节、行为和能力事实不变。
- 严格白名单：`execution` 仅 `{roles,tasks}`；角色仅 `{key,label,instructions,grants,limits}`；任务仅 `{key,label,role,goal,inputs,allowRoot}`；授权仅 `read/projectRead/draftWrite/propose`，`propose` 仅 `{create,update}`，条目仅 `{table,fields}`；`autonomy/autoCommit/schedule/webhook/script/model/provider/credentials/runs/drafts` 等未知键 `INVALID`。
- 限额：roles 1–8、tasks 1–16、instructions/goal 1–4000 字符并拒绝不可见控制符/URL/本机路径/脚本/凭据；`read` 每角色最多 12 表、每授权项显式 fields 1–64 且同表/同字段不重复。`read` 可显式包含公式、主键与只读列；`propose.create` 允许主键，排除公式与只读字段；`propose.update` 排除主键、公式与只读字段，允许带 `transitions` 的枚举字段（编译为 `transition`）。
- 任务 inputs 0–4 项 `{key,label,table,multiple?,required?}`，表必须存在且非扫描表；`allowRoot` 默认 false；角色 `limits` 中 `maxSteps(1–16)/maxCalls(1–32)` 只能收紧；`timeoutMs/maxTokensPerRun` 默认 `null`（不限），可填 `null` 或不超过 `TASK_RUN_HARD`（600000 / 1000000）的正整数。`maxSteps` 含最后 1 步纯文本回复（适配器 `agent/index.mjs` 以 `step < maxSteps` 强制第 `maxSteps` 步不得发起工具，工具可用窗口为第 `1..maxSteps-1` 步）。引擎 `add` 对含任何非公式 `readonly` 字段的表一律拒绝（即使该行未填该字段），因此这类表不能作为可行的 `propose.create` 目标。
- `CAPABILITIES.execution` 为独立对象（schema 限额、预算默认/硬顶、`autonomy:'propose'`、autoSubmit/autoRetry/autoResume/background/scheduling/webhook/scripts/currencyCost 均为 false、`hostWired:true`、`runtimeSupported:true`、`uiWired:true`、`scope:'electron-gui-and-synthetic-real-model-verified'`、`toolCalling:true`、`toolScope:'fixed-deterministic-tools-only'`、`newRecords:true`、`crossTable:true`、`maxStepsSemantics:'includes-final-text-step-tools-only-before-last-step'`、`fixedTools` 7 项、`taskStorageDomains` 两项、`uiNote` 注明桌面 GUI 与合成示例真模型两模板批准写回已验证及未验证项）；原有 `CAPABILITIES.operations`、`modelExecution`、`scheduling` 未改动；`writeback` 新增 `appliesTo:'operations@1'`（其余字段不变）；`unsupported` 原字符串数组保持不变（描述 `operations@1`/无控制基线缺口）并新增 `unsupportedNote` 说明与 `execution@1` 的边界。
- `portable`：`exportPackage`/`importPackage` 仍只接受三键外壳并保留完整 `execution` 定义；不携带任务、Run、草稿、提案、台账、来源路径、模型或凭据。`composeDefinitions` 对含 `execution`/`execution@1` 的定义明确拒绝；`addInputViews` 保留 `execution`。

## S2 纯逻辑模块

下列模块位于 `src/dshome/platform/studio/execution/`。

- `model.mjs` 校验定义，生成执行计划，集中判断任务能否暂停、取消、恢复以及提案能否批准或核对。任务状态包括 `queued/running/awaiting_review/paused/completed/failed/cancelled`。提案状态包括 `pending/committing/uncertain/committed/rejected/stale/withdrawn`。
- `ledger.mjs` 校验 v1 台账、任务、运行、草稿引用、提案、审批与回执。提案必须引用本任务的 Run 且基线相同。每项任务至多有一个活跃 Run。未知版本或非法记录返回 `UNAVAILABLE` 并保留原数据。`normalizeLedgerOnOpen` 统一处理重开时的状态修复。
- 每台账默认上限 4 MiB，可保留 100 个终态任务、8 个未终态任务、16 份开放提案和 256 条回执。每任务最多 4 份开放提案、8 份历史提案、8 份草稿、每份 8 个修订、20 次运行记录和 64 条审批。开放提案不占历史名额。处理完毕时保留刚处理的提案，按最后更新时间淘汰较早的历史项。裁剪时保护活跃 Run 及保留提案引用的 Run。回执满时淘汰既有最旧项。审批历史不裁剪，满额后新增审批返回 `CAPACITY`，核对无需新增审批。
- `decisions.mjs` 在台账副本上记录审批、校验写入结果并更新提案与任务状态。`kernel.mjs` 负责串行执行、持久化和跨存储域对账。
- `drafts.mjs`：内容寻址 `{sha256,kind,title,chars,bytes,content,createdAt}`，`kind ∈ markdown/text/json`；`writeDraftRevision` 支持 `create|append|replace`、`expectedRevision`、限额与 provenance；**append 空文本拒绝**；blob 缺失/摘要不符 fail-closed；`readDraftSlice` 每页 ≤16000；`garbageCollectDrafts` 只删未被任何台账草稿或开放提案引用的 blob。
- `proposals.mjs`：`compileProposal` 由当前定义/角色 grants 重新解析，字面量或 `{draftId,revision}` 引用，`create→add`、普通 `update→edit`、带 transitions 的 `update→transition`；在引擎 `evaluate/applyAction` 深拷贝上顺序预演，任何越权/主键/公式/只读/非法迁移/类型/范围/必填/空操作拒于 stage；`materializeProposalActions` 从持久化提案与台账 draftRefs 重建同一组 store actions，摘要/字符/key 不符即 `STALE`；**仅 pending/committing/uncertain 提案可重建**（committed/rejected/stale/withdrawn 拒绝）。
- `contract.mjs`：冻结默认/硬顶与限额常量，无货币费用字段。

## S3 内核、工具与真实存储（t-92）

### 存储域（`execution/storage.mjs`）

- `dshome_tasks` v1：`{name:'dshome_tasks', version:1, layout:'single', tables:{ ledgers:{ valueSchema: BoardLedgerSchema }}}`，表键 = `boardId`；仅保存治理台账，不保存 Board 正式数据副本、模型完整 transcript 或项目文件原文。
- `dshome_task_drafts` v1 按 `sha256(content)` 保存不可变草稿。先写正文，再记录台账引用。彻底删除及其补偿会调用 `garbageCollectDrafts`，核对所有剩余台账的草稿修订和开放提案引用，删除后复查孤立正文是否消失。任务裁剪、重开归一化和归档本身不触发这项回收。
- 工作台清单仍为 v1。删除回执在任务待清理时保留 `tasksPending:true`，清理完成后移除该字段，兼容旧版的严格校验。存储句柄按队列打开与关闭，损坏或版本未知返回 `UNAVAILABLE`，无法确认写入时返回 `UNCERTAIN`。详见 [Store 契约](../src/dshome/platform/studio/store/CONTRACT.md)。

### 内核（`execution/kernel.mjs`）

- `createTaskKernel` 的 `run(request, access)` 提供 `taskList/taskGet/taskDraft/taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide`。另供 controller 调用 `stopBoard(id)`、`releaseBoard(id)`、`purgeBoard(id)`、`revoke(peer)` 和 `dispose()`。
- 每次运行通过 `runTaskAgent` 新建临时会话，不恢复宿主 JSONL。每台同时只执行一个 Run。全局默认并发 1，可配 1–4。其余任务进入 FIFO 队列，默认上限 8，满时返回 `CAPACITY`。同一存储实例上的新旧宿主共享队列和运行登记，卸载时各自只中断自己发起的运行。
- 任务发起要求：工作台存在、未归档、`expectedRevision` 匹配、定义声明有效 `execution@1`、模板/角色存在、inputs 严格匹配模板（必填、multiple、行存在、≤8 行）、`root` 仅模板 `allowRoot===true` 且显式同意才可带；否则 `UNSUPPORTED/INVALID/DENIED/STALE`。provider/model 由 owner 显式选择并在发起时经 `authorizeModel` 校验（不可用时 `NO_MODEL/ROUTE`）。`autonomy` 固定 `propose`。
- 任务冻结 `templateKey/roleKey/title/goalSnapshot/inputs/sourceRoot?/provider/model`；每个新 Run 固定 `baseRevision`（新 run 取当前 Board 修订）；Run 解析后的 `maxSteps/maxCalls/maxTokens/timeoutMs` 写台账（后两者支持 `null` 落盘与读回）；数值 token 预算用 `freshUsageTokens` 计量（`totalTokens - cacheReadTokens` 或组件和，排除每步重复缓存读取），任务级 `maxRuns=8/maxCalls=96` 护栏保留而累计 `maxTokens` 默认 `null` 不限（超限 `OVER_BUDGET`）。
- Run 开始前重新读取 Board 与当前定义，模板/角色不存在或归档则不调用模型并失败；项目目录仅在 `projectRead===true` 且任务有授权 `sourceRoot` 时经既有 `openSources({root,signal,authorized})` 打开，失败 `SOURCE_UNAVAILABLE` 不调用模型；Run 结束/中止必 `revoke()`。**root 路径存储边界**：owner 显式授权的绝对路径仅保存在本地 owner-only 台账 `dshome_tasks` 的 `Task.sourceRoot`（供 `taskResume` 重新打开；owner-only `taskGet` 可见），不进入模型提示/工具结果、草稿 blob/台账、提案/来源 locator、Board 数据/历史或分享包；工具结果与错误不回显 root，凭据与完整文件正文不写入台账。
- 任务出队前核对受理时的定义和所选行。定义改变或目标丢失时以 `STALE` 停止，不调用模型。其余数据更新沿用原选行并读取最新数据。每次运行按顺序保存步骤、工具结果与用量。`Run.calls` 记录工具调用次数。用量缺失时标记 `{available:false}`。运行及任务的 token 限额按 `freshUsageTokens` 结算，有总量时扣除 `cacheReadTokens`，否则按可用分项计算。历史实测中的 `totalTokens` 是提供方报告的累计值。超额会中止当前运行并记录 `budget_exhausted/OVER_BUDGET`，不自动重试。
- 结束分类：正常完成（允许空最终文本仅当本轮已有草稿或提案）→ `completed`，有开放提案则任务 `awaiting_review` 否则 `completed`；`AGENT_TIMEOUT → timed_out/TIMEOUT`；`AGENT_LIMIT → budget_exhausted/LIMIT`（步数/末步工具超限）与 `AGENT_OVER_BUDGET → budget_exhausted/OVER_BUDGET`（token/预算超额）错误码区分落台账；模型/上下文/隔离错误 → `failed`；用户暂停 → run `cancelled(PAUSED)`；用户取消 → run `cancelled(CANCELLED)` 且 pending 提案 `withdrawn`、任务 `cancelled`；stopAll → run `cancelled(HALTED)`、任务 `paused/awaiting_review`、`halted=true`；归档 → run `cancelled(ARCHIVED)`、任务暂停并保留台账/草稿/提案；断线/降权/卸载/重载 → run `interrupted(INTERRUPTED)`、任务暂停。无待审提案的失败任务 `failed`，有待审提案则 `awaiting_review`。
- 断线、降权或卸载会中止相应运行。重开时，`normalizeLedgerOnOpen` 保留本进程仍在控制的活跃 Run，将失去控制的排队或运行记录改为 `interrupted`。相应任务转为 `paused`，有开放提案则转为 `awaiting_review`，并标记 `pauseReason:'restart'`。遗留 `committing` 提案转为 `uncertain`。有修复才保存台账，不调用模型、不重发工作台写入。
- 只有用户显式 `taskResume` 才会开启下一次运行。旧台未声明 `execution@1` 时，`taskStart/taskStopAll` 返回 `UNSUPPORTED`，`taskList` 返回空且不创建台账。

### 固定工具（`execution/tools.mjs`）

一次性定义、按角色 grants 条件注册并传给唯一适配器；无 bash/pwsh/fs/web/MCP/脚本/任意路径/密钥/审批工具。参数在工具层按严格白名单二验；错误只回固定码与安全文案，不回传 root/堆栈/其他任务 ID。所有工具先检查 `alive()`，已取消/失权即 `CANCELLED` 且不写。

**模型可见错误返回契约**：工具失败统一返回 `{ ok:false, code, path?, error }`。`code` 一定属于 `SAFE` 白名单且全部只含大写字母与下划线（匹配适配器 `/^[A-Z_]{2,32}$/` 与台账 `/^[A-Z][A-Z0-9_]{1,39}$/`，模型看到的 `code` 与台账工具时间线 `code` 一致，不因非白名单码被折叠成 `TOOL_FAILED`）；底层非白名单码按固定映射归并（如 `NOT_FOUND→REFERENCE`、`SHEET/XLSX→TABLE`、`DATA_TYPE→TYPE`、`CYCLE/FORMULA/UNIT/EXTENSION→INVALID`、`RELATION→REFERENCE`，未知码 `TOOL_FAILED`）。当校验器给出 `path`（如 `operations[0].field`、`draftId`）时一并返回 `path` 字段并写入 `error` 前缀；`error` 采用校验器固定中文原因（过滤控制符、反斜杠与绝对路径/URL 形态、限长 200 字符），无法安全提取时使用 `SAFE[code]` 固定文案。`RECEIPT` 的文案明确 `sources` 只能填本 Run `project_read` 回执、未引用文件时省略 `sources`。工具 JSON schema 与 description 同步声明上述参数结构、示例和约束，便于模型按字段自我纠正。

| 工具 | 暴露条件 | 输入（严格） | 行为与负控 |
|---|---|---|---|
| `board_describe` | 所有角色 | `{}` | 返回角色可读/可创建/可更新表字段（表含 `label`/`primary`；字段含 `key/label/type` 及适用的 `primary/formula/readonly/required/default/options/transitions/min/max`）、pinned `baseRevision`、draft/project 布尔能力、run 限额（含 `maxToolSteps = max(0, maxSteps-1)`）与工具限额；工具描述声明 `maxSteps` 含最后 1 步纯文本、工具仅可第 `1..maxToolSteps` 步调用，内核 `buildPrompt` 预算行同步声明窗口与最晚第 `maxSteps-1` 步（含）暂存提案（`maxSteps=1` 时明确本次不可调用工具）；不含凭据/路径/未授权表。 |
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

- `taskList {id}` 返回工作台版本、归档与停止状态、预算和 `TaskSummary[]`。摘要包括状态、最近一次运行、用量、草稿数、待审提案 ID 和各状态计数。阶段任务另带 `stage` 来源。摘要不含草稿正文。
- `taskGet {id,taskId}` → `{ok,task,boardId,boardRevision,archived,halted,haltedAt?,budget}`；`task` 为完整台账快照（无草稿正文/roots 以外无文件内容）。
- `taskDraft {id,taskId,draftId,revision?,offset?,limit?}` → `readDraftSlice` 结果 + `title,label:'AI 草稿'`；缺草稿/修订 `NOT_FOUND`，越权/超限 `INVALID`。
- `taskStart {id,expectedRevision,requestId,templateKey,inputs?,provider,model,consent:true,root?,title?,limits?}` → `{ok,task,replayed?}`；`consent` 非 true `DENIED`；`limits` 仅 `RUN_LIMIT_KEYS`：`maxSteps/maxCalls` 正整数收紧，`timeoutMs/maxTokensPerRun` 可 `null` 或 ≤`TASK_RUN_HARD` 正整数；旧台 `UNSUPPORTED`；`root` 不被模板允许 `DENIED`。
- `taskResume {id,taskId,expectedRevision,requestId,limits?}` → `{ok,task}`；要求任务 `paused|failed|completed`、无开放提案、board 未归档/未 halted、模板/角色仍存在、原选行仍存在、阶段任务的定义未变、任务总预算未耗尽；否则 `STALE/UNCERTAIN/CANCELLED/INVALID/OVER_BUDGET`；新 Run `attempt+1`，新 baseRevision 取当前 Board。传给适配器的 `maxCalls` 取单轮上限与任务剩余工具调用次数的较小值。
- `taskPause {id,taskId,requestId}`；`taskCancel {id,taskId,requestId}`；`taskStopAll {id,requestId}`（可预置 halt，无任务也可）→ `{ok,halted,haltedAt?,replayed?}`；`taskEnable {id,requestId}`；`taskDecide {id,expectedRevision,requestId,proposalId,decision:'approve'|'reject'|'reconcile',feedback?}`（feedback 仅 reject，≤2000）。
- 台账 `receipts` 最多保留 256 条任务写回执，满额后淘汰最旧条目。命中 `requestId` 时，同摘要返回当前状态与 `replayed:true`，不同摘要返回 `STALE`。`taskStart` 与 `taskResume` 先查回执，再检查工作台版本、归档、停止和定义。重放已成功的请求不会新建 Run 或调用模型。暂停与取消把运行终态和回执一次写入，同时到达的冲突命令返回 `STALE`。紧急停止与解除停止即使在空台也保存回执。重放只返回当前停止状态。停止信号发给受理时尚未结束的任务，写入应答丢失也会中止这些任务。

### 阶段来源、授权与审批范围

- 只有 Host 的阶段执行器可写入 `stage={key,chainId,definition}`，其中 `definition` 是工作台定义摘要。阶段识别还要匹配任务模板。标题只供显示。缺少来源的旧任务仍可在任务面板查看和处理，不能凭标题加入托管流程。
- 同板串行受理 `playbookRun` 和 `playbookDecide`。首个任务的启动回执绑定原始运行请求。命中回执只返回已有任务，即使该次运行没有写表也不会重启模型。停止与自动批准开关使用当前 Host 会话内的有界回执，迟到的重试不改变新选择。
- 托管只处理本次链路亲自启动的任务和首个 Run。批准时复核阶段、定义、链路、任务、Run 与提案来源。手动 `taskResume` 创建新 Run，不继承上次托管授权。定义变化、明确选定的目标消失、来源变化或写入待核对时暂停，等待用户处理。
- `playbookAutoApprove` 是单独的本台授权。开启后可处理本台已结束运行的受控任务提案，范围不限于当前阶段。它只批准 `create/update`，不自动跳转阶段。内核记录决定前复核全台候选，发现多份同版提案或未决写入就停止自动批准。两种自动审批都要求提案所属运行成功结束。模型中断、执行失败或计量保存失败时只保留提案供手动核对。授权绑定连接及当前 owner 身份，单次 RPC 结束不撤销授权，失权、归档、重启均不自动恢复。
- 单项决定指定 `proposalId`。阶段批量批准必须提交预览时的 `stageKey`、`taskId`、`expectedRevision` 和完整 `proposalIds`。每次决定前在内核串行区内核对剩余待审集合，集合或任务已变时停止。抽屉批量审批只处理本会话已预览的任务与提案。
- 同一基线有多份候选时，批量批准和自动批准都暂停，保留提案供用户选择一份。选中项成功写入后，其他同基线提案不能覆盖新修订。旧版本提案可按 `stale` 关闭。若存在结果未明的提案，先到任务面板核对。
- `playbookStatus` 读取工作台与任务摘要，不启动、推进或审批。`needs_reconcile` 表示必须先核对，`needs_review` 表示有当前版本的待审提案。推进由 Host 调度。测试可调用 controller 的 `playbookTick`，客户端没有对应 RPC。

### 审批、原子提交与对账

1. `reject` 仅处理 `pending`，写入 owner 的驳回记录与可选反馈，正式表保持原样。`approve` 检查授权、停止与归档状态、提案基线和请求版本。基线已落后时将提案标为 `stale`。若提案基线仍有效，仅请求版本已过期，则返回 `STALE` 并保留原提案。
2. 内核从提案和草稿引用重建 `edit` 命令，固定 `requestId = 'tc_' + proposalId` 和 `expectedRevision = baseRevision`。先持久化 `committing`、提交摘要、审批和决定回执，再以一次 `store.edit` 原子提交整组操作。单条提案最多产生一个新修订。
3. 只有目标工作台、`revision === baseRevision + 1` 和全部操作效果都匹配，才把提案记为 `committed` 并在审批记录中保存 `resultRevision`。首次提交被 Store 明确拒绝时，`STALE` 将提案标为失效。`INVALID/CAPACITY/DENIED/CANCELLED` 回退到 `pending` 并撤回本次提交意图、审批和回执。失权还会暂停任务。
4. 应答丢失、返回内容不符或提交后的台账保存失败时，按 `UNCERTAIN` 处理。重复批准只返回当前状态。用户显式 `reconcile` 时，内核重建原命令，校验预写的请求号和摘要，再用 `{action:'receipt',requestId,command}` 查询精确回执。命中且内容匹配即确认原修订。无法重建、摘要不符或回执冲突时保留待核对状态，不重发。
5. 查无回执且工作台已前进或不存在时，核对结果为 `stale`。只有仍在原基线、未归档、未冻结、未紧急停止且授权有效时，才允许本次显式核对用原请求号和原命令重发一次。核对不增加审批记录。终态决定保留回执供幂等重放。

### 归档、删除与清理

- 同板生命周期命令先核对请求摘要、回执、确认与版本。过期请求或旧归档重放不影响新任务和授权。受理新归档或删除后，Host 冻结同板新授权、使跨异步等待的旧授权请求失效，撤销阶段托管和自动批准，再由 `stopBoard(id)` 停止任务。等待期间释放 Store 队列，发布时再核对版本。退出时始终解除临时冻结。取消归档不续跑、不重新授权。
- `purge` 在逻辑删除时一并登记 `tasksPending:true`。Host 在 Store 队列外删除并复查目标台账，回收无引用草稿。块、情景、台账和草稿都核验完成后才清除任务标记。中断后可重放原删除请求，也可由重开后的列表加载或后续成功写请求补偿。`receipt` 只读。客户端收到 `cleanup:'pending'` 时显示已删除、待清理，刷新后核对同一回执才提示完成。
- `revoke(peer)` 撤销该连接的授权并中止相应运行。`dispose()` 停止执行器与任务内核，等待在途工作收尾并释放共享预算。

## S5 Studio 任务面板 UI（`client/tasks.mjs`）

- **挂载**：仅当 `board.definition.extensions` 含 `{key:'execution',version:1}` 时，`client/preview.mjs` 的 Desk 在标题操作区之后、Facts/Canvas 之前渲染任务区；未声明 `execution@1` 的旧台、maker、手工设计路径不渲染任务区、不发起任务请求，旧台行为与字节不变。
- **首页与发起**：任务区标题/当前工作台修订/`halted`/归档/断线标志、共享预算快照（复用 `usageText/budgetText`，含任务步数槽与任务预算上限/已用/剩余）、刷新、紧急停止/解除停止；默认展开的可折叠模板清单（`details` 带 `open:true`，名称/角色/目标），每个模板提供「发起此任务」（`TaskStartThis`）直达按钮（P1）：`openStartFor(key)` 校验模板存在且非 `writesBlocked`（`archived/linkLost/busy`）、非 `lockedNow()`（`lockedRef.current` 即 `startUncertain`，含断线/卸载锁），清空 issue/notice/confirm/decide 并设置 `startOpen:true, templateKey:key`，重置 `selections/root/rootConsent/consent` 与 `startReq.current`（模型 `modelIndex` 与下拉切换模板一致保留，但首次打开时本为 `null` 仍需显式选模型；目录未加载时触发 `loadModels`），绝不绕过模型选择、必填输入与同意勾选；按钮在 `archived || halted || busy || linkLost || startUncertain` 时禁用（UNCERTAIN 下即使直接调 handler 也拒绝执行、锁与原 `requestId` 不变）。有待人工批准提案或待对账提案时，任务区提示下方渲染 `data-pending-overview` 横幅（P1）：分别汇总 `taskList` 摘要的 `pendingProposals` 与 `uncertainProposals`（非负安全整数才计入），显示「待人工批准提案：N 项」「待对账（结果未确认）：M 项」及「查看待处理任务」按钮，点击 `selectTask` 选中首个 `pendingProposals>0 || uncertainProposals>0` 的任务（若该任务已是当前选中项则不清空现有详情并触发一次 `loadDetail` 刷新，避免详情闪空），`!firstReviewTask || linkLost` 时禁用；无开放提案时不渲染该横幅。任务卡片「最近 Run」与详情 Run `<summary>` 的状态标签经 `runStatusLabel`：`budget_exhausted` 且 `error.code==='LIMIT'` 显示 `TaskError_LIMIT`（「达到步数或输出上限」）而非「预算耗尽」，`OVER_BUDGET` 等其他状态保持原 `TaskRunStatus_*` 标签（P1）。空态/错误态（列表与详情错误含固定码与显式刷新）；任务卡片（状态、角色/模板、最近 Run 状态/步数/调用、待审数/待核对数/草稿数、用量摘要与错误码摘要，按活动/待审优先，终态历史折叠）。修订号取列表/详情/当前工作台的最大修订，`archived`/`halted` 任一快照为真即禁用写操作（含确认按钮），断线时确认按钮同步禁用，避免较旧响应短暂启用过期按钮；该保守禁用可能在没有活动任务轮询时延续到下一次显式「刷新任务」/重选任务/重连成功读取后按新快照重算，外部解除 halted 或归档后不会自动在后台恢复写操作。发起表单选择模板、按模板 inputs 单/多选行（必填、multiple、行存在、每输入 ≤8 行校验提示）、可选标题（≤160）、仅 `allowRoot:true` 时显示只读 root 输入与独立“仅本任务只读、不改原文件”同意（root 非空未同意不可发；root 文本每次变化含清空即撤销独立同意，必须对新目录重新勾选），provider/model 复用 `api.ai({action:'models'})` 目录选择（重新加载清空已选路线与两类同意），显示任务预算/并发/隐私披露；必须显式勾选发起同意并点击「同意并开始」；请求带当前 `expectedRevision` 与幂等 `requestId`，提交中禁用防重复，失败给可读文案+固定码与下一步提示；成功选中新任务并纳入轮询。**UNCERTAIN 发起锁定**：Host 返回 `UNCERTAIN`、写请求在途被断线/网络中止（`aborted`）、`UNAVAILABLE`/`FAILED`/`TIMEOUT`/未知错误码或 `ok:true` 却缺 task id 等结果不确定时，模板/输入/标题/root/同意/模型全部只读禁用，关闭/重开、模型重新加载与所有字段 handler 同步拒绝，不会清锁、清模型选择/同意或丢弃 requestId；`loadModels` 在锁定后完成不更新目录/路线/同意。仅明确未创建的确定性拒绝码（`STALE/INVALID/DENIED/CANCELLED/CAPACITY/NO_MODEL/ROUTE/UNSUPPORTED/OVER_BUDGET`）释放 requestId；组件卸载丢弃本地状态且不写回。只有用户显式点击「我已核对，刷新任务列表」触发核对：先等待在途的单飞列表请求落定，再对同一 board/generation 成功读取列表（有选中任务则刷新详情）；核对期间仍锁定；断线、读取失败、卸载或切换工作台后旧核对不得解锁任何新状态。解锁后未改动的表单连同原 `requestId` 与原请求体（含原 `expectedRevision`）一并重放，由 Host 回执幂等返回原任务，不会用新 requestId 再发。客户端不发送 grants/actions。
- **进展**：选中任务显示目标/角色/模板/路线/计划项（`plan_update` 快照）、每次 Run 的尝试/状态/路线/基础修订/上限/调用数/用量/错误码与最终摘要、步骤与工具调用时间线（名称/状态/固定码/起止时间）、任务累计用量；用量缺失由 `usageText` 显示不可用，不造零、不显示货币金额。活跃任务（`queued/running`）单在途轮询（默认 750ms，可由 `createStudio(React,{taskPollMs})` 注入测试值），无活动即停；断线（Studio snapshot `DISCONNECTED`）或卸载/切换工作台立即 abort 在途请求、清理定时器并冻结写操作，显示断线提示；重连后/重载后的 `interrupted/paused/uncertain` 仅据台账展示，不自动继续、重试或重发。
- **草稿与提案审批**：草稿列表显示固定 `AI 草稿` 标签、修订/字符/摘要；按 `taskDraft` 分页安全读取（每页 ≤16000，可加载更多；加载更多成功清除旧错误，首屏读取失败提供显式「重试读取草稿」按钮重试同一草稿/修订），文本仅以 React 文本节点/`<pre>` 渲染，markdown/text/json 均不解析 HTML、不执行脚本/链接。提案按状态显示 summary、reason、基础修订、每项操作的表/行/字段与 before→after（旧值预览+原长度，新值字面量或草稿引用内容），来源 locator 在渲染边界再次清洗：剔除任意含 `root`/`receipt` 的键与绝对路径/UNC/控制字符值，`path` 仅接受无越界的相对路径；provenance 显示来源 Run/模型/角色与 `AI 草稿 ·` 固定标签（`人工批准`/`人工驳回`/`等待人工批准（未写入正式数据）`/`提交结果未确认`/`未提交`）。仅 `pending` 且 Board 修订匹配、未归档/halted/断线/忙时允许批准：首次点击展开确认并列出将提交的变更/新修订，再点确认才发送 `taskDecide approve`（含 proposalId/expectedRevision/requestId）；`reject` 打开反馈框（可选，≤2000 字符）确认后发送且不带 approve 字段；`committing/uncertain` 显示解释与显式「对账」按钮（发送 `decision:'reconcile'`，复用同一提交 requestId 语义），不提供重复批准；`stale`/`committed`/`rejected`/`withdrawn` 不显示可提交按钮，旧修订的 `pending` 提案标失效并禁用批准（仍可驳回）；`STALE/UNCERTAIN/DENIED/CANCELLED/CAPACITY/NO_MODEL/ROUTE` 等错误显示固定码、可读提示与下一步，并刷新任务列表/详情（不自动重发）。
- **任务控制**　暂停、继续、取消、紧急停止和解除停止均需确认。继续时用当前工作台版本和当前定义重新校验权限，开启新一次运行。任务面板只通过 Host RPC 提交操作。独立的阶段托管与本台自动批准权限见上文。
- **i18n/可访问性**：中英文案成对新增（`studioZh`/`studioEn` key 一致）；按钮为原生 `button type=button`，带包含任务/提案上下文的 `aria-label`，表单用 label 绑定，确认/操作提示用 `role=alert/status`，基本键盘 Tab/Enter/Space 可达；任务控制确认与批准/驳回展开区支持 Escape 取消（不发送请求）；沿用 `.wsc-*` 主题组件与已有样式，不新增外部依赖。
- **建台预览权限摘要**　`execution/model.mjs` 的 `buildExecutionSummaryModel` 为制作预览与助手改台卡提供同一份角色、读写范围、项目读取、草稿和运行限额摘要。`client/preview.mjs` 渲染任务模板、必填输入和目录授权要求。预览本身不授予运行或审批权限。

## P1 制作助手蓝图引导

- `workbench_capabilities` 工具描述与返回的 `CAPABILITIES` 明确区分 `operations@1`（`writeback`/`operations` 块：无工具、只建议改同表已有行字段）与 `execution@1`（`execution` 块：`toolCalling/newRecords/crossTable:true`，固定 7 工具、持久草稿与任务台账、新建与跨表提案、人工批准单次写回），并用 `unsupportedNote` 解释 `unsupported` 数组针对 `operations@1`/无控制基线。`workbench_define` 的 `definition` 描述列出含 `execution?` 的完整顶层键并说明须先声明 `extensions` 的 `execution@1`。
- 制作提示按任务结构区分机制。多步工具、授权资料、草稿、新建或跨表提案使用 `execution@1`。同表已有行的单字段建议使用 `operations@1`。定义只能声明角色、提案能力和流程，不得固化用户的审批授权、模型凭据或后台运行权限。托管和本台自动批准均须用户在运行时显式开启。
- `execution@1` 制作要点提示：`extensions:[{key:"execution",version:1}]` + `execution:{roles,tasks}`；最小 grants（`read` 必需字段；`propose.create` 排公式/readonly 并含主键与 `required` 字段，且不含带非公式 `readonly` 字段的表——引擎禁 `add`；`propose.update` 排主键/公式/readonly，`transitions` 状态字段经 `update` 改到合法目标值）；`projectRead:true` 与任务 `allowRoot:true` 仅在确需读授权目录文件时设置；`limits` 中 `maxSteps/maxCalls` 只收紧（默认 `16/32`），`timeoutMs/maxTokensPerRun` 默认 `null` 不设硬顶、建议省略保持 `null`（不在 goal 里写「N 步内完成/禁止 draft_write」等运行规避条款），并说明 `maxSteps` 含最后 1 步纯文本（工具限第 `1` 至 `maxSteps-1` 步）。所有产出仍走 `validateDefinition` 与 `workbench_validate`/`workbench_submit` 白名单校验，无词表意图审查。

## 历史实测与当前边界

- **P0 历史实测**　当时在真实 Electron 桌面原生窗口（`dsh-app://app`）中以可信鼠标事件操作 GUI 完成了导入分享包→创建工作台→Desk 表格与公式渲染→任务面板发起表单（显式选模型、选输入、选目录与两个独立同意）→运行→双确认批准→Board 单次原子写回与「彻底删除」清理；合成示例两模板在真实 DeepSeek 模型下均产出 pending 提案并闭环（`plan_restock` 4 调用 / 14,992 累计 `totalTokens` / `v2→v3`；`review_contract` 首次 22k token 测试收紧值在 `proposal_stage` 前触发 `OVER_BUDGET` 预算硬闸门且未误写 Board，随后收紧 `maxSteps:6, maxTokensPerRun:35000` 的补跑在 6 调用 / 29,479 累计 `totalTokens` / 17,442 ms 内 `completed`，报告正文与草稿逐字相等、风险等级 `低→中` 且 `status` 保持 `待审`、`v2→v3` 单次修订；另一次 `maxSteps:5` 测试副本在末步禁工具规则下按预期落 `budget_exhausted/LIMIT`，5 调用 / 22,930 累计 `totalTokens`）。测试演示台均已彻底删除（`boards=0`、台账 `{}`、blob 0 文件），桌面恢复普通无调试参数运行。
- **桌面实测（2026-12-27，DSH 0.3.0-rc.5）**　制作区默认模型 `deepseek-account/deepseek-flash` 通过桌面 RPC 生成并运行回环、线性两台，各通过 14 项检查。回环返修后定稿 100 分，线性归档 88 分。重启后两台数据不变，托管与自动批准均关闭。重新授权后单跑审核，分别得到 140、89 分，各新增一条审核记录，无手动批准。测试台及其台账已清除，既有工作台修订、定义与数据摘要一致，原插件及普通桌面恢复成功。
- **验证边界**　并发选择、只读查询成本、故障对账与异常恢复由离线测试覆盖。P1 交互组件使用确定性 hooks 测试，仍需在真实 GUI 复核。
- **仍待真机验证**　包括模型驳回、断网重连、崩溃或断电恢复、跨进程并写、大台账和大草稿的写入性能、纯键盘与屏幕阅读器操作、长期运行和 S6 全量验收。内存故障注入与小规模 JSON 冷重开不能覆盖所有真实后端时序。

### 运行限制

- 手动恢复以当前定义的角色权限和模板为准。台账未保存发起时的授权快照。若当前定义允许项目读取，旧任务记录的 `sourceRoot` 可能重新打开。`project_read` 回执仅供本次运行引用，证据只保存相对位置。
- 请求中的 `limits` 仅约束本次运行。任务累计预算按 `maxRuns=8`、`maxCalls=96` 检查，默认不设累计 token 上限。审批历史上限 64 条，满额后不能新增审批。孤立草稿可能保留到下一次删除清理。
- 紧急停止会撤回本台自动批准和托管授权，解除停止后需重新开启。已有目标行选择会保留。有开放提案的任务保持 `awaiting_review` 并记录 `pauseReason:'stop-all'`。`halted:true` 时禁止发起、继续和批准。已归档工作台不能解除现有停止状态。

## 验证

- `node --test "test/studio-execution/*.test.mjs" "test/studio-agent/agent.test.mjs"` 覆盖模型适配器、内核、工具、预算、审批对账与重载。`test/studio-execution/host-tasks.test.mjs` 还会注入删除中断、静默写入失败和归档期间的授权竞争。
- 回归：`node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"`。
- 打包：`node test/dshome/entry/package.mjs`（`identical:true`）。
- 离线 rc.5 探针（需 `ELECTRON_RUN_AS_NODE=1` 与 `DSH_NODE_EXECUTABLE`）：`test/studio-execution/sdk-proof.mjs`（任务适配器）、`test/studio-execution/sdk-tasks.mjs`（Host→真实 AgentLoop→内核工具→台账→单次 store.edit 提交与重载）、`test/studio-agent/sdk-proof.mjs`、`test/studio-hostproof/run.mjs`。

### Playbook 离线回归

`npm run test:playbook-invariants` 使用真实 Store、任务内核和脚本化模型，覆盖并发编辑、模型故障、不同提案数量、链路有界停止与连续 8 次重启。测试显式调度 `tick`，核对修订、数据、审批和任务状态。额外随机样本可设置 `PB_INV_EXTRA_COUNT`、`PB_INV_SEED_START` 和 `PB_INV_STEPS`。

`test/studio-host/playbook-integrity.test.mjs` 覆盖阶段来源、重放、过期选择、重审与生命周期。16 个阶段分别有 0、4、8 份待审提案时，一次状态查询各打开一次清单、分块和任务域。`test/studio-acceptance/desktop-guard.test.mjs` 验证恢复顺序，并在 Windows 上解析 PowerShell 脚本，用合成进程、端口和台账检查拒绝条件。上述测试进入 `npm test`，不会重启真实桌面或调用在线模型。

### 上线前真模型验收

`npm run test:playbook-real-model` 调用 `scripts/playbook-real-model-gate.mjs`，会重启桌面并消耗模型额度。须显式设置 `ALLOW_REAL_MODEL_SMOKE=1`，否则以退出码 2 拒绝。结果输出到 `SMOKE_GATE_RESULT`，还可用 `SMOKE_OUT_JSON` 指定结果文件。

- **桌面范围**　`scripts/desktop-cycle.ps1` 和 `scripts/lib/desktop-process.ps1` 只处理当前 Windows 会话、指定安装路径下可确认的单一 DSH 桌面进程树。独立的 `--profile headless` 命令行进程树按同一安装目录的完整 CLI 入口识别并排除。无法识别的第二个根进程仍会阻止重启。可用 `SMOKE_DESKTOP_EXE` 覆盖默认的 `D:\DeepSeekharness\DeepSeek Harness.exe`。再次操作前核对主进程 PID 和启动时间。进程启动或退出时如遇路径缺失，则在当前步骤的期限内重新抓取完整快照。信息仍不全时拒绝继续。关窗会使 DSH 隐藏到托盘。脚本向 Windows 重启管理器单独登记主进程，再核对受影响的应用只有该实例才请求正常退出。拒绝退出或请求返回后 18 秒内仍有目标进程即停止，不强杀。调试端口必须由该进程树在回环地址监听。失联只尝试重新连接已核实的实例。
- **活动检查与临时安装**　切换插件、重启和恢复前检查 `DSH_HOME` 下的 `storages/dshome_tasks.json`。存在 `queued/running/committing` 或台账不可读时停止操作。记录原工作台的修订、数据和定义摘要。不传 `SMOKE_INSTALL_SPEC` 时测试当前插件。指定临时构建目录时，先确认唯一的原插件本地链接并将 `originalSpec` 写入恢复文件，卸载前核对两端的规范路径和包名，安装前复核目标，再核实已安装目录。
- **模型与制作**　默认使用制作区模型目录首项，也可成对指定 `SMOKE_PROVIDER` 和 `SMOKE_MODEL`。制作与执行共用经目录校验和预检的路线。模型通过 `start`、`poll`、`confirm` 创建独立测试台，最多代答 2 次。`SMOKE_MAKER_TIMEOUT_MS` 默认 600000，`SMOKE_MAKER_MAX_TOKENS` 默认 1500000。
- **场景**　`SMOKE_SCENARIO` 默认为 `loop`，也可选 `linear` 或 `both`。模型生成表、视图、角色、模板及流程。脚本校验结构与分支，再按任务摘要 `stage.key` 逐项核对执行顺序。回环需依次完成起草、审核、返修、再审、定稿，产生两条审核记录并得 100 分。线性需完成起草、审核、归档，产生一条审核记录并得 88 分。两者都须只有一条定稿样稿。
- **运行与重启**　从首阶段发起 `mode:'auto'`。脚本每 3 秒读取状态，等待流程自然结束且无在途任务和待审提案。`SMOKE_TIMEOUT_MS` 默认 900000，`SMOKE_MAX_TASKS` 默认 16。重启后核对数据未变、托管与自动批准均已关闭。再显式开启本台自动批准，以 `step` 单跑 `review`，不调用 `playbookDecide`。应只增加一个任务和一条审核记录，回环得分 140，线性得分 89。`SMOKE_RESTART_TIMEOUT_MS` 默认 300000。
- **退出核验**　停止未完成的测试制作任务和测试台流程，按最新版本删除测试台。核对原请求的 `cleanup:'done'`、列表中无测试台、30 秒内磁盘台账消失，且基线工作台无变化。临时安装时先装回原插件，冷启动后校验路径、重新读取原工作台并比对摘要。最后恢复普通桌面，核实主窗口存在、目标进程树无调试参数、临时调试端口均无监听。

### 恢复被拦截时

查看 `cleanup.recovery.status`。`restored` 表示普通桌面已核验。`untouched` 表示首次识别或前置检查已拒绝，原桌面未被切换。`manual` 表示自动恢复未获确认，门禁失败并保留临时目录。按 `cleanup.recovery.file` 查看 `recovery.json` 中的阶段、原因、最后核验的实例及原插件路径。如有 `cycleFile`，可查看该次启动尝试的 PID、时间和端口。失败的启动记录仅供核对，不授予下一次操作权限。文件写入失败时，结果中仍有恢复步骤。

先等待活动任务和在途提交结束，核对安装目录与会话。临时切换过插件时，在插件管理器检查本地链接，必要时恢复 `originalSpec`。确认可以安全退出后，在 Windows 托盘菜单退出 DSH，使用记录的 `desktopExe` 无调试参数重开，再核对临时调试端口已关闭。
