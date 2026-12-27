import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve, sep, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { check, fail, LIMITS } from './policy.mjs';

const win = process.platform === 'win32';
const extensions = new Set(('csv json xlsx md mdx txt rst xml yaml yml toml ini cfg conf properties lua sql ts tsx cts mts js jsx mjs cjs vue svelte cs c cpp h hpp m mm py rb rs go java kt gd gdscript godot shader swift php dart scala proto tsv jsonc json5 jsonl asset unity prefab meta bytescript').split(' '));
const sensitiveName = /(?:^|[^a-z0-9])(?:secrets?|private[-_]?keys?|keyring|credentials?|passwords?|passwd|tokens?|api[-_]?keys?|access[-_]?keys?|auth(?:orization)?|cookies?|oauth|ssh|id_rsa|id_ed25519|npmrc|netrc|env|kubeconfig|vault|keystore|sessions?|wallet)(?:$|[^a-z0-9])|密[码钥]|凭据|令牌/i;
const ignored = /^(?:node_modules|vendor|__pycache__|\$recycle\.bin|system volume information|coverage|bower_components|target|bin|obj|dist|build|temp|cache|library|logs)$/i;
const unsupported = /(?:^\.|[. ]$|[<>:"\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\.asar$|~\d+(?:\.|$)|^(?:con|prn|nul|aux|com[1-9]|lpt[1-9])(?:\.|$))/iu;
const safeName = name => name.length > 0 && name.length <= 255 && !unsupported.test(name)
  && !sensitiveName.test(name) && !ignored.test(name);
export function isSensitive(text) {
  return /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})|(?:https?|postgres(?:ql)?|mongodb):\/\/[^\s/:@]{1,128}:[^\s/@]{1,128}@|\bbearer\s+[a-z0-9._~-]{8,}|(?:password|passwd|secret|private[_-]?key|(?:access|auth|refresh|session)?[_-]?token|api[_-]?key|authorization|cookie|密码|密钥|令牌)["']?\s*[:=]\s*[^,;\s}]/i.test(text);
}
export function decode(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); } catch { fail('ENCODING'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) fail('ENCODING');
  // Text-only search/read must not bypass table sensitivity checks by reading
  // just the rows below a CSV/TSV header, or an assignment in a config file.
  if (isSensitive(text) || /(?:^|[,;\t])[^,;\t\r\n]{0,64}(?:password|passwd|secret|credential|token|api[_-]?key|private[_-]?key|cookie|authorization|密码|密钥|令牌)[^,;\t\r\n]{0,32}(?:$|[,;\t])/im.test(text) ||
      /<\s*(?:password|secret|token|accesskey|apikey)\b/i.test(text)) fail('CONTENT');
  return text;
}
function parts(path, directory = false) {
  if (path === '' && directory) return [];
  check(typeof path === 'string' && path.length > 0 && path.length <= 1024, 'DENIED');
  const names = path.split('/');
  check(names.length <= LIMITS.depth && names.every(safeName), 'DENIED');
  return names;
}
function kind(name) {
  const type = extname(name).slice(1).toLowerCase();
  if (!extensions.has(type)) return null;
  return ['csv','json','xlsx'].includes(type) ? type : 'text';
}
const samePath = (a,b) => a === b || (win && a.toLowerCase() === b.toLowerCase());
const sameFile = (a,b) => a.dev === b.dev && a.ino === b.ino && a.ino !== 0n;
const unchanged = (a,b) => sameFile(a,b) && a.size === b.size && a.nlink === b.nlink
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const statOf = path => lstat(path, {bigint:true});
async function verifiedRoot(root) {
  check(typeof root === 'string' && isAbsolute(root) && root.length <= 2048 &&
    !/^[\\/]{2}|[\u0000-\u001f]/.test(root), 'ROOT');
  const path = resolve(root);
  const drive = parse(path).root;
  check(!win || (/^[a-z]:[\\/]/i.test(root) && /^[a-z]:\\$/i.test(drive)), 'ROOT');
  check(path !== drive && !root.split(/[\\/]/).some(x => x === '.' || x === '..'), 'ROOT');
  try {
    let here = drive;
    const names = path.slice(drive.length).split(sep);
    for (const name of names) {
      // Allow ancestors such as a user's hidden application directory, but
      // never dereference a link or enter an Electron archive as a directory.
      check(!/[. ]$|\.asar$|[:*?]/i.test(name), 'ROOT');
      here = join(here,name);
      check((await statOf(here)).isDirectory(), 'ROOT');
    }
    check(safeName(names.at(-1)) && samePath(path,await realpath(path)), 'ROOT');
    return {path,identity:await statOf(path)};
  } catch { fail('ROOT'); }
}

// A remembered directory is a reference, never an open source handle or a grant.
// Content changes are expected. Replacing the directory at the same path is not.
export async function projectDirectory(root) {
  const {path, identity:stat} = await verifiedRoot(root);
  check(stat.isDirectory() && stat.ino !== 0n, 'ROOT');
  const identity = createHash('sha256').update([stat.dev, stat.ino, stat.birthtimeNs].join(':')).digest('hex');
  return {path, identity};
}

export { samePath };

export async function project(root, active) {
  active();
  const base = await verifiedRoot(root);
  const forms = new Set([base.path, base.path.replaceAll('\\','/'), root,root.replaceAll('\\','/')]);
  function echoesRoot(json) {
    const flat = json.toLowerCase();
    for (const raw of forms) if (flat.includes(JSON.stringify(raw).slice(1,-1).toLowerCase())) return true;
    return false;
  }
  let bytes = 0, reads = 0;
  async function resolveChecked(names) {
    active();
    let path = base.path, info;
    try {
      info = await statOf(path);
      check(info.isDirectory() && sameFile(info, base.identity), 'DENIED');
      for (const name of names) {
        check(info.isDirectory(), 'DENIED');
        path = join(path,name);
        info = await statOf(path);
        check(info.dev === base.identity.dev && (info.isDirectory() || (info.isFile() && info.nlink === 1n)), 'DENIED');
      }
      check(samePath(path,await realpath(path)), 'DENIED');
    } catch { fail('DENIED'); }
    active();
    return {path,info};
  }
  async function load(path) {
    const names = parts(path), format = kind(path);
    check(format, 'FILE');
    const before = await resolveChecked(names);
    check(before.info.isFile() && before.info.size <= BigInt(LIMITS.file), 'FILE');
    const size = Number(before.info.size);
    if ((bytes += size) > LIMITS.readBytes || ++reads > LIMITS.files) fail('LIMIT');
    const handle = await open(before.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = await handle.stat({bigint:true});
      check(unchanged(before.info, opened) && opened.isFile(), 'STALE');
      active();
      // Do not use readFile: a growing file must not bypass the initial cap.
      const body = Buffer.alloc(size);
      for (let at = 0; at < size;) {
        active();
        const {bytesRead} = await handle.read(body,at,Math.min(65536,size-at),at);
        check(bytesRead > 0,'STALE');
        at += bytesRead;
      }
      check(unchanged(opened,await handle.stat({bigint:true})) &&
        unchanged(opened,(await resolveChecked(names)).info),'STALE');
      const version = createHash('sha256').update(body).digest('hex');
      return {path,kind:format,bytes:body,version};
    } finally { await handle.close(); }
  }
  async function* walk(path, recursive) {
    const queue = [parts(path,true)];
    let remaining = LIMITS.entries;
    for (const names of queue) {
      const {path:dir,info} = await resolveChecked(names);
      check(info.isDirectory(),'DENIED');
      const handle = await opendir(dir);
      const children = [];
      for await (const entry of handle) {
        active();
        if (--remaining < 0) fail('LIMIT');
        if (!safeName(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue;
        const next = [...names,entry.name], path = next.join('/');
        if (next.length > LIMITS.depth || path.length > 1024 || (entry.isFile() && !kind(path))) continue;
        children.push({path,kind:entry.isFile() ? 'file' : 'directory'});
      }
      check(sameFile(info,(await resolveChecked(names)).info),'STALE');
      children.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      for (const entry of children) {
        const child = entry.path.split('/');
        try {
          const {info} = await resolveChecked(child);
          if (info.isDirectory() !== (entry.kind === 'directory')) continue;
        } catch (error) {
          if (error.code === 'DENIED') continue;
          throw error;
        }
        if (recursive && entry.kind === 'directory') queue.push(child);
        yield entry;
      }
    }
  }
  return {walk,load,echoesRoot};
}
