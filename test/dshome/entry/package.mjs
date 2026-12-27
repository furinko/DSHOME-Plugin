// Real sources, never an installed package or legacy build. Both trial outputs
// share one fresh, non-profile parent for independent review.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, checksums, publish } from '../../../scripts/build-dshome.mjs';

const sdk = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!sdk) throw Error('Set DSH_SDK_ROOT or DSH_INSTALL_DIR to the installed DSH 0.4.0-rc.1 SDK.');
const executable = /[\\/]app\.asar[\\/]/.test(sdk) ? process.env.DSH_NODE_EXECUTABLE : process.execPath;
if (!executable) throw Error('ASAR SDK needs DSH_NODE_EXECUTABLE');
const temp = await realpath(tmpdir());
const parent = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temp, 'dshome-t16-'));
assert.equal(dirname(parent), temp); assert.equal(await realpath(parent), parent);
assert.match(basename(parent), /^dshome-t16-[\da-zA-Z]{6}$/);
const trial = await mkdtemp(join(parent, 'trial-'));
console.log('ISOLATED TEST ONLY, NOT FOR INSTALLATION:', trial);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const files = await assemble();
const pkg = JSON.parse(files['package.json']);
assert.equal(pkg.name, 'dshome-plugin'); assert.equal(pkg.engines.dsh, '^0.4.0-rc.1');
assert.equal(pkg.version, '0.5.0-preview.33-whale.19');
assert.match(pkg.description, /Whale Workbench and Studio/);
assert.deepEqual(pkg.dsh.client.inject, [
  '@deepseek-ai/dsh-api-gateway',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-theme',
  '@deepseek-ai/dsh-client-ui-layout',
]);
assert.ok(!pkg.scripts && !pkg.dependencies && !pkg.peerDependencies);
assert.equal(files['cordis.patch.yml'], '- insert:\n    - id: dshome-plugin\n      name: dshome-plugin\n      config: {}\n');
assert.match(files['icon.svg'], /^<svg /);
assert.doesNotMatch(files['icon.svg'], /<(?:script|foreignObject|image|style)|\bon\w+=/i);

for (const marker of ['dshome-whale-platform', 'sidebar.workspaces', 'sidebar.footer.action', 'dh-make-board',
  'selectPanel', 'sidebar.session.action', 'dshomePlatform', 'createModeSwitch', 'dh-mode-button']) {
  assert.ok(files['client.js'].includes(marker), marker);
}
for (const marker of ['dshomePlatform', 'dshome_studio', 'createStudioHost', 'applyPlatform']) {
  assert.ok(files['index.js'].includes(marker), marker);
}
assert.match(files['client.js'], /Whale Workbench|鲸鱼工作台/);
for (const file of ['index.js', 'client.js']) {
  for (const retired of ['dshomeWhale', 'dshome_whale', 'dshomeProjectFiles', 'dshome_manuscript',
    'dshome_entities', 'dshome_whale_', 'SessionDesk', '会话工作台', 'Session desk', 'dh-legacy-entry',
    'dswh-companion', 'ws-launchers', 'dh-studio-panes']) {
    assert.ok(!files[file].includes(retired), `${file} still contains ${retired}`);
  }
  assert.doesNotMatch(files[file], /ui-brand-official|dualShellP0|DSHOMEWorkbenchV2|sourceMappingURL|[A-Z]:\\\\Users/i);
}
assert.deepEqual([...new Set(Array.from(files['client.js'].matchAll(/\brequire\("([^"]+)"\)/g), m => m[1]))], ['react']);
assert.doesNotMatch(files['client.js'], /node:crypto|node:fs|node:zlib/);
assert.match(files['index.js'], /node:crypto/);
assert.doesNotMatch(files['index.js'], /dshome_whale|dshomeWhale|dshomeProjectFiles|dshome_manuscript|agent\/created|agents?\/created/);
assert.match(files['README.md'], /^# DSHOME/);
assert.ok(files['README.md'].includes(pkg.version));
for (const file of ['README.md', 'locale/zh.json', 'locale/en.json']) {
  for (const retired of ['会话工作台', 'Session desk', 'SessionDesk', 'dshome_whale', '旧场景工作台', '旧会话']) {
    assert.ok(!files[file].includes(retired), `${file} still advertises ${retired}`);
  }
}
assert.match(JSON.parse(files['locale/zh.json']).meta.title, /DSHOME.*工作台/);
assert.match(JSON.parse(files['locale/en.json']).meta.title, /DSHOME.*Workbench/);

const repoReadme = await readFile(new URL('../../../README.md', import.meta.url), 'utf8');
for (const text of [repoReadme, files['README.md']]) {
  for (const retired of ['会话工作台', 'Session desk', 'SessionDesk', 'dshome_whale', '旧场景工作台']) {
    assert.ok(!text.includes(retired), `public docs still mention ${retired}`);
  }
  assert.doesNotMatch(text, /0\.4\.0-preview\.1|preview\.29|preview\.30|2026-10/);
}
assert.deepEqual(Object.keys(files), [...pkg.files, 'package.json']);
assert.equal(Object.keys(files).length, 9);

const first = await publish(join(trial, 'A'), files);
await assert.rejects(publish(first, files), /拒绝覆盖/);
const second = await publish(join(trial, 'B'), await assemble());
for (const root of [first, second]) {
  const entries = (await readdir(root, { recursive: true })).map(name => name.replaceAll('\\', '/')).sort();
  assert.deepEqual(entries, ['locale', ...Object.keys(files)].sort());
  for (const [name, expected] of Object.entries(files)) assert.ok((await readFile(join(root, name))).equals(Buffer.from(expected)), name);
}

// Small mutant source trees must not regain an old workbench or cross faces.
async function mutant(name, write) {
  const root = join(trial, name);
  for (const [path, body] of Object.entries(write)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body, { flag: 'wx' });
  }
  return root;
}
const outside = await mutant('outside', {
  'src/dshome/entry/host.mjs': "import '../workbench/files.mjs';\n",
  'src/dshome/workbench/files.mjs': 'export const oldWorkbench = true;\n',
});
await assert.rejects(assemble(outside), /未授权的 host 输入：src\/dshome\/workbench\/files\.mjs/);
const escaped = await mutant('escaped', {
  'src/dshome/entry/host.mjs': "import '../platform/client.mjs';\n",
  'src/dshome/platform/client.mjs': 'export const browserOnly = true;\n',
});
await assert.rejects(assemble(escaped), /未授权的 host 输入：src\/dshome\/platform\/client\.mjs/);
const reversed = join(trial, 'reversed');
await mkdir(join(reversed, 'src/dshome/entry'), { recursive: true });
await cp(join(repoRoot, 'src/dshome/platform'), join(reversed, 'src/dshome/platform'), { recursive: true });
await writeFile(join(reversed, 'src/dshome/entry/host.mjs'),
  "import { applyPlatform } from '../platform/host.mjs';\nimport { createStudioHost } from '../platform/studio/host/index.mjs';\nexport const name = 'dshome-plugin';\nexport const inject = ['typert'];\nexport function apply(ctx) { applyPlatform(ctx, createStudioHost); }\n", { flag: 'wx' });
await writeFile(join(reversed, 'src/dshome/entry/client.mjs'), "import '../platform/ai/llm.mjs';\n", { flag: 'wx' });
await assert.rejects(assemble(reversed), /未授权的 client 输入：src\/dshome\/platform\/ai\/llm\.mjs/);
// Both client areas are valid individually. Neither may reach into the other.
for (const [from, to] of [['chat/map', 'platform/navigation'], ['platform/navigation', 'chat/map']]) {
  const entry = area => join(reversed, 'src/dshome', area, 'isolation.mjs');
  await mkdir(dirname(entry(from)), { recursive: true });
  await mkdir(dirname(entry(to)), { recursive: true });
  await writeFile(entry(from), `import '../../${to}/isolation.mjs';`);
  await writeFile(entry(to), '');
  await writeFile(join(reversed, 'src/dshome/entry/client.mjs'), `import '../${from}/isolation.mjs';`);
  await assert.rejects(assemble(reversed), /会话与工作台不得交叉引用/);
}
const illicit = await mutant('illicit', {
  'src/dshome/entry/host.mjs': "import '../platform/studio/maker/index.mjs';\n",
  'src/dshome/platform/studio/maker/index.mjs': "import 'node:child_process';\n",
});
await assert.rejects(assemble(illicit), /未授权的 Studio 外部依赖：node:child_process/);
const hostFsNonAssistant = await mutant('hostfs-non-assistant', {
  'src/dshome/entry/host.mjs': "import '../platform/studio/host/preflight.mjs';\n",
  'src/dshome/platform/studio/host/preflight.mjs': "import 'node:fs/promises';\n",
});
await assert.rejects(assemble(hostFsNonAssistant), /未授权的 Studio 外部依赖：node:fs/);
const stages = await mutant('stages', {
  'src/dshome/entry/host.mjs': "import '../platform/studio/agent/stages.mjs';\n",
  'src/dshome/platform/studio/agent/stages.mjs': "import 'node:crypto';\n",
});
await assert.rejects(assemble(stages), /制作诊断词典不得引入依赖/);

const runner = fileURLToPath(new URL('./sdk.mjs', import.meta.url));
const { error, status } = spawnSync(executable, [runner, trial], { stdio: 'inherit', windowsHide: true, timeout: 60000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: sdk, DSH_SDK_ROOT: sdk } });
if (error) throw error;
assert.equal(status, 0, 'SDK isolated check failed');
const report = JSON.stringify({ scope: 'Trial only; no rendering or installation', identical: true, sha256: checksums(files) }, null, 2);
await writeFile(join(trial, 'checksums.json'), report + '\n', { flag: 'wx' });
console.log(report);
