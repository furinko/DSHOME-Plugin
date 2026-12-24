# DSHOME-Plugin

## 当前候选：0.5.0-preview.33-whale.8（鲸鱼制作区与通用工作台）

「制作工作台」默认进入制作区。选择模型与资料范围后再开始调查；也可以手工建台。预览不是正式保存。启动台并列显示新版台和原台；原台通过「管理 → 预览升级副本」单独升级，不改写旧目录。回退 32 只打开旧台，不要删除新版存储。

本版提供声明式 AI 作业（`operations@1`：手动或显式武装的 edit/interval 触发 → 字段级 diff 提案 → 人工确认后经既有原子保存写回；运行、提案与武装状态仅内存）、共享用量计量/硬预算护栏与制作助手能力诚实清单（`workbench_capabilities`、`workbench_ask` 的 `kind:capability_gap`）。触发器仅由 owner 显式武装，断连/降权/归档/重启即撤防；仍不支持自动提交/自动审批、后台常驻进程、持久化运行台账/武装、工具调用、新建记录或跨表写入；详见[实施记录与边界](docs/STUDIO-OPERATIONS.md)及[引擎契约](src/dshome/platform/studio/engine/CONTRACT.md)、[Host 契约](src/dshome/platform/studio/host/CONTRACT.md)。

用左上的「聊天／工作台」拨钮进入独立鲸鱼主面板，不需要打开会话。左上「新建会话」改为「制作工作台」，侧栏可选启动台、工作台或工作空间；拨回聊天恢复原生会话栏。旧场景从聊天里的「会话工作台」进入。候选包面向 DSH 0.3.0-rc.5，只用 `node scripts/build-dshome.mjs <不存在的仓外绝对目录>` 构建，根目录的旧 `build` 脚本不是此包入口。见[使用及回退](docs/DSHOME-C.md)与[集成契约](src/dshome/platform/CONTRACT.md)。未安装、未部署。

## 上版：0.5.0-preview.30-novel.1（可选本地小说创作）

原生工作台新增按本地项目启用的「小说创作」视图。普通离线构建不包含本地 Python 适配器，不激活书库工具；定向构建只读取已审定的两份模块，不携带作品、席位映射或个人路径。见[构建与回退](docs/DSHOME-C.md)。

## 上版：0.5.0-preview.29（异常摘要换行、预设按下、小地图诊断与笔记命名）

本版 `dshome-plugin@0.5.0-preview.29` 面向 DSH 0.3.0-rc.4。随包仍带左侧栏同一行的 104×38「聊天／工作台」单按钮拨动开关，以及品牌字标旁的版本号（悬停显示完整预览号，本版为 0.5.0-preview.29）。本版在 preview.28 的过程行折叠与有效栏宽基础上，完成以下交互修正：

- **七类可合并行**：工具调用、上下文、系统提示词、命令、手动压缩、压缩、回合过程。只合并同一个消息流容器内相邻的合格过程行，至少相邻 2 条才折叠成一条摘要，单条保持原样。思考区、用户与助手正文、提问回复、运行状态、原生分组包装、回合尾部、重试、错误，以及隐藏、空或嵌套行都会切断相邻链，不进入摘要。
- **折叠摘要**：真实按钮先显示「N 项 · 类别明细」（类别按首次出现顺序）；非 ok 的工具调用行在摘要文字（同时构成按钮的可访问名）按实际出现情况追加状态计数「失败 ×N · 已停止 ×N · 运行中 ×N · 准备中 ×N」，以 ` · ` 分隔，只列出现过的状态、零计数不显示，顺序固定为 失败 → 已停止 → 运行中 → 准备中，仅统计工具调用行。含失败时摘要文字另用宿主错误色强调（`data-dshm-status="error"`），颜色不是唯一线索；ok、缺失或未知状态保持中性旧文案。摘要只含固定词表与计数，不包含正文、工具名、参数、输出或错误首行。
- **窄宽摘要**：中性摘要仍是单个纯文本节点，保持单行省略（`white-space: nowrap`、`text-overflow: ellipsis`），窄宽下也不换行。异常摘要（失败、已停止、运行中、准备中任一状态出现）在窄宽下允许换行，不截断状态计数：每个状态词连同计数（如 `失败 ×1` / `Failed ×1`）是独立的不可折断 token（`white-space: nowrap`），按钮与折叠标题高度随内容增长，展开时恢复原行高；完整文字仍逐字构成按钮的可访问名，含失败时的错误色保留，展开/收起后焦点留在摘要按钮。
- **预设按钮的按下**：文件布局的「开发／审阅／专注」预设只有在配置的 `side`、`wrap`、`width` 三项均匹配该预设，且当前连续宽度 fit 不存在或恰好等于该预设的整数宽度时，才显示 `aria-pressed="true"`。分数宽度即使被量化为预设的整数配置（例如 28.6% 存为 29%）也不高亮任何预设；点击预设会写入精确整数配置并清除 fit，之后才对应该预设。
- **小地图默认导航与诊断**：小地图默认的 `aria-description` 只说明导航操作（点击定位、拖动视口框浏览、在图上滚动定位、Esc 取消拖动、方向键滚动、Page Up / Page Down 翻页、Home / End 到首尾），不包含诊断话术。普通拖动以及按住 Ctrl 或 Shift 的拖动默认走同一条实时导航路径：不启动测量、不生成报告。诊断入口默认关闭、仅在页面内存中、不持久化（刷新或重载后失效）：调用 `setMinimapDiagnostics(true)`，或在页面 DevTools 控制台设置 `globalThis.__DSHOME_MINIMAP_DIAGNOSTICS__ = true`（仅严格布尔 `true` 生效；`setMinimapDiagnostics(false)` 或删除该全局属性即可关闭）。开启后从下一次拖动起，Shift+拖动走「Shift 新路径」、Ctrl+拖动走「Ctrl 原路径」并产生本地测量报告：主线程 rAF 回调频率（不是 GPU 帧率）、帧间隔与同步处理 p95、超过 33.3 ms 的帧占比和 scrollend 次数；未开启时没有这些测量或报告。
- **工具箱新建笔记命名**：工具箱「本机文档」的「新建笔记」在每个会话（shelf）内各自从 1 起单调递增，生成唯一名称「笔记 N」/「Note N」；预览不占用或改变序号，移除标签或清空会话也不回收、不回退旧号，全部移除后再新建继续递增。新名字会避开该会话已打开标签的显示名与 `.txt` 导出建议名（大小写不敏感；本地文件保留原名且不消耗序号；新建之后才打开的同名外部文件仍保持原名）。同页各会话合计最多 24 份文档（笔记与预览合计）的容量不变；容量已满等失败可能跳号，已消耗的序号不复用。序号只存在于页面内存，控制器销毁或插件重载后重新开始。
- **展开状态**：由插件按成员标识保存在本页内存、按当前会话隔离；新会话从收起开始，切换会话或切换语言导致控制器重连时复位，不写入持久化存储。展开/收起使用原生按钮（Enter / Space），操作后焦点保留在摘要按钮。
- **文件栏宽度**：布局宽度仍保存为 22–45 的整数百分比；当文件树与文档同时可见且分栏容器宽于 620 像素时，文件栏至少保留 204 像素，实际渲染宽度、布局滑块及分隔线的 ARIA 值、指针拖动、方向键与双击复位统一采用受此下限约束的有效百分比；右侧布局镜像成立，单栏与隐藏文件栏维持原行为。

## 左侧栏模式控件：同行并排的单按钮拨动切换（当前源码）

展开左侧会话栏后，原生「新建会话」按钮保留余下宽度，右侧 8px 间距处同行并排一枚 104×38 的「聊天／工作台」（英文 Chat／Desk）单拨动按钮，两者同顶同底。整个按钮就是同一个原生按钮热区：软品牌淡底、一条冷板岩边线，白纸片（深色为抬高的海军蓝片）随当前模式滑到一侧；两个标签始终可见，选中标签改用 DSHOME 字标墨蓝、字重 600，字前带一颗 5px 同色墨点，未选标签为次级墨色。点击已选侧、未选侧、纸片、内边距或外侧扩展带任意位置都会翻转到另一模式；双击是两次独立按下，按住鼠标未抬起不切换。聚焦后按 Space / Enter 每次按下切换一次，不再有方向键或 Home／End 漫游。没有状态提示时实时状态区仅对读屏可见、不占高，包装高约 41px；有提示时在工具栏下方另起整行并可在宽度内换行，不挤压按钮或原生「新建会话」。没有原生新建会话行时，可用侧栏底部的鲸鱼图标进入或退出。原生品牌行、折叠按钮与版本号保持不变。Windows 原生标题栏折叠时不显示侧栏底部，请先展开；鲸鱼主区也有「返回聊天」。

以下 2026-11-02 的候选记录为历史资料，不再代表当前源码。

## Historical candidate: 本机文件夹、格式预览与鲸鱼窄工具栏

左侧保留鲸鱼 Logo，工作区/会话收进抽屉；模块栏合并、操作区可专注放大。本机文件与文件夹分开添加，支持常用格式本地预览。完整 Office 编辑尚未实现。独立候选，未部署；见 [能力、证据与限制](docs/LOCAL-FORMATS-NAVIGATION-2026-11-02.md)。

## Historical candidate: 文件树与拖动交互整理

本机文件融入文件树；操作区拖入与原生聊天附件分流；模块使用指针拖动、距离阈值、落点与跟随提示、Esc 取消。参考淋雨家工作台的文件/预览分工与紧凑标题。独立候选，未部署；见 [范围与验证](docs/FILES-DOCKING-2026-11-02.md)。

## Historical candidate: 直接拖动与本机文件

模块标题和标签可直接停靠；本机文本文件可选择或拖入，具有浏览器写入句柄时保存回原文件，否则明确导出副本。独立候选，未部署。请阅读 [能力与验证边界](docs/DRAG-LOCAL-FILES-2026-11-02.md)。

## Historical candidate: 日常交互优化

打开文件、搜索操作和新建内容直接可达；布局管理集中到一个入口，标签带独立关闭按钮，焦点与冲突措辞整理。独立候选，未装载。范围、证据与限制见 [交互优化记录](docs/INTERACTION-2026-11-02.md)。


## Historical 2026-11-02 records: early mode-switch candidates (superseded)

Earlier notes here described experimental switch placements and an inline header switch; those candidates were never the current production layout and are preserved in git history only. The current source places the single 104×38 toggle button beside the native New Session button on the same toolbar row in the expanded left sidebar, as described at the top of this file. Historical limits and verification notes remain in [fixed-mode record](docs/FIXED-MODE-BRAND-2026-11-02.md), [toolbar record](docs/WHALE-TOOLBAR-2026-11-02.md) and [chat-preserve record](docs/CHAT-PRESERVE-2026-11-02.md); they do not accept the current source.

## Previous baseline: whole-window modular workbench

Candidate `0.4.0-preview.1` redesigns DSHOME as a lighter modern workspace: new chrome and panel hierarchy, filename tabs, quick file/command palette, editor line numbers, and an adaptive single-module view for narrow windows. Source, isolated SDK/Chromium interactions and read-only independent review are complete. This redesign was **loaded and accepted for the listed Linux production workflows on 2026-10-31**, without restarting or upgrading DSH. See [production acceptance and the existing-page refresh limitation](docs/PRODUCTION-MODERN-2026-10-31.md) and the [redesign record](docs/UI-UX-REDESIGN-2026-10-31.md).

The genuine **原版 / 工作台** switch still uses the same native application root, with the native conversation beside the work area. The previous `0.3.0-dual.1` was loaded and accepted for the listed Linux production workflows on 2026-10-31: [previous production acceptance](docs/PRODUCTION-ACCEPTANCE-2026-10-31.md).

- Filterable, refreshable workspace file listing, canonical-path document reuse, editable documents, literal Unicode search and Ctrl/⌘+F / Ctrl/⌘+S. Explicit save uses Host version-conflict checks and unknown-result reconciliation.
- Multiple documents, webpages, notes and real SDK terminals; shared workspace content does not transfer terminal ownership between sessions.
- Layout editing with cancel/apply, split resizing, swap, tab merging, collapse/expand and maximize; stable content containers preserve current drafts and running processes.
- Project-scoped layout import/export, named presets and layout storage with backup, quota/corruption/transaction recovery and cross-page conflict handling. Layout storage does not contain document text, webpage URLs or process identities; reload never replays commands.
- Explicit document-selection references to the native composer. Opening a tool does not automatically share its contents with AI.
- Retained-scene draft export and guarded release. New connection generations cannot silently borrow old file or terminal authority.
- Trusted component extensions with bounded per-instance JSON state: [current extension contract](docs/MODULE-EXTENSIONS.md). This is not an untrusted-code sandbox or an execution-permission grant.

### Verification and remaining limits

The host compatibility range is `>=0.2.1-rc.2`; installation does not require an upgrade to exactly rc.3. The bundled layout remains derived from the audited rc.3 source and its build-time source/anchor checks remain in place. The installed Linux rc.2 layout has the same implementation after normalizing CSS module identifiers and build-path comments. A version range is an installation requirement, not evidence that every future host release has been tested; host API and production behavior still need verification when they change.

Isolated browser evidence uses actual public SDK, filesystem, native composer, Gateway WebSockets and PTYs; workspace catalog/navigation, authorization answers and connection-generation notifications include explicit fixtures. The current Linux run passes the filesystem/symlink/PTY cases. Historical Windows EPERM results are preserved and are not reclassified as passes. Production upgrade acceptance, OS-level IME and Windows/macOS/Electron remain separate checks. Read-only independent review covered the changed source and existing evidence; it did not operate the host or issue a production acceptance certificate.

Current candidate and acceptance matrix: [2026-10-31 completion record](docs/ACCEPTANCE-2026-10-31.md). Historical focused evidence: [layout/visual checks](docs/PROGRESS-2026-10-30-DESIGN-INTERACTIONS.md), [multiple documents and terminal owners](docs/PROGRESS-2026-10-30-MULTI-INSTANCE.md), [legacy terminal fault/reconnect tests](docs/PROGRESS-2026-10-30-TERMINAL-RECOVERY.md). The whole-window suite also verifies a real successful terminal close with a deliberately lost acknowledgment: workspace release/reload remain blocked until explicit idempotent retry. Its single expected browser network error is retained, not silently filtered.

Code replacement, removal and refresh are not lossless content recovery. Save/export drafts and reconcile unknown writes before upgrading. Never infer deployment permission from a passing test, commit or build. Whole-window active-terminal connection changes, extension failure/replacement, retained-scene release, package checks and independent code review are now covered. Loading any later candidate still requires that operation’s explicit approval.

Build with `node scripts/build.mjs`. Existing prepared environments without npm can run `node scripts/run-local-regressions.mjs test`, `node scripts/run-local-regressions.mjs test:dual` and `node scripts/run-local-regressions.mjs test:foundations`. Real SDK tests require `DSH_SDK_ROOT` pointing to an existing installation root. Run `npm run test:setup` once to prepare the repository-owned `.dev-sdk` dependencies; it never upgrades DSH. Browser tests additionally require `WORKBENCH_BROWSER` pointing to an existing Chrome/Chromium executable. `node --test p0/browser.mjs` runs the whole-window integration scenario. Do not modify shared dependency junctions or the live-linked checkout to prepare tests.

## Historical V2 Sidebar preview: 0.3.0-workspace.0-dev

This branch contains the **in-development V2 workspace**, not a completed A1–A8 release. It composes a plugin-owned native Sidebar panel with files, an editable document, a real SDK terminal and a sandboxed webpage. Project/content state is separated from editable layouts; document writes use Host identity, workspace and version checks. The native conversation/composer is not moved into a second React root.

V2 now has a Host half and a build step. Use `npm ci` and `npm run build`; generated `lib` artifacts and the lockfile are committed. `npm test` runs the legacy/selector suite. Layered SDK tests additionally require a compatible installed SDK (`DSH_SDK_ROOT`) and the separately prepared `.dev-sdk` browser fixture dependencies; the current fresh-checkout bootstrap is `DSH_SDK_ROOT=/path/to/existing/dsh npm run test:setup`. See [development evidence and limitations](docs/WORKBENCH-V2-DEVELOPMENT.md).

**Lifecycle limit:** the configuration-update preflight is not a code-HMR veto. Code replacement, plugin removal and refresh can release workspace content. Save/export documents, reconcile unknown save results, and close project/terminal work before upgrading. Layout recovery does not restore webpage form memory or terminal processes. HMR tests deliberately measure this destructive boundary; they do not certify lossless recovery.

The current preview has isolated real-SDK/Chromium/FS/PTY evidence, but approved-design visual completion, some integration/lifecycle cases and independent whole-product review remain open. A commit/push does not install or redeploy this branch. Do not treat historical V1 APIs below as V2 extension contracts.

## Historical V1 module-launcher foundation: 0.2.0-workbench.3

This is a **module-launcher and native-panel composition foundation**, not a finished arbitrary docking editor. In Workbench, **自定义** selects visible module entries and moves them up/down; **恢复默认模块** resets that session. Hiding an entry never closes its open tabs, terminates a process, or discards a draft. Configuration is session-local memory only, lost on reload; no user/profile settings are written. The toolbar order does not reorder existing native tabs.

The built-in file, browser and terminal modules are registered through the same API as extensions. An extension first registers its actual panel kind with the host, then registers a launcher (and releases it on unload):

```js
const unregister = window.__dshomePluginWorkbench.registerModule({
  id: 'metrics', kind: 'metrics', label: '指标',
  description: '打开已注册的原生指标面板', defaultEnabled: false,
});
// unregister(); // removes only this launcher, not native tab content
```

Unknown host kinds stay visibly unavailable; registration never creates a fake panel. Definitions are copied, duplicate IDs rejected, and stale session callbacks cannot reconfigure or collapse the arriving session. Extensions must re-register after the Workbench instance reloads. Only native panel kinds are supported here, not arbitrary render callbacks, commands or write endpoints.

The layout fix removes the proportional CSS grid override. DSH 0.2.1-rc.2 and rc.3 use a separately sized, absolutely positioned right panel, so changing only outer tracks produces a blank gutter. The host now owns tracks, panel width, resize handles, split-room budgets and narrow fullscreen together. The **分栏** action and native tab dragging compose actual panels within the host's limits; custom arbitrary docking, saved layout presets and a writable editor are **not implemented**.

`npm run test:workbench` tests module behavior with explicit service/React doubles. `npm run test:workbench-browser -- --browser /path/to/chrome --output /path/to/report.json` runs an isolated headless Chromium regression using the frozen packaged rc.3 CSS and column solver. It checks adjacent panel geometry, native handle alignment, multiple widths/resizes and customization controls. This is not an authenticated production GUI, real React integration, file editor, terminal or IME test. Initial fixture assertion/scheduling failures remain in the audit logs; do not count them as product passes. Loading this candidate into a running profile still requires separate explicit approval.

## Packaging fix: 0.2.0-workbench.2 (historical)

The package uses a declared, package-relative, content-keyed empty host re-export. This avoids retaining an older client path when a host caches metadata by Loader name and resolution base. No private cache clearing, DSH core patch, or extra host behavior is introduced. Actual `dsh-app-boot` normalization and `ClientModuleRegistry` methods are regression-tested with isolated Loader inputs. A deployment also verified HTTP 200 containing the complete new client script; that is not an authenticated GUI/DOM or interaction test.

A consolidated web client kit for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): brand theme, conversation card layout, a VSCode-style turn minimap, and reminder notifications, in one plugin.

The original V1 was a pure client plugin. The current V2 preview adds Host services, runtime dependencies and a build step as described above.

## Workbench preview (0.2.0-workbench.1)

The default remains Original. This repository contains the preview implementation; committing or pushing it does not install or reload it in a running DSH profile. The additive session-header **原版 / 工作台** switch and a small overlay launcher use the resident conversation and composer; no chat/view component is replaced or moved.

- Entering Workbench opens the official `files` tab once per session only if its launcher is enabled and the host provides it; later toggles reuse native tabs. Missing or hidden files never blocks another module or automatically opens a terminal.
- Geometry remains entirely native at all sizes. No proportional override or resize-handle hiding remains; use the native outer handle to resize and native tab/split controls to compose panels.
- The workbench toolbar opens **文件 / 网页 / 终端** only through the host's registered types, and **分栏** uses the host's room/budget checks. No terminal starts automatically.
- **返回原版** removes the Workbench presentation and restores the panel's prior collapsed state when appropriate; it never closes tabs or changes message/draft data. Preferences are session-local and in memory; a reload starts in Original.
- `workbench: false` disables and removes this feature. `__dshomePluginWorkbench.status()` reports support/failure; absent APIs or missing semantic anchors leave Original intact with a visible explanation.

**Not implemented:** the current public `workspaceFiles` API only reads/lists/stats/watches. This candidate does not claim a writable file editor, save-to-disk, selection-to-composer or diff-apply implementation, and never adds a private file-write endpoint. Native file previews and the existing conversation/tools are real; the earlier standalone HTML's simulated save/diff actions are not shipped here.

Run `npm run test:workbench` for the new feature. The captured baseline already has two failing notification source-pattern assertions; this version preserves those same two failures rather than masking them. DOM and Workbench tests use explicit service/React doubles, not the authenticated production GUI. The optional browser fixture exercises DOM/CSS with doubles, not real files, terminals, IME, or production activation. Loading or updating a running profile requires separate explicit approval.

### Host SDK regression

`npm run test:client-registry` resolves the real Host SDK from local dependencies, or from a checkout/install root supplied as `DSH_SDK_ROOT`:

```sh
DSH_SDK_ROOT=/path/to/deepseek-harness npm run test:client-registry
```

Verified with isolated SDK captures from DSH 0.2.1-rc.2 and rc.3. Missing SDK modules fail explicitly rather than silently skipping. The test creates and removes its own temporary old-package fixture, checks the same-name stale-path behavior, and simulates a remove/add batch using the real registry methods. It does not alter a live registry or restart DSH.

## Features

### 1. Theme
Registers the brand accent through the official `theme` service and replaces the stock brand slots.

- Brand blue `#4D6BFE` in light mode, lifted to `#6B84FF` in dark so it keeps contrast against the navy background.
- Deep-navy dark palette.
- Replaces `sidebar.brand.mark`, `sidebar.brand.name`, and `conversation.hero.brand.mark`.

### 2. Conversation layout
- **Card isolation** — tool calls, commands, and system injections get their own card instead of blending into prose.
- **Think window** — reasoning blocks show 12 lines instead of collapsing entirely.

Upstream renders reasoning text only when expanded, so CSS alone cannot reach it. The plugin synthesises a click on the official disclosure row, letting React expand for real, then clamps the body with CSS. While a block is streaming the window follows the tail; the moment you scroll up to read back it lets go, and blocks you collapsed by hand are remembered and never force-expanded again.

### 3. Turn minimap
A canvas strip on the right edge showing a squashed picture of the conversation, with a translucent viewport box. Click to jump, hold and drag to scrub.

- Your messages render in brand blue, assistant replies mid grey, reasoning and tool blocks light grey, matching the real message alignment.
- The strip is drawn once as a full-length canvas and moved by a transform, so scrolling never repaints it.
- **Short sessions show the whole picture; long ones show the stretch around you.** The strip is at most a standard band tall (capped at 760px), while the canvas grows with zoom so blocks stay readable. Once the picture outgrows the band, the strip becomes a window onto it: it shows the neighbourhood of the current viewport and slides as you scroll. There a click jumps *within that window* (on a 600-turn session the window covers roughly 16% of the document, so clicking the bottom of the strip does not reach the end); travelling the whole conversation is the thumb's job — hold it and drag, which maps its travel linearly onto the document.

### 4. Reminders
Tells you when something is worth looking up from what you are doing — the client-side port of DSHOME's `dshome/notify` host plugin, rebuilt on state the official client already computes because this bundle has no host half.

- **A finished turn** — the session you are looking at stops running.
- **A finished member/background session** — any other session the catalog reports as running and then stopped, named by its own label ("成员「复核员」…").
- **Something is waiting on you** — a pending approval (`kind: 'approval'`) or a model question (`'question'` / `'plan-review'`), with the tool name and reason, or the first question's header.

Sources, all optional and read through `ctx.get` / `ctx.inject`:

| Source | What it supplies |
|---|---|
| `sessions.list` | `running`, `origin`, `retainedBy.mainView` (the official "session in view" tag), `displayTitle` |
| `uiSession.sessionStatus` | `pendingInteraction` per session — the official approval/question projection |
| `remote` | `api-session/error`, the client's view of a failed turn |

Delivery degrades rather than failing: a system notification when the browser grants it, an in-page toast otherwise, always with a synthesised two-tone chime (WebAudio, no assets) and a tab-title flash while the window is hidden. Waiting reminders are throttled per session (5s), and all member/background reminders share one 5s sound window — the same two rules as the reference, so several members finishing at once do not fire a burst of sound.

Two honest divergences from the reference, both forced by the platform:

- Sounds are synthesised instead of picked from `%WINDIR%\Media` — a web page cannot read those files.
- There is no client-side `turn/end{reason}` and no client-side background-*job* feed, so failures come from `api-session/error`, and the reference's `job-completed` branch is covered by the member branch.

Notifications need permission: with `permission === 'default'` the plugin asks once on your first click or keypress; if you refuse, every reminder still arrives as a toast, so nothing is silently lost. In the desktop client the renderer already holds the permission, so no prompt appears.

### Using it — nothing to operate

The reminders are automatic; there is no console step and no button to press.

1. Reload the page once after installing or updating this plugin. The client half is hot-replaced, but a page that is already open keeps the copy it booted with until it is reloaded.
2. Use the client normally. Send a message and let the reply finish: that is a turn completion, and it announces itself — a system notification, or an in-page card in the bottom-right corner when the browser has not granted notifications (with a tab-title flash while the window is in the background). A finished member session, a pending approval and a waiting question announce themselves the same way.

If a reminder never appears, the feature reports its own gap instead of failing quietly: when none of the three sources attach within five seconds, one in-page card reads「提醒功能未接入」with the missing services named.

### 5. Glow
A light layer in two places, both of which the plugin owns outright.

- **Cards** — a thin edge light on hover. Nothing glows at rest.
- **Minimap thumb** — an inner light on hover. It has to be inner: the thumb sits in a view clipped to the strip's rounded box, so an outward halo paints nothing (the first version did exactly that, and read as "小方块没生效"). Dragging adds nothing further — the pointer is still over the strip, so the hover light already applies, and a second, brighter state was reported as 扎眼 mid-drag.

There is no light on the brand mark. Four rounds of tuning (9px → 15px → 26px → silhouette-hugged drop-shadow) never made a permanently-lit logo look right beside its label, so it was removed; `registerBrand` renders the plain mark again. Do not reintroduce it without a reference the owner picked.

Nothing animates on a loop: a breathing `box-shadow` or `filter` repaints every frame — the reported cause of scroll jank in neon-heavy dark UIs — so there is no pulse left to switch off for `prefers-reduced-motion`. Light stays inside the element it belongs to, and the colour is a low-alpha brand blue that also reads as a soft tint on a light page. `glow: false` injects no stylesheet at all.

`__dshomePluginGlow.status()` reports whether the sheet went in and the thumb's live computed style.

### The switches live in Settings

Open the client's settings page: the plugin registers a **提醒** section (the official `settings.section` slot) with six switches — master, turn completion, member sessions, approvals, questions, and the chime. Clicking one takes effect immediately and is remembered in this browser (`localStorage`, key `dshome-plugin.notify.v1`), so no code editing and no console are involved. The master switch only silences delivery; the section itself stays, so it can always be turned back on.

For troubleshooting only, a handle is published on the page:

```js
__dshomePluginNotify.status()                     // options, permission, scenes, baselines
__dshomePluginNotify.emit('turn-completed')       // fire one scene by hand
```

## Install

```bash
dsh plugin --profile <name> add /path/to/dshome-plugin
```

Or add it to a profile's `package.json` by hand:

```json
{
  "dependencies": { "dshome-plugin": "link:/path/to/dshome-plugin" },
  "dsh": { "profile": { "bundles": ["...", "dshome-plugin"] } }
}
```

Then `pnpm install` in the profile directory and restart the harness.

## Configuration

Each feature can be toggled at runtime by setting a global before the client loads:

```js
window.__dshomePlugin = {
  theme: true,
  conversation: true,
  minimap: true,
  sidebar: true,
  hideOfficialRail: true,   // hide upstream's own evenly-spaced turn rail
  notify: true,             // or an object — see below
  glow: true,               // false injects no glow stylesheet at all
};
```

`hideOfficialRail` (default `true`) is a **constant** hide: one stylesheet rule scoped to
the conversation scroller (`[data-conversation-scroll] nav[class*="_frame"]`), so it applies
to the rail the moment upstream mounts or remounts it — no polling, no visible gap. The
per-tick audit only re-ensures the rule survived, warns once if either anchor name changes
(so a broken hide is never silent), and **rescues** a nav the rule provably mis-caught
(wider than 200px, or laid out shorter than 40px) with an inline `!important` override.
Setting it to `false` removes the rule on the next apply; nothing in the React tree is
touched either way.

`notify` accepts `true`, `false`, or an object. Field names follow DSHOME's own settings schema:

```js
window.__dshomePlugin = {
  notify: {
    enabled: true,               // master switch
    notifyOnTurnCompletion: true, // the session you are looking at finished
    notifyOnBackground: true,     // a member/other session finished
    notifyOnApproval: true,       // an approval is waiting
    notifyOnUserQuestion: true,   // a model question is waiting
    sound: true,                  // synthesised chime
    toast: true,                  // in-page fallback when notifications are unavailable
    titleFlash: true,             // flash the tab title while the window is hidden
  },
};
```

`notify: false` installs nothing at all — no subscriptions, no listeners, no handle.

## Design notes

### The client bundle is a classic script, not an ES module

This is the single most important constraint, and getting it wrong is not a small mistake — it **fails the entire web boot**, not just this plugin:

```
Error: web boot: 1 entry did not activate
dshome-plugin: import failed
  Uncaught SyntaxError: Cannot use import statement outside a module
```

The host loads the client bundle with `document.createElement("script")` plus `el.src = url` (see `@deepseek-ai/dsh-client-modules/lib/client.js`: *"Default bundle-load hook: same-origin external classic script"*). A classic script has no module scope, so a single top-level `import` throws, the entry never activates, and the boot fails.

Consequences for anyone editing this plugin:

- **No top-level `import` or `export`.** Author everything as one self-contained file.
- **Host modules come from `require`**, the argument the loader hands to the factory: `require('react/jsx-runtime')`, `require('@deepseek-ai/dsh-client-ui-primitives')`.
- `npm test` enforces this, including a check that `lib/` contains exactly the two expected files.

Note the asymmetry with the host half: `lib/index.js` **is** a normal ES module (it is imported by the loader, not injected as a script), so `export` is correct there. Only the `./client` bundle is a classic script.

### Selectors

Written against official **semantic attributes** — `data-variant`, `data-chat-flow-kind`, `data-chat-turn`, `data-disclosure-row`, `data-state`, `data-expanded`, `data-chat-flow-key`. CSS-Module hash class names are never used, so an upstream rebuild does not break the plugin.

### Minimap invariants

Four invariants keep the minimap accurate, each fixing a bug reproduced on a real session:

1. **It belongs to the conversation, not the window.** Position and size come from the conversation area — the scroll container's box minus the composer upstream parks inside it (`--dsh-composer-height`), top-aligned, and no wider than the gutter left of the text column. The window also holds the conversation header, so a window-anchored strip starts *above* the conversation as soon as the window is short; and while the right sidebar owns a grid track, the window's right edge is the sidebar, not the conversation — measuring against it hid the strip every time the sidebar was open.
2. **Two heights, never mixed.** Strip scale and thumb size come from a standard band height derived from the conversation area. The viewport's own height and the thumb's travel come from live measurements. Mixing them makes short sessions drift after everything is already visible.
3. **Positions come only from the browser.** `fromEnd = scrollHeight − rect.top − rect.height`. Estimating height from character counts uses a different ruler than real layout, so "what I clicked" and "what is on screen" disagree.
4. **Dirty values are never cached.** A block measuring 0px has not laid out yet; it gets a temporary height and no cache entry.

The strip narrows with the conversation gutter (58px down to 24px). When a sidebar floats over the conversation, the strip moves to its left edge and the text and composer reflow to leave a navigation lane. Closing the sidebar restores the original layout. A fullscreen sidebar replaces the conversation view, so its conversation minimap stays hidden.

Zoom is computed, not fixed: it is chosen so the viewport occupies `THUMB_RATIO` (8%) of the standard band — which keeps blocks legible however long the session grows — capped at 32 and additionally clamped by `CONTENT_MAX_PX` so the backing store stays inside the browser's canvas limit. When the picture fits the band (zoom 1) the thumb's document ratio and the canvas's own coordinates coincide, which is what makes "click here, land here" exact. Above 1 the canvas is taller than the strip, so the two relations only agree inside the visible window; the click/window note under *Turn minimap* is the practical consequence.

### Slot registration

`slots.inject(name, fn)` is a **dependency declaration**: it runs `fn` once that slot exists and keeps whatever `fn` returns. Nesting the calls is how a group of slots is registered together, and each callback must return a value — typically the registration handle. A callback that returns nothing registers nothing, so a `function*` generator cannot be used here: `inject` does not iterate the result.

## Failure model

Every feature is a progressive enhancement, invoked inside an error boundary. A failure in one leaves the others working, and the worst outcome is a missing feature — never a broken UI.

## Test

```bash
npm test
```

- `test/selftest.mjs` — 67 checks: the classic-script contract, selector stability, minimap geometry (including the conversation-area anchoring), theme token completeness, the slot-registration return contract, the header's feature census, and the packaging contract (the `dsh.client` bundle shape, every `exports` target exists, every cordis row resolves).
- `test/domtest.mjs` — 106 checks: evaluates the bundle with `new Function` (the closest local equivalent of a classic script, which rejects `import` the same way), then exercises style injection idempotency, the attach paths, slot registration, the minimap's real geometry — where it sits, how wide it is, how it follows a sidebar whose slide is transform-driven, and how its wheel handler converts deltaMode (including the NaN no-op, a zero-height PAGE target, and a throwing style engine) — every reminder scene against fake official stores, including the 5s throttles, the toast fallback, teardown, and re-apply after a hot reload, and the glow layer's rules: the wordmark sweep (target class, transparent fill, glyph clip, seam arithmetic), reduced motion, hover-only card light, the thumb's inset light, no brand-mark glow, and no sheet under `glow:false`.

Both run without a browser. The two suites overlap deliberately on the module-format check: either one alone would have caught the boot failure.

### Manual: Firefox flash check

A `display:none` element reports a zero rect, so the mock DOM cannot reproduce a show/hide feedback loop — the failure mode where the strip hides itself, loses the geometry that justified hiding, and comes back. `test/manual/firefox-flash.mjs` covers it in a real browser: a full-width conversation plus a floating sidebar that slides in, sampled every 16ms across open, settled, close and reopen.

```bash
node test/manual/firefox-flash.mjs          # open http://127.0.0.1:3099/
DSHOME_V15=/path/to/old-client.js \
  node test/manual/firefox-flash.mjs        # then open http://127.0.0.1:3099/?impl=v15
```

It prints `FAIL`/`PASS` per property (display flips, direction reversals, lane inset, return-to-baseline, stable-window drift) and writes the raw report to the OS temp directory. Deliberately not part of `npm test`: it needs a browser window in the foreground. The 2026-10-25 run is recorded in `test/manual/firefox-flash-20261025.json`.

### Manual: long-session minimap check

The canvas is capped at `CONTENT_MAX_PX` (16383 CSS px) so the backing store stays under the browser's 32767px limit at DPR 2 — but a cap that only exists in arithmetic is not a cap that was seen working. `test/manual/long-session-minimap.mjs` builds a 600-turn conversation and checks two paths: the natural zoom, and a forced `zoom=32` that must hit the cap exactly.

```bash
node test/manual/long-session-minimap.mjs   # open http://127.0.0.1:3097/?turns=600
                                            # or  ?turns=600&zoom=32
```

It reports canvas device size against 32767, a sampled paint ratio (an all-transparent canvas is the P2-27 failure), per-block height, and where a click on 5% / 50% / 95% of the strip actually lands. Both runs are recorded in `test/manual/long-session-20261025.json`.

### Manual: think-window clamp check

The 12-line reasoning window is a stylesheet rule keyed to upstream's nesting, so a structural change upstream deletes the feature without failing anything here — which is exactly what happened on 2026-10-25, when the row gained a `data-disclosure-header` wrapper and the body stopped being its sibling. `test/manual/think-window.mjs` reproduces the current nesting in a real browser and measures the computed result:

```bash
node test/manual/think-window.mjs           # open http://127.0.0.1:3096/
OLD_CLIENT=/path/to/old-client.js \
  node test/manual/think-window.mjs         # then open http://127.0.0.1:3096/?old=1
```

It checks that the body clamps to `THINK_LINES × line-height`, scrolls internally, and that the accessory sibling next to the row is *not* clamped. The control run with the pre-fix bundle shows the opposite on both counts: no clamp on the body, and the accessory squeezed to 240px. Both runs are recorded in `test/manual/think-window-20261025.json`.

## License

MIT
