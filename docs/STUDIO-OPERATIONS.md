# Studio 声明式 AI 作业、用量预算与显式武装触发（S4 实施记录）

状态：在独立工作树/分支 `feat/studio-operations-s4` 实现，基线为 `feat/studio-operations-t79@4d551e2`（t-79 fix2 源码，未改写旧提交）。本轮未安装/切换桌面、未重启、未推送、未调用任何真实或付费模型；全部测试使用确定性 fake LLM/脚本化 Agent。桌面保持已安装的 fix2。方案来源：t-78 方案文档 `d_eaadbed2_9a659194` 与 t-81 任务判据。

## 范围（已实现）

### S0–S3（保留并回归）

- **S0 能力清单单一来源**：`engine/capabilities.mjs` 继续是 `CAPABILITIES`、`CAPABILITY_GUIDE`、`OPERATION_LIMITS` 的唯一来源；`ENGINE_GUIDE`、schema、Host 与制作助手 `workbench_capabilities` 引用它。本轮更新 `scheduling`（`supported:true`、`triggers:['edit','interval']`、`editTrigger/intervalTrigger`、`intervalSecondsMin:60/Max:3600`、`armMode:'explicit-owner-consent-memory-only'`、`autoArm:false`、`persistentArming:false`、`autoResume:false`、`background:false`、`autoSubmit:false`）；`operations.triggers:true`、`operations.triggerArming:'explicit-owner-only-memory-peer-bound'`；`unsupported` 移除 `triggers`/`edit-or-interval-triggered-runs`，仍明确列出后台常驻、自动武装/持久武装/自动恢复、自动审批、自动提交、自动重试、工具调用、定义内模型/凭据、持久运行台账、新建记录/跨表写入、脚本/URL。
- **制作助手诚实反馈**：`workbench_capabilities`、`workbench_ask(kind:capability_gap,gaps)`、Host Job/UI 缺口传递继续工作；提示词已改为教模型生成合法 `operations@1` 与 `triggers`（edit/interval），并明确显式武装、只提案、人工确认，仍对自动提交/自动审批、后台常驻、持久化武装/台账、工具调用、新建/跨表写回报告 `capability_gap`，不得用台账冒充。脚本化 Agent 测试验证可生成含 triggers 的草案并另行诚实报告自动提交缺口。
- **S1 定义 schema + 纯校验**：`operations@1` 的 operations/视图 operations 规则保持；新增 `triggers` 声明与严格校验（见下）。旧纯 v3、未知扩展/版本 fail-closed 与 approval 仅 `required` 不变。引擎仍纯同步、无 I/O、无模型调用。
- **S2 Host 执行器 + 内存提案台账**：手动 `operationStart/operationBatch/operationPoll/operationStop/operationDiscard/operationConfirm/operationList` 与既有队列/并发/容量/超时/TTL/UNCERTAIN 回执/在途确认锁安全边界保持；本轮接入共享模型预算与 usage 快照/事件。`operationConfirm` 经既有 store edit 原子写回，确认/幂等/重放返回当前最新 Board。
- **S3 客户端 UI/i18n**：Operations 面板保持披露/模型选择/同意/diff/确认/丢弃/停止与确认在途锁；本轮补充用量、预算、触发器和失败码可见性。

### A. 用量计量与共享硬预算（S4 前置）

- **Provider usage 捕获**：`platform/ai/llm.mjs` 不再丢弃 `case 'usage'`：每个流最多接受一个 usage chunk，保留 provider 上报的 `inputTokens/outputTokens/totalTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens`；不保留 reasoning 文本或 raw usage。`completeTextDetailed` 返回 `{text,usage}`，旧 `completeText` 仍返回字符串以兼容既有调用；`normalizeUsage` 对缺失/非法/部分字段不编造数字，缺失即 `{available:false}`。未声称可计算费用，因此 UI 展示 token/次数而不展示虚构费用。
- **Operations 透出**：每个真实 completion 的归一化 usage 写入 `Run.usage` 并追加 `{status:'usage',usage}` 事件；`operationList` 返回 `{runs,budget}`。Provider 不返回 usage 时明确 `{available:false}`；运行中尚未返回为 `null`（UI 显示等待），终态无 usage 为 `available:false`。Provider 异常/错误仍只保留固定脱敏码。
- **共享预算模块**：新增 `engine/budget.mjs`，由 `createStudioHost(ctx,{budget})` 创建一个 Host 级实例并共享给 operations、triggers、maker/Host Jobs。保守默认：`maxCallsPerHour:120`、`maxMakerStepsPerHour:60`、`maxTokensPerHour:1000000`、`maxTokensPerCall:16384`、`maxActiveCalls:4`；可配置但只接受已知键的安全非负/正整数，运行时请求不能修改/绕过。保留既有 `operations` 队列/并发/每小时运行/输出字符预算与 `maxSteps:24`。
- **同步预扣与结算**：每次真实模型调用前在同一个无 `await` 临界段 `reserve(kind,arm?)` 扣调用/步数、arm 次数/token 预算与 `maxTokensPerCall` 的 token 预留；实际启动前 `start()` 取活动并发名额，拒绝固定 `OVER_BUDGET`（次数/token/arm）或 `CAPACITY`（并发），不进入 provider。成功返回 completion 消耗调用/步数，按实际 provider usage 结算 token（未上报则 0 token 且 unavailable）；实际 token 超过上限时该 run 失败 `OVER_BUDGET` 且不产生提案。未开始调用的失败/取消（排队取消、路由失败、并发拒绝）全额退还预扣；已开始但未返回可结算 completion 的失败/取消/超时释放并发并退还调用/token 预留；错误但已上报可用 usage 的调用按实际 token 结算。手动/批量、触发器入队与制作助手每个模型 step/provider 重试共用该预算；超限不自动重试。
- **制作助手每步用量**：`agent/index.mjs` 在 `agent/pre-step` 为每个模型步预扣，`assistant/message` 记录成功步 usage，`assistant/attempt` 记录失败/重试尝试 usage；`agent/request-error` 仅在代理决定重试时再预扣一次。预算/并发拒绝在派发前发生，映射为 `AGENT_OVER_BUDGET`/`AGENT_CAPACITY`（固定 `[WH-A-BUDGET]`/`[WH-A-CAPACITY]`），Host Job `status=failed`、`errorCode=OVER_BUDGET|CAPACITY`。Job 快照含 `usage:{available,calls:[{step?,attempt?,usage}],unavailableCalls,totals}` 与 `budget` 及 `errorCode`；`runMaker` 将共享 budget/onUsage 传给隔离 Agent，不改变旧 `runMaker` 返回形状。
- **UI/观测**：Operations 面板显示 Host 预算摘要（调用/制作步数/token 已用、剩余、预留、并发）、每次运行 usage（可用时输入/输出/缓存/推理/合计，缺省 unavailable，等待中 pending）和固定错误码；制作助手进度页与审查页显示本次/累计 usage、逐步/重试调用明细、unavailable 次数与预算。制作工具调用未完成时进度事件带固定脱敏码，Host 日志显示 `<工具名>未完成 [CODE]`；最终未完成使用 `[WH-A-TOOL-INCOMPLETE]`，不泄异常文本、栈或密钥。

### B. S4 显式武装 edit/interval 触发器（只提案）

- **Schema**：`operations@1` 下可选 `triggers:[{key,label?,operation,on}]`，最多 16 项、key 唯一且规则同引擎；`operation` 必须引用已声明作业（其 table 即绑定表）。`on` 仅允许：
  - `{type:'edit',field,to?}`：`field` 必须是该作业同表的可写原始字段（排除公式/只读/`_id`）；给出 `to` 时必须符合字段类型/枚举/范围/日期等约束；省略 `to` 表示触及该字段所在行。edit 不允许 `seconds`。
  - `{type:'interval',seconds}`：`seconds` 为 60–3600 的整数；interval 不允许 `field`/`to`。
  未知键、`manual` 类型、凭据/模型/脚本/URL 字段一律拒绝；无 operations@1 的 triggers 拒绝；旧纯 v3 定义不变。`approval` 仅 `required`。
- **Portable/Store**：导出/导入保留 triggers/operations/extensions，不携带数据、provider/model、凭据、武装状态、运行台账/记录；definition 中的 `armed`/`runs` 等非白名单键、未知触发类型/字段、凭据/模型字段被 schema 拒绝；未知扩展/版本仍 `EXTENSION`；`composeDefinitions` 明确拒绝含 operations/triggers 的定义不静默丢；`addInputViews` 保留声明；旧台升级不产生 operations/triggers；导入不自动武装。
- **Host RPC**（均 owner-only 经 controller，请求白名单见 `host/requests.mjs`）：
  - `triggerArm {id,expectedRevision,trigger,provider,model,consent:true,budget:{maxCalls,maxTokens}}` → `{trigger:ArmedSnapshot,budget}`。核验台修订/未归档/触发器声明/route 目录与 `authorizeModel`/显式 consent/预算为正且不超过 Host 上限；同 peer/台/trigger 重复武装拒绝；武装不调用模型、不改 Board。
  - `triggerStatus {id?}` → `{armed:ArmedSnapshot[],budget,pending:{[boardId]:proposedCount}}`，仅当前 peer 存活武装；`triggerDisarm {triggerId}` 或 `{id,all:true}` → 同形状态；撤防取消该 trigger/该台当前 peer 的活跃 trigger run，普通手动 run 不受影响。
  - `ArmedSnapshot` 含 `triggerId,boardId,trigger,operation,table,provider,model,armedAt,condition,nextAt?,lastTriggeredAt?,lastSkip?,lastRun?,budget{maxCalls,maxTokens,callsUsed,callsReserved,tokensUsed,tokensReserved,remainingCalls,remainingTokens}`。
- **状态与生命周期**：武装仅内存、绑定发起 peer/AbortSignal 与 owner 回调；peer abort/revoke、owner 降权、归档/彻底删除、Host dispose/unload/重启即自动撤防，不自动恢复；`triggerTick()` 为内部受控时钟钩子（monitor 自动调用，测试可用 fake clock），不是客户端 RPC。
- **Edit 触发**：仅在成功 `edit` 或 `operationConfirm` 提交后同步检查（幂等重放/不成功/不回执确认不触发）；必须实际触及 `trigger.on.field`（edit/transition 的字段、run 动作 effects 字段或 add 的值字段）且提交后的目标行字段等于 `to`；同一 Board 修订/同一提交对同一 trigger 至多一次（重复 requestId 重放不重复触发）。命中后只按当前 board 通过同一 `checkAdmission` + 同步预算预扣 + `commitRuns` 入队普通 trigger run；容量/预算不足只记录 arm 的 `lastSkip.code` 并跳过，不报错中断手动写入、不自动重试。定义变更使 arm 条件失效时自动撤防。
- **Interval 触发**：到期时重新读取最新未归档 Board，校验 trigger 定义未变；只对同表满足 `operation.when` 且该 trigger 无活跃运行的行，在容量/小时/共享预算允许的房间内同步入队；不足容量/预算记录 `lastSkip`，不部分突破上限。到期时间从武装后 `now+seconds` 起算，最小 60s，同一 tick 时间不重复触发。
- **提案/确认安全边界**：触发只产生 `queued→running→proposed` 字段级 diff，`Run.source='trigger'` 绑定 trigger/triggerId，Board/data/revision 在人工 `operationConfirm` 前不变；confirm/discard/stop/STALE/UNCERTAIN/在途锁/历史 restore 全部复用既有路径。无自动审批/自动提交、无自动重试、无工具调用、无新建记录或跨表写入、无后台常驻进程、无持久化台账/武装。
- **UI**：Operations 面板为含 triggers 的 definition 渲染“触发器（仅显式武装）”区：每条显示触发条件（字段标签/值或秒数）、将发送字段、未武装/已武装徽标、已武装的 provider/model、预算已用/剩余、待审提案计数、`lastSkip`/最近运行状态；提供每触发器撤防按钮与“一键撤防全部”。武装需先在作业面板选择模型、勾选触发器专用同意并填写两个正整数预算；切换/重载模型会清空所选模型与两种 consent；状态未读取、读取失败、重载/失效后均按未武装显示，armed 只在当前状态响应与条件匹配时显示。纯 v3 台不渲染任何操作面板/触发器。中英文 locale 键成套更新。

## 涉及文件

- 新增：`src/dshome/platform/ai/usage.mjs`、`src/dshome/platform/studio/engine/budget.mjs`、`test/studio-operations/usage-budget.test.mjs`、`test/studio-operations/triggers.test.mjs`。
- 修改：`src/dshome/platform/ai/llm.mjs`、`engine/capabilities.mjs`、`engine/schema.mjs`、`engine/index.mjs`、`host/operations.mjs`、`host/controller.mjs`、`host/index.mjs`、`host/jobs.mjs`、`host/requests.mjs`、`maker/index.mjs`、`maker/contract.mjs`、`agent/index.mjs`、`agent/stages.mjs`、`portable/compose.mjs`、`client/operations.mjs`、`client/preview.mjs`、`client/ui.mjs`、`client/session.mjs`、`client/locale.mjs`、`engine/CONTRACT.md`、`host/CONTRACT.md`、`portable/CONTRACT.md`、`store/CONTRACT.md`、`README.md`、`docs/STUDIO-OPERATIONS.md`、既有测试 `test/studio-operations/{probes,schema,maker,portable,ui}.test.mjs`。

## 测试（确定性、无真实模型）

运行命令（合并运行时 Node 24.22.3）：

```powershell
& 'C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' --test test/studio-operations/*.test.mjs test/studio-agent/*.test.mjs test/studio-engine/*.test.mjs test/studio-store/*.test.mjs test/studio-portable/*.test.mjs test/studio-host/*.test.mjs test/studio-maker/*.test.mjs test/studio-canvas/*.test.mjs test/studio-client/*.test.mjs test/studio-views/*.test.mjs test/studio-binding/*.test.mjs test/studio-scenarios/*.test.mjs test/studio-sources/*.test.mjs test/studio-integration/*.test.mjs test/studio-editor/*.test.mjs test/studio-xlsx/*.test.mjs
& 'C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' --test test/platform-*/*.test.mjs
$env:DSH_SDK_ROOT=$env:DSH_INSTALL_DIR; & 'C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' test/dshome/entry/package.mjs
```

覆盖新增/更新：

- **Usage/预算**：provider usage 原始字段捕获、legacy completeText 兼容、缺失/非法/部分 usage 明确 unavailable、运行中/成功/失败等事件；Operations run 快照/usage 事件/list budget；gated 并发与批量下共享调用预算不突破；token 预扣/实际结算/超限失败且不写回；排队取消/路由或并发失败退款、活动并发上限、取消释放后重用；真实隔离 Agent（fault-injection host）单步 usage、每个 maker step 预扣、provider 重试额外预扣、重试预算耗尽阻止派发、工具纠错下一步预算耗尽；Host Job 聚合逐步/重试 usage/unavailable 与固定预算错误映射；`runMaker` 工具未完成固定脱敏码、budget/usage 传递。
- **Triggers**：schema 正例（edit 有/无 to、interval 60/3600）、未知键/凭据/模型/脚本/公式/只读/字段类型/区间/重复/上限/无扩展拒绝；portable 保留 triggers、拒绝 armed/runs/未知类型/未来扩展、compose 拒绝；owner/consent/route/revision/预算上限/重复武装/peer 隔离/撤防（单个+全部）；未武装/不匹配/触及无关字段不触发；成功提交命中、同一提交重复写与同 requestId 重放去重；触发只提案不改 Board、人工确认/丢弃/STALE；arm 预算限制与 interval fake clock（59.999s 不触发、60s 触发、重复 tick 不重复、活跃提案防重、容量/预算不足 lastSkip、撤防/降权/归档/断连/dispose/重载不恢复）；gated 手动+触发共享调用预算与并发准入、被拒请求不触达 provider；三个互不相关领域（feedback/novel/stock）同一 edit/interval 实现、全部键中性重命名（含 triggers 键/字段/操作）且仅标识符变化；实现模块词法扫描无领域词。
- **UI**：Operations 预算/usage/unavailable/OVER_BUDGET/触发运行标签渲染；触发器未武装初态、未读取提示、模型+触发器 consent 清空、arm 发送字段核对、已武装 provider/model/预算/剩余/待审提案数、单撤防、一键全撤防、刷新/重载清空不保留已武装；制作助手 running 与 ready 页逐步/重试 usage、累计 totals、unavailable 次数、预算剩余、工具未完成固定码；失败 Job 的本地化预算错误/固定 code/无 raw secret；中英文键一致。
- **回归**：既有 t-79 手动闭环、确认/丢弃/STOP/超时/断连/归档/UNCERTAIN/TTL/在途锁/回执当前 Board/幂等、studio 其余全部、platform 131、package 7。

最近运行结果（Worktree `C:\Users\kuro\AppData\Local\Temp\dshome-plugin-s4`，2026-12-24）：

- Studio 全量：`test/studio-*/*.test.mjs` 32 个文件，**382 项：381 通过、0 失败、1 跳过**（既有 SDK/Electron 条件跳过）。日志 `%TEMP%\s4-studio-tests.log`。
- Studio operations：**80 项：80 通过、0 失败、0 跳过**（旧 54 + 本轮新增/扩充 26）。日志 `%TEMP%\s4-operations-tests.log`、`%TEMP%\s4-studio-tests.log`。
- Platform：**131 项：131 通过、0 失败、0 跳过**。日志 `%TEMP%\s4-platform-tests.log`。
- Package：**7 项全部通过，`identical:true`**，SDK 隔离包校验通过；日志 `%TEMP%\s4-package.log`。
- 独立候选（不安装/不切换/未推送）：`C:\Users\kuro\DSHOME\Whale-Platform-Candidate-35-whale8-s4`（`node scripts/build-dshome.mjs <该目录>`，仅仓外新目录）；版本沿用基线 `0.5.0-preview.33-whale.8`。`index.js` SHA-256 `bce89f6033414f920e25a2a033af9935c693b957ecc8f6692a74d41e86ae60d8`，`client.js` SHA-256 `e02e60f564959c3adc2510d21fe5d7beaa8b399578cc848d342858e516a2aec9`；与 `package.mjs` 隔离试用包相同。未安装、未切换桌面、未重启、未推送。

## 未验证 / 明确未做

- 未安装/切换桌面、未重启宿主、未推送远端、未在真实 DSH GUI 点击验收；`package.mjs` 的 `identical:true` 是隔离 SDK/试用打包校验，不是真机运行证明。
- 未调用任何真实/付费模型，未验证真实 provider 的 usage 字段覆盖/费用；费用展示/计费未实现，只按 token/调用次数与 `maxTokensPerCall` 预留上限做硬指标；无 usage 时不编造 token 或金额。
- 未实际加载独立 reviewer 的 holdout 定义；本轮已用 feedback/novel/stock 三域及全部键中性重命名验证域无关，holdout 由 Lead/独立 reviewer 提供。
- 旧宿主（whale.7/旧打包）未实际加载执行；新定义依赖 `operations@1`，旧宿主按既有 schema 未知扩展 `EXTENSION` fail-closed；本仓只验证 schema 拒绝未知扩展/版本。
- 未做自动审批/自动提交/持久化运行台账或武装/后台常驻进程/工具调用/新建或跨表写回/真实费用计算；这些仍明确不支持且能力清单为 false。
- 未做真实 DSH 多连接/断网/桌面进程重启的端到端测试；peer/owner 断开、降权、归档、dispose、重载撤防为确定性测试。
