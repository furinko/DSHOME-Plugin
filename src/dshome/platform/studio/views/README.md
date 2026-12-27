# StudioViews · 交互预览与正式工作台共用

从 `./index.mjs` 导入 `createStudioViews(React)`，在组件外调用一次获得 `StudioViews`。单一工作台、同一有效项目；切换工作台、项目、定义版本或重置整个草案时须分配新 React `key`，普通编辑不换。父容器管理滚动；组件内局部样式、无全局 DOM 注册。

- `definition, data`：引擎 v3 受控输入。`onAction(action, next)` 同步采纳原子更新。`action` 可以是一条操作或同一次交互产生的有序操作数组。将 `next.data` 作为新 data 回传，拒绝时抛 Error；只通知数据命令，不授权、不远程提交、不写持久化。`busy` 暂停编辑，`readOnly` 或无 onAction 只读。预览与正式编辑使用相同路径，由父层管理保存。
- `onValidityChange(valid)`：初始默认 true，出现未提交新行、无效输入或求值失败时为 false，父层应禁止保存；切换实例时父层重置 true。输入框内 Esc 放弃无效输入。需要跨宿主面板卸载保留半成品时传 `draftOwner={tab}`（稳定对象）及 `instance={instance}`（与 React key 同步变化）。同一标签只保留一份，等待更正、提交新增行或显式放弃，在此之前禁止其他命令覆盖。
- `locale`：`zh`（默认）或 `en`；`ui`、`onUiChange(ui)` 可受控提供选中与过滤，不给 ui 则本地管理；`baseline` 是原始数据（正式板 `board.base`），用于比较和恢复；`sources` 可用 `{bindings, evidence, assumptions, warnings, checks}`。来源索引严格按 baseline 稳定行 ID，不能按当前排序推断。
- `hideAuthoringNotes={true}`：父层已展示制作时说明时，隐藏重复的 `assumptions`、`warnings`、`checks`。独立调用默认展示并注明非实时；不影响实时计算提示、来源绑定或证据。
- `compare={true}`：默认叠加原始快照曲线。对齐相同 `_id` 和横坐标，未知断线；数据量大时可从标注抽样的全局概览切至选中点附近原始数据。
- 内置交互工具 `tool@1` 复用引擎的 `toolFrame` 和 `toolGesture`。临时输入按 `draftOwner`、`instance` 和视图隔离。一次点击的多字段变更须在引擎中完整试算并核对联动显示，成功后一次交给 `onAction`。重开只依赖已保存的表记录。
- `recordControls` 统一决定界面和制作验收中的操作入口。绑定交互工具的表只有显式表单或单例参数视图提供通用增删，折叠工具仍保留这一约束。只需查阅和选中时用 `list`，`table` 仍能编辑可写列。看板通过动作推进分组且 `fields` 不含分组列时，隐藏直接改分组的下拉框，避免跳过动作中的其他更新。
- 画布 `canvas@1` 和交互工具都使用本机渲染器。其他扩展还需同时加入引擎白名单及调用方 `extensions: Map<key, {version, Component}>`。不可用时显示缺失依赖，不动态加载脚本。
