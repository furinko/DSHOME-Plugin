import { byteLength, checkShape, fail, isLabel } from '../../whale/data.mjs';
import { inspectProgram } from './custom.mjs';
import { integer, key, list } from './guard.mjs';

const attributes = {
  group: ['children'], grid: ['children', 'columns'], list: ['labelKey', 'programId'],
  editor: ['keys'], table: ['keys', 'programId'], metrics: [], compare: ['keys'],
  curve: ['key', 'min', 'max', 'programId'], custom: ['programId'],
};
const events = { list: ['select', 'filter'], table: ['select', 'filter'], editor: ['submit'], curve: ['level'], custom: ['run'] };

export function defaultLayout() {
  return { id: 'root', type: 'group', children: ['list', 'editor', 'metrics', 'table'].map(type => ({ id: type, type })) };
}

function indexTree(layout, allowEmpty = false) {
  const nodes = new Map();
  function visit(node, depth, parent) {
    if (depth > 6 || nodes.size >= 48) fail('布局不能超过 6 层或 48 个节点');
    if (typeof node?.type !== 'string' || !Object.hasOwn(attributes, node.type)) fail('未知布局组件');
    checkShape(node, ['id', 'type', 'title', ...attributes[node.type]], '布局组件');
    key(node.id, '组件标识');
    if (nodes.has(node.id)) fail('布局组件标识重复');
    if (node.title !== undefined && !isLabel(node.title)) fail('组件标题须为 1 至 64 个字符');
    nodes.set(node.id, { node, parent });
    if (node.type === 'grid') integer(node.columns, 2, 3, '栅格列数');
    if (node.type === 'grid' || node.type === 'group') {
      list(node.children, allowEmpty ? 0 : 1, 47, '子组件');
      for (const child of node.children) visit(child, depth + 1, node);
    }
  }
  visit(layout, 1, null);
  return nodes;
}

// Work only on the private candidate; all references are checked again after
// the entire batch so an event can move together with its source component.
export function patchLayout(root, patches) {
  list(patches, 1, 16, '布局补丁');
  let nodes = indexTree(root);
  for (const patch of patches) {
    checkShape(patch, patch?.op === 'remove' ? ['id', 'op'] : ['id', 'op', 'node'], '布局补丁');
    const target = nodes.get(patch.id);
    if (!target) fail('未找到补丁目标组件');
    const { node, parent } = target;
    if (patch.op === 'append') {
      if (!node.children) fail('只能向分组或栅格追加组件');
      node.children.push(patch.node);
    } else if (patch.op === 'remove') {
      if (!parent) fail('不能删除根组件');
      parent.children.splice(parent.children.indexOf(node), 1);
    } else if (patch.op === 'replace') {
      if (patch.node?.id !== node.id) fail('替换组件必须保留目标标识');
      if (!parent) root = patch.node;
      else parent.children[parent.children.indexOf(node)] = patch.node;
    } else fail('未知布局补丁操作');
    nodes = indexTree(root, true);
  }
  return root;
}

// Check tokens (not substrings): a field named e2 is not referenced by 1e2.
function checkLevel(fields, curve) {
  const dependent = new Set(['$level']);
  for (const field of fields) {
    if (field.type !== 'formula') continue;
    const text = field.expression;
    if (typeof text !== 'string' || text.length > 256) fail('公式须为 1 至 256 个字符');
    if (text.includes('$level')) {
      if (!curve) fail('使用 $level 必须有明确的等级曲线');
      if (/[\w.$]\$level|\$level[\w.$]/.test(text)) fail('$level 必须是独立的公式变量');
    }
    const terms = text.match(/\$level|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*/g);
    if (terms?.some(term => dependent.has(term))) dependent.add(field.key);
  }
  if (curve && (!dependent.has(curve.key) || curve.key === '$level')) fail('曲线须引用依赖 $level 的计算列');
}

export function checkEvent(node, event) {
  if (!node || !events[node.type]?.includes(event)) fail('事件或来源组件无效');
}

export function inspectLayout({ layout, interactions, custom, fields }) {
  if (byteLength(JSON.stringify({ layout, interactions, custom })) > 64 * 1024) fail('布局、交互与程序合计不能超过 64 KiB');
  const columns = new Map(fields.map(field => [field.key, field]));
  const nodes = indexTree(layout);
  let curve = null;
  for (const { node } of nodes.values()) {
    if (node.labelKey !== undefined && !columns.has(node.labelKey)) fail('列表标签引用了未知列');
    if (node.keys !== undefined) {
      list(node.keys, 1, 32, '显示列');
      if (new Set(node.keys).size !== node.keys.length) fail('显示列不能重复');
      for (const name of node.keys) {
        const field = columns.get(name);
        if (!field || (node.type === 'editor' && field.type === 'formula')) fail('组件引用了未知列或不可编辑的列');
      }
    }
    if (node.type === 'curve') {
      if (curve) fail('每个场景只能有一个等级曲线组件');
      integer(node.min, 0, 10000, '最低等级');
      integer(node.max, node.min + 1, Math.min(node.min + 100, 10000), '最高等级');
      curve = node;
    }
  }
  checkLevel(fields, curve);
  list(custom, 0, 8, '程序');
  const programs = new Map();
  for (const program of custom) {
    const references = inspectProgram(program, columns, curve);
    if (programs.has(program.id)) fail('程序标识不能重复');
    programs.set(program.id, { program, references });
  }
  for (const { node } of nodes.values()) {
    if ((node.type === 'custom' || node.programId !== undefined) && !programs.has(node.programId)) fail('组件引用了未知程序');
  }
  list(interactions, 0, 48, '交互');
  const ids = new Set(), bindings = new Map();
  for (const binding of interactions) {
    checkShape(binding, ['id', 'source', 'event', 'action'], '交互');
    const { id, source, event, action } = binding;
    key(id, '交互标识');
    const node = nodes.get(source)?.node;
    checkEvent(node, event);
    if (action !== event && !(action === 'run' && node.programId && ['select', 'level'].includes(event))) fail('不允许的交互动作');
    const address = `${source}:${event}`;
    if (ids.has(id) || bindings.has(address)) fail('重复的交互标识或事件绑定');
    ids.add(id);
    bindings.set(address, action);
  }
  return { nodes, curve, programs, bindings };
}
