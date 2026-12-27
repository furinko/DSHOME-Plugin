import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { assemble, checksums } from '../../scripts/build-dshome.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const retiredNames = [
  'SessionDesk', 'Session desk', 'session desk', '会话工作台', '旧场景工作台', '旧会话',
  'dshome_whale', 'dshomeWhale', 'dshomeProjectFiles', 'dshome_manuscript', 'dshome_entities',
  'dshome_whale_', 'NovelDesk', 'dswh-companion',
];
const hits = text => retiredNames.filter(name => text.includes(name));

async function filesUnder(path) {
  let entries;
  try { entries = await readdir(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const files = [];
  for (const entry of entries) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(full));
    else files.push(full);
  }
  return files;
}

test('source tree contains only the entry, standalone chat and platform modules', async () => {
  const sources = await filesUnder(join(root, 'src'));
  const names = sources.map(file => relative(root, file).replaceAll(sep, '/')).sort();
  for (const name of names) {
    assert.match(name, /^src\/dshome\/(entry\/(host|client)\.mjs|chat\/.+|platform\/.+)$/, name);
  }
  for (const name of ['src/dshome/entry/host.mjs', 'src/dshome/entry/client.mjs', 'src/dshome/platform/client.mjs',
    'src/dshome/platform/host.mjs', 'src/dshome/platform/switch.mjs', 'src/dshome/platform/mode-locale.mjs',
    'src/dshome/platform/theme/index.mjs', 'src/dshome/platform/theme/styles.mjs', 'src/dshome/platform/shared/data.mjs',
    'src/dshome/platform/shared/guard.mjs', 'src/dshome/chat/index.mjs', 'src/dshome/chat/fold/index.mjs',
    'src/dshome/chat/map/index.mjs']) {
    assert.ok(names.includes(name), name);
  }
  for (const old of ['src/workbench', 'src/whale', 'src/dshome/adapters', 'src/dshome/data', 'src/dshome/progress',
    'src/dshome/scene', 'src/dshome/side', 'src/dshome/ui', 'src/dshome/visual', 'src/dshome/workspace',
    'src/dshome/theme', 'src/dshome/switch', 'lib', 'layout', 'p0', 'whale-native', 'locale', 'test-output',
    'test/platform-acceptance', 'test/fixtures', 'test/manual']) {
    assert.deepEqual(await filesUnder(join(root, old)), [], old);
  }
  for (const old of ['src/host.mjs', 'src/legacy-client.js', 'cordis.patch.yml', 'package-lock.json',
    'scripts/build-whale.mjs', 'scripts/build.mjs', 'scripts/build-dual-layout.mjs', 'scripts/setup-tests.mjs',
    'docs/WHALE.md', 'docs/WORKBENCH-V2-DEVELOPMENT.md']) {
    await assert.rejects(stat(join(root, old)), { code: 'ENOENT' }, old);
  }
});

test('only the client composes chat with the platform, without the retired runtime', async () => {
  for (const face of ['host', 'client']) {
    const source = await readFile(join(root, `src/dshome/entry/${face}.mjs`), 'utf8');
    assert.deepEqual(hits(source), [], face);
    const imports = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(match => match[1]);
    assert.ok(imports.length > 0);
    const allowed = face === 'host' ? /^\.\.\/platform\// : /^(?:\.\.\/platform\/|\.\.\/chat\/index\.mjs$|react$)/;
    for (const specifier of imports) assert.match(specifier, allowed, `${face}: ${specifier}`);
  }
  const host = await readFile(join(root, 'src/dshome/entry/host.mjs'), 'utf8');
  const client = await readFile(join(root, 'src/dshome/entry/client.mjs'), 'utf8');
  assert.match(host, /applyPlatform\(ctx, createStudioHost\)/);
  assert.match(client, /registerPlatform\(ctx, React, platform\.api, __DSHOME_VERSION__, createStudio\(React\)\)/);
  assert.match(client, /mountRemote\(ctx, REMOTE_PLATFORM, platform, service\)/);
  assert.doesNotMatch(client, /installSessionUI|installWorkbench|installCompanion|createBridge|sessions'/);

  const publicFiles = ['README.md', 'docs/DSHOME-C.md', 'docs/STUDIO-OPERATIONS.md', 'package.json',
    'bundle/dshome/manifest.json', 'bundle/dshome/locale/zh.json', 'bundle/dshome/locale/en.json'];
  for (const file of publicFiles) assert.deepEqual(hits(await readFile(join(root, file), 'utf8')), [], file);
  for (const file of [...await filesUnder(join(root, 'src')), ...await filesUnder(join(root, 'scripts'))]) {
    if (!/\.(?:mjs|md|json)$/.test(file)) continue;
    assert.deepEqual(hits(await readFile(file, 'utf8')), [], relative(root, file));
  }
  // Negative control for the scanner: a deliberate hit must be reported.
  assert.deepEqual(hits(`prefix ${'dshome'}_whale suffix`), ['dshome_whale']);
  assert.deepEqual(hits('Session desk'), ['Session desk']);
});

test('two builds are byte-identical and keep the current entries without retired strings', async () => {
  const files = await assemble();
  assert.deepEqual(checksums(await assemble()), checksums(files));
  for (const marker of ['dshome-whale-platform', 'dh-make-board', 'sidebar.workspaces', 'sidebar.footer.action',
    'dh-mode-button', 'createModeSwitch', 'dshomePlatform', 'dh-chat-frame', 'dh-chat-trigger',
    'dh-turn-map', 'data-dshm-summary', 'conversation.session.header.utilities']) {
    assert.ok(files['client.js'].includes(marker), marker);
  }
  for (const marker of ['dshomePlatform', 'dshome_studio', 'applyPlatform', 'createStudioHost']) {
    assert.ok(files['index.js'].includes(marker), marker);
  }
  for (const face of ['index.js', 'client.js']) {
    assert.deepEqual(hits(files[face]), [], face);
    assert.deepEqual(hits(`prefix ${files[face]} suffix`), hits(files[face]));
  }
  for (const file of ['README.md', 'locale/zh.json', 'locale/en.json', 'package.json']) {
    assert.deepEqual(hits(files[file]), [], file);
  }
  assert.doesNotMatch(files['client.js'], /dshomeWhale\/run|dshomeProjectFiles\/run|installSessionUI|installWorkbench|installCompanion/);
  assert.doesNotMatch(files['index.js'], /dh-chat-frame|dh-turn-map|data-dshm-summary|dshome-plugin\.notify/);
  assert.doesNotMatch(files['index.js'], /dshomeWhale\/run|dshomeProjectFiles\/run|dshome_manuscript|dshome_entities_/);
  assert.deepEqual([...new Set(Array.from(files['client.js'].matchAll(/\brequire\("([^"]+)"\)/g), m => m[1]))], ['react']);
});
