const labels = {
  chapters: ['章节目录', 'Chapters'], editor: ['正文', 'Manuscript'], cast: ['人物', 'Cast'], notes: ['便笺', 'Notes'],
  params: ['数值参数', 'Parameters'], chart: ['成长曲线', 'Growth chart'], nodes: ['剧情画布', 'Story map'], custom: ['互动应用', 'Interactive app'],
  boardProject: ['工作台项目', 'Board project'], project: ['项目来源', 'Project'], inherit: ['跟随', 'Follow'], fixed: ['固定', 'Pin'], none: ['无项目', 'No project'],
  space: ['空间', 'Space'], board: ['工作台', 'Board'], projectId: ['项目标识', 'Project ID'], apply: ['应用', 'Apply'],
  add: ['添加模块', 'Add module'], assistant: ['工作台助手', 'Board assistant'], help: ['模块助手', 'Module assistant'],
  arrange: ['拖动排序或按方向键移动', 'Drag or use arrow keys to reorder'], split: ['拖动分栏或用左右键调节，双击还原', 'Drag or use arrows to resize; double click to reset'],
  focus: ['聚焦', 'Focus'], exit: ['退出聚焦', 'Exit focus'], settings: ['模块设置', 'Settings'], reset: ['还原分栏', 'Reset widths'],
  remove: ['移除模块', 'Remove module'], removeHint: ['将从当前布局移除。可在版本记录中恢复。', 'Remove from this layout? Restore it from version history.'],
  required: ['仍被其他模块引用，请先解除关联或移除引用模块。', 'Another module still uses this source. Unlink or remove it first.'],
  source: ['联动来源', 'Linked source'], independent: ['独立正文', 'Independent manuscript'], linkHint: ['更换来源会重建模块并跟随工作台项目。旧稿不会迁移，可从版本记录回退。', 'Changing source replaces the module and follows the board project. Restore old drafts from version history.'],
  mismatch: ['来源失效或项目不同，已暂停联动。请核对两个模块的项目与来源。', 'Link paused. Check that both modules share a project and the source exists.'],
  unreadable: ['数据与模块定义不符。已停止编辑，请核对版本。', 'Data does not match this module. Check the version.'],
  pending: ['待保存', 'Pending'], saving: ['保存中', 'Saving'], saved: ['已同步', 'Synced'], save: ['立即保存', 'Save now'], retry: ['重试', 'Retry'],
  recover: ['保留的草稿', 'Retained draft'], recoverHint: ['请先复制草稿，再核对最新状态。版本变化时不能覆盖。', 'Copy this draft and reload the latest version. Changed versions cannot be overwritten.'],
  discard: ['丢弃草稿', 'Discard draft'], discardHint: ['丢弃这份未保存的草稿？此操作不能撤销。', 'Discard unsaved changes? This cannot be undone.'],
  close: ['关闭', 'Close'], cancel: ['取消', 'Cancel'], confirm: ['确认', 'Confirm'], previous: ['前移', 'Move earlier'], next: ['后移', 'Move later'],
  chapter: ['章节', 'Chapter'], addChapter: ['新增章节', 'Add chapter'], chapterTitle: ['章节标题', 'Chapter title'], unnamed: ['未命名', 'Untitled'],
  prose: ['在这里，写下第一行故事…', 'Write your first line…'], words: ['字', 'characters'], minutes: ['分钟阅读', 'min read'],
  prior: ['上一章', 'Previous chapter'], after: ['下一章', 'Next chapter'], format: ['切换字体', 'Switch font'], smaller: ['减小字号', 'Decrease font size'], larger: ['增大字号', 'Increase font size'],
  delete: ['删除', 'Delete'], deleteHint: ['确认删除选中项及其内容？此操作不能撤销。', 'Delete this item and its contents? This cannot be undone.'],
  person: ['新增人物', 'Add character'], name: ['姓名', 'Name'], role: ['身份', 'Role'], bio: ['人物小传与关系…', 'Background and relationships…'],
  memo: ['记下灵感、线索，或下一件想做的事…', 'Capture ideas, clues and next steps…'], example: ['示例模型', 'Example model'],
  base: ['初始攻击', 'Base attack'], gain: ['每级增长', 'Growth'], rate: ['后期加速 (%)', 'Acceleration (%)'], level: ['预览等级', 'Level'],
  attack: ['攻击力', 'Attack'], increase: ['本级增长', 'Increase'], total: ['累计提升', 'Total gain'], max: ['满级攻击力', 'At max level'],
  formula: ['攻击力 = 初始攻击 + 每级增长 × n × (1 + 后期加速 × n / 9900)，n = 等级 − 1，结果四舍五入。', 'Attack = base + growth × n × (1 + acceleration × n / 9900), n = level − 1, rounded.'],
  node: ['添加节点', 'Add node'], branch: ['添加分支', 'Add branch'], zoomIn: ['放大', 'Zoom in'], zoomOut: ['缩小', 'Zoom out'], fit: ['适应画布', 'Fit to view'],
  nodeTitle: ['节点标题', 'Node title'], nodeBody: ['事件内容或触发条件…', 'Description or trigger…'], type: ['类型', 'Type'],
  type0: ['起点', 'Start'], type1: ['选择', 'Choice'], type2: ['事件', 'Event'], type3: ['结局', 'Ending'],
  link: ['连接至', 'Connect to'], unlink: ['断开', 'Disconnect'], dragNode: ['拖动或按方向键移动节点', 'Drag or use arrows to move a node'],
  addHint: ['来源依赖将一并创建；新模块不带入其他台的数据。', 'Required sources will be created. No data is copied from other boards.'],
  collection: ['记录集合', 'Records'], list: ['列表', 'List'], kanban: ['分组看板', 'Board'], filter: ['筛选记录', 'Filter records'],
  linkedHelp: ['使用来源助手', 'Use source assistant'],
  exportDraft: ['复制 / 导出草稿', 'Copy / export draft'], download: ['下载 JSON 副本', 'Download JSON copy'],
  reduceHint: ['这次保存未发出。请先下载副本，再回到编辑器缩减内容并点重试。', 'Nothing was sent. Download a copy, shorten the content in the editor and retry.'],
  sourceReset: ['切换来源将重建模块，项目改为跟随工作台，旧稿不会迁移。可从版本记录回退恢复原稿。是否继续？', 'A new instance will follow the board project. Restore the old draft from version history. Continue?'],
  all: ['全部', 'All'], recordAdd: ['添加记录', 'Add record'], recordEdit: ['编辑记录', 'Edit record'],
  recordEmpty: ['暂无记录', 'No records'], recordStale: ['项目或记录已变化，请复制草稿后重新编辑。', 'The project or record changed. Copy the draft and edit again.'],
  recordDirty: ['请先提交或取消正在编辑的记录。', 'Submit or cancel the record first.'], submit: ['提交', 'Submit'],
};
const localeKey = key => `module${key[0].toUpperCase()}${key.slice(1)}`;
const dictionary = i => Object.fromEntries(Object.entries(labels).map(([key, pair]) => [localeKey(key), pair[i]]));
export const moduleZh = dictionary(0);
export const moduleEn = dictionary(1);
export function translate(api) {
  return key => api.t?.(localeKey(key), labels[key][0]) || labels[key][0];
}
