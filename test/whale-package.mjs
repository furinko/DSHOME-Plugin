import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { applyCommand, evaluateScene } from '../src/whale/engine.mjs';
import { parseRows } from '../src/whale/data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = (...args) => spawnSync(process.execPath, ['scripts/build-whale.mjs', ...args], {
  cwd: root, encoding: 'utf8', timeout: 30_000,
});

test('拒绝省略路径、相对路径，不使用默认构建目录', () => {
  for (const args of [[], ['whale-relative']]) {
    const run = build(...args);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /本地绝对目录/);
  }
});

test('独立原生包：单行补丁、隔离导入、懒加载工厂、资源和拒绝覆盖', async t => {
  const parent = await realpath(tmpdir());
  const temp = await mkdtemp(join(parent, 'whale-package-'));
  t.after(async () => {
    assert.equal(dirname(temp), parent);
    assert.equal(await realpath(temp), temp);
    await rm(temp, { recursive: true });
  });
  const out = join(temp, '原生 bundle');
  const read = name => readFile(join(out, name), 'utf8');
  const run = build(out);
  assert.equal(run.status, 0, run.stderr);
  const pkg = JSON.parse(await read('package.json'));
  const expected = ['README.md', 'LICENSE', 'index.js', 'client.js', 'icon.svg', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json'];
  assert.deepEqual(pkg.files.sort(), expected.sort());
  const inventory = (await readdir(out, { recursive: true })).map(path => path.replaceAll('\\', '/'));
  assert.deepEqual(inventory.sort(), ['package.json', 'locale', ...expected].sort());
  assert.equal(pkg.name, 'dshome-whale');
  assert.equal(pkg.engines.dsh, '0.3.0-rc.3');
  assert.ok(!pkg.dependencies && !pkg.scripts && !pkg.peerDependencies);
  assert.equal(await read(pkg.dsh.bundle.patch), '- insert:\n    - id: dshome-whale\n      name: dshome-whale\n      config: {}\n');
  const host = await import(pathToFileURL(join(out, pkg.exports['.'])));
  assert.equal(typeof host.apply, 'function');
  assert.deepEqual(host.inject, ['typert', 'sessions']);
  const client = await read(pkg.exports['./client']);
  assert.doesNotMatch(client, /dualShellP0|DSHOMEWorkbenchV2|ui-brand-official|sourceMappingURL/);
  assert.match(client, /sidebar\.right\.pane\.tab/);
  const registrations = [];
  new Script(client).runInNewContext({ window: { __ModuleLoader__: { load: item => registrations.push(item) } } }, { timeout: 2000 });
  assert.equal(registrations.length, 1);
  const [entry] = registrations;
  assert.equal(entry.id, pkg.name);
  assert.equal(typeof entry.factory, 'function');
  assert.deepEqual([...new Set(Array.from(client.matchAll(/\brequire\("([^"]+)"\)/g), m => m[1]))], ['react']);
  for (const lang of ['zh', 'en']) {
    const { meta } = JSON.parse(await read(pkg.exports['./locale/*.json'].replace('*', lang)));
    assert.match(meta.title, lang === 'zh' ? /鲸鱼/ : /Whale/);
    assert.match(meta.description, /CSV/);
  }
  const svg = await read(pkg.exports['./icon']);
  assert.ok(Buffer.byteLength(svg) <= 256 * 1024);
  assert.match(svg, /<svg .*viewBox="0 0 36 36"/);
  assert.doesNotMatch(svg, /<(?:script|foreignObject|image|style)|\bon\w+=/i);
  const before = await Promise.all(expected.map(read));
  const retry = build(out);
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /拒绝覆盖/);
  assert.deepEqual(await Promise.all(expected.map(read)), before);
});

test('文档 CSV：角色生存分析、重读、编辑、改造和两步撤销', async () => {
  const doc = await readFile(join(root, 'docs/WHALE.md'), 'utf8');
  const csv = doc.match(/```csv\r?\n([\s\S]+?)```/)[1];
  const fields = [
    { key: 'role', label: '角色', type: 'text' }, { key: 'hp', label: '生命', type: 'number' },
    { key: 'armor', label: '护甲', type: 'number' }, { key: 'ehp', label: '有效生命', type: 'formula', expression: 'hp*(1+armor/100)' },
  ];
  const metrics = [{ key: 'ehp', label: '平均有效生命', op: 'avg' }];
  const id = 'roles';
  const scene = applyCommand(null, { action: 'create', id, title: '角色生存分析表', fields, metrics });
  const imported = applyCommand(scene, { action: 'append', id, expectedRevision: 1, rows: parseRows(csv, fields) });
  assert.deepEqual(evaluateScene(imported).metrics, [1200]);
  const edited = applyCommand(JSON.parse(JSON.stringify(imported)), { action: 'edit', id, expectedRevision: 2, rowIndex: 0, row: { armor: 50 } });
  assert.deepEqual(evaluateScene(edited).metrics, [1350]);
  const revised = applyCommand(edited, { action: 'revise', id, expectedRevision: 3,
    fields: [...fields, { key: 'extra', label: '额外生命', type: 'formula', expression: 'ehp-hp' }],
    metrics: [...metrics, { key: 'extra', label: '最大额外生命', op: 'max' }] });
  assert.deepEqual(evaluateScene(revised).rows.map(row => row.extra), [500, 400]);
  assert.deepEqual(evaluateScene(revised).metrics, [1350, 500]);
  const undo = applyCommand(revised, { action: 'undo', id, expectedRevision: 4 });
  assert.deepEqual(undo, { ...edited, revision: 5 });
  assert.deepEqual(applyCommand(undo, { action: 'undo', id, expectedRevision: 5 }), { ...imported, revision: 6 });
});
