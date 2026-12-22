# studio/store/index.mjs — Host 内部持久化端口

`createStore(ctx.storageDomain)` → `{run(request,authorized=()=>true),close(),signal}`。`run` Promise 成功返回下述原值（list/history/receipt 由 host 另包对象），失败 throw Error `{code,publicMessage,message}`，code 统一遵循 host/CONTRACT.md 大写：INVALID、DENIED、UNAVAILABLE、STALE、NOT_FOUND、CAPACITY、UNCERTAIN。authorized 为同步布尔回调，每次授权身份由 Host 决定，所有 RPC 须在 Host 严格筛字段、鉴权及验证来源后再调用。close 同步停收，返回排空 promise。

- `{action:'list'}` → Summary[]；`{action:'get',id,revision?}` → Board；`{action:'history',id}` → Summary[]（最新在前）；`{action:'receipt',requestId}` → 原提交的 Board 或 null，未知结果查此方法，不自动重试。
- `{action:'create',requestId,draft,project?}` → Board。project 分区名默认 `''`，不可从 project 获得目录权限。
- `{action:'edit',id,expectedRevision,requestId,actions}` → Board。actions 为非空的引擎 action 数组，整批重放检验后单次发布，base 不变。
- `{action:'revise',id,expectedRevision,requestId,draft}` → Board。保留旧表的原始来源和用户改动。既有表的已保留原始字段不允许借修改结构覆写已有记录；新增字段按 `_id` 映射；只有旧表未绑定且 base 和 data 均无记录时可首次绑定。已绑定表不可重标原列单位、类型或更改主键及单例身份，换源需另存新台。删表/字段等显式改结构以已确认草案为准，历史仍可恢复。`prepareRevision(board,draft,{withBase:true})` 纯函数返回 Draft 和对齐的 `base`（省略选项则仅 Draft）；Host 应在预览前调用，确认后提交同份草案。存储始终独立重算基线。
- `{action:'restore',id,expectedRevision,requestId,revision}` → Board。用历史完整快照产生新版本，不回拨版本号。
- `{action:'previewRefresh',id,expectedRevision,draft}` → `{changes,conflicts,data,base}`；draft 为同定义、相同绑定（允许版本、行数、列顺序变化）的全量新来源数据。未绑定表保留。按 primary 或单例稳定匹配，禁止无键/重复键及来源映射变化。`changes` 为 `{table,id,field?,kind:'add'|'remove'|'edit',base,local,source}[]`（缺失值 null，增删整行）。`conflicts` 为带 `conflictId` 的同形项。预览默认保留本地冲突项。`{action:'refresh',id,expectedRevision,requestId,draft,resolutions?}` → Board，冲突须全部传 `resolutions:{[conflictId]:'local'|'source'}`，未知项拒绝。预览与确认使用同一份 Host 草案。`resolve.mjs` 的 `resolveRefresh(diff,resolutions)` 供双端试算。刷新按新来源顺序保留匹配记录旧 `_id`，`base` 保存新原始数据，用户独有记录排在来源记录之后。

`Draft={definition,data,bindings?,evidence?,assumptions?,checks?,warnings?}`（mappings 仅预览，不落库），`bindings` 必须为 `{[tableKey]:{path,version,sheet,fields,types?,columns?,count?,firstRow?,...}}`；evidence 为数组，其他元信息均为字符串数组。来源定位是 `base[tableKey]` 中匹配 `_id` 的行下标 + `firstRow`，列 `fields[fieldKey]`。不保存授权、receipt 或绝对路径。`Summary={id,name,project,revision,updatedAt}`，时间毫秒；`Board={...Summary,...Draft,base}`。单份 Board 上限 32 MiB，data 为含用户覆盖的有效原始值，不存派生列，base 是可回查的初始值。请求 ID `/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/`，全域唯一，同 ID 同请求返回原快照，异请求拒绝。任何写回不明都应先查 receipt。

与旧库隔离：DSH storageDomain `dshome_studio`（single 权威清单，8 MiB）+ `dshome_studio_pages`（per-record 不可变内容，256 MiB 编码后上限）。宿主 JSON 逐记录模式会跳过无法读取的文档，因此清单不得使用该模式。先写不可见暂存日志，再写 128 KiB 内容块，最后单键发布清单；版本历史和回执在同一清单内。单 Host 串行、无跨进程并写契约。失败或中断的暂存块在后续写入时清理；从不自动删除可达历史。存储域本身 open 时载入所有记录，分块不是无限容量或流式读取。

## 命名试算情景（独立于 Board）

`{action:'scenarios',id}`、`{action:'saveScenario',id,expectedRevision,scenario}`、`{action:'deleteScenario',id,expectedRevision,scenarioId,version}` 均返回 `{scenarios:Scenario[]}`。`Scenario={id,name,baselineRevision,deltas:[{table,id,field,value}],version}`。仅在 `dshome_studio_scenarios`（single，8 MiB）以工作台 ID 分区存储，不进入真实数据、工作台版本、制作草案或分享定义。每台至多 20 个情景，每个情景 1–100 个互异的有效数值差量，名称限 64 字且不重名。

创建用新 UUID 和 version=0；修改和删除须核对当前工作台 revision 以及情景 version。每次保存递增情景版本，不递增工作台版本。基线是指定历史修订的 data 而非来源 base，基线过期的情景可查阅和删除，不能直接改挂新版本。删除保留 UUID 墓碑；情景操作不用 requestId，写入不明只重查 scenarios，不盲目重投。
