// The tool and the UI use the same Host operation. Only this projection enters
// a model result: no history and no raw cells unless the caller requests a page.
const string = { type: 'string' }, integer = { type: 'integer' };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const array = items => ({ type: 'array', items });
const row = { type: 'object', additionalProperties: true };
const fields = array(object({
  key: string, label: string, type: { type: 'string', enum: ['text', 'number', 'formula'] },
  expression: { type: 'string', description: '仅公式列；可用前置数值列或公式列的 key、数字、()+-*/，如 hp*(1+armor/100)。' },
}, ['key', 'label', 'type']));
const metrics = array(object({
  label: string, op: { type: 'string', enum: ['sum', 'avg', 'max', 'min', 'count'] },
  key: { type: 'string', description: '统计列 key；仅 count 可省略，省略时计行数。' },
}, ['label', 'op']));
const summary = { id: string, title: string, revision: integer, rowCount: integer };
const parameters = object({
  action: { type: 'string', enum: ['list', 'get', 'create', 'revise', 'append', 'edit', 'undo'] },
  id: { type: 'string', description: '除 list 外必填。id 和字段 key 均以英文字母开头，限英文字母、数字、下划线，最长 48 位。' },
  expectedRevision: { type: 'integer', description: '改造、追加、编辑、撤销前先 get，传最新 revision；冲突后重新读取并核对。' },
  title: { type: 'string', description: 'create 必填，revise 可选。' },
  fields: { ...fields, description: 'create 必填。revise 改列时传完整定义，保留全部原始列的 key 和类型。' },
  metrics: { ...metrics, description: 'create 或 revise；传入时整组替换。' },
  rows: { ...array(row), description: 'create 可选，append 必填。仅原始列 key 到字符串、数值或 null 的扁平对象。' },
  rowIndex: { type: 'integer', description: 'edit：从 0 开始的行号。' },
  row: { ...row, description: 'edit：合并本行改动，可用 null 清空原始值。' },
  offset: { type: 'integer', description: '仅 get 配合 limit，从第 0 行开始。' },
  limit: { type: 'integer', description: '仅 get，需要原始数据时传 1–20；默认只读结构。' },
}, ['action']);
const schema = { oneOf: [
  object({ ok: { type: 'boolean', const: true }, scenes: array(object(summary)) }),
  object({ ok: { type: 'boolean', const: true }, scene: object({
    ...summary, canUndo: { type: 'boolean' }, fields, metrics, rows: array(row), offset: integer, nextOffset: integer,
  }, [...Object.keys(summary), 'canUndo']) }),
] };

export function createWhaleTool(service) {
  return {
    name: 'dshome_whale', host: 'independent',
    description: '鲸鱼工作台：在当前会话创建、读取或升级可交互的数据工具、公式表和统计看板。新建用 create；升级先 list/get 再 revise。不要编造数据，没有原始值就建空表。仅成功后告知用户修订号及会话标题栏「鲸鱼」入口。',
    parameters,
    output: { schema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const { offset = 0, limit, ...cmd } = args;
      if ('offset' in args || 'limit' in args) {
        if (cmd.action !== 'get' || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
          || !Number.isSafeInteger(offset) || offset < 0) throw Error('仅 get 可分页，limit 为 1–20，offset 从 0 开始。');
      }
      const result = await service.execute(exec.agent, cmd, exec.signal);
      if (!result.ok) throw Error(result.error);
      if (result.scenes) return result;
      const { id, title, revision, rows, canUndo, fields, metrics } = result.scene;
      const scene = { id, title, revision, rowCount: rows.length, canUndo };
      if (cmd.action === 'get') {
        Object.assign(scene, { fields, metrics });
        if (limit) {
          scene.offset = offset;
          scene.rows = [];
          let chars = 0;
          for (const record of rows.slice(offset, offset + limit)) {
            chars += JSON.stringify(record).length;
            if (chars > 12000 && scene.rows.length) break;
            scene.rows.push(record);
          }
          const next = offset + scene.rows.length;
          if (next < rows.length) scene.nextOffset = next;
        }
      }
      return { ok: true, scene };
    },
  };
}
