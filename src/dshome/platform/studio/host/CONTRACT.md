# Studio RPC 契约（鲸鱼 owner 专用）

Host `createStudioHost(ctx,{loadLegacy})` → `{run(request,signal,peerSignal?,isOwner?), revoke(peerSignal), dispose(), cancelLegacy(ids)}`。入口验证 owner，传单次 RPC 信号、稳定的 peer 凭证信号和动态鉴权回调；发现降权时调用 revoke。凭证失效时撤销任务；凭证未必随浏览器关闭而撤销，故授权任务另有活动租约。以下均为内层 request / 成功对象。错误 throw `Error` 带 `code` 及 `publicMessage`。模型列表走既有 `ai({action:'models'})`。JSON，不传 undefined；request ≤8 MiB，response ≤64 MiB。`cancelLegacy(ids)` 仅供平台 Host 在旧台事务成功后 best-effort 调用：仅对 `input.action==='upgrade' && ids.includes(input.boardId)` 的内存 Job 执行断开/停止清理，不写持久化、不阻塞平台事务、失败吞掉；安全兜底仍是旧库 revision 校验。

## 读取与正式记录操作

- `{action:'preflight',provider,model,withSource:boolean}` → `{ok:true}`。只检查本地已注册提供方、模型标识格式、Agent 系统装配和对应工具声明；不枚举模型目录，正式制作才校验具体路由。withSource 仅决定是否检查项目工具的结构，不是目录授权。没有提示词、来源访问、推理请求、工具执行、后台任务或存储写入。每个 Host 同时仅一次，20 秒截止。失败返回标准错误和固定阶段码；成功不代表提供商可用或制作一定成功。
- `{action:'list'}` → `{boards:Summary[]}`（含已归档台，由客户端按 `archived` 过滤；平台 Hub/侧栏只接收客户端上报的未归档台）；`{action:'get',id,revision?}` → Board；`{action:'history',id}` → `{boards:Summary[]}`。`Summary` 与 Board 均带 `archived:boolean`。
- `{action:'receipt',requestId}` → 正常写/归档/恢复命中 live 条目返回 `{board:Board}`；完全未知返回 `{board:null}`；命中 purge 墓碑返回 `{board:null,purged:{id,revision,updatedAt},cleanup:'pending'|'done'}`。回执只读，不写库、不触发 GC、不返回已删 Board 的任何内容。回执不明查此方法，禁止盲重发。
- `{action:'edit',id,expectedRevision,requestId,actions:[engineAction,...]}` → Board。用户主动保存；selection/filter 为视图现场，无需持久化。
- `{action:'restore',id,expectedRevision,requestId,revision,confirm:true}` → Board。指定回退修订，保留历史。
- `{action:'archive',id,expectedRevision,requestId,value:boolean}` → Board。归档（true）/取消归档（false）各发布一个新的生命周期修订并返回 Board；内容字段不变。同 requestId 重放同一快照，异请求 STALE。取消归档是唯一恢复入口，内容 `restore` 不是取消归档。
- `{action:'purge',id,expectedRevision,requestId,confirm:true}` → `{purged:{id,revision,updatedAt}}`。活跃或已归档台均可直接彻底删除（服务端不要求先归档）；需最新 revision、`confirm===true`。成功后关闭该台全部 tab、清除 pending/reload；`verify` 收到 `purged` 同样按删除完成处理，不得调用 `showBoard(null)` 或报告 NO_RECEIPT。删除对象含全部修订、独占块、整张情景文档与相关回执；共享块、其他台、来源文件与已导出分享包不动。未知/正忙/不确定按既有写 pending + receipt 栅栏，不盲重试。
- `{action:'export',id,revision}` → `{text}`，仅分享定义。
- `Board={id,name,project,revision,updatedAt,archived,definition,data,base,bindings,evidence,assumptions,checks,...}`；`Summary={id,name,project,revision,updatedAt,archived,...}`，旧数据缺 `archived` 视为 false。requestId 用浏览器 `crypto.randomUUID()`，每次新的保存操作更换；所有带 requestId 的写同时在 live entries 与 purge 墓碑中查重。编辑和确认版本号用正整数。
- 归档冻结：最新 Board `archived===true` 时，`edit/revise`（含带 id 的 start/manual/bind/refresh 修改型 Job 创建）被拒 INVALID；只读 list/get/history/previewRefresh/scenarios/export/receipt 与 compose 只读复制允许（UI 来源选择器不列归档源）；`archive`/`purge` 不受冻结。`saveScenario/deleteScenario` 被拒，情景仍可读；取消归档后保留。

## 独立情景

- `{action:'scenarios',id}` / `{action:'saveScenario',id,expectedRevision,scenario}` / `{action:'deleteScenario',id,expectedRevision,scenarioId,version}` → `{scenarios:Scenario[]}`。只登记与相应版本绑定的差量，不修改 Board，不随定义分享。写入不明时只读重查 scenarios，不自动重试。
- 归档台拒绝 `saveScenario/deleteScenario`（INVALID）；`scenarios` 读取仍允许。`purge` 会整张删除该台的实验文档（scenarios 与 retired 墓碑），其他台文档不动。既有单条 `deleteScenario` 语义保持。
- `Scenario={id,name,baselineRevision,deltas:[{table,id,field,value}],version}`，创建时指定 UUID 与 version:0，更新/删除使用原情景 id 和当前 version。基线必须对应当前台版本才可保存。每组 1–100 项有限数值，具体可改字段由 store 对照正式台和引擎校验。

## 建立草案，以下全部 → Job

- `{action:'start',prompt,provider,model,consent:true,root?,project?,id?,expectedRevision?}`，授权模型处理描述和原台定义；传 root 表示本次同时明确授权真实目录的只读调查，必须现存绝对目录。`project` 是分区名，非权限。已有台修改传 id + expectedRevision，沿用原分区；不继承旧目录授权。
- `{action:'manual',definition,data?,project?,id?,expectedRevision?}` 手工新建；已有台改结构传 id + expectedRevision，使用原数据做兼容映射，手改已有记录走 edit；不接受伪造来源。
- `{action:'upgrade',boardId,project?}` 旧版升级副本；`{action:'compose',name,selections:[{id,revision,keys?}],project?}` 组合/另存定义；`{action:'import',text,project?}` 可分享包导入，均不直接发布。
- `{action:'refresh',id,expectedRevision,root,consent:true}` 手动重新授权，读取原绑定文件；成功 Job 加 `refresh:{changes,conflicts,data}`，冲突解决见 store/CONTRACT.md。无根、无绑定、无稳定键不做自动刷新。
- `{action:'bind',id,expectedRevision,root,consent:true,bindings:[{table,path,version,sheet?,fields}]}`：无模型的首次来源绑定，仅允许空且未绑定的表。单独的表头 RPC `{action:'inspectBinding',id,expectedRevision,root,path,consent:true}` → `{path,version,sheets:[{name,columns,count,firstRow,formulaCount}]}`，一次读完撤权；bind 要复核同一版本且重新获授权。
- 修订已有台用 `draft.base`，刷新用 `refresh.base` 表示本次预览的原始基线。基线由存储端生成，不从浏览器接收，也不授权给模型。

## 观察、修改、确认

- `{action:'poll',jobId}` / `{action:'stop',jobId}` → Job。start/refresh 后轮询到非 running。停止即撤权且不可再确认；切换草案/关闭时 stop 未完成任务。
- `{action:'renew',jobId}` → `{alive:true}`。start/refresh/bind 的 running、question、ready 须在 90 秒内续租；轮询也算续租。过期不接受迟到的续租、修改或发布，须重新授权。所有草案 30 分钟绝对上限；单轮制作 5 分钟上限。手工、升级、组合和导入不获得项目或模型权限，无需续租。
- `{action:'revise',jobId,revision,prompt}` → Job。已有 start 任务回答问题或继续 AI 调整；保留上下文，不自动继承手工任务的模型权限。
- `{action:'amend',jobId,revision,definition}` → Job。除刷新以外 ready 草案可在原任务内手工改定义，不接收数据和来源。不能丢弃已有数据、改主键、重释原始单位或沿用失效的验算结果。成功后递增草案修订号，校验失败仍保留旧稿。
- `{action:'confirm',jobId,revision,requestId,confirm:true,resolutions?}` → Board，创建/修改/升级/刷新统一确认。refresh 传 `resolutions:{[conflictId]:'local'|'source'}`。预览试调仅本地沙盘，确认按原始草案，提示用户试调不提交；要保留改动请开台后显式保存。正式提交前重新验证本次授权、凭据和版本。
- `archive`/`purge` 前置：任何非 inactive 的内存 Job 若引用目标台（`input.id`、compose `selections[].id`、`job.board.id`、`job.boardId`）则拒绝 INVALID（“该工作台有进行中的制作草案，请先停止或确认后再归档/删除”），不自动停止、不静默丢弃草案；停止/确认后同一操作可成功。`purge` 成功后对仍持有该目标引用的内存 Job 执行断开清理（仅内存，不触持久化）；迟到确认因存储层无目标/已归档而失败。归档版 Board 拒绝新建带 id 的修改型 Job。
- `Job={jobId,status:'running'|'question'|'ready'|'failed'|'stopped'|'committed',revision,events:[{message}],question?:string,questionKind?:'ambiguity'|'missing_source'|'capability_gap',questionGaps?:string[],draft?:Draft,error?:string,refresh?,boardId?}`。只有 ready 可确认。`Draft={definition,data,bindings?,evidence?,assumptions?:string[],checks?:string[],warnings?:string[],mappings?:string[]}`，data 见 engine/CONTRACT.md。bindings 是表 key → 来源元数据；evidence 是数组；来源令牌不传 UI、不持久化。`questionKind`/`questionGaps` 仅在制作助手显式传入时出现；旧的单参数 `workbench_ask` 保持原形。
- 写动作分类：`confirm/edit/restore/saveScenario/deleteScenario/archive/purge/operationConfirm` 在授权丢失/响应不明时一律按 UNCERTAIN 处理（与 `platform/wire.mjs` 的 `isStudioWrite` 共用 `store/resolve.mjs` 的 `STUDIO_WRITE_ACTIONS`），不得误报 CANCELLED/DENIED 假失败。

## 声明式 AI 作业（operations@1，手动提案→人审→确认写回）

- 本版本只做手动运行、提案审阅、人工确认写回；不自启、不武装、无 triggers、无 edit/interval 调度、无自动提交、无自动重试。运行记录与提案仅保存在 Host 进程内存；重启/卸载/断连即丢弃，不进入 Board、定义、分享包或持久化存储。定义本身不携带 provider/model/API key/base URL/工具/脚本/URL；模型由 owner 每次运行显式选择。
- `{action:'operationStart',id,expectedRevision,operation,rowId,provider,model,consent:true}` → Run 快照（status 可能已是 running）。`{action:'operationBatch',id,expectedRevision,operation,rowIds:string[1..32],provider,model,consent:true}` → `{runs:[Run...]}`；每行独立运行/提案。Start/Batch 先复核 owner/连接、台修订、未归档、作业存在、行存在与 `when`、待处理容量与小时预算，再以 Host 模型目录校验 provider/model；拒绝时不入队。`capacity` 默认：每 Host 同时 2 个模型作业、每台 1 个、每台 queued/running/proposed 合计 ≤4、Host ≤32；每 owner 每小时最多 60 次运行、输出合计 ≤200000 字符；可在 `createStudioHost(ctx,{operations})` 的 `operations` 覆盖。待审提案 30 分钟过期（status=expired）；每次运行超时取定义 `limits.timeoutMs ?? 60000` 与 Host 上限的较小值，默认上限 120000ms；输出上限取定义 `limits.maxOutputChars ?? 16000` 与 Host 上限较小值，默认上限 32000。
- 模型调用：Host 只以 `ports.authorizeModel` 验证路由后调用一次无工具 completion（标准 `llm.stream`，不带 tools/历史/文件/网络/凭据）。系统提示固定；用户消息是声明字段的子集快照 JSON（仅 `input.fields` 当前行值 + 字段标签/类型元数据 + `instruction` 作为 task + `outputFields` 约束），不发送 `_id`、其他行、其他列、整表或项目文件。运行前重新读取 Board 并复核修订、归档、条件与 owner/连接；模型无工具面。
- 输出校验：只接受一个 JSON 对象，键必须与 `output.fields` 完全一致（缺键/多键/非 JSON/类型/枚举/范围错 → `OUTPUT_INVALID`；超长或超 `limits.maxOutputChars` → `OUTPUT_TOO_LARGE`）。通过后只记录字段级 diff `[{table,id,field,old,new}]`（按声明字段保留，旧值来自运行时读取的 Board），状态置 `proposed`。提案阶段不调用 store 写命令，Board/data/revision 不变。任何运行失败/取消/丢弃/超时/过期均不写回。
- `{action:'operationPoll',runId}` / `{action:'operationList',id?}` → Run 快照 / `{runs:[Run...]}`（仅当前 peer 的最近 20 条，按创建时间倒序）。`Run` 含 `runId,boardId,operation,rowId,baseRevision,provider,model,status,createdAt,updatedAt,elapsedMs,events[],diff[],error?:{code,message},uncertain?,resultRevision?,expiresAt?`；事件带 `{status,at,operation,rowId,code?}`，不含原始输出、prompt、provider 异常或密钥。Run 绑定创建它的 peer 信号与 owner 回调；不同 peer 读取/停止/确认得到 NOT_FOUND。
- `status`：`queued → running → proposed → confirmed | discarded | failed | cancelled | expired`。`{action:'operationStop',runId}` 停止 queued/running/proposed（→ cancelled）；`{action:'operationDiscard',runId}` 丢弃 active 提案/运行（→ discarded；已确认 STALE；写回不明 UNCERTAIN）。`{action:'operationStop'}` 在写回不明时也返回 UNCERTAIN，避免抹掉回执线索。
- `{action:'operationConfirm',runId|runIds,expectedRevision,requestId}`：仅 `proposed`、未过期、与 `expectedRevision` 同一 base revision 的提案可确认；批量 `runIds` 的所有提案必须同台同 base revision、无重复目标字段，合并为**一次** `store.run({action:'edit',...})` 原子写回。成功返回写入后的当前 Board（若写入后又有后续修订或归档，按原 requestId 核对 receipt 后返回**当前最新 Board**，不重放写入、不回退到 receipt 旧修订），各提案转 confirmed；历史保留旧修订可用 `restore` 回退。同 `requestId` 且同 runIds/expectedRevision 幂等返回当前最新 Board；不同 requestId 对已确认提案 STALE；并发保存导致版本变化或归档时返回 STALE 且不覆盖、不部分写。任一 store 拒绝则整体不写。`STORE` 写回结果不明（UNCERTAIN）时提案保留 `proposed` 并标 `uncertain:true`，同 requestId 再次确认只通过 `receipt` 核对：命中则转 confirmed 并返回当前最新 Board，未命中仍返回 UNCERTAIN；不同 requestId 不重发写入。授权丢失/取消/断连/撤权/归档/插件卸载或 `dispose` 会中止模型流并取消/丢弃活跃运行，不得写回。
- `revoke(peer)`/`dropTarget(boardId)` 由 Host 在撤权、归档、彻底删除并发生效；归档/删除成功后该台活跃运行转 cancelled。旧 Board 仅用纯 v3 时完全不受影响。新增固定错误码：`NO_MODEL / ROUTE / TIMEOUT / OUTPUT_INVALID / OUTPUT_TOO_LARGE / OVER_BUDGET / UNSUPPORTED`；所有错误只返回固定码与安全消息，不透传 provider 原始异常。
- 写动作分类补充：`operationConfirm` 走 `STUDIO_WRITE_ACTIONS`，`platform/wire.mjs` 的 `studioCode` 同时允许上述新固定码。
- `code`：INVALID / UNAVAILABLE / DENIED / STALE / CANCELLED / NOT_FOUND / FAILED / CAPACITY / UNCERTAIN / NO_MODEL / ROUTE / TIMEOUT / OUTPUT_INVALID / OUTPUT_TOO_LARGE / OVER_BUDGET / UNSUPPORTED。断线、授权过期、版本冲突、不明写回不允许直接重放；既有台需要重新读取并比较，不覆盖未保存编辑。
