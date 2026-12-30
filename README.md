# DSHOME-Plugin

当前版本：`0.5.0-preview.33-whale.32`，面向 DeepSeek Harness `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）。本仓库只保留一个产品主体：**鲸鱼工作台**（启动台、工作台、空间）与 **Studio**（制作区、声明式 AI 作业、来源绑定与版本升级）。本仓库是源码与离线构建工程，不代表已安装或已切换桌面。

## 主体能力

**鲸鱼工作台**：在聊天左栏用 104×38 的「聊天／工作台」拨钮进入独立主面板，不依赖打开会话。启动台、工作台、空间、模板、分享包导入导出、项目分区、版本历史、归档/恢复与彻底删除均保留。平台目录存于 `dshome_platform` v1（single，`catalogs`，owner 键），总容量 16 MiB、单命令 1 MiB，串行事务与修订号 CAS；冲突、断连或未知回执要求先核对，不自动重发。

**Studio 制作区**支持手工设计和助手研发。制作助手用 DSH 原生 Agent 设计操作流程，选择已有视图，必要时用 `tool@1` 实现专用交互。它会用合成输入试用、修正并复测。预览展示设计取舍、验收结果与尚未覆盖的视图。确认后才保存，后续委托修改会自动复跑旧用例。[制作流程和边界](docs/DSHOME-C.md#studio-制作区)

**资料与版本**可只读关联明确授权的本机 CSV、JSON、XLSX，核对版本、空值、公式缓存与路径边界。较早版本平台工作台可预览升级副本，原台保持不变。分享只含定义，导入校验 `{"format":"whale-app","version":3,"definition":{…}}` 三键外壳。

**声明式 AI 作业**：`operations@1` 支持手动/批量作业、字段级 diff 提案与人工确认写回；可显式武装 `edit`/`interval` 触发器，但始终只生成提案，不自动提交或审批。每次真实模型调用的用量与 token 预留由 Host 统一结算。默认不设小时配额，单次最多 16,384 token，最多 4 个并发。运行、提案、武装仅存在内存；断连、降权、归档、重载或重启撤防，不自动恢复。Operations 面板自动对账状态、断连时冻结全部操作并在重连后清除旧选择与同意；撤防取消未确认的触发提案（`DISARMED`）而不影响手动提案或结果不明的提案。详见 [Studio 行为与边界](docs/STUDIO-OPERATIONS.md)。

**受控执行（`execution@1`）** 支持按角色授权、发起任务、查看进度与草稿、审核提案和对账。模型使用固定工具读取授权内容、维护草稿、提交提案。任务台账与草稿独立存储，批准后才通过一次 `store.edit` 原子写入正式表。详见[受控执行契约](docs/STUDIO-EXECUTION.md)。

**阶段流程（`playbook@1`）** 支持手动步进、条件分支和有限回环。默认手动审批。「托管推进」只处理本轮流程启动的任务。「自动批准提案」覆盖本台符合条件的受控任务，开启时就可能写表。两项授权在重启后关闭。当前版本有多份候选、目标丢失或提交结果未明时，先选择、补选或核对，再继续。

**鲸鱼助手** 在右侧抽屉使用宿主会话，跟随当前工作台和选中行。抽屉里的「确认卡」档位（手动、数据自动、全自动）只控制确认卡。卡片内容发生变化或重开后恢复到待审状态时，必须核对新卡。删行、移除表或字段、将原有存储值改为公式等操作始终需要人工确认。模型没有审批任务提案的工具。详见[鲸鱼助手说明](docs/WHALE-ASSISTANT.md)。

**本机项目** 可以关联整个已保存的工作台，或同一张表里的不同记录。每个项目使用独立的 DSH 原生会话，可连接一个主目录和五个附加目录。选择「绑定并规划」后可直接查看下一步、执行一项、核对交付记录，并通过确认卡把结果写回已有表格。普通表格也能使用，详见[项目操作与授权](docs/WHALE-ASSISTANT.md#本机项目)。

**聊天与导航**由 `src/dshome/chat` 独立增强。主聊天支持过程折叠、异常摘要、思考区滚动和右侧小地图。会话工具箱支持关键词、`#回合号` 搜索和页内提醒。左侧原生导航、输入框、工作台与嵌入对话由各自的模块管理。

**主题与入口**通过官方 `theme` 与槽位服务叠加浅深色令牌、品牌字标和版本号。卸载时归还槽位、令牌与事件监听。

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

[五份制作助手实作与验收记录](examples/workbenches/README.md)包括专栏写作、放映厅选座、包装打样测算、稿件流转、批量名单清洗。可从空台直接操作。样例和验收输入都在产品代码之外。

[examples/execution-demo](examples/execution-demo/README.md) 提供一份纯合成的 `execution@1` 分享包（`execution-demo.whale.json`）与配套虚构资料，可在制作区「导入定义」粘贴预览后确认创建，体验任务表单校验、目录只读独立授权、草稿与提案审批。示例不含真实数据，分享包本身不携带行数据，导入后按示例 README 手工补入合成测试行即可。

## 离线构建

聊天单测运行 `npm run test:chat`。设置下文的 `DSH_INSTALL_DIR` 和 `DSH_NODE_EXECUTABLE` 后运行 `npm run test:chat-browser`，使用本机 Edge、宿主 React 和合成会话验证交互。可用 `DSH_TEST_BROWSER` 指定 Chromium 可执行文件。

推荐使用 Node 24 和 pnpm 11.25.0。首次安装按 `pnpm-lock.yaml` 校验所有依赖。已有完整本地缓存时，可在安装命令中加 `--offline`。

```sh
pnpm install --frozen-lockfile --ignore-scripts
node scripts/build-dshome.mjs <尚不存在的仓外绝对目录>
```

输出恰为 9 个文件：`package.json`、`index.js`、`client.js`、`cordis.patch.yml`、`icon.svg`、`locale/en.json`、`locale/zh.json`、`README.md`、`LICENSE`。构建在内存完成并按面校验输入：Host 不可引入浏览器/客户端代码，Client 不可引入 Host/Node 内置依赖，Studio 各区域按共享/客户端/Host 划分；未授权输入、外部依赖、缺失必需模块、警告或语法错误直接拒绝。目标目录已存在或位于源码、宿主、依赖、用户配置目录内时拒绝写入。构建不会安装、启动、切换桌面或修改现有候选。

## 测试与复核

| 验证范围 | 从源码根运行 | 额外条件 |
|---|---|---|
| 平台与 Studio 全量回归 | `npm test` | 包含下列审查回归、状态机和重复构建。未指定 SDK 时单独跳过真实存储探针。 |
| 五台操作回放与独立复验 | `node --test test/studio-acceptance/products.test.mjs` | 读取五份实际分享包，无需模型、SDK 或桌面。 |
| 审查回归 | `npm run test:integrity` | 19 条失败断言、2 个对照、1 项查询成本检查。夹具都在仓库内。 |
| 托管状态机 | `npm run test:playbook-invariants` | 用 `PB_INV_EXTRA_COUNT`、`PB_INV_SEED_START`、`PB_INV_STEPS` 可复跑更多随机序列。 |
| 可重复构建 | `npm run test:build` | 校验双入口及两次内存构建所有文件的 SHA-256。 |
| 独立 Python 对账 | `npm run test:studio-cross-check` | `STUDIO_QA_PYTHON` 指向安装了 `openpyxl` 和 `xlsxwriter` 的 Python。 |
| 模拟挂载与存储 | `npm run test:package` | `DSH_SDK_ROOT` 或 `DSH_INSTALL_DIR` 指向 0.4.0-rc.1 SDK 包根（ASAR 路径见表下说明）。使用 ASAR 时还要设置 `DSH_NODE_EXECUTABLE`。 |
| 打包后的切换、导航与重开 | `node test/platform-mode/run.mjs <临时候选目录>` | 设置 `DSH_INSTALL_DIR`（同上）与 `DSH_NODE_EXECUTABLE`，候选包位于系统临时目录。 |
| Studio/Center 隔离 UI 审计 | `node test/ui-browser/run.mjs --source . --out <临时目录> --expect-fixed` | 必须设置 `DSH_INSTALL_DIR`（安装版 SDK，ASAR 路径同上）与 `DSH_NODE_EXECUTABLE`；可选 `DSH_TEST_BROWSER`；脚本没有本机默认路径，使用合成数据与隔离浏览器，不部署。 |

0.4.0-rc.1 安装版把 SDK 包放在 `app.asar/dsh` 下，外层 `app.asar` 根只有桌面壳依赖。上文与表中的 `DSH_INSTALL_DIR` / `DSH_SDK_ROOT` 在 ASAR 安装版均应设为 `<安装目录>/resources/app.asar/dsh`（例如 `D:/DeepSeekharness/resources/app.asar/dsh`），`DSH_NODE_EXECUTABLE` 指向 `DeepSeek Harness.exe`；上述脚本会自行给子进程设置 `ELECTRON_RUN_AS_NODE=1`。

这些检查使用合成输入和隔离存储。真实桌面与在线模型验收需另行明确启用。`npm test` 不切换桌面，也不调用在线模型。

## 边界

- `operations@1` 仅对已有记录生成同表字段建议，始终需要人工确认。受控任务可以提议新建记录和跨表修改，审批设置与抽屉确认卡相互独立。
- 项目分区名只区分工作数据。制作区的来源读取、工作台的本机项目、DSH 文件与终端权限分开管理。目录关联不会提高宿主权限。
