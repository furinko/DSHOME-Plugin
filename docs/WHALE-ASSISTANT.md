# 鲸鱼助手（第一期：右侧常驻抽屉实时协作）

适用版本：`dshome-plugin@0.5.0-preview.33-whale.8`、DSH `0.3.0-rc.5`。本文记录第一期已实现与验证的范围、权限与安全模型、已知边界和验证证据。鲸鱼助手是跨工作台的通用协作入口：不局限于声明 `execution@1` 的台，旧版/普通 v3 工作台同样可以使用。

## 1. 定位与入口

- 入口：Studio 顶栏标签栏最右侧的「鲸鱼助手」（`data-assistant-toggle`）开关按钮，打开右侧常驻抽屉（`data-assistant-drawer`，覆盖在工作台库与 Desk 右侧，不遮挡左侧区域，支持 Escape 收起）。
- 上下文：抽屉自动跟随当前激活标签页的工作台（`boardId`、名称、revision）与用户当前选中行（`ui.selected` 归一化为 `selectedRowsByTable` 行 `_id` 列表，字符串单选与数组多选均兼容）。每张工作台各自记忆自己的助手会话（切换标签不串话）。
- 会话模型：抽屉与 Host 侧助手会话管理器通过既有 `api.studio` 桥通信（8 个子动作：`assistantOpen`、`assistantSend`、`assistantGet`、`assistantStop`、`assistantConfirmCard`、`assistantDismissCard`、`assistantReset`、`assistantCardDetail`）。**未修改** `wire.mjs` 的 zod envelope、`STUDIO_WRITE_ACTIONS` 或 `bridge.mjs` 的写栅栏。
- 多轮模型循环：助手在 Host 侧使用自己的多轮工具循环（`host/assistant-core.mjs` 的 `runAssistantLoop`），直接调用宿主 `llm.stream` 流式接口（携带 `messages` 历史与 `tools` 声明），支持文字增量预览（前端运行期每 400ms 拉取快照渲染 `streamText`）。**不修改也不复用单轮隔离契约的 `runMaker` / `runTaskAgent` / `agent.runAgent`**。

## 2. 第一期范围（明确做与不做的）

- **做**：
  - 实时多轮对话与插话：助手运行时用户可以继续发送消息（插话进入 `session.inbox`，在当前工具批次全部结果落盘到历史后、下一次模型调用前注入，绝不插入到未闭合的工具调用与结果之间）；「停止生成」中止模型流并保留半截回复，未发出的插话退回输入框。
  - 只读查台：工作台结构概览（表/字段/transitions/公式/权限/视图）、分页读完整定义 JSON、查询表行（含公式计算值，支持 `_id`、投影、eq/in/contains 与分页）、读 `ENGINE_GUIDE` / `CAPABILITIES` 切片、只读列出受控任务摘要（不启动/暂停/批准任务）。
  - 会话内临时草稿：`wb_write_draft`（`create`/`append`/`replace`，单次 ≤60,000 字、单篇 ≤262,144 字，支持长章节分段追加）与 `wb_read_draft` 分页读取。草稿只存在会话内存，不落正式表。
  - 对话改台 + 确认卡：会话级改台草案（`patch` 原子 JSON 补丁 + `validateDefinition` 白名单），`wb_validate_definition` 用 `revisionOf` 在保留现有行数据的投影上预演并试算公式，`wb_stage_design_card` 生成改台确认卡（含变更 diff、统计与 `execution@1` 权限摘要卡 `buildExecutionSummaryModel`）。用户点击「确认应用」才调用 `store.run('revise', { expectedRevision, requestId })` 单次写入。
  - 数据修改确认卡：`wb_propose_data_change` 支持 `add`/`edit`/`transition`/`remove`（自动识别带 `transitions` 字段的更新用 `transition`），值可以是字面量或 `{draftId, revision}` 引用本助手草稿（写入时解析为草稿正文快照）。先在内存里 `editData` 完整预演类型、约束、主键唯一、状态迁移边（失败直接把错误码/原因返回给模型自纠、绝不生成卡片），通过后才生成卡片。同一工作台未确认的多次数据修改**累积到同一张卡**，用户一次点击确认后经一次 `store.edit` 原子写入（Board 只 `+1` 修订）。
- **不做（第一期明确排除）**：
  - 不代发起后台 `taskStart` 任务、不代跑批次任务；
  - 不让 AI 自主批准提案（绝不调用 `taskDecide approve` 冒充 owner；`actor` 审批账本保持真实）；
  - 不做沙箱无人值守全托管直写；
  - 不接入任意 shell、任意网络、任意脚本工具；不授予目录文件读取工具（`project_read` 不在助手工具集中）。

## 3. 安全、生命周期与预算模型

- **确认卡与防覆盖**：
  - 改台/数据卡在 Host 侧保存完整执行载荷（`draftDefinition` / `actions`），快照轮询只下发轻量预览投影（权限摘要、`diff`、截断预览与字数），用户点「查看详情」才按需调 `assistantCardDetail` 取全文。
  - 确认前重新 `store.get` 检查 `board.revision === card.baseRevision`；不一致则卡片标 `stale` 失效，**绝不覆盖外部修改**，并向后续对话注入 `[系统事件]` 说明。`store.run` 内部还有 `expectedRevision` CAS 二次把关。
  - 幂等：卡片首次确认后 `status='committed'`，重复点击直接返回现状不再写；单次写回使用确定性 `requestId = 'asrc_' + cardId`（同一卡多次/并发提交由 store 的 `requestId` + digest 幂等去重），Host 侧 `card.promise` 单飞合并并发确认，前端另有同步 `confirmingRef` 锁保证双击只发 1 次确认 RPC。数据修改写回后清理会话内 `dataDraft`，改台写回后清理对应 `designDraft` 并使同板其他待确认改台卡作废。
  - 用户点击「暂不应用」使卡片 `dismissed` 并注入 `[系统事件]` 告知模型未写入，模型不会在下一轮重复推同一张卡。用户在普通输入里伪造以 `[系统事件]` 开头的文本会被改写为 `用户补充：…` 前缀，不能冒充宿主可信状态事件。
- **Peer 归属与生命周期**：会话创建时绑定 `peer`（连接 `AbortSignal`，与 `jobs.mjs` 的 `peer` 语义一致），所有会话 RPC（包括确认、详情读取、取消）都校验 `session.peer === access.peer`，跨连接/跨会话一律 `NOT_FOUND`（不泄露存在性）。后台模型轮不使用单次 RPC 的请求 signal（RPC 返回即失效），而是使用会话自身的 `turnCtrl` + `peer` 信号，并在每步与每个工具前后检查 `owner()`、`!closed`、`generation` 一致；断连、`revoke(peer)`、降权或 Host `dispose` 都会中止全部在途模型流。
- **历史完整性与重置隔离**：`repairToolHistory` 在轮次异常/中止后补齐所有未应答的 `tool-call` 对应的 `CANCELLED` 工具结果，确保下一轮发给 `LlmRuntime` 的历史永远没有悬空工具调用；`projectHistory` 按「assistant + 连续 tool 结果」原子单元做尾部窗口裁剪，绝不把工具结果与它的调用拆散。`assistantReset` 通过 `generation++` 与整体替换数组/Map 隔离旧异步轮的迟到写入（旧轮 `finally` 不会污染新会话的 `status`/`streamText`）。
- **`llm.stream` 消息契约（已核对宿主 rc.5 asar 源码并由 Electron 探针验证）**：
  - `assistant` 历史消息携带 `source: { kind: 'model', provider, model }`（宿主 `LlmRuntime.forAdapter` 会读取 `message.source.replayState`，缺 `source` 会抛错），`tool` 消息携带 `toolCallId` 与 `source: { kind: 'tool', callId }`，`content` 为非空 `{type:'text',text}` 块；工具参数以 JSON 对象字符串放在 `tool-call` 的 `arguments`。
  - 流块处理遵循 `StreamChunk`：支持 `text`/`reasoning`（reasoning 不进历史、不外传）/`tool-call` 的 `block-start`/`delta`/`block-end`；兼容无参 `{}` 工具仅有空 `argumentsDelta` 而 `block-end` 为 `'{}'` 的适配器行为；`finish.kind` 非 `stop`/`tool-calls`（如 `max-tokens`/`aborted`/`error`）一律拒绝采用并映射到安全错误码，绝不回显 provider 原始错误里的 URL/请求头/密钥。
- **双层预算**：
  - 助手每次模型调用用 `budget.reserve('operation')` 占用共享预算槽——自动受宿主全局每小时总调用数（默认 120）、每小时总 token（默认 1,000,000）、单步 token 预留与最大并发（默认 4）硬顶约束；已启动调用即使失败/中止只要拿到 provider 上报 usage 也会 `settle` 结算，不静默退账。
  - **不消耗** `makerStepsPerHour` / `taskStepsPerHour` 步数配额，也不改动 `budget.mjs` 的任何形状与默认值。
  - 助手管理器独立维护滚动一小时步数（默认 120 步）与 token（默认 400,000）、单会话累计 token（默认 300,000）、单轮最大模型步数（默认 8 步，到达后干净暂停并提示用户回复「继续」）、单步工具数（默认 8 个，超出部分不执行但补 `LIMIT` 工具结果保证工具链闭合），全部在 `llm.stream` 调用**之前**拦截。

## 4. 构建与文件位置

新增文件均在 `scripts/build-dshome.mjs` 白名单内（未放宽构建脚本）：
- Host：`studio/host/assistant-core.mjs`、`studio/host/assistant-tools.mjs`、`studio/host/assistant.mjs`（host 面仅用 `node:crypto` 外部依赖）。
- 共享纯模型：`buildExecutionSummaryModel` 移至共享 `studio/execution/model.mjs`（`execution` 白名单共享模块）；`studio/client/execution-summary.mjs` 改为单行 re-export，既有引用与测试不变。
- Client：`studio/client/assistant.mjs`、`studio/client/assistant-locale.mjs`（中英键集合一致，独立于 `studioZh`/`studioEn` 不改变原词典形状）；`studio/client/index.mjs` 挂载顶栏开关与右侧抽屉。
- 改台卡确认后通知父级 Studio：`onBoardCommitted` 在当前打开的就是该台且**无未保存编辑、不忙**时调用 `tab.load()` 刷新 Desk，否则只刷新列表目录（绝不静默丢弃用户在 Desk 未保存的手工编辑）。

## 5. 已验证与未验证边界（诚实清单）

- **已验证（全部零真实模型、零网络）**：
  - Node 单元/集成/UI 测试：`test/studio-host/assistant.test.mjs`（11 条）与 `test/studio-client/assistant-drawer.test.mjs`（6 条，含抽屉 + 真实 Host 管理器 + 真实内存 store 的端到端组件流），覆盖多轮流式、插话/停止/半截保留/恢复、批量工具上限闭合、预算前置硬闸、计费失败结算、草稿引用 15000 字写入与确认幂等、改台预览权限摘要/`revise` 保行/重命名同步、STALE 外部修改不覆盖与 `wb_reset_design_draft` 自纠、dismiss 同步模型、跨 peer 隔离、草稿旧 revision STALE 自纠、`[系统事件]` 防伪造、IME 组字 Enter 不发送、双击只发一次确认 RPC 与一次 `onBoardCommitted`、`createStudio` 顶栏开关真实挂载开关抽屉。
  - 真实 rc.5 `LlmRuntime` Electron 离线探针：`test/studio-host/sdk-assistant.mjs`（`ELECTRON_RUN_AS_NODE=1` + 本地脚本 `LlmAdapter`，不连网络不调真模型），验证生产 `ports.getLlm = ctx.get('llm')` 路径下多轮工具调用、长草稿引用 `store.edit`、跨轮 `[系统事件]` 历史通过 `forAdapter`、usage 聚合精确与改台 `store.revise` 保行改名。
  - 全量离线套件、打包字节一致性、既有 rc.5 Electron 探针与内存变异负控（详见本轮本地审计报告 `audits/whale-assistant-p1-20261226/`）。
- **未验证（需用户另行授权）**：
  - **真实模型**下鲸鱼助手的多轮工具调用稳定性、长篇章正文写作质量与提示词遵循度（本轮未申请也未调用任何真实模型）；
  - 桌面真实 GUI 鼠标/键盘操作新抽屉的视觉与交互验收（本功能尚未部署到桌面，桌面仍运行原候选 `85d0808`）；
  - 屏幕阅读器全流程、跨进程多窗口同时打开同一助手会话的并发一致性；
  - 助手对话历史跨宿主重启持久化（第一期为内存会话，重启清空，UI 已明示）；后台任务代跑、批次预授权与沙箱全托管属于第二期及以后。
