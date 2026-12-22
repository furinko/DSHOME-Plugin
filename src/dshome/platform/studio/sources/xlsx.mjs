// Host-only, bounded OOXML reader. No extraction to disk, stylesheet rendering,
// formula evaluation, macro support, external resource loads or XML DTDs.
import { crc32, inflateRawSync } from 'node:zlib';
import { LIMITS } from './policy.mjs';

const MiB = 1024 * 1024;
const MAX_ROWS = LIMITS.rows + 1, MAX_COLS = LIMITS.columns, MAX_TEXT = LIMITS.text, MAX_CELLS = LIMITS.cells;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const invalid = () => { throw Object.assign(new Error('不支持或损坏的 XLSX 工作簿'), { code: 'XLSX_INVALID' }); };
function check(ok) { if (!ok) invalid(); }
function limit(ok) {
  if (!ok) throw Object.assign(new Error('XLSX 工作簿超过解析上限'), { code: 'XLSX_LIMIT' });
}

// Read the ZIP32 central directory first. Bound the entire declared expansion
// (including ignored parts), validate local headers, and also cap actual inflate.
function archive(bytes) {
  check(Buffer.isBuffer(bytes) && bytes.length >= 22);
  limit(bytes.length <= LIMITS.file);
  const u16 = pos => bytes.readUInt16LE(pos), u32 = pos => bytes.readUInt32LE(pos);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)) end--;
  check(end >= min && u32(end + 4) === 0 && u16(end + 8) === u16(end + 10));
  const count = u16(end + 10), dir = u32(end + 16);
  limit(count <= 1024);
  check(dir + u32(end + 12) === end);
  const parts = new Map(), names = new Set(), spans = [];
  let pos = dir, total = 0;
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50 && u16(pos + 34) === 0);
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16);
    const size = u32(pos + 20), plain = u32(pos + 24), offset = u32(pos + 42);
    const n = u16(pos + 28), next = pos + 46 + n + u16(pos + 30) + u16(pos + 32);
    check(n > 0 && n <= 1024 && next <= end && !(flags & ~0x80e) && (method === 0 || method === 8));
    total += plain;
    limit(total <= 32 * MiB);
    const rawName = bytes.subarray(pos + 46, pos + 46 + n), name = utf8.decode(rawName);
    check(!names.has(name.toLowerCase()) && !/[\\:\x00-\x1f%]/.test(name));
    check(name.replace(/\/$/, '').split('/').every(p => p && p !== '.' && p !== '..'));
    check(!/(?:^|\/)(?:vbaProject[^/]*|externalLinks|macrosheets|activeX|embeddings)(?:\/|$)/i.test(name));
    names.add(name.toLowerCase());
    check(offset + 30 <= dir && u32(offset) === 0x04034b50 && u16(offset + 6) === flags && u16(offset + 8) === method);
    check(u16(offset + 26) === n && rawName.equals(bytes.subarray(offset + 30, offset + 30 + n)));
    if (!(flags & 8)) check(u32(offset + 14) === crc && u32(offset + 18) === size && u32(offset + 22) === plain);
    const start = offset + 30 + n + u16(offset + 28);
    check(start + size <= dir && (method || size === plain));
    spans.push([offset, start + size]);
    parts.set(name, () => {
      const data = bytes.subarray(start, start + size);
      const result = method ? inflateRawSync(data, { maxOutputLength: Math.max(plain, 1) }) : data;
      check(result.length === plain && crc32(result) === crc);
      return utf8.decode(result);
    });
    pos = next;
  }
  spans.sort((a, b) => a[0] - b[0]);
  check(pos === end && spans.every(([start], i) => !i || spans[i - 1][1] <= start));
  return parts;
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const badChars = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u;
function unescapeXml(input) {
  if (!input.includes('&')) return input;
  return input.replace(/&(?:([a-z]+|#\d+|#x[\da-fA-F]+);)?/g, (_, ref) => {
    check(ref && ref.length <= 12);
    if (Object.hasOwn(entities, ref)) return entities[ref];
    check(ref.startsWith('#'));
    const n = ref[1] === 'x' ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    check(n <= 0x10ffff && !badChars.test(String.fromCodePoint(n)));
    return String.fromCodePoint(n);
  });
}

// Strict streaming subset for UTF-8 Office parts. No XML trees proportional to
// the cell count. Sticky tokenization never skips malformed markup or entities.
function xml(text, roots, root, visit) {
  check(!badChars.test(text));
  const tag = /<([a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?)/y;
  const attr = /\s+([a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const finish = /\s*(\/?)>/y;
  let current, seen = false, depth = 0, tags = 0, pos = 0;
  const decl = /^<\?xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])utf-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>/i.exec(text);
  if (decl) pos = decl[0].length;
  function close() {
    visit(current, false);
    current = current.parent;
    depth--;
  }
  while (pos < text.length) {
    if (text[pos] !== '<') {
      let end = text.indexOf('<', pos);
      if (end < 0) end = text.length;
      const part = text.slice(pos, end);
      check(!part.includes(']]>'));
      if (!current) check(!part.trim());
      else {
        const value = unescapeXml(part);
        if (current.name === 'v' || current.name === 't') {
          limit(current.text.length + value.length <= MAX_TEXT * 7);
          current.text += value;
        }
      }
      pos = end;
      continue;
    }
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('--', pos + 4);
      check(end >= 0 && text[end + 2] === '>');
      pos = end + 3;
      continue;
    }
    if (text.startsWith('</', pos)) {
      check(current && text.startsWith(current.qualified, pos + 2));
      finish.lastIndex = pos + 2 + current.qualified.length;
      const token = finish.exec(text);
      check(token && !token[1]);
      pos = finish.lastIndex;
      close();
      continue;
    }
    tag.lastIndex = pos;
    const token = tag.exec(text);
    check(token && current?.name !== 't' && current?.name !== 'v');
    limit(++depth <= 64 && ++tags <= 1200000 && token[1].length <= 256);
    pos = tag.lastIndex;
    const qualified = token[1], parts = qualified.split(':'), name = parts.pop();
    const attrs = Object.create(null), inherited = current?.ns ?? null;
    let ns = inherited, count = 0;
    for (;;) {
      attr.lastIndex = pos;
      const pair = attr.exec(text);
      if (!pair) break;
      const key = pair[1];
      limit(++count <= 128 && key.length <= 256 && pair[0].length <= 65536);
      check(!Object.hasOwn(attrs, key));
      attrs[key] = unescapeXml(pair[2] ?? pair[3]);
      if (key === 'xmlns' || key.startsWith('xmlns:')) {
        if (ns === inherited) ns = Object.create(inherited);
        ns[key.slice(6)] = attrs[key];
      }
      pos = attr.lastIndex;
    }
    finish.lastIndex = pos;
    const stop = finish.exec(text);
    check(stop);
    pos = finish.lastIndex;
    const uri = ns?.[parts[0] ?? ''];
    check(!parts.length || uri);
    for (const key of Object.keys(attrs)) {
      const prefix = key.split(':');
      if (prefix.length > 1 && prefix[0] !== 'xml' && prefix[0] !== 'xmlns') check(ns?.[prefix[0]]);
    }
    if (!current) {
      check(!seen && name === root && roots.includes(uri));
      seen = true;
    }
    current = { name, qualified, attrs, ns, uri, parent: current, text: '' };
    visit(current, true);
    if (stop[1]) close();
  }
  check(seen && !current);
}

const main = ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main'];
const pkg = 'http://schemas.openxmlformats.org/package/2006/';
const rel = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];
function relationships(text) {
  const entries = new Map();
  xml(text, [pkg + 'relationships'], 'Relationships', ({ name, parent, uri, attrs }, open) => {
    if (!open || !parent) return;
    const { Id, Type, Target, TargetMode } = attrs;
    check(parent.name === 'Relationships' && uri === parent.uri && name === 'Relationship');
    check(Id && Type && Target && !entries.has(Id) && (TargetMode === undefined || TargetMode === 'Internal'));
    check(!/[\\:\x00-\x1f]/.test(Target) && !Target.startsWith('//') && !/(?:externalLink|vbaProject|macrosheet|oleObject)/i.test(Type));
    limit(entries.size < 2048);
    entries.set(Id, { type: Type, path: Target });
  });
  return entries;
}
const isKind = (link, type) => rel.some(base => link?.type === base + '/' + type);
function partPath(path) {
  check(path && !/[?#%]/.test(path) && path.split('/').every(p => p !== '..' && p !== '.'));
  return path.startsWith('/') ? path.slice(1) : 'xl/' + path;
}
function sheetList(text, links) {
  const list = [], names = new Set(), paths = new Set();
  xml(text, main, 'workbook', ({ name, parent, uri, attrs, ns }, open) => {
    if (!open || name !== 'sheet' || parent?.name !== 'sheets') return;
    check(main.includes(uri) && parent.uri === uri && parent.parent?.name === 'workbook' &&
      parent.parent.uri === uri && !parent.parent.parent);
    limit(list.length < LIMITS.sheets);
    const ids = Object.keys(attrs).filter(k => k.endsWith(':id') && rel.includes(ns[k.split(':')[0]]));
    const link = links.get(attrs[ids[0]]), label = attrs.name;
    check(ids.length === 1 && isKind(link, 'worksheet') && label?.trim() && label.length <= 64);
    const path = partPath(link.path);
    check(!names.has(label.toLowerCase()) && !paths.has(path));
    names.add(label.toLowerCase()); paths.add(path);
    list.push({ name: label, path });
  });
  check(list.length);
  return list;
}

function decodeString(value) {
  const result = value.replace(/_x([\da-fA-F]{4})_/g, (_, digits) => String.fromCharCode(Number.parseInt(digits, 16)));
  limit(result.length <= MAX_TEXT);
  check(!badChars.test(result));
  return result;
}
// Keep rich-text runs in order. Phonetic hints (rPh/t) are not cell text.
function appendText(node) {
  const container = node.parent.name === 'r' ? node.parent.parent : node.parent;
  if (container?.name !== 'is' && container?.name !== 'si') return;
  check(container.uri === node.uri && node.parent.uri === node.uri);
  limit(container.text.length + node.text.length <= MAX_TEXT * 7);
  container.text += node.text;
}
function strings(text) {
  const items = [];
  xml(text, main, 'sst', (node, open) => {
    if (open) return;
    if (node.name === 't') appendText(node);
    if (node.name === 'si') {
      check(node.parent?.name === 'sst' && node.parent.uri === node.uri && !node.parent.parent);
      limit(items.length < MAX_CELLS);
      items.push(decodeString(node.text));
    }
  });
  return items;
}
function cellValue(cell, shared) {
  const type = cell.attrs.t ?? 'n', v = cell.value;
  // Outside formula ranges an Excel error is not a missing input. The source
  // contract has no separate error scalar, so do not import such a workbook.
  check(type !== 'e');
  if (type === 'inlineStr') return v === undefined ? null : decodeString(v);
  if (v === undefined || v === '') return null;
  if (type === 's') {
    check(/^\d+$/.test(v) && Number(v) < shared.length);
    return shared[Number(v)];
  }
  if (type === 'b') {
    check(['0', '1', 'false', 'true'].includes(v));
    return v === '1' || v === 'true';
  }
  if (type === 'str' || type === 'd') return decodeString(v);
  check(type === 'n' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(v));
  const number = Number(v);
  check(Number.isFinite(number) && (number !== 0 || !/[1-9]/.test(v.split(/[Ee]/, 1)[0])));
  return number;
}
function coordinate(address) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address);
  check(match);
  let col = 0;
  for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  limit(row <= MAX_ROWS && col <= MAX_COLS);
  return [row, col];
}
function letters(n) {
  return (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + (n - 1) % 26);
}
function worksheet(text, name, shared, budget) {
  const rows = [], formulas = new Set();
  let row = 0, col = 0, width = 0, height = 0, found = false;
  function bound(r, c) {
    width = Math.max(width, c); height = Math.max(height, r);
    limit(width <= MAX_COLS && height <= MAX_ROWS && budget.cells + height * Math.max(width, 1) <= MAX_CELLS);
  }
  function markFormula(ref) {
    let bottom = row, right = col;
    if (ref !== undefined) {
      const range = ref.split(':');
      check(range.length <= 2);
      const [r, c] = coordinate(range[0]);
      [bottom, right] = coordinate(range.at(-1));
      check(r === row && c === col && bottom >= row && right >= col);
      bound(bottom, right);
    }
    budget.marks += (bottom - row + 1) * (right - col + 1);
    limit(budget.marks <= MAX_CELLS * 2);
    for (let y = row; y <= bottom; y++) for (let x = col; x <= right; x++) formulas.add((y - 1) * MAX_COLS + x - 1);
  }
  xml(text, main, 'worksheet', (node, open) => {
    const { name: tag, parent, attrs, uri } = node;
    if (!parent) return;
    if (tag === 'sheetData') {
      if (open) {
        check(!found && parent.name === 'worksheet' && !parent.parent && uri === parent.uri);
        found = true;
      }
      return;
    }
    if (parent.name === 'sheetData') {
      check(tag === 'row' && uri === parent.uri);
      if (open) {
        const r = attrs.r ?? String(row + 1);
        check(/^[1-9]\d*$/.test(r) && Number(r) > row);
        row = Number(r); col = 0;
        bound(row, 0); rows[row - 1] = [];
      }
    } else if (parent.name === 'row' && parent.parent?.name === 'sheetData') {
      check(tag === 'c' && uri === parent.uri);
      if (open) {
        const [r, c] = attrs.r === undefined ? [row, col + 1] : coordinate(attrs.r);
        check(r === row && c > col);
        col = c;
        bound(row, col);
      } else {
        const value = formulas.has((row - 1) * MAX_COLS + col - 1) ? null : cellValue(node, shared);
        if (typeof value === 'string') {
          budget.chars += value.length;
          limit(budget.chars <= LIMITS.mappedBytes);
        }
        rows[row - 1][col - 1] = value;
      }
    } else if (parent.name === 'c' && parent.parent?.parent?.name === 'sheetData') {
      check(parent.uri === uri);
      if (tag === 'f' && open) {
        check(!parent.formula);
        parent.formula = true;
        markFormula(attrs.ref);
      } else if ((tag === 'v' || tag === 'is') && !open) {
        check(parent.value === undefined && (tag === 'is') === (parent.attrs.t === 'inlineStr'));
        parent.value = node.text;
      } else check(['v', 'is', 'f', 'extLst'].includes(tag));
    } else if (tag === 't' && !open) appendText(node);
  });
  check(found);
  budget.cells += height * Math.max(width, 1);
  const formulaCells = [];
  for (let y = 0; y < height; y++) {
    const data = rows[y] ??= [];
    for (let x = 0; x < width; x++) {
      if (formulas.has(y * MAX_COLS + x)) {
        data[x] = null;
        formulaCells.push(letters(x + 1) + (y + 1));
      } else data[x] ??= null;
    }
  }
  return formulaCells.length ? { name, rows, formulaCells } : { name, rows };
}

/** Return the original 1-based sheet grid as rows[0..][0..], including headers.
 * Style formats are not interpreted: numeric dates remain Excel serials. */
export function parseXlsx(bytes) {
  try {
    const parts = archive(bytes);
    function read(path) {
      check(parts.has(path));
      return parts.get(path)();
    }
    xml(read('[Content_Types].xml'), [pkg + 'content-types'], 'Types', ({ attrs }, open) => {
      if (open) check(!/macroEnabled|vbaProject|macrosheet|externalLink|oleObject|activeX/i.test(attrs.ContentType));
    });
    const root = [...relationships(read('_rels/.rels')).values()].filter(link => isKind(link, 'officeDocument'));
    check(root.length === 1 && /^\/?xl\/workbook\.xml$/.test(root[0].path));
    const links = relationships(read('xl/_rels/workbook.xml.rels'));
    for (const [path, load] of parts) {
      if (/\.rels$/i.test(path) && path !== '_rels/.rels' && path !== 'xl/_rels/workbook.xml.rels') relationships(load());
    }
    const sheets = sheetList(read('xl/workbook.xml'), links);
    const table = [...links.values()].filter(link => isKind(link, 'sharedStrings'));
    check(table.length <= 1);
    const shared = table.length ? strings(read(partPath(table[0].path))) : [];
    const budget = { cells: 0, chars: 0, marks: 0 };
    return sheets.map(({ path, name }) => worksheet(read(path), name, shared, budget));
  } catch (error) {
    if (error?.code === 'XLSX_LIMIT' || error?.code === 'XLSX_INVALID') throw error;
    invalid();
  }
}
