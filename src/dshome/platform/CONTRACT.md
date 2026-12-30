# 鲸鱼工作台中心 · 集成接口

适用 `dshome-plugin@0.5.0-preview.33-whale.32`、DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）。本目录是当前包的产品主体：鲸鱼工作台与 Studio，由 `scripts/build-dshome.mjs` 一次构建为 `index.js` / `client.js`。共享基础（`shared/`、`theme/`、`switch.mjs`、`mode-locale.mjs`）位于本目录内。未安装时不改变宿主界面和数据。

## 入口与生命周期

- `entry/host.mjs` 注入 `typert`，调用 `applyPlatform(ctx,createStudioHost)` 注册 `dshomePlatform/run`；Host 不依赖 `sessions`，制作工具只在 Studio 的临时任务内使用。
- `entry/client.mjs` 共享宿主 React、`slots`、`connection`、`locale`、`layout`，通过 `platform/bridge.mjs` 的 `mountRemote` 挂载 `dshomePlatform`。注册 `main` 键 `dshome-whale-platform` 后再发布入口。主题独立注入。`sidebar.session.action` 在聊天保留原生子树，鲸鱼时改为制作按钮。`sidebar.footer.action` 在窄栏或无新建会话行时提供图标。不注册 `sidebar.panellist`，不持久化第二个模式开关。
- 品牌过渡动画位于 `motion/effects.mjs`（纯原生 DOM、无 React/RPC 依赖、根节点 `pointer-events:none` 且 `aria-hidden`）。`entry/client.mjs` 在 `apply` 首行同步挂载启动画面（同页只播一次，`minMs` 后随宿主就绪退场，点击/Esc 跳过，3.4s 硬超时兜底，退场后设置 `window.__dhmSplashDone`）；`registerPlatform` 顶层通过 `panelInfo.subscribe` 只在 `null ↔ panel`（聊天 ↔ 工作台）切换时播放 `toDesk` / `toChat` 过场（两阶段接力以适应宿主聊天挂载的主线程长任务：阶段 1 立即挂载不透明柔光根节点，等目标模式 `data-mode` 就绪后第 2 次 rAF（主线程已恢复绘制）量取覆盖矩形（以宿主 MainPanel.top 为顶栏下缘，`left:0` 至视口全宽，覆盖左右侧栏与主区、仅保留顶栏）并挂载 680ms 鲸鱼光浪动画层，清理定时器从阶段 2 启动起算 900ms，1.8s 兜底启动；重入取消旧实例且同时最多 1 个根节点），插件卸载先停动画再释放 `main` 租约以免卸载切回聊天时误播。深浅主题按 `--dsw-alias-bg-base` 亮度自动判定，尊重 `prefers-reduced-motion`。顶栏与启动台标题不再使用旧手绘鲸鱼 `Mark` 图标。测试见 `test/platform-mode/motion.test.mjs`。
- `navigation` 由主面板注册作用域持有，`enter` / `leave` 只调用 `layout.selectPanel(panel|null)`；`active` 只看 `layout.panelInfo.activePanelId`。进入注册 `sidebar.workspaces`，离开释放，不替换整个侧栏。中心 `publish` 提供制作、启动台和打开操作以及简化的实时目录；未就绪或不可操作时不允许制作，不阻断退出。按会话保留本页输入。卸载回收所属注册与租约，不抢回其他面板。验收见 `test/platform-mode/run.mjs`、`test/platform-navigation/navigation.test.mjs` 和 `test/platform-host/transactions.test.mjs`。
- `createApi(ctx,t)` 返回 `{api,bind,hasUnsaved,dispose}`。`api` 在 Client 插件生命周期保持引用，`createCenter(React,Studio)` 生成的组件接收 `{api,navigation,subscribeLocale,locale}`。`api.load()` 和 `api.dispatch(command,expectedRevision)` 返回平台目录完整状态，`api.ai(request,signal?)` 返回平台助手流程结果，`api.studio(request,signal?)` 返回制作区结果；均为 Promise，失败以带 `code` 的错误拒绝。`available()` 只反映当前连接及租约，`subscribe(fn)` 监听其变化，`setDirty(key,boolean)` 标出本页未保存项，`isDirty(key)` 只读返回该键是否仍脏（不写盘、不触发保存），`t(key,fallback)` 取文案。
- `Create` 在主面板内打开 `createStudio(React)`，不再调用平台单次设计助手。`studioRoute.navigationKey` 标记每次外部导航，`onCatalog` 仅投影 Studio 的 ID、名称、项目、修订号、当前台和打开状态，不向平台目录写入。侧栏用 `studio:` 前缀区分同名 ID。平台目录首次读取失败或写入阻塞时，保留制作区和新版导航，仅提供平台目录重试，不合成空目录。切换启动台只隐藏制作区，切换聊天可卸载组件；Client 插件卸载时 `disposeStudio(api)` 清理任务。平台目录的模板、导入与助手仍走平台接口。
- `centerSession(api)` 串行发送各台命令并管理重载屏障。`createDesk(React)` 接受 `{api,state,board,dispatch,active,onAssistant,registerFlush,reloadEpoch}`；`dispatch(command)` 由中心补充全局修订。模块保存队列按实例、有效项目、代次和内容修订检查；关闭、切项目等操作先处理待保存内容。工作区重新挂载时只可在匹配的现场恢复焦点，不把失焦当作持久化成功。
- 生命周期危险动作前先做只读脏检查：`centerSession.blockedByDrafts(ids)` 检查 `modules:<boardId>`、`record:<boardId>` 与队列中待写/阻塞/加载状态，为真时阻止归档或彻底删除并提示“请先保存或放弃未保存的修改”，不调用会写盘的 `flush`，不自动保存或丢弃草稿。普通打开/关闭/编辑仍保留原有 flush 语义。Studio 侧使用同一 `api.isDirty` 与自身 pending/job 状态作只读检查。

## 传输、存储与权限

`wire.mjs` 的 Typert direct 方法只有一个 JSON 参数 `request`，另由宿主提供取消信号。四种互斥形状：

```js
{ action: 'load' }
{ action: 'dispatch', command, expectedRevision }
{ action: 'ai', request: assistantRequest }
{ action: 'studio', request: studioRequest }
```

Host 只信任当前调用 `peer.principal.kind === 'owner'`，要求连接信号有效。没有调用上下文、其他身份、额外自报身份字段都不能读写。项目名区分工作数据，不是身份、文件权限或用户隔离机制。只有制作区在用户明确授权后才能调查指定资料来源，原台助手不继承权限。

制作环境自检复用 `api.studio({ action: 'preflight', provider, model, withSource }, signal)`，`withSource` 是布尔值，不是目录授权。不传提示词、项目、路径或资料；成功返回 `{ ok: true }`，失败走制作区公开错误。自检不是写入、制作任务或正式模型调用。

制作区默认由原生 Agent 推进到提交预览、提问或停止。每次提交都须完成设计、交互回放和计算检查，详见[制作契约](studio/maker/CONTRACT.md)。运行中续期收到 `CANCELLED` 时，仅核对一次当前任务、当前修订的失败或停止状态，不重新发起制作。取消刷新和返回修改目录都先确认放弃本次试调，不写入已保存版本。

预览由制作区集中展示制作时说明。传给视图的 `hideAuthoringNotes: true` 只隐藏重复的假设、警告和验算记录，不隐藏实时计算提示与来源证据。指标和只读字段的 `output` 无障碍名称包含字段、可用单位和格式化值，空值与 0 不混用。

[制作区 RPC](studio/host/CONTRACT.md) 的内层对象上限为请求 8 MiB、响应 64 MiB。Host 分别传入合并 RPC 信号、原 `peer.signal` 及持续身份复核回调，不在目录锁中等制作；同一信号短暂失权也立即撤销旧授权和任务。新版[独立存储](studio/store/CONTRACT.md) 不修改原台，升级读取 `loadLegacy(signal)` 快照。写入结果不明时，工作台查 `receipt`，情景保存/删除则重读 `scenarios` 核对，不自动重发。制作对话使用独立的临时内存会话，模型服务商留存不受本机销毁约束。

`storageDomain` 使用 `dshome_platform` v1、single、`catalogs` 表、`owner` 键。每次事务在同一 Host 串行打开、读取、校验、必要时写入，关闭后才允许下一次；不支持多个宿主进程争用。同修订的并发写入至多一个成功。成功仅发布 `revision + 1`，写入回执不明时不自动重放。连接代次变化、冲突和未知结果需显式 `load`；迟到的旧读不能解除后设屏障。重读只核对，不以新版本号覆盖旧草稿。

平台生命周期（Board / Space / 模块）在 `core` 纯函数中实现，UI 不自行级联：归档/恢复可逆且保留全部定义、历史、实例、分区与偏好；各条 `archive*` 对相同值重复提交是成功无操作（仍 revision+1，不重复关闭、写历史或推进 epoch）；`purge` 直接允许活跃或已归档目标（不要求先归档），单事务原子生效，不存在平台墓碑或回收站。Board 的有效归档由 `isArchived(state,board)` 统一判定（自身归档或其所属 Space 归档）；归档 Space 关闭成员但保留成员自身归档位，恢复不自动打开任何台。模块归档写入 `moduleArchive` 并在 `retired`/历史中保留原实例与分区；彻底删除模块会删除该 key 全部代际实例与分区、从所有历史版本移除并重排剩余版本号、清理 `prefs.widths[key]`，遇当前布局、任一历史版本或其他归档模块的来源依赖时原子拒绝并列出依赖。根/组合台必须经 Space 彻底删除；归档 Space 成员不得单独彻底删除。所有归档/删除不触碰其他 Board/Space、Studio、来源文件或分享包，不把删除请求转发给 Studio 或平台目录外的模块。

跨权威边界：平台 Host 在 `dispatch` 写成功后，以 `affectedBoardIds(state,command)` 计算受影响旧台并 best-effort 调用 `scope.studio.cancelLegacy?.(ids)`（同步或 Promise 失败均忽略，不阻塞平台事务）；Studio 旧升级 Job 仍以旧库 revision/有效归档校验为权威，已提交的 Studio 副本独立存在，平台彻底删除旧台不会删除 Studio 副本。

- [核心命令与状态](./core/README.md)：命令 JSON 限 1 MiB（UTF-8，正文保存含整个章节来源），目录含所有历史、项目分区与数据共 16 MiB。归档/恢复不清空、不删数据；`purge` 在单条原子命令中释放空间。普通写入不代替集合的受限动作；不兼容的结构会创建新实例，定义回退不等同于数据快照。
- [可分享应用定义](./apps/README.md)：最多 32 个模块、64 KiB；有记录集合使用 v2，否则 v1。导入、模板、生成、组合均应先审阅，再显式创建。分享不含业务数据、绑定或授权，但名称、标题、字段、动作和公式均为可读内容。

## 模型边界

`createAI(ctx)` 在 Host 侧按需使用宿主 `llm`，单次模型请求不占用目录事务。`models` 列出可用项；`design` 只返回经校验的裸定义预览；`grant`、`status`、`ask`、`stop`、`revoke` 管理建议流程。`createAssistant(React)` 收到 `{state,board,moduleKey,api,dispatch,onClose}`；可保存配方，不能把配方当授权。授权和任务仅在宿主内存，重启失效。

每次接力至多五个不重复端点，同一有效项目，手动发起。各步复核授权、端点、内容戳和模型；不执行工具，不自动写回。若选择附带内容，Host 自行重算同项目内允许披露的摘录，不采信客户端文本作为摘录。内容会传至选定模型并可能随上一步建议继续传递；取消不能收回已经发送的请求。

## 验收入口

按 [离线复核说明](../../../docs/DSHOME-C.md) 使用 Node 24 和安装版 SDK。`node --test "test/platform-*/*.test.mjs"` 检查平台纯逻辑及边界；`node test/dshome/entry/package.mjs` 双构建、拒绝越界依赖，并验证打包后主入口注册、平台/Studio RPC 与释放；`node test/platform-mode/run.mjs <临时候选包>` 以独立进程验证打包后的模式切换、导航与重开持久化。测试只用合成样例、隔离目录与离线模型适配器，不代表实机视觉、在线模型或实际安装已验收。
