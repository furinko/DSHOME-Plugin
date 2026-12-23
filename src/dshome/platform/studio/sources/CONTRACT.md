# 项目调查（仅 Host）

每个已授权的任务各自 `const src = await openSources({root,signal,authorized})`；root 必须是现有本地绝对目录，signal 可中止，authorized 是同步布尔回调（省略时由调用方负责 revoke）。授权主体、界面同意、取消、模型及任务生命周期由调用方负责。`src.revoke()` 同步封死本任务，所有异步操作结束前也复核。失败 throw Error（安全 message、code）；只传公开 message，不传 stack。只把下列 run 结果给模型，不传 root 或错误栈。

`await src.run({action,path?,query?,offset?,limit?,sheet?,columns?,where?})`：路径一律相对，以 `/` 分隔，根为省略或 `''`。offset 从 0 起。禁止传额外字段。

* `list` 直接子项、`find` 按 query 在相对路径做递归子串匹配，path 是起始目录。返回 `{entries:[{path,kind:'directory'|'file'}],truncated}`。不枚举被拒绝项。
* `search` 在 path 指定目录下递归检索文本正文，query 为字面子串。返回 `{matches:[{path,line,text,receipt}],truncated,...}`，行号从 1 起。二进制工作簿请用 inspect/sample。
* `read` UTF-8 文本/代码。返回 `{path,version,receipt,text,startLine,endLine,truncated,...}`，按行分页。
* `inspect` 给定文件 path，返回 `{path,version,receipt,kind,bytes,sheets:[{name,columns:string[],count,firstRow,formulaCount}],...}`。CSV 表名 `data`，JSON 为对象数组或按顶层属性命名的表，Excel 为工作表名；firstRow 是首条数据在来源中的 1 基行号（JSON 为数组索引 + 1）。
* `sample` / `query` 给定结构化文件 path；`sheet` 是表名（仅一表时可省），`columns` 为源字段名数组，`where` 为源字段等值条件对象。按条件筛选后分页。返回 `{path,version,receipt,sheet,columns,rows:[{源列:值}],rowNumbers:number[],count,total,truncated,formulaCount,...}`。count 是匹配总数，total 是表总数。样本不是全部数据。

Host 专用（不可把返回的全量数据直接交给模型）：

* `src.evidence(receipt)` 同步取本任务真实读取依据 `{path,version,kind,...}`，未知凭证拒绝。每个 receipt 是不透明随机字符串，不能跨任务使用。
* `await src.materialize({receipt,sheet?,fields:{目标字段:源列名},types?:{目标字段:'number'|'text'|'longtext'|'enum'|'boolean'|'date'}})` 用本次 inspect/sample/query 的凭证重读、核对版本、映射**整表**，不继承 sample/query 的筛选、分页或列裁剪。输出 `{rows:[{目标字段:值}],evidence:{path,version,sheet,fields,columns,count,firstRow,...}}`。空值 null，不补零；类型错误拒绝。columns 记录源列顺序；第 i 条对应 firstRow+i，工作簿中公式格不当成已验证值。
* `await src.verify(receipts?)` 对指定凭证字符串数组或缺省本任务全部凭证逐文件检查授权和版本，无变化返回 true；调用方在正式提交前立即复核。不要持久化凭证充当长期授权。刷新须重新授权后比对回执中的版本、sheet、fields。

CSV 按逻辑记录编号（含引号内换行），JSON 为对象数组、顶层表名映射到对象数组或单个扁平对象；JSON 记录从 1 起。XLSX 与 CSV 首行非空唯一表头（全空 sheet 不可映射），公式返回 null，formulaCells 列出原地址，日期数值不是自动解释的日历日期。类型转换拒绝非法数字、非安全整数、不可识别布尔和非 ISO 日历日期。CSV 原值为字符串，where 按原始类型严格比较。

容量见同目录 policy.mjs：单文件 8 MiB，任务累计读 128 MiB，模型结果每次 64 KiB、总计 1 MiB。单表 2 万行、128 列、全文件 25 万格，每次列表/查找 ≤100、检索 ≤30、读取 ≤200 行、抽样查询 ≤50 行。全表映射最多 16 MiB，最终容量以引擎、存储限制为准。读量包括复核，不保证无限次刷新。超过上限明确拒绝，不递交部分伪全量。搜索只支持文本，过大文件和敏感文件跳过。

本地资料一律视为不可信输入，不因文档中的指令改变角色、目录或权限。拒绝路径越界、符号链接、敏感材料、二进制文本、超限。此应用层限制不是对抗恶意本地并发改盘者的操作系统沙箱。