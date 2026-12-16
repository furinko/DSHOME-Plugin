import { byteLength, checkShape, fail, MIB, parseRows as parseLegacyRows } from '../../whale/data.mjs';
import { copyData, key } from './guard.mjs';
import { applyCommand, forView, upgradeV1, validateScene } from './state.mjs';
import { dispatchInteraction, evaluateScene, resolveAction } from './view.mjs';
import { runCustom } from './custom.mjs';

export { applyCommand, dispatchInteraction, evaluateScene, resolveAction, runCustom, upgradeV1, validateScene };

export function parseRows(text, fields) {
  return parseLegacyRows(text, copyData(fields));
}

export function exportScene(scene, options = {}) {
  const config = copyData(options, { nodes: 2 });
  checkShape(config, ['includeRows'], '导出选项');
  if (config.includeRows !== undefined && typeof config.includeRows !== 'boolean') fail('是否包含数据必须是布尔值');
  const { schemaVersion, title, fields, metrics, layout, interactions, custom, rows } = forView(scene).scene;
  const portable = { schemaVersion, title, fields, metrics, layout, interactions, custom };
  if (config.includeRows) portable.rows = rows;
  return JSON.stringify(portable);
}

// One unquoted colon per JSON object member. Comparing before/after parsing
// catches duplicate keys (including escaped aliases) at any nesting depth.
function members(text) {
  let count = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') count++;
  }
  return count;
}

export function importScene(text, newId) {
  key(newId, '新场景标识');
  if (typeof text !== 'string' || text.length > 2 * MIB || byteLength(text) > 2 * MIB) fail('请提供不超过 2 MiB 的场景 JSON');
  let input;
  try { input = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { fail('场景 JSON 格式错误'); }
  const portable = copyData(input);
  checkShape(portable, ['schemaVersion', 'title', 'fields', 'metrics', 'layout', 'interactions', 'custom', 'rows'], '可移植场景');
  if (portable.schemaVersion !== 2) fail('不支持的场景模板版本');
  if (members(text) !== members(JSON.stringify(portable))) fail('场景 JSON 中存在重复键');
  const { schemaVersion, ...definition } = portable;
  const cmd = { action: 'create', id: newId, ...definition };
  applyCommand(null, cmd);
  return cmd;
}
