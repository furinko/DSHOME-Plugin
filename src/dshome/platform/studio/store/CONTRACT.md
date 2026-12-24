# studio/store/index.mjs — Host 内部持久化端口

`createStore(ctx.storageDomain)` → `{run(request,authorized=()=>true),close(),signal}`。`run` Promise 成功返回下述原值（list/history/receipt 由 host 另包对象），失败 throw Error `{code,publicMessage,message}`，code 统一遵循 host/CONTRACT.md 大写：INVALID、DENIED、UNAVAILABLE、STALE、NOT_FOUND、CAPACITY、UNCERTAIN。authorized 为同步布尔回调，每次授权身份由 Host 决定，所有 RPC 须在 Host 严格筛字段、鉴权及验证来源后再调用。close 同步停收，返回排空 promise。`store/index.mjs` 另导出 `wasPublished(board)`：仅本次调用真正 `publish` 新修订返回的 Board 才为 true（内部 `WeakSet` 记录）；幂等重放、`receipt`/`get`/历史修订返回的解码旧 Board 为 false，供 Host 区分真实新提交与重放响应；不是 RPC、不改变返回的 Board 对象、不持久化。

- `{action:'list'}` → Summary[]（含已归档台；由 UI 按 `archived` 过滤正常列表）；`{action:'get',id,revision?}` → Board；`{action:'history',id}` → Summary[]（最新在前）；`{action:'receipt',requestId}` → 回执：正常写命中 live 条目返回 Board（host 包成 `{board}`）；完全未知返回 null（host 包成 `{board:null}`）；命中 purge 墓碑返回 `{board:null,purged:{id,revision,updatedAt},cleanup:'pending'|'done'}`。回执只读，永不写库或触发 GC，且不泄漏已删 Board 的 name/project/定义/数据/绑定。
- `{action:'create',requestId,draft,project?}` → Board。project 分区名默认 `''`，不可从 project 获得目录权限。
- `{action:'edit',id,expectedRevision,requestId,actions}` → Board。actions 为非空的引擎 action 数组，整批重放检验后单次发布，base 不变。
- `{action:'revise',id,expectedRevision,requestId,draft}` → Board。保留旧表的原始来源和用户改动。既有表的已保留原始字段不允许借修改结构覆写已有记录；新增字段按 `_id` 映射；只有旧表未绑定且 base 和 data 均无记录时可首次绑定。已绑定表不可重标原列单位、类型或更改主键及单例身份，换源需另存新台。删表/字段等显式改结构以已确认草案为准，历史仍可恢复。`prepareRevision(board,draft,{withBase:true})` 纯函数返回 Draft 和对齐的 `base`（省略选项则仅 Draft）；Host 应在预览前调用，确认后提交同份草案。存储始终独立重算基线。
- `{action:'restore',id,expectedRevision,requestId,revision}` → Board。用历史完整快照产生新版本，不回拨版本号。内容回滚不是取消归档：仅当当前最新 Board `archived===false` 且目标历史修订 `archived===false` 时允许；归档当前态或归档修订一律 INVALID。
- `{action:'archive',id,expectedRevision,requestId,value:boolean}` → Board。归档（value:true）/取消归档（value:false）各发布一个新的生命周期修订：复制最新 Board 的全部内容字段，仅改 `archived`、`revision+1`、`updatedAt`；数据块按内容寻址复用。同 requestId 同请求返回原快照，异请求 STALE；同值重复提交是新的合法修订。归档/恢复不自动打开。
- `{action:'purge',id,expectedRevision,requestId,confirm:true}` → `{purged:{id,revision,updatedAt}}`。活跃或已归档的最新 Board 均可直接删除（不要求先归档）；`revision` 为被删的最新修订号，`updatedAt` 为逻辑提交时间。缺少/非 true 的 confirm 为 DENIED，版本不符 STALE，已无 live 条目且无本 requestId 墓碑为 NOT_FOUND。成功后 `get/history/list/scenarios` 不再可见/可读，再写为 NOT_FOUND；旧请求同 requestId 同摘要重试幂等返回墓碑结果，异摘要 STALE。
- `{action:'previewRefresh',id,expectedRevision,draft}` → `{changes,conflicts,data,base}`；draft 为同定义、相同绑定（允许版本、行数、列顺序变化）的全量新来源数据。未绑定表保留。按 primary 或单例稳定匹配，禁止无键/重复键及来源映射变化。`changes` 为 `{table,id,field?,kind:'add'|'remove'|'edit',base,local,source}[]`（缺失值 null，增删整行）。`conflicts` 为带 `conflictId` 的同形项。预览默认保留本地冲突项。`{action:'refresh',id,expectedRevision,requestId,draft,resolutions?}` → Board，冲突须全部传 `resolutions:{[conflictId]:'local'|'source'}`，未知项拒绝。预览与确认使用同一份 Host 草案。`resolve.mjs` 的 `resolveRefresh(diff,resolutions)` 供双端试算。刷新按新来源顺序保留匹配记录旧 `_id`，`base` 保存新原始数据，用户独有记录排在来源记录之后。归档台允许只读 `previewRefresh`。

`Draft={definition,data,bindings?,evidence?,assumptions?,checks?,warnings?}`（mappings 仅预览，不落库），`bindings` 必须为 `{[tableKey]:{path,version,sheet,fields,types?,columns?,count?,firstRow?,...}}`；evidence 为数组，其他元信息均为字符串数组。来源定位是 `base[tableKey]` 中匹配 `_id` 的行下标 + `firstRow`，列 `fields[fieldKey]`。不保存授权、receipt 或绝对路径。`Summary={id,name,project,revision,updatedAt,archived}`，时间毫秒；`Board={...Summary,...Draft,base}`，旧数据缺 `archived` 时按 false 读取/规范化，新发布总带布尔。单份 Board 上限 32 MiB，data 为含用户覆盖的有效原始值，不存派生列，base 是可回查的初始值。请求 ID `/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/`，全域唯一（**同时**对 live entries 与 purge 墓碑查重），同 ID 同请求返回原快照/墓碑结果，异请求 STALE。任何带 requestId 的写都先查重再执行。任何写回不明都应先查 receipt。

`definition` 经 v3 引擎校验，因此包含合法的 `extensions:[{key:'operations',version:1}]` 与 `operations`/`triggers`/`views[].operations` 定义可按普通 Board 保存、历史与恢复；存储层只保存定义与数据，不执行模型、不保存 AI 作业运行记录/提案、武装状态或模型绑定。`operationConfirm` 由 Host 转译为普通 `{action:'edit',...}` 原子写回，复用上述 expectedRevision/requestId/回执语义；store 本身不新增写命令。

## 归档冻结

最新 Board `archived===true` 时：拒绝 `edit/revise/refresh/restore`（内容类）与 `saveScenario/deleteScenario`（情景写），返回 INVALID；允许只读 `list/get/history/previewRefresh/scenarios/receipt`，以及 `archive value:false`（取消归档）、同值 `archive`、`purge`。仅 `archive` 生命周期修订可改变归档位；内容回滚 `restore` 不能取消归档。归档保留定义、历史、来源绑定/证据、全部数据与情景，不删除任何块。

## 存储、回执与彻底删除协议

与旧库隔离：DSH storageDomain `dshome_studio`（single 权威清单，8 MiB）+ `dshome_studio_pages`（per-record 不可变内容，256 MiB 编码后上限）。宿主 JSON 逐记录模式会跳过无法读取的文档，因此清单不得使用该模式。先写不可见暂存日志，再写 128 KiB 内容块，最后单键发布清单；版本历史和回执在同一清单内。单 Host 串行、无跨进程并写契约。失败或中断的暂存块在后续写入时清理。

清单 `head={entries,pending,purges?,garbage?}`（存储域版本保持 v1，不 bump；旧 head 无新字段可读）：

- `entries: RevisionEntry[]`：所有 live 修订（含 archive/恢复生命周期修订）；新条目带 `archived`，旧条目缺省 false。`entries.length + garbage.entries.length ≤ 20000`。
- `pending?: hash[]`：中断写留下的未发布暂存块，缺省按 `[]` 解释（旧 head 兼容）；存在时必须不被 live 或 garbage 引用。
- `purges?: {id,requestId,digest,revision,updatedAt}[]`：有界（≤2048，FIFO 淘汰最旧、绝不淘汰尚未 GC 完成的 garbage 目标）的无内容墓碑，不含 name/project/定义/数据/绑定。
- `garbage?: {entries: RevisionEntry[], scenarios: uuid[]}`：逻辑已删、等待物理清理的修订与情景文档键。live refs 必须存在且摘要匹配；garbage refs 允许缺失；chunks 表只允许 live refs ∪ garbage refs ∪ pending。允许 `entries: []` 且只保留 `scenarios` 标记（情景域暂不可用时由后续写继续重试）；损坏/非法清单 fail closed（UNAVAILABLE）。

`purge` 协议（单次 store 串行事务）：

1. 写事务开头先恢复清理既有 `pending`/`garbage`（`receipt` 等只读事务与读操作不写库、不触发 GC）：删除 `(garbage refs ∪ pending) \ live refs` 的块，删除 `garbage.scenarios` 对应的整张 `dshome_studio_scenarios.experiments[id]` 文档（含 scenarios 与 retired UUID 墓碑；其他台文档不动），再清单写入 `pending=[]`、清掉已完成的 `garbage.entries`。**块/暂存清理失败才阻塞写**（本次写返回 UNCERTAIN，但不撤销此前已提交的逻辑删除）；**情景域清理失败不阻塞无关写**：清单保留 `garbage.scenarios` 标记并照常完成原写操作，后续任意写/情景域恢复后再清。正常发布保留残留的 `garbage.scenarios` 标记，不会丢失，也不会让已删 Board 重新可见。
2. 计算目标全部 entries（同一 id 的全部历史修订），其余 entries 保留；目标 entries 追加进 `garbage.entries`，id 加入 `garbage.scenarios`，追加无内容墓碑，保留旧 pending。校验 schema/容量/8 MiB。**先 `manifests.put('owner', newHead)`**，成功即逻辑删除完成；失败或不明返回 UNCERTAIN，清单仍为旧态（目标完整）或已提交新态（目标不可见），绝无半删可见态。
3. 清理 `(garbage refs ∪ pending) \ live refs` 的 chunks（其他 Board 仍引用的共享块保留；仅被删台使用的独占块删除）与 `garbage.scenarios` 的整张情景文档（删除不存在的 key 视为成功）。块清理失败直接返回 UNCERTAIN；块清理成功后情景域失败则保留 `garbage.scenarios` 标记并返回 UNCERTAIN（清单已逻辑删除，回执 `cleanup:'pending'`）。
4. 块与情景清理都成功后清单写入 `pending=[]`、去除 `garbage`（墓碑保留）（put #2）。第 3/4 步任一失败或失权：清单已是逻辑删除态，返回 UNCERTAIN；同 requestId 重试或后续任意写事务入口按 garbage 引用幂等重清（情景域暂不可用时非 purge 写仍可成功并保留标记），绝不重新加入 entries 或让目标可见。
5. 逻辑提交后：`get/history/list` 不命中目标；`receipt` 命中墓碑返回无内容 `purged` 结果与 `cleanup:'pending'|'done'`（由 head.garbage 是否仍含该 id 计算）。来源文件/目录/外部工作簿、其他台、平台旧台、已导出分享包永不被删除或写入。

## 命名试算情景（独立于 Board）

`{action:'scenarios',id}`、`{action:'saveScenario',id,expectedRevision,scenario}`、`{action:'deleteScenario',id,expectedRevision,scenarioId,version}` 均返回 `{scenarios:Scenario[]}`。`Scenario={id,name,baselineRevision,deltas:[{table,id,field,value}],version}`。仅在 `dshome_studio_scenarios`（single，8 MiB）以工作台 ID 分区存储，不进入真实数据、工作台版本、制作草案或分享定义。每台至多 20 个情景，每个情景 1–100 个互异的有效数值差量，名称限 64 字且不重名。

创建用新 UUID 和 version=0；修改和删除须核对当前工作台 revision 以及情景 version。每次保存递增情景版本，不递增工作台版本。基线是指定历史修订的 data 而非来源 base，基线过期的情景可查阅和删除，不能直接改挂新版本。删除保留 UUID 墓碑；情景操作不用 requestId，写入不明只重查 scenarios，不盲目重投。归档当前台时 `saveScenario/deleteScenario` 被拒（INVALID），`scenarios` 只读仍可用；取消归档后保留全部情景与墓碑。purge 删除整个 Board 时以整张 `experiments[id]` 文档删除其全部情景与 retired 墓碑。
