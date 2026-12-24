# Studio 声明式 AI 作业、用量预算与显式武装触发（S4 实施记录）

状态：在独立工作树/分支 `feat/studio-operations-s4` 实现，基线为 `feat/studio-operations-t79@4d551e2`（t-79 fix2 源码，未改写旧提交）。本轮未安装/切换桌面、未重启、未推送、未调用任何真实或付费模型；全部测试使用确定性 fake LLM/脚本化 Agent。桌面保持已安装的 fix2。方案来源：t-78 方案文档 `d_eaadbed2_9a659194` 与 t-81 任务判据。首轮评审（attempt 1）的 5 项阻断/必改（B1–B5）与 2 项非阻断已在同一分支追加修复提交：raw 异常/中止时保留已上报 usage 并照实结算；制作助手 `CAPACITY` 拒绝释放预占；available 部分 usage 按已上报组件计入预算；edit 触发按 arm 基线修订 + Host 级 board/revision/trigger 去重；arm token 预扣改为 `min(maxTokensPerCall, arm 剩余额度)` 并补语义测试；另补 `WH-A-CAPACITY` 中英文 locale 与断连清理 UI 已武装显示。第二轮评审（attempt 2）的 3 项必改（R1–R3）在同一分支继续追加修复提交：post-loop `incomplete()`/空正文/取消错误也保留已上报 usage；`reasoningTokens` 不再与 `outputTokens` 重复相加；edit 触发改由 store 的“本次真正发布”信号（`wasPublished`）判定，移除有界 256 去重集合，旧提交在任意多次后续写入后重放均不触发。

## 范围（已实现）

### S0–S3（保留并回归）

- **S0 能力清单单一来源**：`engine/capabilities.mjs` 继续是 `CAPABILITIES`、`CAPABILITY_GUIDE`、`OPERATION_LIMITS` 的唯一来源；`ENGINE_GUIDE`、schema、Host 与制作助手 `workbench_capabilities` 引用它。本轮更新 `scheduling`（`supported:true`、`triggers:['edit','interval']`、`editTrigger/intervalTrigger`、`intervalSecondsMin:60/Max:3600`、`armMode:'explicit-owner-consent-memory-only'`、`autoArm:false`、`persistentArming:false`、`autoResume:false`、`background:false`、`autoSubmit:false`）；`operations.triggers:true`、`operations.triggerArming:'explicit-owner-only-memory-peer-bound'`；`unsupported` 移除 `triggers`/`edit-or-interval-triggered-runs`，仍明确列出后台常驻、自动武装/持久武装/自动恢复、自动审批、自动提交、自动重试、工具调用、定义内模型/凭据、持久运行台账、新建记录/跨表写入、脚本/URL。
- **制作助手诚实反馈**：`workbench_capabilities`、`workbench_ask(kind:capability_gap,gaps)`、Host Job/UI 缺口传递继续工作；提示词已改为教模型生成合法 `operations@1` 与 `triggers`（edit/interval），并明确显式武装、只提案、人工确认，仍对自动提交/自动审批、后台常驻、持久化武装/台账、工具调用、新建/跨表写回报告 `capability_gap`，不得用台账冒充。脚本化 Agent 测试验证可生成含 triggers 的草案并另行诚实报告自动提交缺口。
- **S1 定义 schema + 纯校验**：`operations@1` 的 operations/视图 operations 规则保持；新增 `triggers` 声明与严格校验（见下）。旧纯 v3、未知扩展/版本 fail-closed 与 approval 仅 `required` 不变。引擎仍纯同步、无 I/O、无模型调用。
- **S2 Host 执行器 + 内存提案台账**：手动 `operationStart/operationBatch/operationPoll/operationStop/operationDiscard/operationConfirm/operationList` 与既有队列/并发/容量/超时/TTL/UNCERTAIN 回执/在途确认锁安全边界保持；本轮接入共享模型预算与 usage 快照/事件。`operationConfirm` 经既有 store edit 原子写回，确认/幂等/重放返回当前最新 Board。
- **S3 客户端 UI/i18n**：Operations 面板保持披露/模型选择/同意/diff/确认/丢弃/停止与确认在途锁；本轮补充用量、预算、触发器和失败码可见性。

### A. 用量计量与共享硬预算（S4 前置）

- **Provider usage 捕获**：`platform/ai/llm.mjs` 不再丢弃 `case 'usage'`：每个流最多接受一个 usage chunk，保留 provider 上报的 `inputTokens/outputTokens/totalTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens`；不保留 reasoning 文本或 raw usage。只要流中已出现合法 usage chunk，随后无论 `finish reason=error/aborted`、原始非 `AiError` 异常、AbortError、流内异常，还是流结束后 post-loop 完整性/非空校验失败（缺 block-end、无 text block、正文 trim 后为空）或已取消，归一化 usage 都附在固定脱敏错误上（错误消息仍不含原始异常），调用方据此按实际 token 结算并消耗调用次数，而不是全额退款。post-loop 校验已移入同一 `try/catch`，不再在 catch 之外抛错丢失 usage。`completeTextDetailed` 返回 `{text,usage}`，旧 `completeText` 仍返回字符串以兼容既有调用；`normalizeUsage` 对缺失/非法/部分字段不编造数字，缺失即 `{available:false}`。未声称可计算费用，因此 UI 展示 token/次数而不展示虚构费用。
- **Operations 透出**：每个真实 completion 的归一化 usage 写入 `Run.usage` 并追加 `{status:'usage',usage}` 事件；`operationList` 返回 `{runs,budget}`。Provider 不返回 usage 时明确 `{available:false}`；运行中尚未返回为 `null`（UI 显示等待），终态无 usage 为 `available:false`。Provider 异常/错误仍只保留固定脱敏码。
- **共享预算模块**：新增 `engine/budget.mjs`，由 `createStudioHost(ctx,{budget})` 创建一个 Host 级实例并共享给 operations、triggers、maker/Host Jobs。保守默认：`maxCallsPerHour:120`、`maxMakerStepsPerHour:60`、`maxTokensPerHour:1000000`、`maxTokensPerCall:16384`、`maxActiveCalls:4`；可配置但只接受已知键的安全非负/正整数，运行时请求不能修改/绕过。保留既有 `operations` 队列/并发/每小时运行/输出字符预算与 `maxSteps:24`。
- **同步预扣与结算**：每次真实模型调用前在同一个无 `await` 临界段 `reserve(kind,arm?)` 扣调用/步数、arm 次数/token 预算与 `maxTokensPerCall` 的 token 预留；实际启动前 `start()` 取活动并发名额，拒绝固定 `OVER_BUDGET`（次数/token/arm）或 `CAPACITY`（并发），不进入 provider。`start()` 在活动并发已满而抛 `CAPACITY` 时，调用方（含制作助手 `reserveAttempt`）立即 `release()` 该预占，预算状态与调用前一致，不泄漏调用/步数/token 预留。成功返回 completion 消耗调用/步数，按实际 provider usage 结算 token（未上报则 0 token 且 unavailable）；实际 token 超过上限时该 run 失败 `OVER_BUDGET` 且不产生提案。预算 token 结算规则：正的 `totalTokens` 为 provider 权威值；否则已知下界 = `inputTokens + cacheReadTokens + cacheWriteTokens + max(outputTokens, reasoningTokens)`（`reasoningTokens` 按 DSH `TokenUsage` 语义是 `outputTokens` 的子集，不计两次；缺 `outputTokens` 时按 `reasoningTokens` 作输出侧下界；`totalTokens:0` 但组件非零时取该下界），因此 `available:true` 的部分 usage（如仅 `inputTokens`）不会按 0 token 结算，`{inputTokens:10,outputTokens:20,reasoningTokens:8}` 结算为 30 而非 38。未开始调用的失败/取消（排队取消、路由失败、并发拒绝）全额退还预扣；已开始但未返回可结算 completion 的失败/取消/超时释放并发并退还调用/token 预留；错误但已上报可用 usage（含 raw 异常/AbortError 以及 usage 后 post-loop 不完整/空正文）的调用消耗调用/步数并结算实际 token。手动/批量、触发器入队与制作助手每个模型 step/provider 重试共用该预算；超限不自动重试。
- **制作助手每步用量**：`agent/index.mjs` 在 `agent/pre-step` 为每个模型步预扣，`assistant/message` 记录成功步 usage，`assistant/attempt` 记录失败/重试尝试 usage；`agent/request-error` 仅在代理决定重试时再预扣一次。预算/并发拒绝在派发前发生，映射为 `AGENT_OVER_BUDGET`/`AGENT_CAPACITY`（固定 `[WH-A-BUDGET]`/`[WH-A-CAPACITY]`），Host Job `status=failed`、`errorCode=OVER_BUDGET|CAPACITY`。Job 快照含 `usage:{available,calls:[{step?,attempt?,usage}],unavailableCalls,totals}` 与 `budget` 及 `errorCode`；`runMaker` 将共享 budget/onUsage 传给隔离 Agent，不改变旧 `runMaker` 返回形状。
- **UI/观测**：Operations 面板显示 Host 预算摘要（调用/制作步数/token 已用、剩余、预留、并发）、每次运行 usage（可用时输入/输出/缓存/推理/合计，缺省 unavailable，等待中 pending）和固定错误码；制作助手进度页与审查页显示本次/累计 usage、逐步/重试调用明细、unavailable 次数与预算。制作工具调用未完成时进度事件带固定脱敏码，Host 日志显示 `<工具名>未完成 [CODE]`；最终未完成使用 `[WH-A-TOOL-INCOMPLETE]`，不泄异常文本、栈或密钥。

### B. S4 显式武装 edit/interval 触发器（只提案）

- **Schema**：`operations@1` 下可选 `triggers:[{key,label?,operation,on}]`，最多 16 项、key 唯一且规则同引擎；`operation` 必须引用已声明作业（其 table 即绑定表）。`on` 仅允许：
  - `{type:'edit',field,to?}`：`field` 必须是该作业同表的可写原始字段（排除公式/只读/`_id`）；给出 `to` 时必须符合字段类型/枚举/范围/日期等约束；省略 `to` 表示触及该字段所在行。edit 不允许 `seconds`。
  - `{type:'interval',seconds}`：`seconds` 为 60–3600 的整数；interval 不允许 `field`/`to`。
  未知键、`manual` 类型、凭据/模型/脚本/URL 字段一律拒绝；无 operations@1 的 triggers 拒绝；旧纯 v3 定义不变。`approval` 仅 `required`。
- **Portable/Store**：导出/导入保留 triggers/operations/extensions，不携带数据、provider/model、凭据、武装状态、运行台账/记录；definition 中的 `armed`/`runs` 等非白名单键、未知触发类型/字段、凭据/模型字段被 schema 拒绝；未知扩展/版本仍 `EXTENSION`；`composeDefinitions` 明确拒绝含 operations/triggers 的定义不静默丢；`addInputViews` 保留声明；旧台升级不产生 operations/triggers；导入不自动武装。
- **Host RPC**（均 owner-only 经 controller，请求白名单见 `host/requests.mjs`）：
  - `triggerArm {id,expectedRevision,trigger,provider,model,consent:true,budget:{maxCalls,maxTokens}}` → `{trigger:ArmedSnapshot,budget}`。核验台修订/未归档/触发器声明/route 目录与 `authorizeModel`/显式 consent/预算为正且不超过 Host 上限；同 peer/台/trigger 重复武装拒绝；不同 peer 可各自武装同一 trigger，但同一已发布提交对同一 trigger 在 Host 级只入队一次（归属先声明且存活的 arm）。武装记录当前 Board 修订为 `armedRevision` 基线；武装不调用模型、不改 Board。
  - `triggerStatus {id?}` → `{armed:ArmedSnapshot[],budget,pending:{[boardId]:proposedCount},runs:[Run...]}`，仅当前 peer 存活武装；`runs` 与 `armed/budget/pending` 取自同一同步快照（当前 peer 最近 20 条、按创建时间倒序，范围同 `operationList` 的 board 过滤），供客户端原子刷新运行列表/预算/武装计数/待审数，避免两次独立读取拼出混合状态；旧 Host 无 `runs` 时客户端回退到 `operationList` 并在待审数与可见提案不一致时做一次有界 follow-up。`triggerDisarm {triggerId}` 或 `{id,all:true}` → 同形状态（含 `runs`）；撤防取消该 trigger/该台当前 peer 的活跃 trigger run，普通手动 run 不受影响；写回不明（`uncertain/confirming`）的 run 受 K2 保护不由撤防取消，保持 `proposed/uncertain` 等待原 requestId receipt。
  - `ArmedSnapshot` 含 `triggerId,boardId,trigger,operation,table,provider,model,armedAt,condition,nextAt?,lastTriggeredAt?,lastSkip?,lastRun?,budget{maxCalls,maxTokens,callsUsed,callsReserved,tokensUsed,tokensReserved,remainingCalls,remainingTokens}`。
- **状态与生命周期**：武装仅内存、绑定发起 peer/AbortSignal 与 owner 回调；peer abort/revoke、owner 降权、归档/彻底删除、Host dispose/unload/重启即自动撤防，不自动恢复；`triggerTick()` 为内部受控时钟钩子（monitor 自动调用，测试可用 fake clock），不是客户端 RPC。
- **Edit 触发**：仅在成功 `edit` 或 `operationConfirm` 提交后同步检查（幂等重放/不成功/不回执确认不触发）；只有**本次 store 调用真正发布新修订**返回的 Board 才触发：`store/index.mjs` 用内部 `WeakSet` 记录 `publish` 返回的新 Board 并导出 `wasPublished(board)`；幂等重放、`receipt`/`get`、历史修订返回的解码旧 Board 永不在集合内，Host `notifyCommit` 以此短路，不再依赖有界 Host 侧历史（原 256 上限已移除）。同时保留 `board.revision > arm.armedRevision` 基线校验（武装前提交的重放同样不触发）。必须实际触及 `trigger.on.field`（edit/transition 的字段、run 动作 effects 字段或 add 的值字段）且提交后的目标行字段等于 `to`；同一已发布修订/同一提交对同一 trigger 在 Host 级（跨 arm/跨 peer）至多一次：一次 `notifyCommit` 调用内以局部 `claimed` 集合按 `(boardId, revision, triggerKey)` 声明，重复 requestId 重放不重复触发，且不保留跨提交的历史集合（因此任意多次写入后重放多早的旧提交都不会产生幽灵 trigger run 或改写 arm `lastRun/lastTriggeredAt/lastSkip`）。命中后只按当前 board 通过同一 `checkAdmission` + 同步预算预扣 + `commitRuns` 入队普通 trigger run；容量/预算不足只记录 arm 的 `lastSkip.code` 并跳过，不报错中断手动写入、不自动重试。定义变更使 arm 条件失效时自动撤防。
- **Interval 触发**：到期时重新读取最新未归档 Board，校验 trigger 定义未变；只对同表满足 `operation.when` 且该 trigger 无活跃运行的行，在容量/小时/共享预算允许的房间内同步入队；不足容量/预算记录 `lastSkip`，不部分突破上限。到期时间从武装后 `now+seconds` 起算，最小 60s，同一 tick 时间不重复触发。
- **Arm token 预算语义**：单 arm 每次调用预扣 `maxCalls` 1 次与 `min(maxTokensPerCall, arm 剩余 token 额度)` 的 token（剩余额度须为正），因此 `maxTokens < maxTokensPerCall` 的小额 arm 预算仍可跨多次调用使用直到实际累计 token 用完；实际结算按 provider usage 扣减，累计实际 token 超过 arm 上限时该 run 以 `OVER_BUDGET` 失败，之后该 arm 剩余为 0 的新触发被跳过并记录 `lastSkip.code=OVER_BUDGET`。
- **提案/确认安全边界**：触发只产生 `queued→running→proposed` 字段级 diff，`Run.source='trigger'` 绑定 trigger/triggerId，Board/data/revision 在人工 `operationConfirm` 前不变；confirm/discard/stop/STALE/UNCERTAIN/在途锁/历史 restore 全部复用既有路径。无自动审批/自动提交、无自动重试、无工具调用、无新建记录或跨表写入、无后台常驻进程、无持久化台账/武装。
- **UI**：Operations 面板为含 triggers 的 definition 渲染“触发器（仅显式武装）”区：每条显示触发条件（字段标签/值或秒数）、将发送字段、未武装/已武装徽标、已武装的 provider/model、预算已用/剩余、待审提案计数、`lastSkip`/最近运行状态；提供每触发器撤防按钮与“一键撤防全部”。武装需先在作业面板选择模型、勾选触发器专用同意并填写两个正整数预算；切换/重载模型会清空所选模型与两种 consent；状态未读取、读取失败、重载/失效后均按未武装显示，armed 只在当前状态响应与条件匹配时显示；会话报告 `DISCONNECTED` 时立即清除已武装徽标、待审计数、触发 consent 与“状态已读取”标记（显示“尚未读取触发器状态；刷新后确认”），不再滞留旧徽标。`WH-A-CAPACITY` 已加入阶段表与中英文 locale，英文失败页显示固定英文并发提示与 `[WH-A-CAPACITY]`。纯 v3 台不渲染任何操作面板/触发器。中英文 locale 键成套更新。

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

- **Usage/预算**：provider usage 原始字段捕获、legacy completeText 兼容、缺失/非法/部分 usage 明确 unavailable、运行中/成功/失败等事件；Operations run 快照/usage 事件/list budget；gated 并发与批量下共享调用预算不突破；token 预扣/实际结算/超限失败且不写回；排队取消/路由或并发失败退款、活动并发上限、取消释放后重用；真实隔离 Agent（fault-injection host）单步 usage、每个 maker step 预扣、provider 重试额外预扣、重试预算耗尽阻止派发、工具纠错下一步预算耗尽；Host Job 聚合逐步/重试 usage/unavailable 与固定预算错误映射；`runMaker` 工具未完成固定脱敏码、budget/usage 传递。返工新增：usage 后 raw Error / AbortError 的 LLM 与 Host 预算断言（保留 usage、结算 15 token、计 1 次调用、第二调被 OVER_BUDGET 拒绝且不触达 provider）；`{inputTokens:1000}` 部分 usage 的 Host 预算结算/剩余/拒绝；maker `maxActiveCalls` 拒绝后预算归零并可重新使用；`usageTokens` 部分字段/`totalTokens:0` 下界规则。第二轮返工新增：usage 后 `finish=stop` 但缺 block-end / 无 block / 正文 trim 为空三种 post-loop `AI_INCOMPLETE` 的 LLM 断言（保留 usage、无 SECRET 泄漏），以及流已 finish 后取消的 AbortError 路径保留 usage；同三种 post-loop 情形的 Host 预算断言（run failed/`OUTPUT_INVALID`、usage 15 token、`budget.used={calls:1,makerSteps:0,tokens:15}`、reserved 0、第二调 `OVER_BUDGET` 且不触达 provider、Board 不变）；`usageTokens` 的 `reasoningTokens` 子集 30/37/7/8、`totalTokens:0` 与正 total 权威断言；Host 结算 `input10/output20/reasoning8` 为 30 token（剩余 70），不再高估为 38。
- **Triggers**：schema 正例（edit 有/无 to、interval 60/3600）、未知键/凭据/模型/脚本/公式/只读/字段类型/区间/重复/上限/无扩展拒绝；portable 保留 triggers、拒绝 armed/runs/未知类型/未来扩展、compose 拒绝；owner/consent/route/revision/预算上限/重复武装/peer 隔离/撤防（单个+全部）；未武装/不匹配/触及无关字段不触发；成功提交命中、同一提交重复写与同 requestId 重放去重；触发只提案不改 Board、人工确认/丢弃/STALE；arm 预算限制与 interval fake clock（59.999s 不触发、60s 触发、重复 tick 不重复、活跃提案防重、容量/预算不足 lastSkip、撤防/降权/归档/断连/dispose/重载不恢复）；gated 手动+触发共享调用预算与并发准入、被拒请求不触达 provider；三个互不相关领域（feedback/novel/stock）同一 edit/interval 实现、全部键中性重命名（含 triggers 键/字段/操作）且仅标识符变化；实现模块词法扫描无领域词。返工新增：武装后重放武装前旧 `edit` 请求不触发（旧修订不大于 armedRevision）、新提交仍只触发一次且其后重放不重复；两 peer 各自武装同一 trigger 时一次提交只产生 1 条 trigger run（Host 级去重）；arm `maxTokens(40) < maxTokensPerCall(16384)` 跨调用可继续、第三次实际用量越过 arm 上限时该 run `failed/OVER_BUDGET`、随后匹配提交 `lastSkip=OVER_BUDGET` 且不再调用 provider。第二轮返工新增：占满唯一 pending 槽后连续 257 次命中提交（每次前插一次非命中 edit，Board 到 rev515，触发均因 CAPACITY 跳过）→ 释放槽位 → 重放第 1 次命中请求（`expectedRevision:2`，store 返回历史 rev3 不发布）→ 0 条 trigger run、0 次 provider 调用、arm 快照（含 `lastRun/lastTriggeredAt/lastSkip`）深度不变；随后一次真正的新命中提交仍恰好产生 1 条 proposed 且不改 Board。
- **UI**：Operations 预算/usage/unavailable/OVER_BUDGET/触发运行标签渲染；触发器未武装初态、未读取提示、模型+触发器 consent 清空、arm 发送字段核对、已武装 provider/model/预算/剩余/待审提案数、单撤防、一键全撤防、刷新/重载清空不保留已武装；`DISCONNECTED` 后已武装徽标/待审/consent/已读标记立即清除并显示未读取提示；`WH-A-CAPACITY` 中英文固定提示（英文不再泄漏中文原串）；制作助手 running 与 ready 页逐步/重试 usage、累计 totals、unavailable 次数、预算剩余、工具未完成固定码；失败 Job 的本地化预算错误/固定 code/无 raw secret；中英文键一致。
- **回归**：既有 t-79 手动闭环、确认/丢弃/STOP/超时/断连/归档/UNCERTAIN/TTL/在途锁/回执当前 Board/幂等、studio 其余全部、platform 131、package 7。

最近运行结果（Worktree `C:\Users\kuro\AppData\Local\Temp\dshome-plugin-s4`，2026-12-24 第二轮返工后）：

- Studio 全量：`test/studio-*/*.test.mjs` 32 个文件，**395 项：394 通过、0 失败、1 跳过**（既有 SDK/Electron 条件跳过）。日志 `%TEMP%\t81-rework-r3\studio-all.log`。
- Studio operations：**93 项：93 通过、0 失败、0 跳过**（首轮 80 + 第一轮返工 9 + 第二轮返工 4 项回归）。日志 `%TEMP%\t81-rework-r3\operations.log`（`node --test test/studio-operations/*.test.mjs`）。
- Platform：**131 项：131 通过、0 失败、0 跳过**。日志 `%TEMP%\t81-rework-r3\platform.log`。
- Package：**7 项全部通过，`identical:true`**，SDK 隔离包校验通过；日志 `%TEMP%\t81-rework-r3\package.log`。
- 独立候选（不安装/不切换/未推送）：`C:\Users\kuro\DSHOME\Whale-Platform-Candidate-35-whale8-s4-r3`（`node scripts/build-dshome.mjs <该目录>`，仅仓外新目录）；版本沿用基线 `0.5.0-preview.33-whale.8`。`index.js` SHA-256 `82ecc86d662b7702d73406d84fa3e7b7881276d073dc6e0170679e374455d39b`，`client.js` SHA-256 `71f099d250bfaadea4cc3c3e23fb8c1e7eeeec966c52fd13e6395a2b1ea4c43b`；与 `package.mjs` 隔离试用包相同。旧候选 `Whale-Platform-Candidate-35-whale8-s4`、`-s4-r2` 未改动；未安装、未切换桌面、未重启、未推送。

## 未验证 / 明确未做

- 未安装/切换桌面、未重启宿主、未推送远端、未在真实 DSH GUI 点击验收；`package.mjs` 的 `identical:true` 是隔离 SDK/试用打包校验，不是真机运行证明。
- 未调用任何真实/付费模型，未验证真实 provider 的 usage 字段覆盖/费用；费用展示/计费未实现，只按 token/调用次数与 `maxTokensPerCall` 预留上限做硬指标；无 usage 时不编造 token 或金额。`llm.mjs` 仍假设每个流恰好一个 usage chunk，真实 provider 若发送多个进度式 usage chunk 会被判 invalid；`totalTokens` 是否含 cache/reasoning、部分 usage 字段的真实口径也未在真实 provider 上验证，当前按文档规则（正 total 权威，否则 `input+cacheRead+cacheWrite+max(output,reasoning)` 下界，`reasoningTokens` 按 DSH `TokenUsage` 的 output 子集语义处理）计预算。
- 未实际加载独立 reviewer 的 holdout 定义；本轮已用 feedback/novel/stock 三域及全部键中性重命名验证域无关，holdout 由 Lead/独立 reviewer 提供。
- 旧宿主（whale.7/旧打包）未实际加载执行；新定义依赖 `operations@1`，旧宿主按既有 schema 未知扩展 `EXTENSION` fail-closed；本仓只验证 schema 拒绝未知扩展/版本。
- 未做自动审批/自动提交/持久化运行台账或武装/后台常驻进程/工具调用/新建或跨表写回/真实费用计算；这些仍明确不支持且能力清单为 false。
- 未做真实 DSH 多连接/断网/桌面进程重启的端到端测试；peer/owner 断开、降权、归档、dispose、重载撤防为确定性测试。

## t-83 返工：真机冒烟 D1/D2 修复与 Studio UX 收口（2026-12-24）

状态：独立工作树/分支 `feat/studio-operations-s4-ux`（基于 `feat/studio-operations-s4@fb7e951`，不改写旧提交 `16c3ee3/01862f5/f62e577/fb7e951`，也不改写上一版提交 `1271350`/`d8de7c4`）。本轮未安装/切换桌面、未重启、未推送、未调用真实模型；桌面保持已安装的 s4-r3。对 s4-r3 真机冒烟报告 `d_dca114be_969b6c8b` 中 D1/D2 的真机复验，需先另行授权安装候选并重启/重载宿主。独立复核（attempt 1）REJECT 的 3 项边界缺陷（B1 旧手动响应覆盖较新自动对账、B2 断连时在途 busy 永久锁死、B3 UNCERTAIN 提案过期后 1Hz 循环）已在同一分支追加提交修复，并补 10 项确定性回归与 Host 契约同步。第二轮独立复核（attempt 2）确认 B1/B2 在途场景/B3 与 D2/UX 通过，仅剩 B2b：已 `DISCONNECTED` 时界面仍可发起动作，且这些动作的回调提前 return 后 busy 永不清除。第三轮在同一分支追加修复 B2b，并顺带收口初始目录的断连 epoch 与旧 Host 不一致 follow-up 上限。

### D1 顶部预算/武装/待审自动刷新

- 单一只读聚合读取 `fetchOperationStatus`（`operationList`；声明了 triggers 时再 `triggerStatus`）。新 Host 的 `triggerStatus` 原子返回 `armed/budget/pending/runs`，客户端优先采用这份同一同步快照的 `runs/budget`，丢弃较早 `operationList` 的 runs，避免两次读取拼出“待审 1 但运行列表为空”的混合状态；对不含 `runs` 的旧 Host/测试夹具回退 `operationList` runs，并在 `pending[board.id]` 与可见 proposed 数不一致时只做一次有界 follow-up。follow-up 请求自身带 `followUp` 标记，永不再武装下一次 follow-up，因此粘滞不一致不会循环；每个独立信号（手动刷新、动作、poll 状态变化、Board 修订、nextAt/到期定时器、重连）各自最多再尝试一次 follow-up。
- 手动「刷新运行」与自动刷新共用同一 `startStatus` 单在途请求：手动设置 `busy='list'`，自动不设 `busy`、不清空/不打断用户操作。任何更新信号都会 abort 并取代在途旧读取；旧请求的响应（无论手动还是自动）因 abort/`statusFlight` 身份校验被丢弃，永远不能覆盖已应用的新快照；被取代的手动读取同时释放本地 `busy`。`scheduleReconcile` 仍用微任务合批。
- 自动刷新仅在真实状态变化时合并调度：
  - 动作结果：`operationStart/operationConfirm/operationDiscard/operationStop/triggerArm/triggerDisarm` 成功或失败（STALE/UNCERTAIN 等）后各调度一次；开始运行后 Host 预留/并发、确认/丢弃/停止后的待审数与预算同步更新。
  - Board 修订变化：`tab.replaceBoard`/写入/确认导致修订变化时读取一次；edit 触发器产生的新 run、`lastSkip`（OVER_BUDGET/CAPACITY）无需手点刷新即出现。
  - 既有 700ms poll：只有运行快照的 `status/error.code/uncertain/resultRevision/usage/events.length` 签名变化才调度一次聚合读取；仅 `elapsedMs/updatedAt` 变化不触发；无 `queued/running` 运行即清除 poll 定时器。
  - 已武装 interval：由 `ArmedSnapshot.nextAt` 在最早到期时刻 +350ms 仅安排一次读取（Host monitor 为 250ms）；若返回的 `nextAt` 未推进或提案仍未到期，最多做 3 次到期尝试（间隔 1s），之后等待真实状态变化，不再永久 1Hz 循环；撤防后 `nextAt` 清空即清除定时器。不是周期性轮询。
  - 待审提案 TTL：由 `Run.expiresAt` 在最早到期时刻 +350ms 安排读取，但 `uncertain === true` 的提案不进入 TTL 定时器（Host K2 保护其不被过期，只有原 requestId receipt/丢弃/卸载终止）；普通过期键 `runId:expiresAt` 最多尝试一次（同一键不重排），Host 过期后 run 显示「已过期 [TIMEOUT]」且待审数下降；确认/丢弃/过期后清除定时器。
- 定时器硬化：`nextAt/expiresAt` 超过 32-bit `setTimeout` 上限的延迟 clamp 到 `2147483647ms`；到期前被 clamp 唤醒只重排、不读状态，因此远未来时间或时钟偏移不会变成 1ms 紧循环。
- 断连/卸载清理：`DISCONNECTED` 立即清本地 `busy` 与 tab 的 `opConfirm` 确认锁（在途手动刷新或 start/confirm/runAction/arm/disarm/手动目录重载不再锁死面板），自增链路 epoch 且推进本地动作 flight 身份，使断连前的在途动作迟到响应在重连后也不应用、迟到结算也不能清掉重连后新动作的 busy；abort 在途读取并清定时器与签名；同时清 `selectedIndex`、操作/触发 consent 与已武装/待审徽标。已断连期间刷新运行、加载/重载模型、选择模型、两类 consent、开始运行、武装、单撤防/一键撤防全部、停止、确认写回、丢弃提案按钮均禁用，且 `refreshRuns/startRun/confirmRun/runAction/armTrigger/disarmTriggers/loadModels` 入口都直接拒绝（不进入 busy、不取 tab 锁、不发任何 RPC）。每个动作请求在 `.finally` 中按自身 flight 身份释放 busy（只有仍是当前 flight 才清），confirm 同样按自身 flight 释放 tab 锁。重连后刷新与操作可用并自动对账一次。所有自动刷新只读，不发起 Host 写或模型调用；自动对账成功只清「状态读取失败」自身残留的 issue，不清动作错误（如 OVER_BUDGET/STALE）。
- 模型目录 effect 依赖 `[api, operations.length, linkLost]`，带链路 epoch 校验：断连时 cleanup abort 在途目录请求、忽略其迟到响应，重连后自动重载一次；因 operations 集合变化或重连而重载成功时清空旧 `selectedIndex`、操作 consent 与触发器 consent，失败/无效目录同样清空并只显示固定错误码（与手动重载路径一致）。
- 确定性测试（`test/studio-operations/refresh.test.mjs`，24 项，mock timers + fake clock）：原有覆盖不变 poll 零额外请求、自动更新与停 poll、touch 触发/跳过、interval/CAPACITY/撤防、TTL、卸载/断连清理、无循环；B1/B2/B3 的 10 项继续覆盖手动旧响应不覆盖新自动对账、`triggerStatus.runs` 原子快照优先、混合快照一次有界 follow-up、断连在途手动刷新/动作清 busy 且重连恢复/迟到响应不应用、UNCERTAIN 过期零定时读取、普通 TTL 只尝试一次、远未来定时器 clamp 不紧循环、sticky nextAt 最多 3 次尝试、目录重载清陈旧选择/consent（其中两项断连在途用例同步改为断言断连期间刷新按钮禁用）。第三轮新增 5 项：① 已 `DISCONNECTED` 时所有 Host 动作控件禁用，普通点击被拒，绕过 disabled 直接调用入口也不发 RPC/不进 busy/不取 tab 锁，重连恢复刷新与自动对账；② confirm 在途断连立即释放 busy 与 tab 锁，重连可再次确认，旧 confirm 迟到结算不应用、不重试、也不清掉更新一轮手动刷新的 busy；③ 手动模型重载断连悬挂后 busy/选择/consent 清理，重连自动重载目录，旧目录迟到响应被丢弃；④ 旧 Host 粘滞 pending 不一致每个独立信号最多一次 follow-up（初始 2 读、手动刷新再 2 读）且无后台循环；⑤ 断连前发出的初始目录请求在重连后迟到也不覆盖新目录。

### D2 撤防取消提示与本地化原因

- 触发器区新增常驻提示与两个撤防按钮的 `title`/`aria-description`：撤防（含一键撤防全部）会立即取消尚未确认的触发运行提案且不会写回；手动提案不受影响，也不会自动提交或重试（`OpsTriggerDisarmHint` / `OpsTriggerDisarmCaveat`，中英文成套）。
- Host 显式 `triggerDisarm`（单个/全部）只取消绑定同一 `triggerId` 的活跃触发 run：固定为 `status:'cancelled'`、`error:{code:'DISARMED',message:'触发器已撤防，尚未确认的触发提案已取消，未写回。'}`、`diff:[]`；`requests.mjs` 增加该安全消息。手动 run 无 `triggerId`，仍保持 `proposed` 与原有 diff，可继续人工确认/丢弃。写回不明（`uncertain/confirming`）的 run 受 K2 保护不由撤防取消，保持 `proposed/uncertain` 等待原 requestId receipt（撤防取消语义的例外）。撤防不写 Board、不调用模型、不自动重试；显式撤防后的触发 run 展示 `OpDISARMED`「已随触发器撤防取消，未写回。」/「Cancelled because its trigger was disarmed. Nothing was written back.」，不再显示笼统的 CANCELLED 连接/授权文案。撤销（revoke）/停止（stop）等其他路径仍为 CANCELLED。
- 测试：`triggers.test.mjs` 新增 1 项宿主单撤/全撤（DISARMED、pending、手动提案保留、预算不变、不写回、不重试）；本轮返工在该用例补充 `triggerStatus/triggerDisarm` 返回的原子 `runs` 快照断言；`refresh.test.mjs` 覆盖提示/按钮 title、一键撤防全部、两处取消、手动提案仍可操作、无写回/模型调用/自动重试。

### Studio UX 收口

- Archive/Purge 生命周期入口纳入 tab `opConfirm` 在途锁：Library 卡片与 Desk 头部的归档/恢复/彻底删除按钮在 `opConfirm` 期间禁用；`session.checkLifecycle`/`lifecycleAction` 对 `opConfirm` 显式返回 `LOCKED` 并拒绝入口（不再落到 `UNSAVED`），确认落定后解锁；`askLifecycle` 由 `checkLifecycle` 统一拒绝。
- `tab.verify()` 旧 receipt 重读路径改为 `showBoard(result.board, 'Saved', true)`，保留 `s.ui` 筛选/选中（`replaceBoard` 既有保留不变）。
- 模型目录重新加载失败、初次加载失败/无效目录，以及目录因 operations 集合变化而成功重载，都清空 `selectedIndex`、操作 consent 与触发器 consent，并要求重新选择/授权；错误提示只显示本地化固定码，不显示原始异常文本。
- 导入定义：`ImportHint`、文件/文本标签、`Large` 与 `importPackage` 的超限/JSON 语法/外壳不符错误统一说明分享包三键外壳 `{"format":"whale-app","version":3,"definition":{…}}`，明确不接受裸定义，且导入不自动武装触发器；`portable/CONTRACT.md` 与 `host/CONTRACT.md` 同步。
- 测试：`lifecycle.test.mjs` 新增 2 项（opConfirm 锁 UI+入口拒绝；`tab.verify` 保留 s.ui）；`refresh.test.mjs` 覆盖模型重载失败清 consent、目录成功重载清陈旧选择/consent、导入提示/报错（中英文 locale、渲染页面与 `importPackage` 三类错误）；`ui.test.mjs` locale 键清单与状态化 mock handler 同步。

### 涉及文件（相对 fb7e951）

- 修改 src：`src/dshome/platform/studio/client/{operations,session,index,preview,locale}.mjs`、`src/dshome/platform/studio/host/{operations,requests}.mjs`、`src/dshome/platform/studio/portable/index.mjs`、`src/dshome/platform/studio/host/CONTRACT.md`、`src/dshome/platform/studio/portable/CONTRACT.md`、`docs/STUDIO-OPERATIONS.md`。
- 测试：新增 `test/studio-operations/refresh.test.mjs`；修改 `test/studio-operations/{triggers,ui}.test.mjs`、`test/studio-client/lifecycle.test.mjs`。

### 验证结果（2026-12-24 第三轮返工，Worktree `%TEMP%\dshome-plugin-s4-ux`）

- Studio operations：**118 项：118 通过、0 失败、0 跳过**（上一版 113 + 5 项新增回归；refresh 文件 24 项）。日志 `%TEMP%\t83-rework-r6-ops.log`。
- Studio 全量：**422 项：421 通过、0 失败、1 跳过**（35 个文件；既有 SDK/Electron 条件跳过）。日志 `%TEMP%\t83-rework-r6-studio-all.log`。
- Platform：**131 项：131 通过、0 失败、0 跳过**。日志 `%TEMP%\t83-rework-r6-platform.log`。
- Package：**7 项全部通过、`identical:true`**。日志 `%TEMP%\t83-rework-r6-package.log`。
- 负控：把 `client/operations.mjs` 临时换回上一轮提交 d8de7c4 的版本、保留本轮 `refresh.test.mjs` 运行：**24 项中 17 通过、7 失败**（本轮新增 5 项全部失败；两项既有断连在途用例因新增“断连期间禁用”断言也失败）；随后按字节恢复修改版并校验 SHA-256 一致（`restored=True`，SHA-256 `96A7B7596CE44394CF1EEFD374C243A7BB68A87A9125A65BC217241083694B44`）。日志 `%TEMP%\t83-rework-r6-refresh-negative.log`。
- 独立候选（构建但不安装/不切换/未推送）：`C:\Users\kuro\DSHOME\Whale-Platform-Candidate-35-whale8-s4-r6`，版本沿用 `0.5.0-preview.33-whale.8`；`index.js` SHA-256 `33cd45a6510af62583ede457d8fda7db3e51cd39e848972c8b7ac75e7d17940a`，`client.js` SHA-256 `c9174898527a09a2bc51bfec9c96d5ec6e07d72d26853faa192d50bce87be4e6`（与 `package.mjs` 隔离试用包一致）。已安装 s4-r3（index `82ecc86d…`/client `71f099d2…`）未改动；历史 s4-r4/r5 也未改动。

### 未验证 / 明确未做

- 未在真机/真实桌面验证 D1 自动刷新、B2b 断连时控件禁用与重连恢复、D2 新文案/`DISARMED` 展示；未安装 s4-r6、未重启、未推送、未调用真实模型。真机复验需另行授权安装候选并重启/重载宿主。
- 真机真实断连/重载后撤防仍为未验证（本轮确定性覆盖 `DISCONNECTED` 后停止刷新、禁用动作、清除 armed/选择/consent、释放 busy/tab 锁、重连恢复与卸载清理，不把 fake 当真实断连/真实传输悬挂）。
- 未做自动提交/自动审批、持久运行台账、后台常驻；这些仍不支持且未实现。
