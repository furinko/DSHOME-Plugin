// The transport boundary deliberately accepts a definition, never a board,
// catalog, runtime snapshot, or path. Import does not resolve extensions or run actions.
import { assertData } from '../../core/data.mjs';
import { validateDefinition } from '../engine/index.mjs';

export { composeDefinitions } from './compose.mjs';
export { previewUpgrade } from './upgrade.mjs';
export { missingInputs, addInputViews } from './inputs.mjs';
export const PORTABLE_LIMIT = 1024 * 1024;

// A label, default or formula literal is still public text. Reject recognizable
// local paths, active content and credentials even there; review remains required.
function publicText(value) {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) publicText(item);
  } else if (typeof value === 'string') {
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value)) {
      throw Error('分享文字含不可见控制符或无效编码');
    }
    if (/[a-z]:[\\/]|\\\\|\/\/[^\s/]+\/|(?:^|[\s\p{P}`=])(?:~|\.{1,2})[\\/]|\bfile:/iu.test(value) ||
        /(?:^|[\s\p{Ps}\p{Pi}"'`=：:])[\\/][^\s/\\]+[\\/]|(?:^|[\p{Ps}\p{Pi}"'`])\s*\/(?![\d\s])[^/]+/u.test(value) ||
        /(?:^|[^a-z0-9_)])\/(?:home|users|root|mnt|volumes|private|etc|opt|srv|var|tmp|usr|storage|data)\//i.test(value) ||
        /[^\x00-\x7f](?:\/[^\s/]+){3}/u.test(value) ||
        /[\\/][^\s/\\]{1,256}\.(?:csv|xlsx?|jsonl?|ya?ml|env|db|txt|md|log|toml|ini)\b/i.test(value)) {
      throw Error('分享定义包含本地路径，请先移除');
    }
    if (/(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|<\s*\/?(?:script|iframe|object|embed)\b/i.test(value) ||
        /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:authorization\s*:|bearer\s+\S+|(?:api[_-]?key|(?:access[_-]?)?token|password|secret)\s*[:=]\s*\S+|sk-[\w-]{12,})/i.test(value)) {
      throw Error('分享文字疑似包含脚本或凭据，请核对并移除');
    }
  }
}

function portable(definition) {
  const validated = validateDefinition(definition);
  publicText(validated);
  return validated;
}

export function exportPackage(definition) {
  const pkg = { format: 'whale-app', version: 3, definition: portable(definition) };
  assertData(pkg, PORTABLE_LIMIT);
  return JSON.stringify(pkg);
}

// JSON.parse normally overwrites duplicate keys (including escaped aliases).
// Count real object members before and after parsing. Bound depth first, and
// require lexical integers for versions to avoid rounded version spoofing.
function countMembers(text) {
  let count = 0, depth = 0, start = -1, last = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (start >= 0) {
      if (c === '\\') i++;
      else if (c === '"') {
        last = text.slice(start, i + 1);
        start = -1;
      }
    } else if (c === '"') start = i;
    else if (c === '{' || c === '[') {
      if (++depth > 24) throw Error('工作台分享包嵌套过深');
    } else if (c === '}' || c === ']') depth--;
    else if (c === ':') {
      count++;
      if ((last === '"version"' || (last.includes('\\') && JSON.parse(last) === 'version'))) {
        let j = i + 1;
        while (/\s/.test(text[j] ?? '')) j++;
        const first = j;
        while (/\d/.test(text[j] ?? '')) j++;
        if (first === j || !/[\s,}]/.test(text[j] ?? '')) throw Error('版本必须是正整数字面量');
      }
      last = '';
    }
  }
  return count;
}

export function importPackage(text) {
  if (typeof text !== 'string' || text.length > PORTABLE_LIMIT || new TextEncoder().encode(text).length > PORTABLE_LIMIT) {
    throw Error('请提供不超过 1 MiB 的工作台分享包');
  }
  let pkg, count;
  try {
    count = countMembers(text);
    pkg = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw Error('工作台分享包 JSON 格式错误');
    throw error;
  }
  assertData(pkg, PORTABLE_LIMIT);
  if (count !== countMembers(JSON.stringify(pkg))) throw Error('工作台分享包含重复键');
  if (!pkg || pkg.format !== 'whale-app' || pkg.version !== 3 || !Object.hasOwn(pkg, 'definition') || Object.keys(pkg).length !== 3) {
    throw Error('需要鲸鱼 v3 纯定义分享包；旧版请先从旧工作台升级副本');
  }
  return portable(pkg.definition);
}
