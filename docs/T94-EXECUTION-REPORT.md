# t-94 交付报告：P0 实现 III（S5）Studio 任务面板 + t-92 非阻断修复

- 任务：`t-94`（承接 `t-93`；原 `agent-12` 因 `AMBIGUOUS_DELIVERY` 未提交、未交卷）
- 席位：`dshome-owner`（岗位 `plugin-eng`）；项目：`dshome-migration`；日期：2026-12-25
- 仓库：`DSHOME-Plugin`；基线 `main=7a2886439f6404618cfb45ea58aeb94caa161811`（本地 ahead 6，`origin/main=e01f47d7f92dcabc633a3bc3310d91891f3a8da3`）
- 承接方式：**保留并继续** `agent-12` 留在工作树的未提交改动，未 reset、未丢弃、未覆盖；逐项核对判据后补全/修正，最终在本地 `main` 提交。
- 实现提交：`250968d5573a0ab7da4dc59c6e28f2192feabff8`（`feat(studio): wire Studio task panel UI and t-92 follow-up fixes (t-94 S5)`）；补强测试提交：`9b0a26a306d1bc32122fe3b3c7ef2494357640ec`（`test(studio): verify checked UNCERTAIN task start reuses its requestId (t-94)`）；本报告单独提交。均在本地 `main`，未建分支/worktree、未 push。
- 范围声明：**S5 已接线并有确定性组件/控制器测试**；t-92 复核的六项非阻断处置已落地并同步文档/测试；S6 全量验收、真实桌面 GUI、真实 React/DOM、真实模型小预算验收**未执行**。未安装/切候选、未重启、未调用真实模型、未操作桌面 UI、未改 DSH 核心/`dsh-mind`/clean 候选/profile/用户台；临时物已清。
- 返工记录（attempt 2，2026-12-25）：首次交卷被独立 reviewer-t89 REJECT（阻断 B1/B2，报告 `%TEMP%\t94-review\report.md`）；返工修复与复跑证据见 §6，返工实现提交 `5e3096225c44cd66e4b994de3446393002eaa29d`。§1–§5 为 attempt 1 记录，attempt 2 的实测计数与提交链以 §6 为准。
- 返工记录（attempt 3，2026-12-25）：第二次独立复核 `reviewer-t89` REJECT（`%TEMP%\t94-review\report-attempt2.md`；首轮 B1 显式 UNCERTAIN、B2 root 同意与 5 项非阻断已通过复核保留）：残留阻断 B1 同类路径（断线/传输中止在途 `taskStart` 未进入不确定锁定，重连后编辑字段生成新 requestId 可重复创建任务）与 4 项非阻断；返工实现提交 `bea7c59b36d3c5955d4a357abb15b58ee086a6cc`，逐项修复、回归与复跑证据见 §7。§1–§6 为前两次记录，最终计数与提交链以 §7 为准。

## 1. 验证命令、实测计数与退出码

Node：`C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.22.3）。

| 验证 | 命令 | 实测结果 | 退出码 |
|---|---|---|---|
| 全量确定性测试 | `node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"` | **tests 673 / pass 672 / fail 0 / skipped 1 / cancelled 0 / todo 0**（既有 1 项 skip 保留；t-92 报告基线 644/643/1，净增 29 项：studio-tasks 24、task-replay 3、ledger 2） | 0 |
| execution 单测 | `node --test "test/studio-execution/*.test.mjs"` | **tests 87 / pass 87 / fail 0 / skipped 0**（t-92 基线 82 + 5） | 0 |
| 任务面板单测 | `node --test "test/studio-tasks/*.test.mjs"` | **tests 24 / pass 24 / fail 0 / skipped 0**（集成 1 + UI 23） | 0 |
| 打包一致性/隔离挂载 | `node test/dshome/entry/package.mjs` | tests 1 / pass 1 / fail 0；`identical:true`；`index.js 38c9f9b390e135fab0b9a1152ab0977edbfd629bb1df0381a7cd68e86b26a23c`、`client.js e0f5cf3fa480a24a01dd07c0b52cc725ff2aec96a511913133da31e0c616ff0d` | 0 |
| rc.5 离线探针：任务适配器 | `test/studio-execution/sdk-proof.mjs` | 3 条 PASS | 0 |
| rc.5 离线探针：Host 任务端到端 | `test/studio-execution/sdk-tasks.mjs` | 1 条 PASS：真实 AgentLoop 五步 → kernel 工具 → 台账/草稿 → 单次 `store.edit` 提交；重载空闲 | 0 |
| rc.5 真实存储域探针 | `test/studio-execution/sdk-storage.mjs` | 2 条 PASS：真实 `DomainFacility`+JSON backend 写/校验/读回、冷重开持久化、删除/GC | 0 |
| rc.5 既有 Agent 探针 | `test/studio-agent/sdk-proof.mjs` | 7 条 PASS | 0 |
| rc.5 既有 Hostproof | `test/studio-hostproof/run.mjs` | 12 条 PASS | 0 |
| 空白/EOF 检查 | `git diff --check` | 无输出 | 0 |

rc.5 探针运行环境：`ELECTRON_RUN_AS_NODE=1`、`DSH_NODE_EXECUTABLE=E:\DeepSeek_Harness_Desktop\DeepSeek Harness.exe`、`DSH_SDK_ROOT=$env:DSH_INSTALL_DIR`，用 `Start-Process -Wait` 捕获退出码与输出（直接 `&` GUI exe 不等待/无输出，不算探针结果）。rc.5 探针在 engine guide 缩短与 kernel 改动之后运行；其后仅修改客户端 UI/locale、文档与测试（未再改 engine/kernel/host/storage/agent）。

## 2. t-92 复核非阻断项逐项处置

不改已批准的契约结构（Task/Run/Proposal/Ledger/Store/定义 schema 均未加字段、未改形状；UI 与测试新增，仅 `TaskSummary.lastRun` 增派生展示字段 `stepCount`，并在 `host/CONTRACT.md`、`docs/STUDIO-EXECUTION.md` 与 `host-tasks.test` 披露/断言）。

1. **`taskStart`/`taskResume` 同 requestId 重放先于 Board 版本/归档/halted/定义检查**（`execution/kernel.mjs`）：
   - 新增 `replayTask(boardId, r, digest)`：在请求基本校验（requestId/route/consent）之后、`readBoard` 与所有 Board/定义/队列门槛之前，按台账 `receipts` 查同摘要回执；命中返回当前任务与 `replayed:true`；同 requestId 不同摘要仍 `STALE`；无台账的旧台无回执，继续原路径得 `UNSUPPORTED`。
   - 进入 `exclusive` 后仍保留原有回执复查（`taskStart`、`taskResume` 内），并发同 requestId 不会重复创建任务/Run。
   - 测试 `test/studio-execution/task-replay.test.mjs`（3 项）：start 运行中无关 `edit`→重放 `replayed:true` 不增加 Run/调用；halt、archive 后重放仍 `replayed:true`；start 完成后 halt+archive 重放不新建任务；resume 成功后 edit/halt/archive 重放同摘要 `replayed:true` 不新增 Run；同 requestId 不同摘要 `STALE`、新 requestId 用旧 rev `STALE`。
   - 文档：`docs/STUDIO-EXECUTION.md` S4 重放段、`host/CONTRACT.md` taskStart/taskResume 段。
2. **`sourceRoot` 存储边界文档与测试**：
   - 修正 `docs/STUDIO-EXECUTION.md` 自相矛盾句：owner 授权绝对路径仅存本地 owner-only `dshome_tasks` 的 `Task.sourceRoot` 供 resume（owner-only `taskGet`/写响应可见），不进模型提示/工具结果、草稿 blob/台账、提案/来源 locator、Board 数据/历史、分享包；凭据与完整文件正文不写台账。`host/CONTRACT.md`、`docs/DSHOME-C.md`、`engine/CONTRACT.md`、UI provenance 文案同步。
   - 测试：`kernel.test.mjs` 场景 A 新增/强化断言：`started.task.sourceRoot === root`、`done.task.sourceRoot === root`（owner-only 任务记录可见）；`taskList` JSON、`taskDraft` 页与元数据、Board `get`、`export` 分享包均不含 root 绝对路径。`test/studio-tasks/ui.test.mjs` 首页用带 `sourceRoot: C:\SECRET\...` 的台账夹具确认 UI 从不渲染。
3. **孤儿草稿 blob GC 仅 `purgeBoard`**：
   - 文档据实：`docs/STUDIO-EXECUTION.md` S3 存储域与 P0 限制第 6 条、`host/CONTRACT.md`、`docs/DSHOME-C.md` 均明确“仅在 controller purge 成功后重算剩余全部台账引用并删除未引用 blob；trim/reopen/归档不 GC”。
   - 未新增 trim/reopen GC 实现（判据允许只改文档）；既有 `host-tasks.test` purge GC 测试（含共享 blob 保留、其他 board 不受影响、活动任务先中止）全绿。
4. **审批历史 64 上限不裁剪**：
   - 文档注明：`docs/STUDIO-EXECUTION.md` ledger/P0 限制、`host/CONTRACT.md`。实现仍为 `MAX_APPROVALS=64` 严格校验；`kernel.taskDecide` 在 approve/reject 前达到 64 条返回 `CAPACITY`（`kernel.mjs:1473/1541`），reconcile 不新增审批，不静默丢弃旧审计。
   - 测试：`ledger.test.mjs` 新增 “approval history has a fixed limit of 64 entries with no silent trimming”：64 条合法、第 65 条 `INVALID`、校验器不裁剪/不改输入。
5. **`trimTaskCollections` 保护被保留提案引用的 Run（含终态历史提案）**：
   - 基线 `7a28864` 的 `ledger.mjs` 已具“保留提案集合确定后保护其 `runId`”的逻辑；本轮补回归测试 `ledger.test.mjs` “run trimming protects the source run of retained terminal proposals”：21 Runs + 引用最旧 Run 的已驳回历史提案 → 裁剪到 20 仍保留被引用 Run、裁掉最旧未保护 Run、`validateTask` 通过；文档相应句同步为准确描述。
6. **保持并显著标注已接受的 P0 限制；不新增未披露契约变化、不删/放宽安全断言**：
   - `docs/STUDIO-EXECUTION.md` 新增/扩写“已接受的 P0 已知偏离（Lead 已明确接受，不改已批准契约结构）”1–6：① resume 用当前定义 grants（无 grants 快照/摘要；owner 修改定义后新 Run 立即采用新 grants；放宽 `projectRead`/`allowRoot` 时旧任务 `sourceRoot` 可能被重新打开，未来以 grants 指纹再确认）；② 每任务自定义总预算未持久化（固定 8 Runs/96 calls/200000 tokens，`limits` 仅收紧当次 Run）；③ `stopAll` 对已有 pending 提案任务落 `awaiting_review`+`halted:true`（`pauseReason:'stop-all'`）；④ approve 前置/Board/store `STALE` 语义与 reconcile 无 receipt 且 Board 前进的 stale 结果；⑤ `project_read` receipt 仅本 Run；⑥ 孤儿 blob 仅 purge GC + 审批历史固定 64 条不裁剪。`host/CONTRACT.md`、`docs/DSHOME-C.md`、`engine/CONTRACT.md`、`maker` prompt、`CAPABILITIES.execution` 同步。
   - 未删/放宽既有安全断言；对既有测试只追加断言或更新能力事实（`schema.test` 期望新 `scope/uiWired/uiNote`、`host-tasks.test` 追加 `lastRun.stepCount`、`kernel.test` 追加 root 不泄漏断言、`ledger.test` 追加 2 项回归）。未改 `CAPABILITIES.operations`/`writeback`/`modelExecution`/`scheduling`/`unsupported` 事实。
   - 隐藏回归修复：前手把 `CAPABILITY_GUIDE` 末行加长后 `ENGINE_GUIDE` 的 `CANVAS_GUIDE` 落到默认 `workbench_inspect` 4000 字符切片之外，`test/studio-maker/maker.test.mjs` 的 `/canvas/` 断言失败。处理方式是**压缩 guide 措辞**（保留 hostWired/runtimeSupported/uiWired/scope/Studio 任务面板/真实桌面 GUI/真实模型/propose-only/无货币等全部事实）使 canvas 起点为 3983（<4000），未修改该既有测试。全量复跑通过。

## 3. S5 Studio 任务面板实现与逐项证据

### 改动文件

- 新增：`src/dshome/platform/studio/client/tasks.mjs`（`createTasks(React, ui, {pollMs})`，约 1025 行）
- 修改：`client/index.mjs`（`createStudio(React, {taskPollMs})` 透传）、`client/preview.mjs`（`preview(React, ui, options)`；Desk 中仅 `execution@1` 台在标题操作区之后、Facts/Canvas 之前渲染 `Tasks`）、`client/operations.mjs`（`budgetText` 追加 task 步数槽展示，缺失字段不拼）、`client/locale.mjs`（中英文成对任务 UI 文案）、`engine/capabilities.mjs`、`engine/CONTRACT.md`、`host/CONTRACT.md`、`maker/index.mjs`、`docs/STUDIO-EXECUTION.md`、`docs/DSHOME-C.md`、`README.md`、`execution/kernel.mjs`
- 新增测试：`test/studio-tasks/{runtime.mjs,fixtures.mjs,integration.test.mjs,ui.test.mjs}`、`test/studio-execution/task-replay.test.mjs`；扩展 `test/studio-execution/{host-tasks,kernel,ledger,schema}.test.mjs`
- 未改 Board/Store/台账 schema、未改用户台、未加外部依赖。

### S5 判据对照

- **呈现范围/不回归**：
  - `preview.mjs` 仅在 `board.definition.extensions` 含 `{key:'execution',version:1}` 时渲染 `h(Tasks,{key:board.id,x,board})`；旧台/maker/手工设计路径不渲染、不调用任何 `task*` RPC。
  - 测试：`ui.test.mjs` “legacy boards never render the tasks panel or call task RPCs”——通过真实 `Studio` 组件以 `initialMode:'open'` 打开旧台，先断言旧台 Desk 自身 `h2` 确实渲染（避免“停在 Library 也算无任务区”的空断言），再断言无 `data-tasks-panel`、无发起文案、无 `task*` 调用；新增 “execution@1 boards mount the tasks panel inside the Studio Desk and route task RPCs from the page”——同一真实 `Studio`/Desk 路径打开 `execution@1` 台，断言任务区挂载、`taskList`/`taskGet` 经页面发出。
- **首页/区**：标题、当前工作台修订、halted/停止时间、归档标志、断线标志、共享预算快照（复用 `budgetText`，含任务步数槽）、刷新、紧急停止/解除停止、可展开模板清单（模板名称/角色/目标）；活动任务按待审→运行→排队→暂停、同级按更新时间排序，终态历史折叠；卡片展示状态、角色/模板、最近 Run 状态/步数/调用、待审数/待对账数/草稿数、任务累计用量（缺失显示不可用，不造零）、最近 Run 错误码摘要、更新时间；空态“还没有受控任务”；列表与详情错误显示固定码 + 可读文案 + 显式「刷新任务」恢复，原始错误文本不渲染。预算/用量/调用/步数/超时只显示数值维度，不显示任何货币金额。
  - 测试：“tasks home lists active and folded history with real usage, budget and safe detail”（含模板清单、`SECRET` sourceRoot 不渲染、仅选中后才 `taskGet`）、“task list and detail errors render code hints and recover only through an explicit reload”。
- **发起**：模板选择（仅声明模板）；按模板 inputs 单选/多选，必填、multiple、行存在（随 Board data 变化实时校验）、每输入 ≤8 行提示；可选标题（输入 maxLength 160、trim 后 ≤160）；仅 `allowRoot:true` 模板显示只读目录输入（maxLength 2048）与独立同意，root 非空未同意不可发；模型目录用 `api.ai({action:'models'})`，仅在打开表单时加载、可重新加载且清空已选路线与两类同意；隐私披露、任务预算/单 Run 默认上限、发起同意；仅显式勾选同意并点击「同意并开始」才发送；请求精确字段 `{action:'taskStart',id,expectedRevision,templateKey,inputs?,provider,model,consent:true,root?,title?,requestId}`，无 grants/actions/limits，带当前 `expectedRevision` 与幂等 `requestId`；提交中 `/正在发起任务…/` 且按钮禁用、第二次点击被忽略；成功后表单关闭、选中新任务、刷新列表/详情并轮询。
  - 错误：`NO_MODEL/UNSUPPORTED/DENIED/CAPACITY/STALE/OVER_BUDGET/UNCERTAIN` 等给固定码 `[CODE]` + 可读中文案 + 下一步提示，不显示 raw error；确定性失败释放请求 ID、`UNCERTAIN` 锁定表单并提示先刷新核对（核对后同表单同 requestId 重用，防重复任务）；失败后刷新任务列表与详情。
  - 测试：“start form validates template inputs, model choice and root consent, then sends the exact consent payload”、“start form shows row-existence errors after the board changes and handles multiple selection”、“multiple selection submits every chosen row id”、“task start is single-flight, selects the new task, polls only while active and stops when idle”、“start errors show readable code hints, refresh state, redact raw errors and lock UNCERTAIN until checked”、“model catalog failure is readable and reload restores the route list without carrying consent”。
- **详情/进展**：目标、角色、模板、路线、暂停原因、计划项（`plan_update` 快照）、每次 Run 的尝试/状态/路线/基础修订/上限（步/调用/token/ms）/调用数/用量/错误码/最终摘要、步骤时间线（步骤号/状态/起止/用量）与工具调用（名称/状态/固定码/起止）、任务累计用量；缺失用量统一经 `usageText`/`usageSummaryText` 显示不可用，不造零、不显示货币。活跃（`queued/running`）时单在途轮询（列表→选中详情），默认 750ms、可注入 `taskPollMs`；无活动任务即清定时器；断线（`snap.issue.code==='DISCONNECTED'`）立即 abort 列表/详情/写/模型请求、清空 busy、冻结写操作并显示断线说明；卸载/切换工作台 abort 在途请求并清定时器；重连后仅重新读取；重载后的 `interrupted/paused/uncertain` 仅展示，无自动继续/重试/提交。
  - 测试：“tasks home lists active and folded history with real usage, budget and safe detail”（详情断言 Run 时间线/计划/用途/预算）、“task start is single-flight, selects the new task, polls only while active and stops when idle”（活动轮询、完成后无 timer）、“polling is single-flight, disconnect aborts in-flight requests and freezes writes, and unmount clears timers”、“reloaded interrupted, paused and uncertain states are shown without automatic resume, retry or approval”（等待窗口内无任何 task* 写 RPC）。
- **草稿与提案审核**：
  - 草稿列表显示固定 `AI 草稿`、kind、当前修订、修订号/字符/摘要；`taskDraft` 分页安全读取（首屏 16000，加载更多 16000 页），`markdown/text/json` 一律作为 React 文本节点/`<pre>` 原样渲染，不解析 markdown/HTML、不使用 `dangerouslySetInnerHTML`、不生成 script/img/iframe；长文本尾部可达；引用草稿在提案内显示前 2000 字符并提示“仅显示前 2000 字符”，可跳到草稿区查看完整分页。
  - 提案显示 summary/reason/baseRevision/状态、operation 列表（新增行/更新字段/状态迁移，表/行/字段）、before→after（旧值预览+原长；新值字面量或草稿引用摘要+内容）、来源 locator（渲染边界二次清洗：剔除任意含 `root`/`receipt` 的键，丢弃绝对路径/UNC/控制字符/超长字符串，`path` 仅留无越界的相对路径，数组递归清洗）、provenance（来源 Run ID + provider/model + `AI 草稿 ·` 状态标签：`等待人工批准（未写入正式数据）`/`提交结果未确认`/`未提交`/`人工批准`/`人工驳回`，不重复叠加 `AI 草稿`）、审批历史（决定/owner/时间/结果修订/错误码/反馈）。
  - 批准：仅 `pending` 且 `baseRevision===boardRevision`、未归档/未 halted/未断线/不忙可用；第一次点击只展开确认区（不发送）列出将提交的变更项数、基础修订、操作清单与单次 `store.edit` 提示，第二次「确认批准并提交」才发送 `taskDecide {proposalId,decision:'approve',expectedRevision,requestId}`；忙时按钮禁用且重复点击被拒；成功后通知“已提交，生成修订 vN”，刷新列表/详情为 committed，按钮消失。
  - 驳回：打开反馈框（可选 textarea，maxLength 2000 + 计数，>2000 禁用确认），确认后发送 `decision:'reject'`，仅非空 feedback 才带 `feedback`，不带 approve 字段；状态变 rejected，按钮消失，通知“已驳回，未写入工作台”。
  - 对账：`committing`/`uncertain` 展示状态与解释（可能已生效/可能以同一 requestId 重发同一请求），仅显示显式「对账」按钮，发送 `decision:'reconcile'`（含 proposalId/expectedRevision/requestId），不发 approve；`stale`（未提交提示）/`committed`/`rejected`/`withdrawn` 不显示批准/驳回/对账按钮并显示“当前状态无可用操作”；旧修订上的 pending 提案标失效并禁用批准，但保留驳回。
  - 错误：approve 收到 `STALE/UNCERTAIN/DENIED` 抛错时显示 `[CODE]` + 可读提示与下一步，不显示 raw error，并刷新列表/详情到相应安全状态（stale/uncertain/pending）。
  - 测试：“drafts are safely paged and pending proposals show diff, draft content, relative locators, provenance and explicit approval”（含脚本/HTML 注入文本、`dangerouslySetInnerHTML` 负断言、root/receipt/绝对路径/UNC 剔除、翻页到尾部、双确认、忙禁用、提交后一次 `taskDecide`）、新增 “text and json drafts render as inert literal text with fixed AI draft labels and no injected HTML”、“reject requires confirmation, caps feedback at 2000 characters and sends no approve fields”、“uncertain and committing proposals explain reconcile, send it explicitly and terminal states expose no actions”、“pending proposal based on an older revision disables approval but allows reject”、“approve STALE, UNCERTAIN and DENIED show readable hints and refresh into safe states”。
- **控制**：
  - 暂停（仅 active，未 halted/归档/忙/断线）、继续（仅 `paused/failed/completed` 且无开放提案、模板/角色仍存在、未 halted/归档/忙/断线；确认提示明确“使用当前定义与当前授权（角色 grants 以当前定义重新校验）、基于当前工作台修订发起新的 Run、不续接先前对话上下文、不自动批准/提交/重试”；发送 `taskResume` 带当时 `boardRevision` 为 `expectedRevision`）、取消（`queued/running/awaiting_review/paused/failed`）、紧急停止（未 halted，任意任务状态可用，确认提示中止全部活动 Run/清空队列/阻止发起继续批准/保留待审提案）、解除停止（仅 halted）。全部两步确认、确认按钮 busy 禁用、成功后刷新列表/详情并给出状态通知；解除停止不会自动继续/重试。
  - 所有写操作仅经 `api.studio` 的既有 `task*` RPC；UI 不直接读写台账/Board/store、不新造旁路。确认区/批准区/驳回区支持 Escape 取消且不发送请求。
  - 测试：“task controls require confirmation, gate by state and send exact pause/resume/cancel payloads”、“emergency stop and enable are explicit confirmations, refresh halted state and never auto-resume”、“archived boards render tasks read-only with every write control disabled”、“Escape cancels control, approve and reject confirmations without sending any request”。
- **i18n/可访问性/安全**：新增中英文成对 key（同一 labels 表成对产出 `studioZh`/`studioEn`）；原生 `button type=button`、`select/input/textarea/fieldset/legend/label`；按钮带任务标题/提案 summary 上下文 `aria-label`（查看任务、暂停/继续/取消、批准/驳回/对账及其确认、草稿预览/加载更多/在草稿区查看），选中态 `aria-pressed`，展开态 `aria-expanded`；错误/操作提示 `role=alert`/`role=status`；确认/审批区 `role=group` 带上下文标签；`<details>/<summary>` 折叠历史；`.wsc-*` 主题样式与现有组件，无新样式框架/外部依赖。
  - 测试：“English locale, contextual aria labels, native controls and status roles remain accessible”（英文文案、上下文 aria、所有 onClick 节点均为原生 button 且 type=button、无 `tabIndex=-1`、无错误态时 alert 为空、表单控件 aria-label）、Escape 测试、XSS/注入测试。
- **能力/文档据实**：`CAPABILITIES.execution` 改为 `uiWired:true`、`scope:'host-and-client-without-desktop-verification'`，`uiNote` 明说任务面板已接线但真实桌面 GUI/真实模型/真机重启未验证；`CAPABILITY_GUIDE`/`ENGINE_GUIDE`、`maker/index.mjs` prompt、`engine/CONTRACT.md`、`host/CONTRACT.md`、`README.md`、`docs/DSHOME-C.md`、`docs/STUDIO-EXECUTION.md` 同步；`schema.test` 断言新能力事实且仍断言旧 `operations` 等未变。未声称桌面/真实模型已验收。
- **组件 + 控制器集成**：`test/studio-tasks/integration.test.mjs` 用真实 `createStudioHost` → 真实 `task*` RPC 校验/路由 → 真实 `kernel`/固定工具/台账/草稿/提案/审批提交（内存存储域 + 确定性 `scriptRunner`，无真实模型）驱动真实 `Tasks` 组件：空态 → 打开表单 → 选择模板/模型/同意 → `taskStart` → 轮询看到待审提案 → Board revision 仍 1 → 两次点击批准 → 仅一次 `taskDecide` 且 `proposalId` 来自台账 → Board revision 2、采购单与状态迁移生效、报告正文与草稿一致、`invocations===1`（审批不再调模型）、历史保留 revision 1/2、UI 显示已提交与 provenance。该测试同时验证 UI 请求负载与后端真实消费一致。

### 测试覆盖清单（`test/studio-tasks`，24 项）

- `integration.test.mjs`（1）：真实 Host/kernel/工具/台账 + UI 端到端。
- `ui.test.mjs`（23）：旧台不显示任务区（Desk 真渲染）、`execution@1` Desk 正向挂载与页面 RPC 路由、任务首页（活动/历史/模板/预算/用量/sourceRoot 不渲染/选中后取详情）、发起校验/root 独立同意/模型重载清同意/精确负载/多选/行消失/单选超限校验、单在途防重复/选中新任务/活动轮询/空闲停、发起错误码与提示/raw 屏蔽/刷新/UNCERTAIN 锁定与核对、模型目录失败与重载、草稿分页与安全渲染/提案 diff/草稿引用/来源清洗/provenance/审批历史/双确认批准/忙禁用/提交后无按钮、驳回确认与 2000 上限/无 approve 字段、committing/uncertain 对账与终态无操作、旧修订 pending 禁批准可驳回、approve STALE/UNCERTAIN/DENIED、暂停/继续（新 Run + 当前定义/授权 + 当前修订）/取消确认与负载、紧急停止/解除停止与不自动续跑、归档全禁写、轮询单在途/断线 abort/冻结/无重试/卸载清 timer、重载 interrupted/paused/uncertain 不自动续跑或批准、英文/aria/原生按钮/role、Escape 取消三类确认不发送、text/json 草稿原样文本无注入、列表与详情错误显式刷新恢复且 raw 不渲染。

## 4. 偏离、限制与未验证项（如实）

- **真实 React 运行时/DOM 组件测试未做**：仓库 `package.json` 无 `react`/`react-dom` 依赖，既有 Studio 客户端测试（`studio-operations/ui.test.mjs`、`studio-client` 等）都用确定性 hooks 运行时；`test/support/runtime.mjs` 只在 rc.5 安装环境加载打包产物里的真实 React 做插件槽位/API 注册，不做 DOM 渲染。因此本轮按既有架构用确定性 hooks 运行时（`test/studio-tasks/runtime.mjs`，实现 state/ref/effect cleanup/订阅读取）驱动**真实组件函数**，并以**真实 Host 控制器/kernel** 做集成；**未在真实 React 18 渲染器/DOM 中验证事件（含 Escape 冒泡）、焦点/键盘、屏幕阅读器、真实样式布局**。Escape 通过组件产出的 `onKeyDown` prop 调用验证，不等价于真实浏览器键盘事件。
- **真实桌面 GUI / profile / 重启 / 真实断网重连未验证**：未安装或切换候选、未重启宿主、未操作桌面、未改 profile/用户台/DSH 核心；真实桌面渲染、真实 profile 加载 client bundle、真实 rc.5 桌面内任务面板、真机重启归一化、真实网络断开/重连时序均未验证（S6/另行授权）。`CAPABILITIES.execution.scope='host-and-client-without-desktop-verification'` 与文档均不声称桌面验收。
- **真实模型未验证**：零真实 provider/model 调用；真实小预算验收未授权未执行；真实 usage 字段完整性、限流、错误码、计费、输出质量、真实模型目录/路由均未验证。`NO_MODEL/ROUTE` 等仅以注入错误/脚本 runner 覆盖 UI 与内核路径。
- **真实存储后端性能/并发/崩溃窗口未验证**：组件集成用内存存储域；rc.5 `sdk-storage.mjs` 只覆盖真实 JSON 存储域小规模写入/读回/冷重开/删除；大台账/大草稿写入性能、真实跨进程多窗口并写、真实崩溃/断电 unknown-state 时序未在桌面环境验证。
- **已接受 P0 限制仍存在**（未在本轮改契约）：resume 用当前定义 grants、无 grants 快照；每任务自定义总预算未持久化；`stopAll` 对已有 pending 提案任务落 `awaiting_review`+halted；approve/reconcile STALE 语义；`project_read` receipt 仅本 Run；孤儿草稿 blob 仅 purge GC；审批历史固定 64 不裁剪。详见 `docs/STUDIO-EXECUTION.md` 的 P0 清单。
- **`test/support` 真实打包运行时探针未改**：本轮未触碰；既有 rc.5 离线探针全部复跑通过（见 §1）。
- **维持既有 1 项 skip**：全量 673 项中 skipped 1（沿用既有跳过项，未新增/未放宽；t-92 亦为 1 skip）。

## 5. 收工状态

- 提交：`250968d5573a0ab7da4dc59c6e28f2192feabff8`（父 `7a28864`）、`9b0a26a306d1bc32122fe3b3c7ef2494357640ec`、本报告提交；本地仅 `main`，未建分支/worktree；未 push，`origin/main` 保持 `e01f47d`。交付时 `git status --porcelain` 为空（报告提交后）、`git diff --check` 退出 0。
- 临时产物：`%TEMP%\t94-*`（测试输出、调试脚本、探针 stdout/stderr）在报告提交前删除；本轮 `package.mjs` 产生的 `%TEMP%\dshome-t16-zS1Qoz`、`%TEMP%\dshome-t16-zvzcEj` 与 rc.5 探针产生的 `%TEMP%\whale-sdk-proof-CdrzDQ` 一并清理；更早轮次或他人的 `t92-*`/旧 `dshome-t*` 目录未触碰。测试自身临时目录（sdk-tasks/sdk-storage 等）由脚本清理。
- 未触碰：`dsh-mind`、DSH 核心、clean 候选、`profiles/desktop`、用户台 `dshome_studio.json`/`dshome_platform.json`。

## 6. Attempt 2 返工：复核拒收项修复与独立探针复跑

- 基线：本地 `main=f2ac2129081f2b430d58ae0fc69654289e33b0a9`（ahead 9 未推、工作树干净、仅 `main`），未回退已有正确改动、未放宽任何既有断言。
- 返工实现提交：`5e3096225c44cd66e4b994de3446393002eaa29d`（`fix(studio): lock UNCERTAIN starts and revoke root consent on change (t-94 attempt 2)`，8 文件 +529/−47）；本报告追补单独提交。本地 `main` 未建分支/worktree、未 push。
- 拒收来源：独立 reviewer-t89 复核 REJECT（`%TEMP%\t94-review\report.md`），2 项确定性阻断（B1 UNCERTAIN 发起锁定可绕过、B2 root 独立同意跨路径沿用）与 5 项非阻断建议。

### 6.1 阻断 B1：UNCERTAIN 发起锁定不可绕过，显式核对后原请求幂等重放

- 位置：`src/dshome/platform/studio/client/tasks.mjs`。
- 锁定：`startUncertain` 为真时，模板/合同输入/标题/root/root 同意/模型/发起同意/重新加载模型/收起表单/顶部发起切换全部 `disabled`；各字段 handler 与 `openStart`、`submitStart`、`loadModels` 均同步检查 `lockedNow()`/`lockedRef` 并直接拒绝，即使事件被直接调用也不会改状态、清 `startUncertain` 或清 `startReq`。`loadModels` 在锁定期直接返回；若目录请求在锁定前已在途，完成时只更新目录列表，不清模型选择/同意/锁定。
- 唯一解锁：仅用户点击「我已核对，刷新任务列表」触发 `checkUncertain()`；该函数先设置 `startChecking`（按钮禁用并显示「正在刷新并核对…」），实际 `await loadList()` 成功且未断开/卸载后才清 `startUncertain`；刷新失败或断线保持锁定与原 `requestId`。`checkFlight` 防重入。成功发起或切换工作台才重置发起状态；字段编辑不再写 `startUncertain:false`。
- 原请求重放：`startReq` 保存 `{key, requestId, base}`；`startKey` 排除服务器状态 `expectedRevision`。显式核对后若表单未改动，即使核对期间 Board 修订已前进，也发送原 `stored.base`（含原 `expectedRevision`）与原 `requestId`，由 Host 既有回执先于修订检查重放并返回原任务；不创建第二个任务、不再次调用模型。若用户核对后主动改动表单，才按新表单生成新请求。
- 新增回归：
  - `test/studio-tasks/ui.test.mjs` “UNCERTAIN start locks every field, close/reopen and model reload until explicit verification, then replays the original request”：断言所有控件禁用；对模板/输入/标题/root/两类同意/模型调用 `change`、点击重新加载模型/收起/顶部发起均被拒；目录 `aiCalls` 不增加、表单值保持原样、无第二次 `taskStart`；修改 `board.revision=2` 后显式核对解锁，再提交的请求与首次 `deepEqual`（同 `requestId`、同 `expectedRevision:1`）。
  - `test/studio-tasks/integration.test.mjs` “Studio UNCERTAIN start keeps the form, model route and requestId locked, and explicit verification replays the real Host receipt without a duplicate task”：真实 `createStudioHost` + 真实 kernel/台账/存储域；首次 `taskStart` 由 Host 实际创建任务后模拟响应丢失抛 `UNCERTAIN`。随后尝试改标题/模板/模型/同意、重载模型、关闭重开均被拒且无第二次调用；显式核对后重发同一 `requestId` 与原请求体，真实 Host 回执重放，`taskList` 任务数保持 1、Run 数 1、脚本 runner 仅调用 1 次。
- 独立评审探针复跑（未改探针文件，仅以本仓库当前代码运行 `node %TEMP%\t94-review\probe.mjs` 与 `probe-host.mjs`，均 exit 0）：`probe.mjs` 的 `uncertainEdit`：`lockedDisabled:true, afterEditDisabled:true, startCount:1`（无第二次请求）；`uncertainClose`：`closeFound:true, closeDisabled:true, reopenSubmitDisabled:true, startCount:1`；`probe-host.mjs`：`locked:true, afterEditDisabled:true, tasksAfterUncertain:1, tasksAfterSecond:1, startCount:1, taskTitles:["制定补货计划"]`。修复前同一探针为 `afterEditDisabled:false/startCount:2/tasksAfterUncertain:1→2`。

### 6.2 阻断 B2：root 文本任何变化即撤销独立同意

- `root` 输入 `onChange` 现在无条件 `setAccount({ root: value, rootConsent: false })`（含清空；非空也不沿用旧同意）；root 同意勾选 handler 要求 `rootValue` 非空且锁定/忙碌时拒绝；提交 payload 仍只带单个 `consent:true` 与 `root`。`root` 变化同时清 `startReq`（新目录新请求）。
- 新增 UI 回归 “changing or clearing the authorized root revokes prior root consent and requires consent for the new directory”：目录 A 勾选后改目录 B → root 同意清空且提交禁用、通用模型同意保留；清空 root → 同意框 unchecked 且 disabled；重新输入目录 B → 仍需重新勾选；对新目录重新勾选后才可提交，实测 payload `root:'C:\\Authorized\\Two', consent:true` 且无 `rootConsent` 字段。
- 独立探针复跑：`rootConsentCarry: { beforeDisabled:false, afterDisabled:true, rootConsentStillChecked:false }`（修复前 `afterDisabled:false, rootConsentStillChecked:true` 并发送 B+consent）。

### 6.3 非阻断建议逐项处置

1. **列表/详情修订与安全标志取一致/保守值**：`boardRevision` 取 `listData.boardRevision`、`detailData.boardRevision`、`board.revision` 中最大安全非负整数；`archived` 为列表/详情/当前 Board 任一为真；`halted` 为列表或详情任一为真（宁可短暂禁用，不让较旧快照重新启用写按钮）。新增 UI 回归：“approval uses the highest board revision across list and detail snapshots”（列表 v1、详情 v2 → 显示 `工作台修订 · v2`、基于 v1 的 pending 提案批准按钮禁用而驳回仍可用）与 “halted reported only by the detail snapshot keeps resume and halt controls disabled”（列表 `halted:false`、详情 `halted:true` → 继续与紧急停止禁用）。
2. **确认按钮视觉禁用纳入断线/归档**：`renderConfirm` 的确认按钮 `disabled = writesBlocked || linkLost || archived`（`writesBlocked` 已含 busy/归档/断线）；`performControl` 的同步写边界保留。新增 UI 回归：“control confirmation buttons disable on disconnect and archive without sending any write”（暂停确认展开后断开 → 确认按钮 disabled 且点击不发 `taskPause`；继续确认展开后 `setBoard(archived)` → 确认按钮 disabled 且不发任何 task 写请求）。
3. **草稿预览失败可重试、成功清旧 issue**：`DraftContent` 增加 `retryTick`，首屏读取失败（`status:'error'`）显示显式「重试读取草稿」按钮（带名称上下文 `aria-label`），点击后重试同一 `taskDraft`（同草稿/修订/offset）；`loadMore` 成功时清 `issue:null`；加载更多失败保留文本并用原「加载下一页草稿」按钮显式重试。中英文新增成对 key `TaskDraftRetry`（以及核对中的 `TaskStartChecking`）。新增 UI 回归：“draft preview retries a failed first page and clears the old error after a successful load more”（首屏首次失败 → `[UNAVAILABLE]` 且 raw 不渲染 → 重试成功清 alert；加载更多首次失败 → alert、按钮仍在 → 再次点击成功追加尾部、alert 清除并显示已到末尾；实测 offset 0 调用 2 次、offset 16000 调用 2 次）。注意：草稿加载更多失败后的重试入口沿用已有「加载下一页草稿」按钮（显式点击，不自动重试）。
4. **CAPABILITY_GUIDE 恢复安全事实且保持在 maker 默认 4000 切片内**：`engine/capabilities.mjs` 的 execution 已接线行改为 `propose-only（不自动审批/提交/重试，无后台；正式写入须 owner 批准），无货币`；同时压缩同段 execution 扩展与接线句的冗词（未删除任何事实：extensions 门槛、roles/tasks 数量、字段白名单/上限、limits、禁止字段、hostWired/runtimeSupported/uiWired/scope/仅 execution@1 台/真实桌面 GUI+真实模型未验证等均保留）。实测 `CAPABILITY_GUIDE.length=1992`、`ENGINE_GUIDE.length=4879`；execution 已接线行结束于 3952，`自由图形` 起于 3953，`canvas` 起于 3989（`ENGINE_GUIDE.slice(0,4000)` 含完整 `canvas`）。`test/studio-execution/schema.test.mjs` 增断言：4 条安全事实同时存在于 `CAPABILITY_GUIDE` 与默认 4000 字符切片，且切片含 `canvas`；`test/studio-maker/maker.test.mjs` 既有 `/canvas/` 断言原样通过。
5. **t-93 脏树不可逐字节对照**：评审报告确认原 `agent-12` 未提交脏工作树已不存在，attempt 2 也未再见到该脏树，无法逐字节比对“全部保留”。可核实事实：attempt 1 的三提交链完整，t-93 判据所列 S5 文件/测试均在提交中且 attempt 2 全量测试通过；本报告不声称已做逐字节对照。

### 6.4 Attempt 2 实测验证（2026-12-25）

Node：`E:\DeepSeek_Harness_Desktop\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`（v24.22.3）。

| 验证 | 命令 | 实测结果 | 退出码 |
|---|---|---|---|
| 全量确定性测试 | `node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"` | **tests 680 / pass 679 / fail 0 / cancelled 0 / skipped 1 / todo 0**（attempt 1 为 673；净增 7：UI +6、真实 Host 集成 +1；既有 1 项 skip 保留） | 0 |
| execution 单测 | `node --test "test/studio-execution/*.test.mjs"` | **tests 87 / pass 87 / fail 0 / skipped 0** | 0 |
| 任务面板单测 | `node --test "test/studio-tasks/*.test.mjs"` | **tests 31 / pass 31 / fail 0 / skipped 0**（集成 2 + UI 29；attempt 1 为 24） | 0 |
| execution+maker+tasks 联合 | `node --test test/studio-execution/*.test.mjs test/studio-maker/*.test.mjs test/studio-tasks/*.test.mjs` | **tests 152 / pass 152 / fail 0 / skipped 0** | 0 |
| 打包一致性/隔离挂载 | `node test/dshome/entry/package.mjs` | tests 1 / pass 1 / fail 0；`identical:true`；`index.js cddd3f0ec09a94ef30c46d6cbf92bdb38411a74f3a0dfdcb255798b1e05a4132`、`client.js 725ed14eef0d182bf1b4205e1a54500281d8b4dc7d666d93b02b0b9db6452221`、`package.json f06ba898c6f41162dd6947753f9a97b28614b047369fc0e0199ec95f4e1ab772` | 0 |
| rc.5 离线探针：任务适配器 | `test/studio-execution/sdk-proof.mjs` | 3 条 PASS | 0 |
| rc.5 离线探针：Host 任务端到端 | `test/studio-execution/sdk-tasks.mjs` | 1 条 PASS（真实 AgentLoop→kernel→台账/草稿→单次 `store.edit`；重载空闲） | 0 |
| rc.5 真实存储域探针 | `test/studio-execution/sdk-storage.mjs` | 2 条 PASS | 0 |
| rc.5 既有 Agent 探针 | `test/studio-agent/sdk-proof.mjs` | 7 条 PASS | 0 |
| rc.5 既有 Hostproof | `test/studio-hostproof/run.mjs` | 12 条 PASS | 0 |
| 独立评审探针复跑 | `node %TEMP%\t94-review\probe.mjs`；`probe-host.mjs` | exit 0；输出见 §6.1/§6.2（B1/B2 均不再复现） | 0 / 0 |
| 空白/EOF 检查 | `git diff --check` | 无输出 | 0 |

rc.5 探针环境同 §1：`ELECTRON_RUN_AS_NODE=1`、`DSH_NODE_EXECUTABLE=E:\DeepSeek_Harness_Desktop\DeepSeek Harness.exe`、`DSH_SDK_ROOT=$env:DSH_INSTALL_DIR`，`Start-Process -Wait` 捕获 stdout/stderr 与退出码；在 attempt 2 全部代码改动（含 capabilities.mjs 压缩）之后运行。

### 6.5 Attempt 2 文档、提交与收工

- 文档同步：`docs/STUDIO-EXECUTION.md` S5 首页与发起/草稿段补记 UNCERTAIN 锁定与原请求重放、root 任意变化撤销同意、修订取最大/归档停止取并、确认按钮断线归档禁用、草稿首屏失败重试与加载更多清旧错误；`docs/DSHOME-C.md` 任务面板段同步上述用户可见行为；本报告追补 §6。未改已批准契约结构、未改 `CAPABILITY_GUIDE` 既有对外事实类别、未删/放宽安全断言。
- 提交链（本地 `main`，`origin/main` 保持 `e01f47d` 未推）：`7a28864` → `250968d` → `9b0a26a` → `f2ac212` → `5e30962`（attempt 2 实现）→ 本报告追补提交；ahead 11。
- 临时物：attempt 2 仅产生 `%TEMP%\t94-attempt2-probe`、`%TEMP%\t94-attempt2-full.txt`、`%TEMP%\t94-attempt2-count.txt`、`%TEMP%\t94-debug.mjs`、`package.mjs` 的 `%TEMP%\dshome-t16-tUUy1H`，均已删除；未触碰评审证据 `%TEMP%\t94-review` 或更早的 `t92-*`/旧 `dshome-t*`。rc.5 探针无新增 `whale-sdk-proof-*` 残留。
- 未验证边界与 attempt 1 相同且未变：真实 React/DOM、真实桌面 GUI/profile、重启/真断网重连、真实模型/计费/限流/质量、真实存储后端大台账性能/并发/崩溃窗口均未验证；确定性 hooks 运行时+真实 Host 控制器集成不等于真实桌面验收。

## 7. Attempt 3 返工：断线中止在途发起锁定、核对竞态与实测验证

- 基线：本地 `main=7a6d1a81d4076e3e49fe6bca4c16bc2ff251cfda`（ahead 11 未推、仅 `main`、工作树干净）；保留 attempt 2 已通过复核的显式 UNCERTAIN 锁、root 同意复位与 5 项非阻断修复，未回退/未放宽既有断言。
- 返工实现提交：`bea7c59b36d3c5955d4a357abb15b58ee086a6cc`（`fix(studio): lock ambiguous starts across disconnect and scope verification (t-94 attempt 3)`，5 文件 +466/−24）；本报告追补单独提交。仅本地 `main`，未建分支/worktree、未 push。

### 7.1 阻断 B1 残留：断线/传输中止/非确定性失败保持发起锁定与原请求

- 位置：`src/dshome/platform/studio/client/tasks.mjs` 的 `submitStart` / `write` / 断线 effect。
- 修复：
  - `write` 因断线 abort 或因 `linkRef.current` 捕获为 `{ok:false,aborted:true}` 时，`submitStart` 不再静默丢弃：只要未卸载（`disposed.current===false`），保留 `startReq.current = stored` 并置 `startUncertain:true`，断线重连后仍显示未确认提示与全部控件锁定，须显式核对后才能重放原请求。仅组件卸载丢弃本地状态且不写回/不泄漏锁；卸载后即使底层请求才 resolve/reject 也不会 setState。
  - `outcome.error` 改为默认关闭白名单：仅明确在创建前拒绝的确定性码 `STALE/INVALID/DENIED/CANCELLED/CAPACITY/NO_MODEL/ROUTE/UNSUPPORTED/OVER_BUDGET` 释放 `startReq.current`；`UNCERTAIN/UNAVAILABLE/FAILED/TIMEOUT`/未知码/无明确 host code 等一律保留原请求并置 `startUncertain:true`。
  - `ok:true` 但缺 `task.id` 同样不当作未创建：保留原请求、置 `startUncertain:true` 并显示 `[INVALID]`。
  - 核对解锁路径不回退：仍仅用户显式点击「我已核对，刷新任务列表」且刷新成功才清 `startUncertain`；核对后未改表单以原 `requestId` + 原 body（含原 `expectedRevision`）重放，由 Host 回执幂等返回原任务；核对后主动改字段才生成新请求。
- 新增回归：
  - `test/studio-tasks/ui.test.mjs` “disconnect during an in-flight start keeps the original requestId locked and replays one accepted task after explicit verification”：mock 服务端已接受（tasks=1）后请求挂起等 abort；`DISCONNECTED` → 断线 effect abort → 重连后 `发起结果未确认` 仍显示，模板/模型/标题/同意/收起/重载/顶部发起/提交全部 disabled；直接 `change`/`click` 绕过尝试全拒（目录 `aiCalls` 不增、标题与模板保持、无第二次 `taskStart`）；显式核对后解锁，第二次 `taskStart` 与首次 `deepEqual`（同 `requestId`、同 body），tasks 保持 1。
  - `test/studio-tasks/ui.test.mjs` “ambiguous transport start failures lock the request and retry with a new id only after checking an edited form”：依次注入 `UNAVAILABLE/FAILED/TIMEOUT/UNKNOWN_TRANSPORT` 错误，逐一断言仍锁定、raw error 不渲染、直接改字段被拒、无新请求；每次显式核对成功后才解锁；核对后改标题再提交才用新 id（4 个不确定请求 id 互不复用）。
  - 既有确定性错误用例扩充 `INVALID/ROUTE/CANCELLED`（与 `NO_MODEL/UNSUPPORTED/DENIED/CAPACITY/OVER_BUDGET/STALE` 共 9 个）——均显示固定码与提示且释放请求 id。
  - `test/studio-tasks/integration.test.mjs` “real Host accepted start then client disconnect keeps the request locked and replays the receipt without a second task or runner invocation”：真实 `createStudioHost` + 真实 kernel/台账/存储域与 `scriptRunner`；首个 `taskStart` 先由真实 Host 接受创建 1 个任务，再由客户端断线 abort；重连后断言任务仍 1、全部控件 disabled、绕过尝试被拒、无模型目录重载、`api.calls` 仅 1 次 `taskStart`；显式核对后原 `requestId`/原 body 重放，真实 Host 回执重放，`taskList` 任务数保持 1（同 id）、`taskGet.task.runs.length===1`、脚本 runner `invocations===1`。
- 独立评审原探针复跑（未改探针，均 exit 0，输出存 `%TEMP%\t94-attempt3\` 后清理）：
  - `probe-disconnect.mjs`：`afterDisconnect.uncertainAlert:true`；`afterReconnect.titleDisabled:true, submitDisabled:true, uncertainAlert:true`；`afterEdit.title:"" , submitDisabled:true`；`startCount:1`、`tasksOnServerAfter:1`（修复前 `startCount:2, secondId≠firstId`）。
  - `probe-disconnect-host.mjs`：`afterDisconnect:{tasks:1, uncertainAlert:true}`；`afterReconnect:{tasks:1, titleDisabled:true, submitDisabled:true}`；`afterEdit:{title:"", submitDisabled:true}`；`startCount:1`、`tasksFinal:1`、`titles:["制定补货计划"]`（修复前 `tasksFinal:2` 多出 `"changed after reconnect"`）。
  - `probe.mjs`：`rootConsentCarry` 仍为 `afterDisabled:true/rootConsentStillChecked:false`；`uncertainEdit` `lockedDisabled:true/afterEditDisabled:true/startCount:1`；`uncertainClose` `closeDisabled:true/reopenSubmitDisabled:true/startCount:1`。
  - `probe-host.mjs`：`locked:true, afterEditDisabled:true, tasksAfterUncertain:1, tasksAfterSecond:1, startCount:1, taskTitles:["制定补货计划"]`。
  - `probe-attempt2.mjs`：`realHostRevisionDrift` `sameId:true/secondExpectedRevision:1/sameBody:true/finalTasks:1/invocations:1`；`checkFailure` `afterFail:{submitDisabled:true,alert:true,stillUncertain:true}` 后 `afterSuccess.submitDisabled:false`、`sameId:true`；`editAfterCheck.sameId:false/secondTitle:"new title after check"`；`rootConsent` 各步仍按目录变化清空同意、重新勾选才可用。

### 7.2 非阻断逐项

1. **核对遇到在途列表不静默失效**：`loadList` 每次单飞创建 `listFlightDone` promise（`finally` 无条件结算）；`checkUncertain` 先等待在途列表落定（最多 8 次观察，若仍被占用则不并行、不错误解锁），再发起自己的全新 `loadList`；只有全新读取成功才解锁，期间 `startChecking` 保持并显示进度。新增 UI 回归 “explicit verification waits for an in-flight list poll and only unlocks after a fresh successful read”：手动刷新持有列表请求时点击核对 → 显示 `progress[aria-label="正在刷新并核对…"]`、提交仍禁用、列表调用数不增加；放行在途刷新后核对再发一次新列表（调用数 +2 总）、成功后才解锁且进度清除。
2. **核对跨工作台竞态**：新增 `boardIdLive`（渲染即更新当前 board.id）、`boardGen`（切台 effect 体与 cleanup 递增）与 `checkFlight` 令牌对象；`checkUncertain` 在每个 `await` 前后校验 `!disposed && !linkLost && 同 boardId && 同 generation`，`finally` 仅当令牌仍是自己时才清 `checkFlight`，仅当仍同一 board/generation 且未卸载时才清 `startChecking`；切换工作台时 effect 重置 `checkFlight` 与发起状态，旧核对不能清掉新 board 的锁或核对态。新增 UI 回归 “an old board check settling after a board switch never unlocks the new board”：旧台显式核对持有 taskList，切到新台后发起得到 UNCERTAIN 锁，再放行旧台核对；断言新台仍显示未确认提示、提交与标题仍 disabled、新台自身只发过 1 次 `taskStart`。
3. **`archived`/`halted` 保守快照的恢复**：文档明确该 OR 保守禁写在无活动轮询时可能延续至下一次显式「刷新任务」/重选任务/重连成功读取后按新快照重算（`docs/STUDIO-EXECUTION.md` S5 首页段与 `docs/DSHOME-C.md` 任务面板段）；新增 UI 回归 “stale halted list state re-evaluates after an explicit successful refresh”：列表先报 `halted:true` → 发起禁用/解除停止可用；置 `halted:false` 后点击刷新 → 停止标志消失、发起启用、解除停止禁用。
4. **锁定前在途模型目录完成不改状态**：`loadModels` 的 `.then/.catch` 改为函数式状态更新读取最新 `current.startUncertain`；若已完成锁定则 `.then/.catch` 直接返回当前状态（不替换目录、不清/改 `modelIndex`、不改 `modelsIssue` 或同意），`finally` 仅清 `modelsBusy`。新增 UI 回归 “a model catalog reload that finishes after a start becomes UNCERTAIN leaves the lock, route and consent untouched”：在同一渲染帧先点「重新加载模型」（目录请求被 gate 持有）再点提交触发 UNCERTAIN；锁出现后放行目录返回 `Model Z`；断言锁定仍在、仍显示/保留原 `Model A` 与选择索引、同意仍勾选、目录与标题未被替换、仅 1 次 `taskStart`。

### 7.3 Attempt 3 实测验证（2026-12-25）

Node：`C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.22.3）；rc.5 探针用 `ELECTRON_RUN_AS_NODE=1`、`DSH_NODE_EXECUTABLE=E:\DeepSeek_Harness_Desktop\DeepSeek Harness.exe`、`DSH_SDK_ROOT=$env:DSH_INSTALL_DIR`（Electron run-as-node 读 asar），`Start-Process -Wait` 捕获 stdout/stderr 与退出码。

| 验证 | 命令 | 实测结果 | 退出码 |
|---|---|---|---|
| execution+tasks+agent 单测 | `node --test "test/studio-execution/*.test.mjs" "test/studio-tasks/*.test.mjs" "test/studio-agent/*.test.mjs"` | **tests 190 / pass 190 / fail 0 / skipped 0**（execution 87 + tasks 38[UI 35 + 集成 3] + agent 65） | 0 |
| 全量确定性测试 | `node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"` | **tests 687 / pass 686 / fail 0 / cancelled 0 / skipped 1 / todo 0**（attempt 2 为 680；净增 7：UI +6、真实 Host 集成 +1；既有 1 项 skip 保留） | 0 |
| 打包一致性/隔离挂载 | `node test/dshome/entry/package.mjs` | tests 1 / pass 1 / fail 0；`identical:true`；`index.js cddd3f0ec09a94ef30c46d6cbf92bdb38411a74f3a0dfdcb255798b1e05a4132`、`client.js 2e3d2e6f5b81069402288e0cbe019f877fd81a69179e479bd9544e69b1b2a682`、`package.json f06ba898c6f41162dd6947753f9a97b28614b047369fc0e0199ec95f4e1ab772` | 0 |
| rc.5 离线探针：任务适配器 | `test/studio-execution/sdk-proof.mjs` | 3 PASS / 0 FAIL | 0 |
| rc.5 离线探针：Host 任务端到端 | `test/studio-execution/sdk-tasks.mjs` | 1 PASS / 0 FAIL（真实 AgentLoop→kernel 工具→台账/草稿→单次 `store.edit`；重载空闲） | 0 |
| rc.5 真实存储域探针 | `test/studio-execution/sdk-storage.mjs` | 2 PASS / 0 FAIL | 0 |
| rc.5 既有 Agent 探针 | `test/studio-agent/sdk-proof.mjs` | 7 PASS / 0 FAIL | 0 |
| rc.5 既有 Hostproof | `test/studio-hostproof/run.mjs` | 12 PASS / 0 FAIL | 0 |
| 独立评审五组探针复跑 | `probe.mjs`、`probe-host.mjs`、`probe-attempt2.mjs`、`probe-disconnect.mjs`、`probe-disconnect-host.mjs` | 均 exit 0，关键字段见 §7.1（断线探针 `startCount:1`、`tasksFinal:1`） | 0（×5） |
| 空白/EOF 检查 | `git diff --check` | 无输出 | 0 |

### 7.4 Attempt 3 文档、提交与收工

- 文档同步：`docs/STUDIO-EXECUTION.md` S5 首页与发起段补记断线/传输中止/非确定性失败锁定、确定性拒绝白名单、`loadModels` 锁后完成不改状态、显式核对等待在途列表且限同一 board/generation、以及 archived/halted 保守快照经刷新/重选/重连重算；`docs/DSHOME-C.md` 任务面板段同步用户可见行为；本报告追补 §7。未改已批准契约结构、未新增宿主字段、未删/放宽安全断言。
- 提交链（本地 `main`，`origin/main` 保持 `e01f47d7f92dcabc633a3bc3310d91891f3a8da3` 未推）：`7a28864` → `250968d` → `9b0a26a` → `f2ac212` → `5e30962` → `7a6d1a8` → `bea7c59`（attempt 3 实现）→ 本报告追补提交；ahead 13。
- 临时物：本轮仅产生 `%TEMP%\t94-attempt3`（测试输出、探针 stdout/stderr、调试脚本）与 `package.mjs` 的 `%TEMP%\dshome-t16-f0tKHv`，报告提交前均已删除；rc.5 探针无新增 `whale-sdk-proof-*` 残留；未触碰评审证据 `%TEMP%\t94-review` 或更早 `t92-*`/旧 `dshome-t*`。
- 未触碰：`dsh-mind`、DSH 核心、clean 候选、`profiles/desktop`、用户台 `dshome_studio.json`/`dshome_platform.json`；未装/切候选、未重启、未调用真实模型、未操作桌面 UI。
- 未验证边界（如实）：真实 React/DOM 渲染与键盘/屏幕阅读器、真实桌面 GUI/profile 加载、真机重启、真实断网重连（本轮为确定性 abort/断线与真实 Host 控制器故障注入）、真实模型/计费/限流/输出质量、真实存储后端大台账性能/并发/崩溃窗口均**未验证**；确定性 hooks 运行时 + 真实 Host 控制器集成不等于真实桌面验收。
