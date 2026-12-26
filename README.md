# DSHOME-Plugin

当前版本：`0.5.0-preview.33-whale.8`，面向 DeepSeek Harness `0.3.0-rc.5`。本仓库只保留一个产品主体：**鲸鱼工作台**（启动台、工作台、空间）与 **Studio**（制作区、声明式 AI 作业、来源绑定与版本升级）。本仓库是源码与离线构建工程，不代表已安装或已切换桌面。

## 主体能力

**鲸鱼工作台**：在聊天左栏用 104×38 的「聊天／工作台」拨钮进入独立主面板，不依赖打开会话。启动台、工作台、空间、模板、分享包导入导出、项目分区、版本历史、归档/恢复与彻底删除均保留。平台目录存于 `dshome_platform` v1（single，`catalogs`，owner 键），总容量 16 MiB、单命令 1 MiB，串行事务与修订号 CAS；冲突、断连或未知回执要求先核对，不自动重发。

**Studio**：从制作区手工设计或让模型生成草案，先预览再确认创建，模型不直接写库。来源绑定只读解析经明确授权的本机 CSV/JSON/XLSX，核对版本、空值、公式缓存与路径边界。较早版本平台工作台可预览升级副本，原台保持不变。分享只含定义，导入校验 `{"format":"whale-app","version":3,"definition":{…}}` 三键外壳。

**声明式 AI 作业**：`operations@1` 支持手动/批量作业、字段级 diff 提案与人工确认写回；可显式武装 `edit`/`interval` 触发器，但始终只生成提案，不自动提交或审批。每次真实模型调用的用量与 token 预留由 Host 统一结算。默认不设小时配额，单次最多 16,384 token，最多 4 个并发。运行、提案、武装仅存在内存；断连、降权、归档、重载或重启撤防，不自动恢复。Operations 面板自动对账状态、断连时冻结全部操作并在重连后清除旧选择与同意；撤防取消未确认的触发提案（`DISARMED`）而不影响手动提案或结果不明的提案。详见 [Studio 行为与边界](docs/STUDIO-OPERATIONS.md)。

**受控执行（`execution@1`）** 支持按角色授权、发起任务、查看进度与草稿、审核提案和对账。模型使用固定工具读取授权内容、维护草稿、提交提案。任务台账与草稿独立存储，批准后才通过一次 `store.edit` 原子写入正式表。详见[受控执行契约](docs/STUDIO-EXECUTION.md)。

**阶段流程（`playbook@1`）** 支持手动步进、条件分支和有限回环。默认由负责人手动审批。开启本台「自动批准提案」后，任务结束时自动处理新增和修改提案。选择托管推进还会按流程进入下一阶段。重启后自动批准关闭，托管流程不会自行恢复。

**鲸鱼助手** 在右侧抽屉中使用宿主会话，跟随当前工作台和选中行。助手可查表、生成改台或数据修改确认卡、发起受控任务。抽屉内的手动、数据自动、全托管三档仅控制确认卡，删行始终需要手动确认。模型没有审批任务提案的工具。详见[鲸鱼助手说明](docs/WHALE-ASSISTANT.md)。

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

上述离线验证使用确定性模型适配器、合成来源和隔离存储；真实桌面 GUI、在线模型、真实 provider usage 口径、真实断网/多连接与真实用户数据不在离线验证内。安装、切换桌面或重启宿主需另行明确同意，详见 [随包说明](docs/DSHOME-C.md)。

## 边界

- `operations@1` 仅对已有记录生成同表字段建议，始终需要人工确认。受控任务可以提议新建记录和跨表修改，审批设置与抽屉确认卡相互独立。
- 项目名只用于区分工作数据，不是权限隔离；来源读取必须经用户明确授权并受路径、大小、类型与版本核对约束。
