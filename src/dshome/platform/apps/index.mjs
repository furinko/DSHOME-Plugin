import { byteLength, checkShape, fail, isKey } from '../../../whale/data.mjs';
import { copyData, list } from '../../scene/guard.mjs';
import { inspectBehavior, isCaption } from './behavior.mjs';
import { inspectCollection } from './collection.mjs';

export { calculate, runAction } from './behavior.mjs';

const MAX_BYTES = 64 * 1024, MAX_MODULES = 32;
const budget = { bytes: MAX_BYTES, nodes: 8192, array: 64, depth: 10 };
const versionOf = app => app.modules.some(module => module.kind === 'collection') ? 2 : 1;
const envelope = app => ({ format: 'whale-app', version: versionOf(app), app });

function title(value, what) {
  if (!isCaption(value, 80)) {
    fail(`${what}须为 1 至 80 个字符的单行文本`);
  }
  return value.trim();
}

// One closed registry for validation and composition. A reference is local to
// its selection, never resolved by title or by a key in another selection.
const kinds = {
  chapters: {}, editor: { source: 'chapters', optional: true }, cast: {},
  params: {}, chart: { source: 'params' }, nodes: {}, notes: {},
  custom: { inspect: inspectBehavior },
  collection: { inspect: inspectCollection },
};

function inspectApp(app) {
  checkShape(app, ['name', 'modules'], '应用');
  app.name = title(app.name, '应用名称');
  list(app.modules, 1, MAX_MODULES, '模块');
  const byKey = new Map();
  for (const module of app.modules) {
    checkShape(module, ['key', 'kind', 'title', 'config'], '模块');
    const { key, kind } = module;
    if (typeof key !== 'string' || !isKey(key.replaceAll('-', '_'))) fail('模块标识须以英文字母开头，最长 48 位，不可使用保留名');
    if (byKey.has(key)) fail(`重复模块标识：${key}`);
    if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind)) fail('不支持的模块类型');
    module.title = title(module.title, '模块标题');
    byKey.set(key, module);
  }
  for (const { title: name, kind, config } of app.modules) {
    const descriptor = kinds[kind];
    if (descriptor.inspect) descriptor.inspect(config);
    else if (descriptor.source) {
      if (descriptor.optional && config === undefined) continue;
      checkShape(config, ['source'], `${name}的来源配置`);
      if (byKey.get(config.source)?.kind !== descriptor.source) fail(`${name}缺少对应的 ${descriptor.source} 来源模块`);
    } else if (config !== undefined) fail(`${name}不支持额外配置`);
  }
  if (byteLength(JSON.stringify(envelope(app))) > MAX_BYTES) fail('应用定义包不能超过 64 KiB');
  return app;
}

export function validateApp(app) {
  return inspectApp(copyData(app, budget));
}

export function exportPackage(app) {
  return JSON.stringify(envelope(validateApp(app)));
}

// Every unquoted colon in valid JSON denotes exactly one object member.
// Comparing before/after parsing catches duplicate keys, including escaped
// aliases inside objects that JSON.parse would otherwise silently overwrite.
function members(text) {
  let count = 0, quoted = false, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      // The sole JSON number is the literal version 1 or 2. Reject 1.00…01
      // before IEEE-754 rounding can make a different version appear valid.
      if ((c === '-' || (c >= '0' && c <= '9')) && (!'12'.includes(c) || /[.0-9eE]/.test(text[i + 1] ?? ''))) {
        fail('不支持的应用包版本或数字字段');
      }
      if (c === ':') count++;
      if ((c === '{' || c === '[') && ++depth > budget.depth) fail('应用定义嵌套过深');
      if (c === '}' || c === ']') depth--;
    }
  }
  return count;
}

function parse(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES || byteLength(text) > MAX_BYTES) fail('请提供不超过 64 KiB 的应用 JSON');
  const count = members(text);
  let data;
  try { data = JSON.parse(text); } catch { fail('应用 JSON 格式错误'); }
  if (count !== members(JSON.stringify(data))) fail('应用 JSON 含重复键');
  return data;
}

export function parseApp(text) {
  return validateApp(parse(text));
}

export function importPackage(text) {
  const pkg = parse(text);
  checkShape(pkg, ['format', 'version', 'app'], '应用包');
  if (pkg.format !== 'whale-app' || ![1, 2].includes(pkg.version)) fail('不支持的应用包格式或版本');
  const app = validateApp(pkg.app);
  if (pkg.version !== versionOf(app)) fail('应用包版本与所用模块不符');
  return app;
}

export function composeApp(name, selections) {
  const picks = copyData(selections, { ...budget, bytes: MAX_BYTES * MAX_MODULES, nodes: budget.nodes * MAX_MODULES, depth: 12 });
  list(picks, 1, MAX_MODULES, '选取来源');
  const modules = [];
  for (const pick of picks) {
    checkShape(pick, ['app', 'keys'], '选取来源');
    const app = inspectApp(pick.app);
    const byKey = new Map(app.modules.map(m => [m.key, m]));
    const keys = pick.keys === undefined ? [...byKey.keys()] : pick.keys;
    list(keys, 1, MAX_MODULES, '选取模块');
    if (modules.length + keys.length > MAX_MODULES) fail('组合最多支持 32 个模块');
    const mapped = new Map();
    for (const key of keys) {
      if (!byKey.has(key) || mapped.has(key)) fail('选取模块不存在或重复');
      mapped.set(key, `m${modules.length + mapped.size + 1}`);
    }
    for (const key of keys) {
      const module = byKey.get(key);
      if (kinds[module.kind].source && module.config) {
        const source = module.config.source;
        if (!mapped.has(source)) fail(`组合「${module.title}」需同时选择「${byKey.get(source).title}」`);
        module.config.source = mapped.get(source);
      }
      modules.push({ ...module, key: mapped.get(key) });
    }
  }
  return validateApp({ name, modules });
}

export function templates() {
  return [
    { name: '小说创作', modules: [
      { key: 'chapters', kind: 'chapters', title: '章节' },
      { key: 'editor', kind: 'editor', title: '正文', config: { source: 'chapters' } },
      { key: 'cast', kind: 'cast', title: '人物' },
    ] },
    { name: '参数曲线', modules: [
      { key: 'params', kind: 'params', title: '参数' },
      { key: 'chart', kind: 'chart', title: '曲线', config: { source: 'params' } },
    ] },
    { name: '剧情规划', modules: [
      { key: 'nodes', kind: 'nodes', title: '剧情节点' },
      { key: 'notes', kind: 'notes', title: '笔记' },
    ] },
    { name: '报价单', modules: [{ key: 'quote', kind: 'custom', title: '报价单', config: {
      fields: [
        { key: 'qty', label: '数量', type: 'number' },
        { key: 'price', label: '单价', type: 'number' },
        { key: 'total', label: '金额', type: 'formula', expression: 'qty * price' },
      ],
      actions: [
        { label: '数量加一', target: 'qty', expression: 'qty + 1' },
        { label: '清零数量', target: 'qty', expression: '0' },
      ],
    } }] },
  ];
}
