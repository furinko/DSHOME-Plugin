const words = {
  Whale: ['鲸鱼', 'Whale'], Chat: ['聊天', 'Chat'], Back: ['返回聊天', 'Back to chat'],
  Open: ['打开鲸鱼工作台', 'Open Whale workbench'], Fold: ['收起助手', 'Hide assistant'],
  Expand: ['展开助手', 'Show assistant'], Resize: ['调整助手宽度（左右键，双击重置）', 'Assistant width (arrow keys, double-click to reset)'],
  Scenes: ['场景', 'Scenes'], New: ['新建', 'New'], NewScene: ['新建场景', 'New scene'],
  Refresh: ['刷新', 'Refresh'], Empty: ['从一张空表开始', 'Start with an empty table'],
  Guide: ['新建场景、导入模板，或在原生聊天中请助手搭建。', 'Create a scene, import a template or ask in the original chat.'],
  Manual: ['新建场景或导入模板，手动添加或导入数据。', 'Create a scene or reuse a template, then add or import rows.'],
  Reviewed: ['已核对最新修订', 'I checked the latest revision'], Reading: ['正在读取文件', 'Reading file'],
  OldDraft: ['旧版草稿（只读，可复制）', 'Previous draft (read only, copyable)'],
  Example: ['创建成长示例', 'Create growth example'], DemoNote: ['示例使用虚构数据，每级增加 100 生命。', 'Example only: fictional rows, +100 health per level.'],
  Reuse: ['导入场景', 'Import scene'], Include: ['包含原始行数据', 'Include raw rows'],
  Export: ['导出', 'Export'], Download: ['下载 JSON', 'Download JSON'], Template: ['模板', 'Template'],
  Privacy: ['模板仅保留定义。标题、公式和程序常量也可能包含敏感内容，请先核对。', 'Templates omit rows. Check titles, formulas and program constants for private information.'],
  ImportNote: ['粘贴导出的场景 JSON，另存为新场景，不覆盖已有场景。', 'Paste exported JSON to create a new scene without replacing the original.'],
  RowsNote: ['粘贴 CSV（首行为列名）或 JSON 数组。仅追加原始列。', 'Paste CSV with headers or a JSON array. Append raw columns only.'],
  Preview: ['预览', 'Preview'], Confirm: ['确认创建', 'Confirm creation'], Import: ['导入行', 'Import rows'],
  Add: ['添加行', 'Add row'], Append: ['确认追加', 'Confirm append'], Edit: ['编辑行', 'Edit row'],
  Save: ['保存修改', 'Save changes'], Discard: ['放弃修改', 'Discard changes'], Cancel: ['取消', 'Cancel'],
  Undo: ['撤销', 'Undo'], UndoConfirm: ['确认撤销本次修订', 'Undo this revision'],
  Title: ['场景名称', 'Scene name'], Id: ['新场景标识', 'New scene ID'], Column: ['列名', 'Column'],
  Key: ['列标识', 'Key'], Type: ['类型', 'Type'], Number: ['数字', 'Number'], Text: ['文本', 'Text'],
  Formula: ['公式', 'Formula'], Expression: ['引用前面的数字列，例如 qty*price', 'Use preceding numeric keys, e.g. qty*price'],
  More: ['添加列', 'Add column'], Remove: ['移除列', 'Remove column'], Rows: ['行', 'rows'], Fields: ['列', 'columns'],
  Entry: ['条目', 'Items'], Table: ['明细', 'Details'], Metrics: ['统计', 'Metrics'], Curve: ['成长曲线', 'Growth curve'],
  Compare: ['对比', 'Compare'], Group: ['分组', 'Group'], Grid: ['布局', 'Grid'], Editor: ['属性', 'Properties'],
  Level: ['等级', 'Level'], Selected: ['已选', 'Selected'], Filter: ['筛选原始值', 'Filter raw values'],
  Clear: ['清除筛选', 'Clear filter'], None: ['暂无数据', 'No data'], NoMatch: ['没有匹配行', 'No matching rows'],
  Previous: ['上一页', 'Previous'], Next: ['下一页', 'Next'], Select: ['选择', 'Select'],
  Readonly: ['只读', 'Read only'], Computed: ['计算列 · 只读', 'Calculated · read only'],
  Custom: ['自定义操作', 'Custom action'], Run: ['运行', 'Run'], Apply: ['确认应用', 'Confirm action'],
  Proposal: ['待确认', 'Awaiting confirmation'], Invalid: ['操作无效，请刷新后检查。', 'Invalid action. Refresh and check the scene.'],
  Stale: ['场景有新修订。已保留原编辑，请核对后放弃旧编辑再重试。', 'Scene updated. Review your retained draft, discard it and retry.'],
  Dirty: ['有未保存的修改，请先保存或放弃。', 'Please save or discard your changes first.'],
  Changed: ['已同步新修订', 'Updated to latest revision'], Saved: ['已保存', 'Saved'], Loading: ['正在读取场景', 'Loading scenes'],
  Failed: ['无法读取，请刷新后重试。', 'Could not load. Please refresh.'], Lost: ['连接中断，已返回聊天。请重新打开并核对修订。', 'Connection lost. Reopen to check revisions.'],
  Unknown: ['写入结果未知，请核对最新修订，不会自动重试。', 'Write status unknown. Check the latest revision. No automatic retry.'],
  BadNumber: ['请输入有限数字。', 'Enter a finite number.'], Duplicate: ['场景标识已存在，请更换。', 'Scene ID already exists. Choose another.'],
  Ask: ['交给助手', 'Ask assistant'], Request: ['请检查当前场景，并和我确认需要的修改。', 'Review this scene and confirm the changes with me.'],
  AskHint: ['将标识和修订插入空草稿，不会直接发送。', 'Insert ID and revision in an empty draft without sending.'],
  NoTool: ['当前会话未确认鲸鱼工具可用。仍可手动编辑。', 'Whale tool unavailable or unconfirmed. You can still edit manually.'],
  Merge: ['原草稿未改动。请手动合并以下请求：', 'Draft unchanged. Merge this request manually:'],
  Inserted: ['已放入原生输入框，请核对后发送。', 'Inserted into the original draft. Review before sending.'],
  DraftReady: ['已填草稿', 'Draft ready'],
  Retry: ['重新连接', 'Reconnect'], Missing: ['缺少主会话或连接，保留原生聊天。', 'Main session unavailable. Keeping native chat.'],
  Demo: ['示例 · 成长试算', 'Demo · Growth'], Name: ['名称', 'Name'], Hp: ['生命', 'Health'], Armor: ['护甲', 'Armor'],
  Ehp: ['有效生命', 'Effective health'], Avg: ['平均有效生命', 'Average effective health'], Boost: ['护甲 +5 试算', 'Preview +5 armor'],
  Review: ['请核对后确认', 'Review before confirming'], Reset: ['重置对比', 'Reset comparison'],
  RemoveCompare: ['移出对比', 'Remove from comparison'],
  Check: ['检查输入', 'Check input'], Revision: ['修订', 'Revision'], NoChanges: ['未修改任何值。', 'No changes.'],
}

const dictionary = index => Object.fromEntries(Object.entries(words).map(([key, pair]) => [`whale${key}`, pair[index]]))
export const uiZh = dictionary(0)
export const uiEn = dictionary(1)
export const translator = t => key => {
  const name = `whale${key}`
  const fallback = uiZh[name] ?? key
  const value = t?.(name, fallback)
  return !value || value === name ? fallback : value
}
