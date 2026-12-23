// Host only. A receipt indexes one task's verified read; it is neither an authority
// to reopen a source nor client-provided metadata describing where data came from.
import { randomUUID } from 'node:crypto';
import { project, isSensitive } from './project.mjs';
import { tables, textOf, describe, select, mapTable } from './tables.mjs';
import { check, guard, fail, integer, shape, plain, string, LIMITS } from './policy.mjs';

export { LIMITS as SOURCE_LIMITS };
const page = ['offset', 'limit'];
const table = [...page, 'sheet', 'columns', 'where'];
const options = { list:page, find:['query', ...page], search:['query', ...page], read:page,
  inspect:[], sample:table, query:table };

export async function openSources({ root, signal, authorized = () => true } = {}) {
  const records = new Map();
  let revoked = false, calls = 0, disclosure = 0;
  function active() {
    let allowed = false;
    try { allowed = !revoked && !signal?.aborted && authorized() === true; } catch {}
    if (!allowed) fail('REVOKED');
  }
  function revoke() { revoked = true; records.clear(); }
  const fs = await guard(() => project(root, active));
  active();
  function evidence(receipt) {
    active();
    const item = records.get(receipt);
    if (!item) fail('RECEIPT');
    return { ...item };
  }
  function stamp({path,version,kind}, action, detail = {}) {
    active();
    if (records.size >= LIMITS.receipts) fail('LIMIT');
    const receipt = randomUUID();
    records.set(receipt, {path,version,kind,action,...detail});
    return receipt;
  }
  async function reread(item) {
    const file = await fs.load(item.path);
    if (file.version !== item.version) fail('STALE');
    return file;
  }
  async function verify(receipts) {
    return guard(async () => {
      active();
      const keys = receipts === undefined ? [...records.keys()] : receipts;
      check(Array.isArray(keys) && keys.length <= LIMITS.receipts);
      const seen = new Set();
      for (const key of keys) {
        const item = evidence(key), identity = `${item.version}:${item.path}`;
        if (!seen.has(identity)) await reread(item);
        seen.add(identity);
      }
      active();
      return true;
    });
  }
  async function materialize(request) {
    return guard(async () => {
      active();
      shape(request, ['receipt','sheet','fields','types']);
      const item = evidence(request.receipt);
      if (!['inspect','sample','query'].includes(item.action) || item.kind === 'text') fail('RECEIPT');
      if (item.sheet !== undefined && request.sheet !== undefined && item.sheet !== request.sheet) fail('RECEIPT');
      const file = await reread(item);
      const output = mapTable(file, tables(file), {...request, sheet:request.sheet ?? item.sheet});
      active();
      return output;
    });
  }
  async function investigate(request) {
    active();
    if (++calls > LIMITS.calls) fail('LIMIT');
    check(plain(request));
    const {action, path = '', query, offset = 0} = request;
    check(typeof action === 'string' && Object.hasOwn(options, action));
    shape(request, ['action','path',...options[action]]);
    const max = action === 'search' ? 30 : action === 'read' ? 200 : action === 'list' || action === 'find' ? 100 : 50;
    const limit = request.limit === undefined ? Math.min(max, action === 'sample' ? 5 : 40) : integer(request.limit,1,max);
    integer(offset,0,1000000);
    const entries = [], matches = [];
    if (action === 'find' || action === 'search') string(query,256);
    if (['list','find','search'].includes(action)) {
      let skipped = 0, count = 0;
      for await (const entry of fs.walk(path, action !== 'list')) {
        if (action !== 'search') {
          if (action === 'find' && !entry.path.toLowerCase().includes(query.toLowerCase())) continue;
          if (count++ < offset) continue;
          if (entries.length === limit) return {entries,truncated:true};
          entries.push(entry);
          continue;
        }
        if (entry.kind !== 'file' || /\.xlsx$/i.test(entry.path)) continue;
        let file, text;
        try {
          file = await fs.load(entry.path);
          text = textOf(file);
        } catch (error) {
          if (!['DENIED','CONTENT','FILE','ENCODING','TABLE'].includes(error.code)) throw error;
          skipped++;
          continue;
        }
        const needle = query.toLowerCase();
        for (const [index,line] of lines(text).entries()) {
          const position = line.toLowerCase().indexOf(needle);
          if (position < 0 || count++ < offset) continue;
          if (matches.length === limit) return {matches,truncated:true,skipped};
          const start = Math.max(0, position - 100), snippet = line.slice(start, start + 480);
          matches.push({path:file.path,line:index+1,text:snippet,clipped:snippet.length !== line.length,
            receipt:stamp(file,action,{line:index+1})});
        }
      }
      return action === 'search' ? {matches,truncated:false,skipped} : {entries,truncated:false};
    }
    const file = await fs.load(path);
    const info = {path:file.path,kind:file.kind,version:file.version,bytes:file.bytes.length};
    if (file.kind === 'text' || action === 'read') {
      check(file.kind !== 'xlsx');
      const text = textOf(file);
      if (action === 'inspect') return {...info, sheets:[], receipt:stamp(file,action)};
      check(action === 'read');
      const all = lines(text), part = [];
      let bytes = 0;
      for (let i = offset; i < all.length && part.length < limit; i++) {
        bytes += Buffer.byteLength(all[i]) + 1;
        if (bytes > LIMITS.result / 2) {
          if (!part.length) fail('LIMIT');
          break;
        }
        part.push(all[i]);
      }
      if (!part.length) fail('EMPTY');
      const startLine = offset+1, endLine = offset+part.length;
      return {...info, startLine,endLine, text:part.join('\n'),truncated:endLine < all.length,
        receipt:stamp(file,action,{startLine,endLine})};
    }
    const data = tables(file);
    if (action === 'inspect') return {...info, sheets:data.map(describe), receipt:stamp(file,action)};
    const sampled = select(data, {...request, limit, offset});
    return {...info,...sampled,receipt:stamp(file,action,{sheet:sampled.sheet})};
  }
  async function run(input) {
    return guard(async () => {
      const result = await investigate(input);
      active();
      const json = JSON.stringify(result);
      const bytes = Buffer.byteLength(json);
      if (bytes > LIMITS.result || (disclosure += bytes) > LIMITS.disclosure) fail('LIMIT');
      // The root is never in tool metadata; suppress accidental echoes in content.
      if (fs.echoesRoot(json) || isSensitive(json)) fail('CONTENT');
      return result;
    });
  }
  function lines(text) {
    const result = text.split(/\r\n?|\n/,250001);
    if (result.length > 250000) fail('LIMIT');
    return result;
  }
  return Object.freeze({run,materialize,evidence,verify,revoke});
}
