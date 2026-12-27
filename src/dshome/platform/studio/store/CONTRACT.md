# studio/store/index.mjs — Host 内部持久化端口

`createStore(ctx.storageDomain)` 提供 `run(request, authorized, options?)`、`recoverTasks(purgeBoard, authorized, requiredId?)`、`close()` 和 `signal`。Host 先筛选 RPC 字段并鉴权，再传入同步的 `authorized` 回调。其默认值为 `() => true`。生命周期钩子和任务清理接口仅供 Host 使用。`close()` 同步停收请求，返回等待已排队存储操作结束的 Promise。

`run` 成功时返回下述原值，失败抛出带 `code`、`publicMessage` 和 `message` 的错误。错误码沿用 `host/CONTRACT.md`。`wasPublished(board)` 仅对本次真正发布的新修订返回 `true`。回执、历史查询和幂等重放均返回 `false`。标记存放在进程内的 `WeakSet` 中。

本地版本可选 `rehearsals`，共至多 16 个合成场景、128 KiB。用例与业务行、来源基线和运行授权分开保存。修订与恢复按版本携带，旧工作台可以没有该字段。具体格式见[制作契约](../maker/CONTRACT.md)。

- `{action:'list'}` 返回包含归档台的 `Summary[]`。`{action:'get',id,revision?}` 返回 `Board`。`{action:'history',id}` 按修订号倒序返回 `Summary[]`。Host 将列表和历史包装为 `{boards}`。
- `{action:'receipt',requestId}` 命中有效修订时返回当时的 `Board`，未知时返回 `null`，Host 将两者包装为 `{board}`。命中删除墓碑时直接返回 `{board:null,purged:{id,revision,updatedAt},cleanup:'pending'|'done'}`。读取回执不触发清理，也不返回已删工作台的名称、项目、定义、数据或绑定。
- Host 核对提案或助手确认卡时可在 `receipt` 中附上完整原命令 `command`。命中后须同时匹配请求号和规范化命令摘要，字段顺序无关。目标、版本或操作不符均返回 `STALE`。未命中仍返回 `null`。客户端 RPC 无此字段。
- `{action:'create',requestId,draft,project?}` → Board。project 分区名默认 `''`，不可从 project 获得目录权限。
- `{action:'edit',id,expectedRevision,requestId,actions}` → Board。actions 为非空的引擎 action 数组，整批重放检验后单次发布，base 不变。
- `{action:'revise',id,expectedRevision,requestId,draft}` → Board。保留旧表的原始来源和用户改动。既有表的已保留原始字段不允许借修改结构覆写已有记录；新增字段按 `_id` 映射；只有旧表未绑定且 base 和 data 均无记录时可首次绑定。已绑定表不可重标原列单位、类型或更改主键及单例身份，换源需另存新台。删表/字段等显式改结构以已确认草案为准，历史仍可恢复。`prepareRevision(board,draft,{withBase:true})` 纯函数返回 Draft 和对齐的 `base`（省略选项则仅 Draft）；Host 应在预览前调用，确认后提交同份草案。存储始终独立重算基线。
- `{action:'restore',id,expectedRevision,requestId,revision}` → Board。用历史完整快照产生新版本，不回拨版本号。内容回滚不是取消归档：仅当当前最新 Board `archived===false` 且目标历史修订 `archived===false` 时允许；归档当前态或归档修订一律 INVALID。
- `{action:'archive',id,expectedRevision,requestId,value:boolean}` → Board。归档（value:true）/取消归档（value:false）各发布一个新的生命周期修订：复制最新 Board 的全部内容字段，仅改 `archived`、`revision+1`、`updatedAt`；数据块按内容寻址复用。同 requestId 同请求返回原快照，异请求 STALE；同值重复提交是新的合法修订。归档/恢复不自动打开。
- `{action:'purge',id,expectedRevision,requestId,confirm:true}` → `{purged:{id,revision,updatedAt}}`。活跃或已归档的最新 Board 均可直接删除（不要求先归档）；`revision` 为被删的最新修订号，`updatedAt` 为逻辑提交时间。缺少/非 true 的 confirm 为 DENIED，版本不符 STALE，已无 live 条目且无本 requestId 墓碑为 NOT_FOUND。成功后 `get/history/list/scenarios` 不再可见/可读，再写为 NOT_FOUND；旧请求同 requestId 同摘要重试幂等返回墓碑结果，异摘要 STALE。
- `{action:'previewRefresh',id,expectedRevision,draft}` → `{changes,conflicts,data,base}`；draft 为同定义、相同绑定（允许版本、行数、列顺序变化）的全量新来源数据。未绑定表保留。按 primary 或单例稳定匹配，禁止无键/重复键及来源映射变化。`changes` 为 `{table,id,field?,kind:'add'|'remove'|'edit',base,local,source}[]`（缺失值 null，增删整行）。`conflicts` 为带 `conflictId` 的同形项。预览默认保留本地冲突项。`{action:'refresh',id,expectedRevision,requestId,draft,resolutions?}` → Board，冲突须全部传 `resolutions:{[conflictId]:'local'|'source'}`，未知项拒绝。预览与确认使用同一份 Host 草案。`resolve.mjs` 的 `resolveRefresh(diff,resolutions)` 供双端试算。刷新按新来源顺序保留匹配记录旧 `_id`，`base` 保存新原始数据，用户独有记录排在来源记录之后。归档台允许只读 `previewRefresh`。

`Draft={definition,data,bindings?,evidence?,assumptions?,checks?,warnings?}`（mappings 仅预览，不落库），`bindings` 必须为 `{[tableKey]:{path,version,sheet,fields,types?,columns?,count?,firstRow?,...}}`；evidence 为数组，其他元信息均为字符串数组。来源定位是 `base[tableKey]` 中匹配 `_id` 的行下标 + `firstRow`，列 `fields[fieldKey]`。来源证据中不保存授权、源文件读取回执或绝对路径。`Summary={id,name,project,revision,updatedAt,archived}`，时间毫秒；`Board={...Summary,...Draft,base}`，旧数据缺 `archived` 时按 false 读取/规范化，新发布总带布尔。单份 Board 上限 32 MiB，data 为含用户覆盖的有效原始值，不存派生列，base 是可回查的初始值。请求 ID `/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/`，全域唯一（**同时**对 live entries 与 purge 墓碑查重），同 ID 同请求返回原快照/墓碑结果，异请求 STALE。任何带 requestId 的写都先查重再执行。任何写回不明都应先查 receipt。

`definition` 经 v3 引擎校验，因此包含合法的 `extensions:[{key:'operations',version:1}]` 与 `operations`/`triggers`/`views[].operations` 定义可按普通 Board 保存、历史与恢复；存储层只保存定义与数据，不执行模型、不保存 AI 作业运行记录/提案、武装状态或模型绑定。`operationConfirm` 由 Host 转译为普通 `{action:'edit',...}` 原子写回，复用上述 expectedRevision/requestId/回执语义；store 本身不新增写命令。

## 归档与删除的受理顺序

Host 对同一工作台的生命周期命令串行受理，向 `run` 传入 `{beforeWrite, hasTaskLedger}`。只读事务先检查回执、请求摘要、预期版本和归档值或删除确认。旧归档请求重放原快照，旧删除请求只补未完成的清理。过期请求和重放均不停止当前任务，也不撤销新授权。

新命令预留工作台 ID 与请求号后释放存储队列，再调用 `beforeWrite`。有在途制作草案时拒绝受理。归档和删除会暂停同板任务并撤销阶段授权。此时任务仍可回读 Store，冲突写入立即返回 `STALE`，其他工作台可继续写入。发布事务再次核对版本和回执，成功或失败都释放预留与临时冻结。

归档保留定义、历史、绑定、证据、数据和情景。归档期间 `edit/revise/refresh/restore` 与 `saveScenario/deleteScenario` 返回 `INVALID`。仍可读取、预览刷新、取消归档、再次归档或删除。取消归档发布新修订，不自动续跑任务或重新授权。

## 存储、回执与彻底删除协议

`dshome_studio` 使用单文档清单，容量 8 MiB。`dshome_studio_pages` 按记录保存不可变的 128 KiB 内容块，编码后总量上限 256 MiB。共享同一 `storageDomain` 实例的 Store 串行打开和关闭句柄，未提供跨进程并写保证。

Store 在当前存储句柄内回读并逐项核对写入值。先确认清单已登记暂存块，再逐块写入并核对内容，最后一次发布修订和回执并核对完整清单。暂存中断时，只有确认新块全部移除后才清除暂存标记。清理未完成时保留标记，原修订仍可读，下一次写事务重试清理。正式发布未获确认时返回 `UNCERTAIN`，应查原请求号。试算情景写入也会回读核对，结果不明时重查情景列表。

清单 `head={entries,pending?,purges?,garbage?}` 沿用 v1，兼容缺少可选字段的旧记录。

- `entries: RevisionEntry[]`：所有 live 修订（含 archive/恢复生命周期修订）；新条目带 `archived`，旧条目缺省 false。`entries.length + garbage.entries.length ≤ 20000`。
- `pending?: hash[]`：中断写留下的未发布暂存块，缺省按 `[]` 解释（旧 head 兼容）；存在时必须不被 live 或 garbage 引用。
- `purges?: {id,requestId,digest,revision,updatedAt,tasksPending?}[]` 最多 2048 条，仅保留删除回执。淘汰最早已清理的记录，跳过仍有分块、情景或任务清理标记的目标。没有可淘汰项时返回 `CAPACITY`。
- `garbage?: {entries: RevisionEntry[], scenarios: uuid[]}`：逻辑已删、等待物理清理的修订与情景文档键。live refs 必须存在且摘要匹配；garbage refs 允许缺失；chunks 表只允许 live refs ∪ garbage refs ∪ pending。允许 `entries: []` 且只保留 `scenarios` 标记（情景域暂不可用时由后续写继续重试）；损坏/非法清单 fail closed（UNAVAILABLE）。

### 删除与中断恢复

1. 写事务先回收未被有效修订引用的暂存块和已删内容块。块清理失败会中断写入。情景或项目域暂时不可用时保留 `garbage.scenarios`，其他工作台的普通写入仍可继续。
2. `purge` 将目标全部修订移入 `garbage.entries`，登记情景与项目共用的工作台键和删除墓碑。接入任务内核的 Host 同时写入 `tasksPending:true`。首次清单发布即完成逻辑删除。回读确认后才能清理独占块、情景文档和项目文档，其他工作台仍引用的块保留。
3. 回读确认块、情景与项目文档已经移除后，清单撤销相应的 `garbage` 标记。Host 在 Store 队列外调用 `tasks.purgeBoard(id)`，删除并核对任务台账，按全部剩余台账的草稿修订和开放提案引用回收孤立草稿，复查删除结果。最后另开写事务，确认本台块和两类文档也已清理，再移除 `tasksPending` 并回读。已完成的回执严格保留 v1 的五个字段。旧版按严格模式校验，写入 `false` 也会使它拒读整个清单。
4. 发布结果未知或本次删除的清理未获确认时返回 `UNCERTAIN`，应先查原请求号。只要该台仍有 `garbage` 标记或 `tasksPending:true`，回执就显示 `pending`。工作台从列表消失只说明逻辑删除已生效。仅在回执为 `done` 后提示清理完成。
5. 原删除请求重放、重开后加载列表或后续成功的 Host 写请求均可触发补偿。`list` 的 Store 读取本身不写库，Host 在读取后另行调用 `recoverTasks`。清理其他台失败时保留标记，不撤销已成功的无关请求。`receipt` 始终只读。

旧墓碑与清理完成的回执格式一致。显式重放原删除命令时，Host 在清单事务外只查询目标台账，若仍存在或暂时无法读取则先补记任务清理标记。已完成的 v1 回执重放不写库。曾保留 `tasksPending:false` 的回执在原命令重放时移除该字段。启动时无需扫描历史台账。删除不会修改来源文件、外部工作簿、其他工作台或已导出的分享包。

## 本机项目

`store.projects(id, authorized, update?)` 只供 Host 使用，与正式写入共用队列和生命周期门禁。同步更新函数接收最新项目文档与工作台，更新独立版本号。未绑定时的查询和标为 `summaryOnly` 的进度写入仅使用清单摘要。目录、目录身份、会话、目标、计划和近期记录保存在 `dshome_studio_projects@1`，每台至多 32 个项目，文档上限 2 MiB。项目记录不会改变工作台修订、来源授权或导出内容。正式数据仍经已有写入协议提交。

彻底删除时沿用 v1 清单中的 `garbage.scenarios` 工作台键核对两个辅助域。归档保留关联，清理只涉及插件存储，不删除本机目录或宿主对话。

## 命名试算情景（独立于 Board）

`{action:'scenarios',id}`、`{action:'saveScenario',id,expectedRevision,scenario}`、`{action:'deleteScenario',id,expectedRevision,scenarioId,version}` 均返回 `{scenarios:Scenario[]}`。`Scenario={id,name,baselineRevision,deltas:[{table,id,field,value}],version}`。仅在 `dshome_studio_scenarios`（single，8 MiB）以工作台 ID 分区存储，不进入真实数据、工作台版本、制作草案或分享定义。每台至多 20 个情景，每个情景 1–100 个互异的有效数值差量，名称限 64 字且不重名。

创建用新 UUID 和 version=0；修改和删除须核对当前工作台 revision 以及情景 version。每次保存递增情景版本，不递增工作台版本。基线是指定历史修订的 data 而非来源 base，基线过期的情景可查阅和删除，不能直接改挂新版本。删除保留 UUID 墓碑；情景操作不用 requestId，写入不明只重查 scenarios，不盲目重投。归档当前台时 `saveScenario/deleteScenario` 被拒（INVALID），`scenarios` 只读仍可用；取消归档后保留全部情景与墓碑。purge 删除整个 Board 时以整张 `experiments[id]` 文档删除其全部情景与 retired 墓碑。
