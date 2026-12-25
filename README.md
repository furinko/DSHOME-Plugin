# DSHOME-Plugin

当前版本：`0.5.0-preview.33-whale.8`，面向 DeepSeek Harness `0.3.0-rc.5`。本仓库只保留一个产品主体：**鲸鱼工作台**（启动台、工作台、空间）与 **Studio**（制作区、声明式 AI 作业、来源绑定与版本升级）。本仓库是源码与离线构建工程，不代表已安装或已切换桌面。

## 主体能力

**鲸鱼工作台**：在聊天左栏用 104×38 的「聊天／工作台」拨钮进入独立主面板，不依赖打开会话。启动台、工作台、空间、模板、分享包导入导出、项目分区、版本历史、归档/恢复与彻底删除均保留。平台目录存于 `dshome_platform` v1（single，`catalogs`，owner 键），总容量 16 MiB、单命令 1 MiB，串行事务与修订号 CAS；冲突、断连或未知回执要求先核对，不自动重发。

**Studio**：从制作区手工设计或让模型生成草案，先预览再确认创建，模型不直接写库。来源绑定只读解析经明确授权的本机 CSV/JSON/XLSX，核对版本、空值、公式缓存与路径边界。较早版本平台工作台可预览升级副本，原台保持不变。分享只含定义，导入校验 `{"format":"whale-app","version":3,"definition":{…}}` 三键外壳。

**声明式 AI 作业**：`operations@1` 支持手动/批量作业、字段级 diff 提案与人工确认写回；可显式武装 `edit`/`interval` 触发器，但始终只生成提案，不自动提交或审批。每次真实模型调用的用量与 token 预留受 Host 级共享硬预算约束（默认每小时 120 次调用、60 个制作步数、1,000,000 token；单次最多 16,384 token，4 个并发）。运行、提案、武装仅存在内存；断连、降权、归档、重载或重启撤防，不自动恢复。Operations 面板自动对账状态、断连时冻结全部操作并在重连后清除旧选择与同意；撤防取消未确认的触发提案（`DISARMED`）而不影响手动提案或结果不明的提案。详见 [Studio 行为与边界](docs/STUDIO-OPERATIONS.md)。

**受控执行（`execution@1`）**：定义可声明 roles/tasks 与只读/草稿/提案 grants，按角色收紧每次 Run 的步数/调用/超时/token（`maxSteps` 含最后 1 步纯文本回复，工具只能在第 `1..maxSteps-1` 步发起，`board_describe` 返回 `limits.maxToolSteps`）。内核通过 7 个固定确定性工具（Board 读取、授权项目只读、草稿读写、提案暂存、计划更新）驱动隔离 Agent；任务台账与草稿持久化在独立存储域 `dshome_tasks` 与 `dshome_task_drafts`；正式 Board 仅在负责人逐提案批准后经一次 `store.edit` 原子提交写入，并支持显式对账与归档/彻底删除清理。Studio 任务面板（`client/tasks.mjs`）只在声明 `execution@1` 的工作台显示，提供首页/发起/进展/草稿/提案审批/对账/控制（`CAPABILITIES.execution.hostWired=true`、`runtimeSupported=true`、`uiWired=true`、`scope:'electron-gui-and-synthetic-real-model-verified'`、`toolCalling/newRecords/crossTable:true`；`writeback.appliesTo:'operations@1'`，`unsupported` 描述 `operations@1`/无控制基线缺口并附 `unsupportedNote`）。已在真实 Electron 桌面窗口 GUI 与合成示例的真实 DeepSeek 模型上完成 `plan_restock`（4 次调用 / 14,992 累计 `totalTokens`）与 `review_contract`（测试导入副本收紧 reviewer `limits` 为 `maxSteps:6, maxTokensPerRun:35000` 后，6 次调用 / 29,479 累计 `totalTokens`）提案→GUI 人工批准→单次 `store.edit`（Board 单次 `+1` 修订）闭环；真模型驳回、真机断网/崩溃恢复、多连接并发与纯键盘/屏幕阅读器全流程仍未验证。P1 新增建台预览权限摘要卡片（`client/execution-summary.mjs`）、默认展开的模板清单与「发起此任务」直达（不绕过模型/输入/同意门禁与 UNCERTAIN 锁）、待人工批准与待对账提案总览跳转、`budget_exhausted/LIMIT` 显示「达到步数或输出上限」（区别于 `OVER_BUDGET` 的「预算耗尽」），以及制作助手按结构选择 `operations@1`/`execution@1` 的蓝图引导（不靠自由文本词表判意图）；**P1 新增引导与交互当前经离线组件/纯逻辑测试验证，尚未做桌面 GUI 或真模型验收**。详见 [受控执行契约](docs/STUDIO-EXECUTION.md)。

**鲸鱼助手（第一期右侧常驻抽屉）**：Studio 顶栏右侧「鲸鱼助手」开关打开右侧抽屉，支持跨工作台多轮实时对话、插话与停止恢复、只读查台（含公式查行与任务摘要）、会话内长草稿分段写作、对话改台预览（含变更 diff 与 `execution@1` 权限摘要）与数据修改确认卡；所有定义与正式表改动均须用户在确认卡上点击确认才单次原子写入（`expectedRevision` 防覆盖 + 幂等 `requestId`），AI 不自批提案、不代跑后台任务。助手走独立多轮 `llm.stream` 工具循环，纳入全局共享硬预算但不占用 maker/task 步数配额，对话与临时草稿为内存态（重启宿主后不保留）。详见 [鲸鱼助手第一期说明](docs/WHALE-ASSISTANT.md)。

**主题与入口**：通过官方 `theme` 与槽位服务叠加 DSHOME 浅深色令牌与品牌字标/版本号，聊天内容与原生导航仍由宿主提供。卸载时归还全部槽位、令牌与事件监听。

## 目录

| 路径 | 职责 |
|---|---|
| `src/dshome/entry/host.mjs`、`client.mjs` | 当前唯一 Host / Client 入口，只引入本平台代码 |
| `src/dshome/platform/core`、`apps`、`modules` | 平台目录纯逻辑、模块/组合定义、集合记录 |
| `src/dshome/platform/center`、`navigation`、`ai` | 主面板、启动台/导航、平台建议助手 |
| `src/dshome/platform/studio` | Studio 引擎、Host、制作助手、来源、绑定、存储、升级、客户端与契约 |
| `src/dshome/platform/shared` | 两侧共用的纯数据校验/预算守卫 |
| `src/dshome/platform/theme`、`switch.mjs`、`mode-locale.mjs` | 当前主题令牌/样式、模式拨钮与少量模式文案 |
| `scripts/build-dshome.mjs` | 唯一构建入口：两个入口的内存打包、白名单校验与独占发布 |
| `bundle/dshome` | 包清单、展示文案、图标与第三方 NOTICE |
| `test/platform-*`、`test/studio-*` | 平台与 Studio 的确定性回归、验收脚本与对账夹具 |
| `test/dshome/entry/package.mjs` | 双构建逐字节一致性、打包安全负控与 SDK 隔离挂载 |
| `docs/DSHOME-C.md` | 随包说明、操作、验证与回退边界 |
| `docs/STUDIO-EXECUTION.md` | `execution@1` 定义契约、内核/工具/Host RPC/存储/审批提交/Studio 任务面板契约与已知限制 |
| `examples/execution-demo` | 可导入的 `execution@1` 合成示例定义、合成只读资料与操作说明 |

## 可导入示例

[examples/execution-demo](examples/execution-demo/README.md) 提供一份纯合成的 `execution@1` 分享包（`execution-demo.whale.json`）与配套虚构资料，可在制作区「导入定义」粘贴预览后确认创建，体验任务表单校验、目录只读独立授权、草稿与提案审批。示例不含真实数据，分享包本身不携带行数据，导入后按示例 README 手工补入合成测试行即可。

## 离线构建

从源码根使用 Node 24 与已锁定依赖（pnpm，离线 store 可用）：

```sh
node scripts/build-dshome.mjs <尚不存在的仓外绝对目录>
```

输出恰为 9 个文件：`package.json`、`index.js`、`client.js`、`cordis.patch.yml`、`icon.svg`、`locale/en.json`、`locale/zh.json`、`README.md`、`LICENSE`。构建在内存完成并按面校验输入：Host 不可引入浏览器/客户端代码，Client 不可引入 Host/Node 内置依赖，Studio 各区域按共享/客户端/Host 划分；未授权输入、外部依赖、缺失必需模块、警告或语法错误直接拒绝。目标目录已存在或位于源码、宿主、依赖、用户配置目录内时拒绝写入。构建不会安装、启动、切换桌面或修改现有候选。

## 测试与复核

```sh
node --test "test/platform-*/*.test.mjs" "test/studio-*/*.test.mjs"
node --test test/studio-acceptance/cross-check.mjs
node test/dshome/entry/package.mjs
node test/platform-mode/run.mjs <已审核的临时候选目录>
```

- 前两条分别覆盖保留的平台/Studio 单元与集成回归，以及 Studio 来源/XLSX/公式/删除/停止等对账；`cross-check` 需 `STUDIO_QA_PYTHON` 指向带 `xlsxwriter`、`openpyxl` 的 Python。
- `package.mjs` 需 `DSH_SDK_ROOT` 或 `DSH_INSTALL_DIR` 指向 0.3.0-rc.5 SDK；SDK 位于 ASAR 时同时设 `DSH_NODE_EXECUTABLE`。它输出 `identical:true` 的 SHA-256 报告并运行隔离 SDK 挂载。
- `platform-mode/run.mjs` 需 `DSH_INSTALL_DIR` 与 `DSH_NODE_EXECUTABLE`，使用桌面 Electron-as-Node 在两个独立进程中验证打包后的模式切换、导航、卸载释放与重开持久化。

所有验证均使用确定性模型适配器、合成来源和隔离存储；真实桌面 GUI、在线模型、真实 provider usage 口径、真实断网/多连接与真实用户数据不在离线验证内。安装、切换桌面或重启宿主需另行明确同意，详见 [随包说明](docs/DSHOME-C.md)。

## 边界

- 平台与 Studio 均不依赖 `sessions` 服务，只提供本文列出的当前功能与自己的存储域。
- 不自动审批、不自动提交、不后台常驻、不自动重试/恢复；operations/制作流程不执行模型提供的工具调用，不新建记录或跨表写回。`execution@1` 任务只允许 7 个固定确定性工具（Board 读/授权项目只读/草稿/提案暂存/计划），不提供 shell/文件/网络/脚本/密钥；正式 Board 写入仅由 owner 批准后经既有 `store.edit` 单次原子提交，任务台账与草稿写入独立存储域，不进入 Board 数据/定义/分享包。
- 项目名只用于区分工作数据，不是权限隔离；来源读取必须经用户明确授权并受路径、大小、类型与版本核对约束。
