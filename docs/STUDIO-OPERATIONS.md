# Studio 声明式 AI 作业、触发器、用量预算与安全边界

适用 `dshome-plugin@0.5.0-preview.33-whale.25`、DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）。本文记录当前实现的行为与硬边界；具体字段和请求形状见 [引擎契约](../src/dshome/platform/studio/engine/CONTRACT.md)、[Host 契约](../src/dshome/platform/studio/host/CONTRACT.md)、[便携格式](../src/dshome/platform/studio/portable/CONTRACT.md) 与 [存储契约](../src/dshome/platform/studio/store/CONTRACT.md)。

## 能力清单与声明

- `studio/engine/capabilities.mjs` 是 `CAPABILITIES`、`CAPABILITY_GUIDE` 与 `OPERATION_LIMITS` 的唯一来源；引擎提示、schema、Host 与制作助手均引用它。
- 定义可声明 `extensions.operations: '1'`。普通 v3 定义、未知扩展、未知版本与非法字段 fail-closed。
- `operations@1` 声明运行条件、输入行、目标表、字段指令、模型可见字段及可选 `triggers`。引擎自身是纯同步校验与求值，不读写文件、不调用模型。
- `workbench_capabilities` 与 `workbench_ask(kind:"capability_gap")` 向制作助手如实报告当前支持与不支持的能力，不把台账或手工步骤冒充已支持能力。

## 用量计量与共享硬预算

- LLM 层捕获 provider 上报的 `inputTokens/outputTokens/totalTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens`，不保留推理正文或原始异常细节。缺失或非法 usage 归为 `{available:false}`，不编造数字。
- 已经上报合法 usage 后，即便随后发生错误、中止、超时、空正文或后循环完整性校验失败，也保留 usage 并按实际用量结算调用与 token，不把它当零用量退款。
- `reasoningTokens` 按 DSH `TokenUsage` 语义属于 `outputTokens` 的子集，不重复相加。正的 `totalTokens` 为权威值；否则按 `inputTokens + cacheReadTokens + cacheWriteTokens + max(outputTokens, reasoningTokens)` 计算已知下界；缺 `outputTokens` 时使用 `reasoningTokens` 作为输出侧下界。
- 默认预算：四项小时配额 `maxCallsPerHour`、`maxMakerStepsPerHour`、`maxTaskStepsPerHour`、`maxTokensPerHour` 默认均为 `null`（无上限，不自动 `OVER_BUDGET`），`maxTokensPerCall:16384`、`maxActiveCalls:4`（并发上限保留）。四项小时配额接受 `null`（无上限，`remaining` 对应为 `null`，UI 显示「不限」）、`0`（禁用该池，仍抛 `OVER_BUDGET`）或正整数（有限上限）；其余两键只接受正整数。客户端请求不能修改或绕过 Host 预算；用量 `used` 照常累计展示。
- 每次真实模型调用前在同一同步临界段预留调用/步数与 token；开始调用时占用并发名额。并发达上限（`CAPACITY`）或预算不足（`OVER_BUDGET`）时不触达 provider。未开始调用的失败/取消退还预扣；已开始但结果未知或异常时按可核实的 usage 结算，不自动重试。
- 手动作业、批量作业、触发器与制作助手共用同一 Host 级预算。不展示虚构费用，只显示 token、调用次数与预留。

## 作业与提案

- 手动发起、触发命中与批量入口共享准入、每小时调用、输出长度、队列与并发限制。每次运行绑定当前 peer/owner 与信号，降权或断连即拒新任务并撤销可撤销的在途任务。
- 结果只产生字段级 diff 提案并保存在 Host 内存，不自动修改已保存数据。`operationConfirm` 经既有 store `edit` 路径原子写回，受修订号、容量、在途确认锁与归档状态约束。
- 重复确认与重放按 `requestId` 返回当前 Board，不重复写入。`STALE`、`CANCELLED`、`UNCERTAIN`、`OVER_BUDGET`、`CAPACITY` 等错误码固定；`UNCERTAIN` 保留原回执等待核对，不自动重发。
- 模型只收到声明的字段、当前行值、标签/类型元数据与任务，不发整表、其他行、其他列、目录路径或凭据。模型无工具调用，不新建记录，不跨表写回。请求字段集合不合法时 fail-closed。
- 提案、运行、选择、同意与武装状态只存在内存，重载/重启不恢复。写回仍受 Board 归档、来源绑定与历史版本保护。

## 显式武装触发器

- 仅当定义声明 `operations@1` 时允许 `triggers`；`on` 只接受：
  - `{type:'edit', field, to?}`：`field` 必须为同表可写原始字段，给出 `to` 时须满足字段类型与范围；
  - `{type:'interval', seconds}`：`60–3600` 的整数秒，不含字段/目标值。
- 每条 trigger 绑定一个同表 operation，最多 16 条，key 唯一。未知字段、`manual` 类型、凭据、模型、脚本、URL 均拒绝；`approval` 只允许 `required`。
- 武装接口 `triggerArm {id, expectedRevision, trigger, provider, model, consent:true, budget:{maxCalls, maxTokens}}` 仅 owner 可用，需有效路线与正整数预算且不超过 Host 上限（Host 对应小时上限为 `null` 无上限时不做上限比较，Host 显式配置数值上限时触发器预算仍不得超过它）。武装不调用模型、不改 Board，不持久化。
- 每个武装绑定当前连接 peer，权限、归档/删除、重载或重启使其失效；不同 peer 对同一 trigger 各自持有武装时，同一已发布提交在 Host 级至多入队一次。
- `edit` 只在 store 真正发布新修订时检查，且只检查实际触及该字段的提交；幂等重放、历史读取、旧修订提交、未命中或无关字段不触发。武装前已经提交的旧修订也不会在之后触发。
- `interval` 到期重新读取当前未归档 Board，核对定义未变后仅对满足条件且无活跃运行的记录在预算内入队；最小 60 秒，同一 tick 不重复。
- 命中后只走普通提案队列并受共享预算限制；容量或预算不足记录 `lastSkip.code`，不打断手动保存、不部分突破、不自动重试。
- **撤防**：`triggerDisarm {triggerId}` 或 `{id, all:true}` 只取消当前 peer 对应触发器的未确认触发运行，状态 `cancelled`、错误码 `DISARMED`，不写回、不自动重试。普通手动提案不受影响；结果不明的提案（`uncertain/confirming`）不被撤防取消，仍等待原回执。撤防后界面立即清除对应武装标记、预算与待审显示。
- **明确未支持**：自动审批、自动提交、持久化运行台账或武装、后台常驻、工具调用、新建记录、跨表写入、脚本/URL 触发、自动恢复武装。这些项目在能力清单中为不支持。

## 客户端刷新、断连与 UX 安全

- Operations 面板使用单一只读聚合读取（`operationList`，含 triggers 时再取 `triggerStatus`）。新版 `triggerStatus` 原子返回 `armed/budget/pending/runs`，优先采用其同一同步快照；对缺少 `runs` 的响应回退到 `operationList`，若待审数与可见提案不一致只做一次有界 follow-up，不让 follow-up 触发新的 follow-up 循环。
- 手动刷新与自动刷新共用单在途请求；新的刷新信号会 abort 并取代旧请求，旧响应（手动或自动）不能覆盖较新的快照。动作结果、Board 修订变化、轮询签名变化（状态、错误码、uncertain、结果修订、usage、事件数）会调度对账；仅耗时变化不触发。轮询在无排队/运行任务时停止。
- `nextAt` 到期最多安排 3 次有界到期读取；连续未推进后等待真实状态变化。普通提案按 `expiresAt` 最多尝试一次；`UNCERTAIN` 提案不进入过期定时器。远未来时间按 32 位 `setTimeout` 上限 clamp，被 clamp 唤醒只重排不读取。
- 连接进入 `DISCONNECTED` 时立即清除本地 busy、在途确认锁、选择、操作/触发器同意、已武装与待审计数，并 abort 在途读取；断连期间刷新、加载模型、选择模型、开始运行、武装、撤防、停止、确认写回、丢弃提案均禁用，直接调用内部入口也在发 RPC 前拒绝。每个动作按自身 flight 身份释放 busy，迟到响应在重连后也不得覆盖新状态或清除新动作的 busy。
- 重连后自动对账并重新拉取模型目录；模型目录重载失败、无效或因 operations 集合变化成功重载时，清空旧选择与两类同意，只展示固定本地化错误码。
- 归档/恢复/彻底删除受 `opConfirm` 在途锁保护；旧回执重读保留筛选与选中状态。导入提示与错误统一说明 `{"format":"whale-app","version":3,"definition":{…}}` 三键外壳，不接受裸定义，且导入不自动武装触发器。

## 验证边界

确定性回归见 `test/studio-operations/`、`test/studio-host/`、`test/studio-store/`、`test/studio-client/` 与其他 `test/studio-*/*.test.mjs`；平台回归见 `test/platform-*/*.test.mjs`；XLSX/来源独立对账见 `test/studio-acceptance/cross-check.mjs`；打包与 SDK 隔离复核见 `test/dshome/entry/package.mjs` 与 `test/platform-mode/run.mjs <临时候选目录>`。

这些测试使用确定性 fake LLM、脚本化 Agent、合成来源与隔离 JSON 后端；不代表已安装、已在真实桌面操作，也不证明真实 provider usage 口径、真实断连/多连接或真实模型输出。不得把离线通过写成真机或在线模型验收。
