import { posix, win32 } from 'node:path';
import { hasInvisibleText } from '../engine/text-guard.mjs';
import { isSensitive } from './project.mjs';

const windows = /^[a-z]:[\\/]/i;
const unsafe = /[<>:"|?*\r\n\t]|%(?:00|25|2e|2f|3a|5c)|[. ]$|\.asar$|~\d+(?:\.|$)|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const privateName = /^(?:\.|id_rsa|id_ed25519)|(?:^|[-_.])(?:credentials?|secrets?|passwords?|tokens?|private[-_]?key|api[-_]?key)(?:[-_.]|$)|\.(?:pem|pfx|key)$/i;

function absolute(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || hasInvisibleText(value)) return;
  const drive = windows.test(value);
  if (!drive && (!value.startsWith('/') || value.includes('\\'))) return;
  const parts = value.slice(drive ? 3 : 1).split(/[\\/]/);
  if (parts.every(part => part && part.length <= 255 && !unsafe.test(part))) return drive ? win32 : posix;
}

// Lexical attribution of observed effects only. This never authorizes a file read.
export function projectLocation(roots, path, cwd) {
  if (typeof path !== 'string' || !path || !Array.isArray(roots)) return;
  if (!windows.test(path) && !/^[\\/]/.test(path)) {
    if (!absolute(cwd)) return;
    path = cwd + '/' + path.replace(/^\.[\\/]/, '');
  }
  const api = absolute(path);
  if (!api) return;
  let best;
  for (let root = 0; root < Math.min(roots.length, 6); root++) {
    const base = roots[root]?.path;
    if (typeof base !== 'string' || absolute(base) !== api) continue;
    const relative = api.relative(base, path).replaceAll('\\', '/');
    if (relative === '') return { root, path: '' };
    if (relative.length > 512 || api.isAbsolute(relative) || relative.startsWith('../') || relative === '..') continue;
    if (relative.split('/').some(part => privateName.test(part)) || isSensitive(relative)) continue;
    if (!best || relative.length < best.path.length) best = { root, path: relative };
  }
  return best;
}
