# Studio 声明式 AI 作业与能力诚实清单（t-79 实施记录）

状态：已在 `feat/studio-operations-t79` 分支实现 S0 + S1–S3；2026-12-24 返工（attempt 3）修复独立复评 round2 的 K1（确认在途 UI 可编辑导致新编辑被静默清除）、K2（旧 receipt Board 回退已前进的当前 Board）、K3（扩展版本字符串 `"1"` 被模板强转为数字 `1`），并落实改模型/重载模型清 consent、确认后保留视图 `ui` 建议。未安装/切换桌面、未重启、未推送、未调用真实模型。基线：`main@54a00fd`（候选 whale.7）。方案来源：t-78 方案文档 `d_eaadbed2_9a659194`。

## 范围（已实现）

- **S0 能力清单单一来源**：`src/dshome/platform/studio/engine/capabilities.mjs` 导出 `CAPABILITIES`、`CAPABILITY_GUIDE`、`OPERATION_LIMITS`。`ENGINE_GUIDE`、schema 校验（字段/视图类型与受信扩展白名单）、Host 极限默认值均引用该文件，不再各自维护第二份词汇表。
- **制作助手诚实反馈**：新增只读工具 `workbench_capabilities`（无项目读取、无定义写入）；`workbench_ask` 增加可选 `kind: ambiguity|missing_source|capability_gap` 与 `gaps[]`；`finish()` → Host Job → 客户端 UI 透传 `questionKind`/`questionGaps`，UI 以专用标题和缺口列表显示，不提供普通澄清输入框。旧的无 `kind` 调用保持原输出形状。制作提示词与指南明确要求：超出清单的能力必须 `capability_gap`，禁止用同名表格、台账或手工步骤冒充自动执行；未实现的 triggers/后台调度/自动写回/工具调用不在能力清单或指南中宣称支持。
- **S1 定义 schema 与纯校验**：`extensions` 允许 `{key:'canvas',version:1}` 与 `{key:'operations',version:1}`；定义可含 `operations`，视图可含 `operations` 引用同表作业；`triggers` 顶层键被拒绝（未实现，不声明）。输入字段只读行快照白名单；`instruction` 纯文本，和 portable 共用 `engine/text-guard.mjs` 检查不可见字符、URL/协议相对地址、裸域名/`www.`、本机/共享路径、脚本与凭据赋值；输出字段限于同表可写原始字段并排除主键、`_id`、只读、公式、带 `transitions` 字段；`maxChars`/`timeoutMs`/`maxOutputChars` 有硬上限；`approval` 仅 `required`（`auto` 显式 `UNSUPPORTED`）；凭据/模型/工具/脚本/URL 字段被白名单拒绝。引擎保持纯同步、无 I/O、无模型调用。
- **S2 Host 执行器 + 内存提案台账（仅手动）**：`host/operations.mjs` 新增 Studio RPC：`operationStart`、`operationBatch`、`operationPoll`、`operationStop`、`operationDiscard`、`operationConfirm`、`operationList`（`operationConfirm` 已加入 `STUDIO_WRITE_ACTIONS` 与平台 `studioCode`）。
  - owner-only + peer/连接/生命周期绑定；运行/确认前复核台修订、未归档、`when`、授权；显式 `provider/model` + `consent:true`；每次只做一次无工具 completion。
  - 输入只发送声明字段当前行快照（含公式输入计算值）+ 字段元数据 + `instruction`；无工具、无历史、无文件/网络/凭据；系统提示固定，输入值视为不可信数据。
  - 输出严格 JSON 对象、键集合必须与声明输出字段完全一致，按字段类型/枚举/范围/`maxChars`/总字符上限校验；失败固定码 `OUTPUT_INVALID`/`OUTPUT_TOO_LARGE`，不泄漏 raw 输出或 provider 异常。
  - 提案仅存 Host 内存，字段级 diff `[{table,id,field,old,new}]`，提案阶段 Board/data/revision 不变；人工 `operationConfirm` 经既有 `store.run({action:'edit',...})` 原子写回，支持批量 `runIds` 合并一次 edit、expectedRevision/CAS STALE、requestId 幂等、历史 `restore`、写回不明 `UNCERTAIN` → 同 requestId 仅查 `receipt` 不盲重试。
  - 队列/并发/容量/预算有界：默认 Host 同时 2 个模型作业、每台 1 个、每台 queued/running/proposed ≤4、Host ≤32、每小时 60 次运行/200000 输出字符、提案 30 分钟过期；超限 `CAPACITY`/`OVER_BUDGET`；超时 `TIMEOUT`；不自动重试。容量/预算预检后仍等待模型路由；路由返回后重新读取并复核 `expectedRevision`/归档/行条件，再在同一个无 `await` 的同步临界段检查容量/预算、预留小时名额并入队，因此并发 `operationStart`/`operationBatch` 不能突破每台 4、Host 32 或每小时次数/字符预算，被拒请求不入队也不触发模型 completion。
  - 写回不明的生命周期：`operationConfirm` 发起 store edit 时用 `run.confirming` 阻止 TTL/停止/丢弃并发清理；edit 抛 `UNCERTAIN` 后标记 `proposed + uncertain:true` 并保留 diff/错误码，TTL、轮询、监控、断连/撤权/归档/卸载均不能再把它改成 `expired`/`cancelled` 或清空 diff；只有原 `requestId` 的只读 `receipt` 核对（即使 UI 已刷新到新修订）可转 confirmed，新 `requestId` 与停止/丢弃返回 `UNCERTAIN`，绝不重发写入。UI 以 `runId -> requestId` 记忆首次确认 ID，`UNCERTAIN` 后重试复用；成功或确定性失败后清理。核对 receipt 印证原写入已落库后，Host 结算该提案为 confirmed 并以 `get` 返回**当前最新 Board**（含后续人工修订或归档后的当前态）；已确认提案的幂等重放同样在核对 receipt 后返回当前最新 Board，绝不把 receipt 里的历史修订回退给调用方（后续修订仍通过 `get`/`history` 保留，不重放写入）。
  - stop/timeout/peer 断开/撤权/owner 降权/归档/卸载/dispose 均中止流并取消或丢弃普通运行，不写回；运行记录仅内存，重启/卸载即消失。
- **S3 客户端 UI/i18n/无障碍**：声明了 `View.operations` 的视图卡片提供原生 `<button type="button">` 操作入口（`data-operation` 属性）；Desk 显示 AI 作业面板：待发送字段标签/键/当前值披露、模型加载与下拉选择（必须先显式选择）、同意复选框（每个请求需重新勾选；切换模型或重新加载模型清单会立即清空已选模型与 consent）、运行/刷新、运行状态与固定错误码、字段级 diff 表格、确认写回/丢弃/停止按钮；本地有未保存修改（`dirty/stale/pending/scenarioBusy/opConfirm` 等 `locked`）时确认写回按钮禁用且入口拒绝发送。确认 RPC 在途期间由 tab/session 级 `opConfirm` 锁持有：Canvas 收到 `busy`（只读禁用），`tab.action`、`applyScenario`、`tab.scenario`、普通保存 `edit`/`write`、`begin`/`load`/`reset`/`amend`、关闭 tab 全部拒绝或禁用，直到请求 `finally` 释放；不会出现确认在途时新编辑成功又被成功返回清除的情况。确认成功后用 session `replaceBoard` 的干净 saved 快照替换 Board/data 并清空 `changes/trial/form.modified`，同时保留视图现场 `ui`；`replaceBoard` 拒绝把 Board 退到更低 revision，UI 收到 `next.revision < 当前 board.revision` 的旧 receipt 时保留当前 Board、释放锁并 `tab.load()` 重读最新 Board（Host 本身也返回当前最新 Board）。所有文本由 React 文本节点渲染（不使用 HTML 注入）；错误只显示固定本地化文案与码，不显示 raw exception；纯 v3 台不渲染任何操作入口或面板。中文/英文 locale 键成对新增。
- **Portable/导入导出/升级**：导出/导入保留 operations 与扩展；分享包仍只含定义（无数据、凭据、模型绑定、运行记录/提案）；未知扩展版本/凭据/triggers 明确拒绝；`composeDefinitions` 对含 operations 定义明确拒绝（不静默丢弃）；`addInputViews` 保留声明；旧台升级不产生 operations/triggers。

## 涉及文件

- 新增：`src/dshome/platform/studio/engine/capabilities.mjs`、`src/dshome/platform/studio/engine/text-guard.mjs`、`src/dshome/platform/studio/host/operations.mjs`、`src/dshome/platform/studio/client/operations.mjs`、`docs/STUDIO-OPERATIONS.md`、`test/studio-operations/*`。
- 修改：`engine/schema.mjs`、`engine/actions.mjs`、`engine/index.mjs`、`host/controller.mjs`、`host/index.mjs`、`host/jobs.mjs`、`host/requests.mjs`、`host/drafts.mjs`、`maker/contract.mjs`、`maker/draft.mjs`、`maker/index.mjs`、`portable/compose.mjs`、`store/resolve.mjs`、`client/preview.mjs`、`client/locale.mjs`、`views/index.mjs`、`views/cards.mjs`、`ai/llm.mjs`、`platform/wire.mjs`；四份 CONTRACT 文档同步。
- 既有测试更新：`test/studio-maker/readiness.test.mjs`、`test/studio-maker/budget.test.mjs` 工具数 9→10、18→19（新增 `workbench_capabilities`）。

## 测试（确定性、无真实模型）

运行命令（Node 24.22.3 合并运行时）：

```powershell
& 'C:\Users\kuro\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' --test test/studio-operations/*.test.mjs test/studio-agent/*.test.mjs test/studio-engine/*.test.mjs test/studio-store/*.test.mjs test/studio-portable/*.test.mjs test/studio-host/*.test.mjs test/studio-maker/*.test.mjs test/studio-canvas/*.test.mjs test/studio-client/*.test.mjs test/studio-views/*.test.mjs test/studio-binding/*.test.mjs test/studio-scenarios/*.test.mjs test/studio-sources/*.test.mjs test/studio-integration/*.test.mjs test/studio-editor/*.test.mjs test/studio-xlsx/*.test.mjs
```

覆盖：schema 正负定义与未知扩展 fail-closed（含扩展版本 `'1'`/`'1.0'`/`true`/`null`/缺失/2/0 均 `EXTENSION`，仅严格数字 `1` 接受）、纯 v3 不变、指令 URL/路径/凭据/裸域名过滤与无害斜杠文本放行；手动运行→提案不写回；确认原子写回/批量合并/恢复/幂等/STALE/丢弃/停止/超时/断连与撤权撤销/归档/卸载/写回不明 receipt 核对；gated `listModels` 并发 `operationStart`/`operationBatch` 下每台 4、Host 32、每小时预算、路由期间修订变化重检与 0 次被拒模型调用；短 TTL+慢 store edit 的 UNCERTAIN 保留 diff/不确定标记并仅按原 requestId receipt 结案，普通提案仍过期；receipt 结算/幂等重放返回当前最新 Board（含后续编辑/归档）且不重复写、不回退旧修订；越权与注入输出/输出白名单/类型枚举范围长度校验；队列并发容量与预算/无自动重试；能力清单与 capability_gap（脚本化 Agent、Host、UI）；portable/导入导出/store 严格校验；三个互不相关领域（客户反馈分诊、小说章节起草、库存补货）参数化正反测试、全部键中性重命名测试、实现模块静态词法扫描；客户端 DOM 渲染/披露/模型选择/同意（改模型/重载清 consent）/diff/确认/丢弃/停止/错误/XSS 文本安全/纯 v3 无变化/脏本地编辑阻断确认/确认在途 tab 锁与 Canvas busy 及场景/保存入口拒绝/保留 ui/旧 receipt 不回退并重读/确认后干净 saved 状态/UNCERTAIN 复用首次 requestId。

最近运行结果（2026-12-24 attempt 3 返工，本机合并运行时 Node 24.22.3）：`test/studio-*/*.test.mjs` 共 32 个文件，356 项中 355 通过、0 失败、1 跳过（既有 SDK/Electron 条件跳过项）；`test/studio-operations/*.test.mjs` 54 项全部通过；`test/platform-*/*.test.mjs` 131 项全部通过；`test/dshome/entry/package.mjs` 7 项通过且 `identical:true`。日志保存在 `%TEMP%\t79-studio-tests-attempt3.log`、`%TEMP%\t79-platform-tests-attempt3.log`、`%TEMP%\t79-package-attempt3.log`（临时证据，不入仓）。

候选构建（未安装/未切换）：`node scripts/build-dshome.mjs C:\Users\kuro\DSHOME\Whale-Platform-Candidate-34-whale8-t79-fix2`；`test/dshome/entry/package.mjs` 的试用打包校验为 `identical:true`，与本次候选哈希一致。候选版本 `0.5.0-preview.33-whale.8`，本次返工候选 `index.js` SHA-256 `aeb2a2b284993c7ba5156060ada39d3e2ff431f349638c641af5219c26b722ae`，`client.js` SHA-256 `54e6b7118e2120cad285382b70e9ad1ae1578303a1f2d934155e1275bd45fbc2`；完整清单见构建输出。前两轮候选目录 `Whale-Platform-Candidate-34-whale8-t79`、`Whale-Platform-Candidate-34-whale8-t79-fix1` 保留未覆盖。

## 未验证 / 明确未做

- 未构建/安装/切换候选包到桌面 profile；未重启宿主；未在真实 DSH 窗口中点击验收。
- 未调用任何真实模型/provider，未授权或产生费用；所有执行测试使用确定性 fake LLM，不代表真实模型质量或诚实拒答率（需用户另行授权的 live 冒烟/评测）。
- 未运行独立 reviewer 的 holdout 定义（具备第三个非小说领域实现探针 `stock` 以证明领域无关）；holdout 由 Lead/独立 reviewer 提供。
- 旧宿主（whale.7 打包候选）未实际加载执行：新定义依赖 `operations@1` 扩展，旧宿主按既有 schema 未知扩展 `EXTENSION` fail-closed 行为拒绝；本仓测试验证了新 schema 对未知扩展/版本仍抛 `EXTENSION`，未对旧候选二进制做真机加载。
