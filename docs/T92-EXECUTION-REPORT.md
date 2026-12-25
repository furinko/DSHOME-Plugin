# t-92 交付报告：P0 实现 II（S3–S4）

- 任务：`t-92`（P0 实现 II：内核/7 工具/真实存储域/Host RPC、审批→单次 `store.edit` 原子提交/回执对账/恢复与清理）
- 席位：`dshome-owner`（岗位 `plugin-eng`）；项目：`dshome-migration`；日期：2026-12-25
- 依据：已验收设计 `d_155b1779_1317d82b`、`docs/STUDIO-EXECUTION.md`、`docs/T91-EXECUTION-REPORT.md` 与独立复核 `%TEMP%\t91-review\report.md`
- 仓库基线：`DSHOME-Plugin` `main=cd7ad04`（本地 ahead 4，`origin/main=e01f47d`，工作树干净）
- 交付实现提交：`3eef86629e33e8d7c7f22fa8a5fb09d9501f7c99`（`feat(studio): wire governed task kernel, tools, host RPC and atomic approval commit (t-92 S3-S4)`）；本报告单独提交（`git log -1`）。均在本地 `main`，未建分支/worktree、未 push。
- 范围声明：**S3–S4 已实现并验证；S5 任务面板 UI 未实现**、S6 全量验收待独立 reviewer/Lead、真实模型小预算验收未授权未执行。未安装候选、未重启、未操作 UI、未调用真实模型、未改 DSH 核心/`dsh-mind`/候选/profile/用户台/桌面；临时物已清。

## 1. 验证命令、实测计数与退出码

Node：`C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.22.3）；rc.5 探针通过 `DSH_NODE_EXECUTABLE` + `ELECTRON_RUN_AS_NODE=1` 运行。

| 验证 | 命令 | 实测结果 | 退出码 |
|---|---|---|---|
| 全量确定性测试 | `node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"` | **tests 644 / pass 643 / fail 0 / skipped 1 / cancelled 0 / todo 0**（既有 1 项 skip 保留；t-91 报告基线 608/607/1，净增 36 项新测试） | 0 |
| execution 单测 | `node --test "test/studio-execution/*.test.mjs"` | **tests 82 / pass 82 / fail 0 / skipped 0**（原 47 项全部保留并通过 + 35 项新增/回归） | 0 |
| 适配器单测 | `node --test test/studio-agent/agent.test.mjs` | **tests 53 / pass 53 / fail 0**（原 52 项 + `runAgent` 额外选项拒绝 1 项） | 0 |
| 打包一致性/隔离挂载 | `node test/dshome/entry/package.mjs` | tests 1 / pass 1 / fail 0；`identical:true`；`index.js fd3d7216…2fdf`、`client.js 30c70da3…1b21`、`package.json f06ba898…b772` | 0 |
| rc.5 离线探针：任务适配器 | `test/studio-execution/sdk-proof.mjs` | 3 条 PASS | 0 |
| rc.5 离线探针：Host 任务端到端（新增） | `test/studio-execution/sdk-tasks.mjs` | 1 条 PASS：真实 AgentLoop 五步 + 脚本 provider → kernel 工具 → 台账/草稿 → 单次 store.edit 提交；重载空闲 | 0 |
| rc.5 真实存储域探针（新增） | `DSH_SDK_ROOT=$env:DSH_INSTALL_DIR` 下 `test/studio-execution/sdk-storage.mjs` | 2 条 PASS：真实 `DomainFacility`+JSON backend 写/校验/读回、冷重开持久化、删除/GC | 0 |
| rc.5 既有 Agent 探针 | `test/studio-agent/sdk-proof.mjs` | 7 条 PASS | 0 |
| rc.5 既有 Hostproof | `test/studio-hostproof/run.mjs` | 12 条 PASS | 0 |

以上均为本轮独立实测数字；`git diff --check e01f47d..HEAD` 在实现提交前后均无空白/EOF 错误（exit 0）。

## 2. t-91 复核非阻断项回归（逐项）

改动与测试在 `execution/ledger.mjs`、`drafts.mjs`、`proposals.mjs`、`agent/index.mjs` 与对应既有 test 文件：

1. `checkProposal` 校验 `proposal.runId` 属于 `task.runs`，并校验 `baseRevision===来源 Run.baseRevision`；ghost/漂移 `REFERENCE/STALE`。`ledger.test` 新增 “proposal runId and baseRevision…”。
2. `checkRun` 逐 step 校验 `step.step ≤ run.maxSteps`（越界 `INVALID/LIMIT`）。同新增测试覆盖。
3. 活跃 Run 与 `activeRunId`：验证副本对唯一活跃 Run 缺失 `activeRunId` 归一补齐（不改输入）；不匹配/指向非活跃/多活跃运行拒绝；内核运行态统一使用该语义。新增测试覆盖归一、输入不变、错配/非活跃拒绝。
4. `addReceipt` 满 256 时先淘汰既有最旧条目再插入新回执，即使新回执时钟值更旧也**绝不静默丢弃新回执仍报成功**；新增测试验证新回执保留、既有最旧淘汰、输入不变。
5. `materializeProposalActions` 仅允许 `pending/committing/uncertain`，对 `committed/rejected/stale/withdrawn` 抛 `INVALID`；新增测试覆盖六态。
6. `draft_write append` 空文本拒绝 `INVALID` 且不新增修订/不写 blob；`drafts.test` 新增测试。
7. `git diff --check e01f47d..HEAD` 清掉 t-91 历史尾随空白/文件尾空行（`docs/T91-EXECUTION-REPORT.md`、`docs/STUDIO-EXECUTION.md` 重写后无尾随、`contract.mjs`、`model.test.mjs` 仅 EOF 空白清理）。
8. maker `runAgent` 收紧为显式 allowlist（仅 `prompt/provider/model/signal/tools/onProgress/onUsage/budget/timeoutMs/maxSteps`）；`role/title/source/budgetKind/maxCalls/allowEmptyFinal/hasOutput/allowRetry` 等 task-only 覆盖返回 `AGENT_INPUT`。`agent.test.mjs` 新增测试；既有 maker/S0 行为回归全通过。

既有 47 项 execution 断言未删除、未放宽；唯一调整的是因新增严格引用校验而补齐测试夹具中历史提案所需的来源 Run（`makeProposal` 按 task.runs 取默认 baseRevision/runId；`ledger.test` 给历史任务补来源 run）与能力事实更新（见 §4）。

## 3. S3–S4 实现与逐项证据

### 改动文件

- 新增：`src/dshome/platform/studio/execution/kernel.mjs`、`tools.mjs`、`storage.mjs`
- 修改：`studio/agent/index.mjs`（runAgent allowlist）、`execution/{ledger,drafts,proposals}.mjs`、`studio/host/{index,controller,requests}.mjs`、`host/CONTRACT.md`、`studio/store/resolve.mjs`（写动作表纳入任务写 RPC）、`engine/{capabilities.mjs,CONTRACT.md}`、`maker/index.mjs`（如实说明已接线/无 UI）、`README.md`、`docs/STUDIO-EXECUTION.md`
- 新增测试/夹具/探针：`test/studio-execution/{kernel.test.mjs,kernel-lifecycle.test.mjs,commit.test.mjs,host-tasks.test.mjs,task-fixtures.mjs,sdk-tasks.mjs,sdk-storage.mjs}`；扩展 `ledger/drafts/proposals/schema.test.mjs`、`studio-agent/agent.test.mjs`
- 未改 Board 存储格式/引擎定义结构/用户台；`dshome_studio`、`dshome_studio_pages` 原样。

### S3 内核、7 工具、真实存储

- **唯一适配器复用**：`kernel.mjs` 默认调用 `runTaskAgent`（可注入 `runTask` 仅用于确定性测试），不实现 Agent loop；真实 rc.5 `sdk-tasks.mjs` 五步 AgentLoop（board_query→draft_write→plan_update→proposal_stage→final）经 Host RPC 完成并提交；`ctx.agents.list().length===0`，无 live session；真实探针断言模型可见工具仅 6 个角色授权工具（无 project root 时无 `project_read`），不含 bash/pwsh/read_file/write_file/web/fetch/run_code/agent/approve。
- **真实存储域**：`storage.mjs` 定义 `dshome_tasks` v1（single，`ledgers` 表，key=boardId，valueSchema=BoardLedger 严格校验）与 `dshome_task_drafts` v1（per-record，`blobs` 表，key=sha256，valueSchema=DraftBlob 严格校验）；与 Board 存储分开，每次句柄队列化开关；未知版本/损坏记录 → `UNAVAILABLE` 不改原字节；写入未知结果 fail-closed `UNCERTAIN`。`sdk-storage.mjs` 在真实安装 rc.5 `Storage`+`DomainFacility`+`JsonStorageBackend` 上验证写入/读回、无效台账版本拒绝且不覆盖、冷重开持久化、删除台账与 blob 清理。
- **7 工具**：`tools.mjs` 条件注册 `board_describe/board_query/project_read/draft_read/draft_write/proposal_stage/plan_update`，严格参数白名单二次校验、仅角色 grants 表/字段/创建/更新、公式引擎求值、结果上限 48,000 字符/131,072 字节分页、草稿来源固定 `AI 草稿`、`proposal_stage` 重新编译/预演、来源 receipt 仅本 run 且只存相对 locator；`project_read` 仅经 `openSources` 相对路径只读策略；无 shell/fs/web/脚本/任意路径/密钥/审批工具。`kernel.test.mjs`（场景 A/B/角色 grants）+ `kernel-lifecycle.test.mjs` + `commit.test.mjs` 覆盖越权表/字段/主键/公式/只读/非法 transition/空操作/伪造 receipt/路径穿越/绝对路径/敏感文件/空 append/超限/他任务草稿等负控。
- **内核状态机与落盘**：`taskStart/taskResume/taskPause/taskCancel/taskStopAll/taskEnable/taskDecide`；任务/运行/步骤/工具/计划/草稿修订/提案/审批/回执全部按 `execution/ledger.mjs` 校验落 `dshome_tasks`；`baseRevision` 每个新 Run 固定；输入冻结且行存在/模板匹配校验；草稿先写 blob 后写台账引用；用量缺失 `{available:false}`、Step 多次 usage 合并、Run/任务 `usageSummary`、无货币字段；任务级总预算（8 Runs/96 calls/200000 tokens）与共享 `engine/budget.mjs` 任务步数槽（默认 30/h，测试用 `createModelBudget` 注入）均执行；无自动重试/后台/定时/自动审批。
- **队列/并发**：全局默认 1（可配 1–4）、每 board 同时至多 1、FIFO、队列上限默认 8；`kernel-lifecycle.test` 验证全局/单板并发、FIFO、队列满 `CAPACITY`、排队暂停不触达模型、取消清队列、结束后自动启动下一个；`host-tasks.test` 验证共享预算 taskSteps 计数。
- **中止与恢复**：`kernel-lifecycle.test` 覆盖活动/排队暂停（草稿/usage/步骤保留）、取消（pending 撤回）、pending 取消、紧急停止（HALTED、队列清空、halted 禁止 start/resume/approve、预置 halt、解除后显式批准/恢复）、peer 断开、owner 降权、显式 revoke、dispose/重载、归档中止、超时 `timed_out/TIMEOUT`、token/共享预算 `budget_exhausted/OVER_BUDGET`、agent limit `budget_exhausted/LIMIT`、route 撤销 `NO_MODEL` 无模型调用、agent 隔离错误 `SCOPE`、空最终文本仅有产物时接受；断线/停止/重载/重启归一化为 `interrupted/uncertain/paused` 且不自动续跑。孤儿台账（running + committing）重开归一由 `reopen normalization…` 测试验证持久化结果与原字节不变；未知版本/损坏台账 `UNAVAILABLE` 原字节不变测试。

### S4 Host RPC、审批提交、对账、清理

- **Host RPC 与校验**：`requests.mjs` 为 10 个任务动作增加严格白名单/类型/长度/路由校验；`controller.mjs` 分发 `tasks.run`（经 `access` 传递单次 RPC 信号、稳定 peer 信号、owner 回调）；`STUDIO_WRITE_ACTIONS` 新增 7 个任务写动作；`host-tasks.test` 覆盖 RPC 全链路、额外字段/consent false/缺 requestId/limits 非法/未知 decision/feedback 类型/长度/draft limit/offset/root 超长均拒、owner false `DENIED`、未知 board/task `NOT_FOUND`、旧台不创建台账。
- **场景 A（Host→kernel→tools→ledger→store.edit）**：`kernel.test.mjs` 场景 A 现在经 `createStudioHost` RPC 运行；临时合成目录 `contracts/acme-nda.md` 含注入句，模型脚本经 `project_read` 只读、`board_query`、`draft_write`、`proposal_stage`（含来源 receipt 与草稿引用），归档前 Board 不动；拒绝绝对/越界路径、未授权表/字段/主键/公式/只读/同值更新/伪造 receipt/root 泄漏；owner 批准后一次 `store.edit` 使 Board `revision+1`，报告正文与草稿逐字节一致、`risk_level` 为 edit、`status` 为 transition、来源 locator 仅相对路径、receipt 能力不落台账；公式 `score` 在提交后按新状态重算。
- **场景 B（Host→真实 AgentLoop→kernel→tools→ledger→store.edit）**：`sdk-tasks.mjs` 真实 rc.5 离线 AgentLoop + 确定性脚本 provider 五步完成 `board_query`（缺货 4/2/0）→`draft_write`→`plan_update`→`proposal_stage`（2 采购单 + 2 状态迁移 + 1 报告草稿引用，共 5 action）→最终文本；台账记录 5 步、4 toolCalls、usage 不可用不造零、共享预算 taskSteps=5、草稿标签 `AI 草稿`、提案 pending；Board 仍 revision1 且无写入；owner 批准后恰好一次 `store.edit` 生成 revision2：两张采购单、两条状态迁移、非缺货行未变、报告正文与草稿逐字节相同；重复 approve 同 requestId replay 不双写；新 Host 重开读取 completed/committed 状态与回执且不调用模型。确定性脚本场景 B 另在 `kernel.test.mjs` 经 kernel store 直接做 history restore 校验。
- **审批/驳回/幂等**：`commit.test` 覆盖 reject 记录 owner/feedback、不调用 store、任务 paused、feedback 进入 resume prompt；同 requestId 重放；重复 approval 无新写。并覆盖前置 baseRevision 漂移标 stale 并抛 `STALE`、store STALE 标 stale 保留审计、`INVALID/CAPACITY/DENIED/CANCELLED` 恢复 pending 并移除 approval/receipt 后同 requestId 干净重试、归档禁止 approve、halted 禁止。
- **提交预写/失败注入**：`commit.test` 代理 store 注入：发布后抛 `UNCERTAIN` → reconcile 查 receipt 匹配（id/revision/效果）→ committed 且不重发、store 调用 1 次；未发布抛 `UNCERTAIN` → receipt 空、Board 仍 base → 重建/摘要校验一致 → 用同一 requestId/expectedRevision/actions 重发一次（两次请求逐字节一致）→ 一个 revision；receipt 内容不匹配/草稿 blob 篡改/持久化 commit digest 篡改均保持 uncertain 并抛 `UNCERTAIN`、不重发；无 receipt 且 Board 已前进 → 标 stale、不覆盖外部修改；halt 保持 uncertain、CANCELLED；归档保持 uncertain、INVALID；失权 DENIED 保持 uncertain；解除后显式 reconcile 成功；授权丢失 DENIED/CANCELLED 恢复 pending paused(authorization-lost)。
- **controller archive/purge 清理**：`host-tasks.test` 覆盖归档前先中止活动 Run（signal aborted、run cancelled ARCHIVED、任务 awaiting/paused + pauseReason archive、草稿/提案保留）、归档期间 start/approve 拒绝、取消归档不自动续跑且旧 base 提案批准标 stale；`purge` 中止活动任务后删除该 board `dshome_tasks` 台账，GC 仅删除未被其他台账草稿修订/开放提案引用的 blob（独有 blob 与孤儿删除，跨台共享 blob 保留），其他 board 任务/草稿可读；活动任务 purge 也先中止并清理。`dispose`/重载测试验证活动任务中断落盘、新 Host 空闲不调用模型、显式 `taskResume` 新 Run 成功。
- **回执与容量**：任务写 RPC 同 requestId 同摘要 replay 不重复执行、不同摘要 `STALE`；addReceipt 容量修复保留新回执；台账 4 MiB CAPACITY 由原有裁剪/单测覆盖，trim 保护保留提案所引用 Run（本轮补强）。
- **能力/文档据实**：`CAPABILITIES.execution` 更新为 `scope:'host-runtime-without-ui'`、`hostWired:true`、`runtimeSupported:true`、`uiWired:false`、`taskRpc:true`、`fixedTools` 7 项、`taskStorageDomains` 两项、`taskLedgerPersistence:'durable'`、`approvalCommit:'single-store-edit-with-receipt-reconcile'`、`uiNote` 注明 S5 未做；原 `operations`/`writeback`/`modelExecution`/`scheduling`/`unsupported` 事实保持；`CAPABILITY_GUIDE`/`ENGINE_GUIDE` 同步且保持 canvas 在 maker 默认 inspect 切片内；`docs/STUDIO-EXECUTION.md`、`engine/CONTRACT.md`、`host/CONTRACT.md`、`maker` prompt、`README` 同步更新；`schema.test` 对应能力断言更新并新增事实断言。

## 4. 偏离/缺口（如实报告 Lead 与 reviewer）

未改动已批准的 `execution@1` 定义 schema、Board 存储格式或 Store 契约；未新增定义字段。发现的设计未规定/缺口与实现取舍如下，请 Lead 判定是否需要后续切片：

1. **resume 不检测“关键 grants 是否改变”**：设计 §4.2/6.2 提到 run 开始若角色/模板删除或关键 grants 改变则不启动；当前台账 Task 结构未存 grants 快照/摘要（不改契约无法保存），`taskResume` 只校验当前定义仍存在模板/角色，并以**当前定义**的角色 grants 运行。若 owner 在暂停期间修改定义放宽/收紧 grants，新 Run 采用新授权；不会静默沿用旧授权。如需按发起时 grants 锁定，需要扩展 Task 台账字段（契约变更），本轮未做并在此报告。
2. **每任务自定义总预算未持久化**：Task schema 无 budget 字段；`taskStart` 的 `limits` 只收紧当前 Run 的 `maxSteps/maxCalls/timeoutMs/maxTokensPerRun`，`taskResume` 可再次收紧新 Run；任务级总上限固定按默认 `maxRuns=8/maxCalls=96/maxTokens=200000` 检查。如需每任务选择不同总预算，需扩展台账 schema。
3. **stopAll 时已有 pending 提案的任务状态**：按状态机 `taskStatusAfterRunEnd` 的统一规则落入 `awaiting_review` 并保留 `pauseReason:'stop-all'`（设计 2.3 表格的 stopAll 行写作 paused，另一处规则写有开放提案统一 awaiting_review）。已在 docs/STUDIO-EXECUTION.md 与 host/CONTRACT.md 明示；行为上 halted 仍禁止批准直到 taskEnable。
4. **approve 的 STALE 结果形式**：前置 baseRevision/expectedRevision 漂移与 store STALE 都会持久标 stale 后抛 `STALE`（并写/保留决定回执使同 requestId 重放幂等）；reconcile 查无 receipt 且 Board 前进则返回 `{ok:true,outcome:'stale',stale:true,reconciled:true}` 并持久标 stale。已在 host/CONTRACT.md 写明。
5. **project_read 的 receipt 范围**：仅在本 run 由 `project_read` 发出且由工具回调追踪到的 receipt 可被 `proposal_stage.sources` 使用；evidence 仅保留相对 locator，不保存 receipt 能力或 root；对 `sample/query` 顶层 receipt 与 `search` 的 `matches[].receipt` 追踪。

## 5. 未完成/未验证（明确）

- **S5 任务面板 UI 未实现**：无 `client/tasks.mjs`、preview 挂载、任务区 i18n/轮询/差异预览/确认界面；`CAPABILITIES.execution.uiWired=false` 与文档已注明。当前任务仅能经 Host RPC 与确定性/离线探针操作，不能声称已有桌面任务界面。
- **S6 独立复核与 Lead 验收未进行**（不自审、不自行验收）。
- **真实 provider/model 小预算验收未授权、未执行**：零真实模型调用；真实 usage 字段完整性/错误码/限流/计费/输出质量、真实模型路线选择未验证。
- **真实桌面 GUI / 真实 profile 加载 / 真断网重连 / 真实宿主重启**：未验证（未操作 UI、未重启、未安装候选）；本轮 rc.5 探针均在离线临时上下文与合成存储域上运行。
- **真实 JSON 存储后端下的大台账/大草稿性能、跨进程多窗口并写、真实崩溃/断电窗口**：未验证；仅以内存存储域等价测试、故障注入与真实 JSON 小规模往返/冷重开探针覆盖逻辑。
- **用户台/profile/候选/dsh-mind/DSH 核心**：未触碰；`origin/main` 仍为 `e01f47d`，未 push。

## 6. 收工状态

- 实现提交在本地 `main`：`3eef866`（父 `cd7ad04`），随后本报告单独提交；分支仅 `main`，未建 worktree；`git status --porcelain` 交付前为空。
- 临时产物仅位于 `%TEMP%\t92-probe`、`%TEMP%\t92-debug.mjs`、`%TEMP%\kernel.test.bak` 等 `t92-*` 路径，交付前删除；测试临时目录（`t92-source-*`、`t92-task-storage-*`、`whale-sdk-proof-*`）由 t.after/探针自身清理，未在仓库留下临时文件。
- 未改受保护数据：用户台 `dshome_studio.json`、`dshome_platform.json`、候选、profile、`dsh-mind` 均未触碰。
