import { byteLength } from '../../whale/data.mjs';

export const toolName = 'dshome_whale';
const text = { type: 'string' }, integer = { type: 'integer' };
const choice = (...values) => ({ type: 'string', enum: values });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const array = items => ({ type: 'array', items });
const record = { type: 'object', additionalProperties: true };
const fields = array(object({
  key: text, label: text, type: choice('text', 'number', 'formula'),
  expression: { ...text, description: '公式列用前置数值或公式列 key、数字及 ()+-*/。仅有明确成长规则和 curve 时可用 $level。' },
}, ['key', 'label', 'type']));
const metrics = array(object({
  label: text, op: choice('sum', 'avg', 'max', 'min', 'count'),
  key: { ...text, description: '统计列 key；仅 count 可省略，省略时计行数。' },
}, ['label', 'op']));

// The installed Tools schema subset has no $ref/recursive nodes. Describe one
// level and the recursive shape; the engine validates the entire tree and AST.
const layout = object({
  id: text, title: text, type: choice('group', 'grid', 'list', 'editor', 'table', 'metrics', 'compare', 'curve', 'custom'),
  children: array(record), columns: integer, labelKey: text, keys: array(text), key: text, min: integer, max: integer, programId: text,
}, ['id', 'type']);
const events = choice('select', 'filter', 'level', 'submit', 'run');
const interactions = array(object({ id: text, source: text, event: events, action: events }));
const custom = array(object({
  id: text, output: {}, actions: array(object({ type: choice('edit', 'level', 'select', 'filter'), key: text, value: {} }, ['type', 'value'])),
}, ['id', 'output']));
const parameters = object({
  action: choice('list', 'get', 'create', 'revise', 'append', 'edit', 'undo'),
  id: { ...text, description: '除 list 外必填。所有 id 和 key 以英文字母开头，仅英文字母、数字、下划线，最长 48 位。' },
  expectedRevision: { ...integer, description: '修改或撤销前先 get，再传最新 revision；冲突、断线或失败须回读核对，勿盲重试。' },
  title: { ...text, description: 'create 必填，revise 可选。' },
  fields: { ...fields, description: 'create 必填；revise 改列时给完整定义，原始列的 key 与类型须保留。' },
  metrics: { ...metrics, description: 'create 或 revise；传入时整组替换。' },
  layout: { ...layout, description: 'create/revise 整树（可省略）。节点 id 唯一；group/grid 的 children 递归用本结构，grid 需 columns=2/3。list 可给 labelKey；editor/table/compare 可给 keys；curve 需 $level 公式 key、整数 min/max；custom 需 programId。' },
  patches: { ...array(object({ op: choice('append', 'replace', 'remove'), id: text, node: record }, ['op', 'id'])),
    description: 'revise 局部改布局（不与 layout 同传）：按 id 顺序执行 1–16 项。append 给父 group/grid id 和新 node；replace 给目标 id 和同 id 完整 node；remove 不给 node，不删根。node 见 layout。' },
  interactions: { ...interactions, description: 'create/revise 整组联动。source 为节点 id，默认同名动作：list/table 选择与过滤、curve 等级、editor 提交、custom 运行。select/level 也可联动 run，来源节点须给 programId。' },
  custom: { ...custom, description: 'create/revise 整组受限程序，非脚本。output/value 用标量、{field:key}、{input:level|selectedId|filter} 或 {op,args:[表达式…]}；op 为 add/sub/mul/div/min/max/eq/gt/lt/concat（二元）、round（一元）、if（三元）。actions 仅建议，edit 需原始列 key。' },
  rows: { ...array(record), description: 'create 可选，append 必填。每行只给原始列 key 和字符串、数值或 null。' },
  rowId: { ...text, description: 'edit 优先传 get 分页返回的稳定行 id。' },
  rowIndex: { ...integer, description: 'edit 也可按从 0 开始的原始行号定位。' },
  row: { ...record, description: 'edit 合并原始列补丁，null 清空。' },
  offset: { ...integer, description: '仅 get 配合 limit，从第 0 行开始。' },
  limit: { ...integer, description: '仅 get；默认只读结构，确需原始行才给 1–20，按 nextOffset 续读。' },
  rowKeys: { ...array(text), description: '仅 get 配合 limit；按需限定原始列，超宽行请分列取。' },
}, ['action']);

const summary = { id: text, title: text, revision: integer, rowCount: integer, canUndo: { type: 'boolean' } };
const success = { type: 'boolean', const: true };
const schema = { oneOf: [
  object({ ok: success, scenes: array(object(summary)) }),
  object({ ok: success, scene: object({ ...summary, schemaVersion: integer, fields, metrics, layout, interactions, custom,
    rows: array(record), rowIds: array(text), offset: integer, nextOffset: integer }, Object.keys(summary)) }),
] };

function addPage(scene, data, { offset, limit, rowKeys }) {
  if (rowKeys !== undefined) {
    const allowed = new Set(data.fields.filter(field => field.type !== 'formula').map(field => field.key));
    if (!Array.isArray(rowKeys) || !rowKeys.length || new Set(rowKeys).size !== rowKeys.length || rowKeys.some(key => !allowed.has(key))) {
      throw Error('rowKeys 仅可指定不重复的原始列 key。');
    }
  }
  scene.offset = offset;
  scene.rows = [];
  scene.rowIds = [];
  // One maximally escaped 2048-character cell still fits; a huge first row
  // cannot bypass the budget. Never truncate a cell or silently skip a row.
  let remaining = 16 * 1024;
  for (let i = offset; i < data.rows.length && scene.rows.length < limit; i++) {
    const row = rowKeys ? Object.fromEntries(rowKeys.filter(k => Object.hasOwn(data.rows[i], k)).map(k => [k, data.rows[i][k]])) : data.rows[i];
    remaining -= byteLength(JSON.stringify(row)) + byteLength(JSON.stringify(data.rowIds[i])) + 2;
    if (remaining < 0) {
      if (!scene.rows.length) throw Error('单行超过本页预算，请传 rowKeys 分列读取。');
      break;
    }
    scene.rows.push(row);
    scene.rowIds.push(data.rowIds[i]);
  }
  const next = offset + scene.rows.length;
  if (next < data.rows.length) scene.nextOffset = next;
}

export function createWhaleTool(service) {
  return {
    name: toolName, host: 'independent',
    description: '在当前会话的工作台创建或改造交互场景、公式表和联动看板。先 list/get 查定义与组件 id，局部改动优先 revise + patches。不要编造数据或成长规则；没有原始值就建空表。仅成功后告知场景 ID、修订号，以及聊天里的「会话工作台」→「场景」下拉选择入口。',
    parameters,
    output: { schema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const { offset = 0, limit, rowKeys, ...cmd } = args;
      if ('offset' in args || 'limit' in args || 'rowKeys' in args) {
        if (cmd.action !== 'get' || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
          || !Number.isSafeInteger(offset) || offset < 0) throw Error('仅 get 可分页，limit 为 1–20，offset 从 0 开始。');
      }
      const result = await service.execute(exec.agent, cmd, exec.signal);
      if (!result.ok) throw Error(result.error);
      if (result.scenes) return result;
      const { id, title, revision, rowCount, canUndo, schemaVersion, fields, metrics, layout, interactions, custom } = result.scene;
      const scene = { id, title, revision, rowCount, canUndo };
      if (cmd.action === 'get') {
        Object.assign(scene, { schemaVersion, fields, metrics, layout, interactions, custom });
        if (limit) addPage(scene, result.scene, { offset, limit, rowKeys });
      }
      return { ok: true, scene };
    },
  };
}
