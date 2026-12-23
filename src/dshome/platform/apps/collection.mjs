import { byteLength, checkShape, fail, isKey } from '../../../whale/data.mjs';
import { copyData, integer, list } from '../../scene/guard.mjs';
import { applyButton, evaluateFields, inspectBehavior, isCaption } from './behavior.mjs';

export function collectionTemplate() {
  return { name: '藏书借阅', modules: [{ key: 'library', kind: 'collection', title: '借阅记录', config: {
    view: 'board',
    fields: [
      { key: 'book', label: '书名', type: 'text' },
      { key: 'days', label: '借阅天数', type: 'number' },
      { key: 'rate', label: '日费', type: 'number' },
      { key: 'fee', label: '费用', type: 'formula', expression: 'days * rate' },
    ],
    actions: [{ label: '续借一天', target: 'days', expression: 'days + 1' }],
    status: { label: '借阅状态', initial: 'available', options: [
      { key: 'available', label: '在架' }, { key: 'borrowed', label: '已借出' },
    ] },
    transitions: [
      { label: '借出', from: 'available', to: 'borrowed' },
      { label: '归还', from: 'borrowed', to: 'available' },
    ],
  } }] };
}

function checkView(view) {
  if (view !== 'list' && view !== 'board') fail('集合视图须为 list 或 board');
}

// Called on plain data only. A status key is local to this collection and
// cannot refer to another module, project, user or external capability.
export function inspectCollection(config) {
  checkShape(config, ['fields', 'actions', 'status', 'transitions', 'view'], '集合配置');
  const { status, transitions, view, ...behavior } = config;
  checkView(view);
  const program = inspectBehavior(behavior);
  checkShape(status, ['label', 'initial', 'options'], '状态列');
  if (!isCaption(status.label)) fail('状态列名称无效');
  list(status.options, 1, 16, '状态');
  const options = new Map(), labels = new Set();
  for (const option of status.options) {
    checkShape(option, ['key', 'label'], '状态');
    if (!isKey(option.key) || options.has(option.key)) fail('状态标识无效或重复');
    if (!isCaption(option.label) || labels.has(option.label.trim())) fail('状态名无效或重复');
    options.set(option.key, option.label);
    labels.add(option.label.trim());
  }
  if (!options.has(status.initial)) fail('初始状态未定义');
  list(transitions, 0, 64, '状态迁移');
  const seen = new Set(), names = new Set();
  for (const transition of transitions) {
    checkShape(transition, ['label', 'from', 'to'], '状态迁移');
    const { label, from, to } = transition;
    if (!options.has(from) || !options.has(to) || from === to) fail('迁移须引用已定义且不同的来源和目标状态');
    if (!isCaption(label) || names.has(`${from}:${label.trim()}`) || seen.has(`${from}:${to}`)) fail('迁移动作名无效或迁移重复');
    names.add(`${from}:${label.trim()}`);
    seen.add(`${from}:${to}`);
  }
  return { options, program };
}

const MAX_RECORDS = 500, MAX_BYTES = 512 * 1024;

function checkSize(data) {
  list(data.records, 0, MAX_RECORDS, '集合记录');
  integer(data.nextId, 1, Number.MAX_SAFE_INTEGER, '下一记录序号');
  if (byteLength(JSON.stringify(data)) > MAX_BYTES) fail('集合数据不能超过 512 KiB');
  return data;
}

function snapshot(definition, input) {
  const config = copyData(definition, { bytes: 65536, nodes: 600, array: 64, depth: 5 });
  const { options, program } = inspectCollection(config);
  const data = input === null ? { nextId: 1, records: [] } :
    copyData(input, { bytes: MAX_BYTES, nodes: 20000, array: MAX_RECORDS, depth: 4 });
  checkShape(data, ['nextId', 'records'], '集合数据');
  checkSize(data);
  const rows = new Map();
  for (const record of data.records) {
    checkShape(record, ['id', 'status', 'values'], '集合记录');
    const { id, status, values } = record;
    if (typeof id !== 'string' || !/^r[1-9]\d{0,15}$/.test(id) || Number(id.slice(1)) >= data.nextId || rows.has(id)) {
      fail('集合记录标识无效或重复');
    }
    if (!options.has(status)) fail('记录状态不存在');
    const { raw, row } = evaluateFields(program, values);
    record.values = raw;
    rows.set(id, row);
  }
  checkSize(data);
  return { config, program, options, data, rows };
}

export function validateCollection(config, data) {
  return snapshot(config, data).data;
}

// A write is a single intent, never a replacement record set. In particular,
// neither add nor edit accepts a status, an id override or a computed value.
export function updateCollection(definition, input, command) {
  const { config, program, data, rows } = snapshot(definition, input);
  const cmd = copyData(command, { bytes: 256 * 1024, nodes: 40, depth: 2 });
  if (cmd?.type === 'add') {
    checkShape(cmd, ['type', 'values'], '新增记录');
    const { raw } = evaluateFields(program, cmd.values);
    data.records.push({ id: `r${data.nextId++}`, status: config.status.initial, values: raw });
  } else {
    const record = data.records.find(item => item.id === cmd?.id);
    if (!record) fail('记录不存在或已移除');
    if (cmd.type === 'edit') {
      checkShape(cmd, ['type', 'id', 'values'], '修改记录');
      checkShape(cmd.values, program.editable.map(field => field.key), '修改字段');
      record.values = evaluateFields(program, { ...record.values, ...cmd.values }).raw;
    } else if (cmd.type === 'remove') {
      checkShape(cmd, ['type', 'id'], '删除记录');
      data.records.splice(data.records.indexOf(record), 1);
    } else if (cmd.type === 'transition') {
      checkShape(cmd, ['type', 'id', 'index'], '迁移记录');
      integer(cmd.index, 0, config.transitions.length - 1, '迁移索引');
      const transition = config.transitions[cmd.index];
      if (record.status !== transition.from) fail('当前状态不允许此迁移');
      record.status = transition.to;
    } else if (cmd.type === 'action') {
      checkShape(cmd, ['type', 'id', 'index'], '执行数值动作');
      record.values = applyButton(program, { raw: record.values, row: rows.get(record.id) }, cmd.index);
    } else fail('未知集合操作');
  }
  return checkSize(data);
}

export function collectionView(definition, input, filters = {}) {
  const { config, data, options, rows } = snapshot(definition, input);
  const filter = copyData(filters, { bytes: 2048, nodes: 4, depth: 1 });
  checkShape(filter, ['view', 'status', 'query'], '集合筛选');
  const { status = '', query = '' } = filter;
  const view = filter.view === '' || filter.view === undefined ? config.view : filter.view;
  checkView(view);
  if (status !== '' && !options.has(status)) fail('筛选状态不存在');
  if (typeof query !== 'string' || query.length > 256) fail('筛选词不能超过 256 个字符');
  const search = query.trim().toLowerCase();
  const records = [];
  const groups = new Map(config.status.options.map(option => [option.key, { ...option, records: [] }]));
  for (const item of data.records) {
    if (status && item.status !== status) continue;
    const values = rows.get(item.id);
    if (search && !Object.values(values).some(value => String(value).toLowerCase().includes(search))) continue;
    const record = { ...item, values };
    records.push(record);
    groups.get(item.status).records.push(record);
  }
  return { view, records, groups: [...groups.values()] };
}
