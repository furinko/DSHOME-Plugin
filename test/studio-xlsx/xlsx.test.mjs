import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseXlsx } from '../../src/dshome/platform/studio/sources/xlsx.mjs';

// Independent minimal ZIP writer, including the stored and streamed ZIP forms.
function zip(parts, { stored = false, streamed = false, lie = false } = {}) {
  const files = [], entries = [];
  let pos = 0;
  for (const [path, body] of Object.entries(parts)) {
    const name = Buffer.from(path), raw = Buffer.from(body);
    const data = stored ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(streamed ? 8 : 0, 6); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(lie && path === 'xl/workbook.xml' ? 1 : raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4, 30); record.writeUInt32LE(pos, 42);
    const tail = streamed ? Buffer.concat([Buffer.from([80, 75, 7, 8]), local.subarray(14, 26)]) : Buffer.alloc(0);
    if (streamed) local.fill(0, 14, 26);
    files.push(local, name, data, tail); entries.push(record, name);
    pos += local.length + name.length + data.length + tail.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length / 2, 8);
  end.writeUInt16LE(entries.length / 2, 10); end.writeUInt32LE(Buffer.concat(entries).length, 12);
  end.writeUInt32LE(pos, 16);
  return Buffer.concat([...files, ...entries, end]);
}

const pkg = 'http://schemas.openxmlformats.org/package/2006';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const link = (id, type, to) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${to}"/>`;
const rels = body => `<Relationships xmlns="${pkg}/relationships">${body}</Relationships>`;
const bookPath = 'xl/workbook.xml', sheetPath = 'xl/worksheets/b.xml';
const strPath = 'xl/sharedStrings.xml', relPath = 'xl/_rels/workbook.xml.rels';
const sheet = rows => `<worksheet xmlns="${main}"><sheetData>${rows}</sheetData></worksheet>`;
const row = body => `<row r="1">${body}</row>`;
const parts = {
  '[Content_Types].xml': `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
  '_rels/.rels': rels(link('r0', 'officeDocument', bookPath)),
  [bookPath]: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${main}" xmlns:x="${rel}"><sheets><sheet name="矿 &amp; 石" sheetId="2" x:id="two"/><sheet name="价格" sheetId="1" x:id="one"/></sheets></workbook>`,
  [relPath]: rels(link('one', 'worksheet', 'worksheets/a.xml') + link('two', 'worksheet', '/xl/worksheets/b.xml') + link('str', 'sharedStrings', 'sharedStrings.xml')),
  [strPath]: `<sst xmlns="${main}"><si><r><t>件</t></r><r><t>数&#x21;</t></r><rPh sb="0" eb="1"><t>jian</t></rPh></si></sst>`,
  [sheetPath]: sheet(row('<c r="B1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t xml:space="preserve"> A &amp; B </t></is></c>') + '<row r="3"><c r="A3" t="b"><v>1</v></c><c r="B3"><v>0</v></c><c r="C3"><f>SUM(B3)</f><v>17</v></c></row>'),
  'xl/worksheets/a.xml': sheet('<row><c t="inlineStr"><is><r><t>价</t></r><r><t>格</t></r></is></c></row><row><c><v>-1.5E+2</v></c></row>'),
};
const read = (patch = {}, options) => parseXlsx(zip({ ...parts, ...patch }, options));
const rejectSheet = rows => assert.throws(() => read({ [sheetPath]: sheet(rows) }));

test('resolves sheets and shared strings by relationship; keeps gaps, booleans, 0, rich text and formula coordinates', () => {
  for (const options of [{}, { stored: true }, { streamed: true }]) {
    const [first, second] = read({}, options);
    assert.equal(first.name, '矿 & 石');
    assert.deepEqual(first.rows, [[null, '件数!', ' A & B '], [null, null, null], [true, 0, null]]);
    assert.deepEqual(first.formulaCells, ['C3']);
    assert.equal(second.name, '价格');
    assert.deepEqual(second.rows, [['价格'], [-150]]);
  }
});

test('discards cached array results including followers, empty formulas and formula errors', () => {
  const data = row('<c r="A1"><f t="array" ref="A1:B1">X()</f><v>88</v></c><c r="B1"><v>44</v></c><c t="str"><f/><v>untrusted</v></c><c t="e"><f>bad()</f><v>#REF!</v></c>');
  const [first] = read({ [sheetPath]: sheet(data) });
  assert.deepEqual(first.rows, [[null, null, null, null]]);
  assert.deepEqual(first.formulaCells, ['A1', 'B1', 'C1', 'D1']);
});

test('a source error cannot be silently imported as a blank', () => {
  rejectSheet(row('<c t="e"><v>#REF!</v></c>'));
});

test('rejects numeric underflow without rejecting true scientific zero', () => {
  rejectSheet(row('<c><v>1e-360</v></c>'));
  rejectSheet(row('<c><v>-0.001E-999</v></c>'));
  const [first] = read({ [sheetPath]: sheet(row('<c><v>0.00e-900</v></c>')) });
  assert.deepEqual(first.rows, [[0]]);
});

test('preserves missing first row, blank cells, inline escaped text, literal formula-looking strings and false', () => {
  const [first] = read({ [sheetPath]: sheet('<row r="2"><c/><c t="b"><v>0</v></c><c t="inlineStr"><is><t>=&lt;&#49;_x000D_</t></is></c></row>') });
  assert.deepEqual(first.rows, [[null, null, null], [null, false, '=<1\r']]);
});

test('rejects duplicate or inconsistent coordinates, invalid values and shared string references', () => {
  rejectSheet(row('<c r="A1"/><c r="A1"/>'));
  rejectSheet(row('<c r="B2"/>'));
  rejectSheet(row('<c r="A0"/>'));
  rejectSheet(row('') + row(''));
  for (const body of ['<c t="s"><v>5</v></c>', '<c><v>1e999</v></c>', '<c t="b"><v>2</v></c>', '<c><v>0x10</v></c>', '<c><v>1</v><v>2</v></c>']) rejectSheet(row(body));
});

test('bounds rows, columns, rectangular allocation, strings and formula ranges before expansion', () => {
  rejectSheet('<row r="20002"/>');
  rejectSheet(row('<c r="DY1"/>'));
  rejectSheet('<row r="20000"><c r="DX20000"/></row>');
  rejectSheet(row('<c><f t="array" ref="A1:DX20000"/></c>'));
  rejectSheet(row(`<c t="inlineStr"><is><t>${'x'.repeat(16385)}</t></is></c>`));
  assert.throws(() => read({ [sheetPath]: sheet('<row r="2000"><c r="DX2000"/></row>') }));
});

test('rejects malformed XML, invalid encoding, entities and path tricks', () => {
  const xml = parts[bookPath];
  for (const bad of [xml + '<extra/>', xml.replace('</sheets>', '</x>'), xml.replace('矿', '&a;'), xml.replace('矿', '&#0;'), xml.replace('矿', '<'), xml.replace('name=', 'name="A" name='), '<!DOCTYPE workbook [<!ENTITY a "evil">]>' + xml, '<a>'.repeat(200) + '</a>'.repeat(200), Buffer.from([255])]) {
    assert.throws(() => read({ [bookPath]: bad }));
  }
  assert.throws(() => read({ '../unused': 'anything' }));
  assert.throws(() => read({ [bookPath]: xml.replace('"1.0"', "'1.0\"") }));
  assert.throws(() => read({ [bookPath]: xml.replace('sheetId=', 'unknown:sheetId=') }));
  assert.throws(() => read({ [sheetPath]: `<worksheet xmlns="${main}">${sheet('')}</worksheet>` }));
  assert.throws(() => read({ [relPath]: parts[relPath].replace('worksheets/a.xml', '../../outside.xml') }));
});

test('rejects external relationships even on a different sheet and disables macro files', () => {
  assert.throws(() => read({ 'xl/worksheets/_rels/a.xml.rels': rels('<Relationship Id="r1" Type="hyperlink" TargetMode="External" Target="https://example.com"/>') }));
  assert.throws(() => read({ 'xl/vbaProject.bin': 'macro' }));
  assert.throws(() => read({ '[Content_Types].xml': parts['[Content_Types].xml'].replace('sheet.main', 'sheet.macroEnabled.main') }));
  assert.throws(() => read({ [bookPath]: parts[bookPath].replace('x:id="one"', 'x:id="unknown"') }));
});

test('rejects truncated, corrupted, encrypted or oversized ZIP and dishonest expanded size', () => {
  const file = zip(parts, { stored: true });
  assert.throws(() => parseXlsx(file.subarray(0, -2)));
  const damaged = Buffer.from(file);
  damaged[damaged.indexOf('矿')] ^= 1;
  assert.throws(() => parseXlsx(damaged));
  const encrypted = Buffer.from(file); encrypted[6] |= 1;
  assert.throws(() => parseXlsx(encrypted));
  assert.throws(() => read({}, { lie: true }));
  assert.throws(() => parseXlsx(Buffer.alloc(8 * 1024 * 1024 + 1)));
  assert.throws(() => read({ 'xl/media/unused.xml': 'x'.repeat(32 * 1024 * 1024) }));
});

test('accounts for implicit blanks across sheets and expanded shared string references', () => {
  const sparse = sheet('<row r="1000"><c r="DX1000"/></row>');
  assert.throws(() => read({ [sheetPath]: sparse, 'xl/worksheets/a.xml': sparse }), { code: 'XLSX_LIMIT' });
  const repeated = Array.from({ length: 1025 }, () => '<row><c t="s"><v>0</v></c></row>').join('');
  assert.throws(() => read({ [sheetPath]: sheet(repeated), [strPath]: `<sst xmlns="${main}"><si><t>${'a'.repeat(16384)}</t></si></sst>` }), { code: 'XLSX_LIMIT' });
});

test('openSources inspects, samples and materializes a selected sheet by receipt without trusting formula caches', async t => {
  const { openSources } = await import('../../src/dshome/platform/studio/sources/index.mjs');
  const root = await mkdtemp(join(tmpdir(), 'whale-studio-xlsx-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = '产量.xlsx';
  const rows = row('<c t="inlineStr"><is><t>数量</t></is></c><c t="inlineStr"><is><t>收益</t></is></c>') +
    '<row r="2"><c r="A2"><v>7</v></c><c r="B2"><f>A2*3</f><v>21</v></c></row>' +
    '<row r="4"><c r="A4"><v>0</v></c><c r="B4"><v>5</v></c></row>';
  await writeFile(join(root, path), zip({ ...parts, [sheetPath]: sheet(rows) }));
  const src = await openSources({ root });
  t.after(() => src.revoke());
  const info = await src.run({ action: 'inspect', path });
  assert.equal(info.sheets.length, 2);
  assert.deepEqual(info.sheets[0], { name: '矿 & 石', columns: ['数量', '收益'], count: 3, firstRow: 2, formulaCount: 1 });
  const sample = await src.run({ action: 'sample', path, sheet: '矿 & 石', limit: 1 });
  assert.deepEqual(sample.rows, [{ 数量: 7, 收益: null }]);
  assert.deepEqual(sample.rowNumbers, [2]);
  assert.equal(sample.truncated, true);
  const request = { receipt: sample.receipt, fields: { count: '数量', gain: '收益' }, types: { count: 'number', gain: 'number' } };
  const full = await src.materialize(request);
  assert.deepEqual(full.rows, [{ count: 7, gain: null }, { count: null, gain: null }, { count: 0, gain: 5 }]);
  assert.deepEqual(full.evidence.formulaCells, ['B2']);
  assert.equal(full.evidence.version, info.version);
  assert.equal(full.evidence.sheet, '矿 & 石');
  await assert.rejects(src.materialize({ ...request, sheet: '价格' }), { code: 'RECEIPT' });
  await writeFile(join(root, path), zip(parts));
  await assert.rejects(src.materialize(request), { code: 'STALE' });
});
