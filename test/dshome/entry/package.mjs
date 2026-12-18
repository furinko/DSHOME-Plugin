// Real sources, never an installed package or legacy build. SDK fixture and
// both trial outputs share one fresh, non-profile parent for independent review.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, checksums, publish } from '../../../scripts/build-dshome.mjs';

const sdk = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!sdk) throw Error('Set DSH_SDK_ROOT to the installed DSH 0.3.0-rc.4 SDK.');
const executable = /[\\/]app\.asar[\\/]/.test(sdk) ? process.env.DSH_NODE_EXECUTABLE : process.execPath;
if (!executable) throw Error('ASAR SDK needs DSH_NODE_EXECUTABLE');
const temp = await realpath(tmpdir());
const parent = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(temp, 'dshome-t16-'));
assert.equal(dirname(parent), temp); assert.equal(await realpath(parent), parent);
assert.match(basename(parent), /^dshome-t16-[\da-zA-Z]{6}$/);
const trial = await mkdtemp(join(parent, 'trial-'));
console.log('ISOLATED TEST ONLY, NOT FOR INSTALLATION:', trial);
const test = fileURLToPath(new URL('../../../test/', import.meta.url));
// Copy only the two audited SDK test adapters: fixture() creates JSON domains
// beside its own module. Moving the module keeps all synthetic I/O out of src.
for (const file of ['dshome/data/sdk.mjs', 'fixtures/gateway-carrier.mjs']) {
  const to = join(trial, 'test', file);
  await mkdir(dirname(to), { recursive: true });
  await copyFile(join(test, file), to);
}

const files = await assemble();
const pkg = JSON.parse(files['package.json']);
assert.equal(pkg.name, 'dshome-plugin'); assert.equal(pkg.engines.dsh, '0.3.0-rc.4');
assert.equal(pkg.version, '0.5.0-preview.13');
assert.match(files['client.js'], /正在切换会话/);
assert.match(files['client.js'], /dswh-assist-bar/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /左栏版本号右侧的开关/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /switch to the right of the version in the left sidebar/);
assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-theme'));
assert.match(files.LICENSE, /FishLogo[\s\S]+Copyright \(c\) 2026 DeepSeek[\s\S]+Permission is hereby granted/);
assert.ok(files['README.md'].includes(pkg.version));
assert.match(files['client.js'], /dswh-canvas/);
assert.match(files['index.js'], /重新打开「工作台」并核对场景 ID 和修订号/);
assert.doesNotMatch(files['client.js'], /鲸鱼 · 工作区|Whale · Workspace|dswh-project|whaleStudioMode|whaleDestination/);
assert.deepEqual(Object.keys(files), [...pkg.files, 'package.json']);
assert.ok(!pkg.scripts && !pkg.dependencies && !pkg.peerDependencies);
assert.equal(files['cordis.patch.yml'], '- insert:\n    - id: dshome-plugin\n      name: dshome-plugin\n      config: {}\n');
assert.doesNotMatch(files['icon.svg'], /<(?:script|foreignObject|image|style)|\bon\w+=/i);
for (const file of ['client.js', 'index.js']) {
  assert.doesNotMatch(files[file], /ui-brand-official|dualShellP0|DSHOMEWorkbenchV2|sidebar\.right\.pane|sourceMappingURL|[A-Z]:\\\\Users/i);
}
assert.deepEqual([...new Set(Array.from(files['client.js'].matchAll(/\brequire\("([^"]+)"\)/g), m => m[1]))], ['react']);
assert.doesNotMatch(files['client.js'], /node:crypto|node:fs|createWorkbenchFiles\(/);
assert.match(files['client.js'], /dh-studio-entry/);
assert.doesNotMatch(files['client.js'], /__DSHOME_VERSION__|\.toggleSidebar\(|\.toggleExpanded\(|\.setTheme\(|\.closeRightbar\(|\.setSidebar\(|\.setRightbar\(|data-side="sidebar"|shell\.leading|--dsh-windows-sidebar-width|grid-template-columns: 0px minmax/);
for (const marker of [pkg.version, 'dh-mode-switch', 'dh-home-signature', 'sidebar.brand.name', 'conversation.hero.brand.mark',
  '[data-side="rightbar"]', '@scope ([data-conversation-content]', 'grid-column: 2 / -1;', '> [data-rightbar-col] { display: none !important; }',
  'dh-turn-map', 'dh-map-thumb', 'dh-mode-grip', 'dh-mode-lamp', 'dh-mode-caption', 'sidebar.session.action', '鲸鱼工作台', 'mapName',
  'dh-map-tip', 'dh-studio-panes', 'dswh-switch', 'dswh-create', 'ws-launchers', 'dswh-companion-label',
  '工作区布局', 'Pane layout', '场景有未完成操作', 'Unfinished scene action', '文件与便笺', 'Files & notes',
  '新建场景', 'New scene', '导入场景', 'Import scene', '返回聊天', 'Back to chat',
  'home-turn-map', 'home-notices', '文件布局', 'File layout', '新建笔记', 'ws-layout-tools',
  '项目文件', 'Project files', '新建便笺', 'New note', '工具箱', 'Toolkit', '定位摘要', 'Go to excerpt']) {
  assert.ok(files['client.js'].includes(marker), marker);
}
for (const file of ['client.js', 'README.md', 'locale/zh.json', 'locale/en.json']) {
  assert.doesNotMatch(files[file], /返回聊天并打开(?:终端|网页)|Back to chat and open (?:terminal|page)|更多：文件布局、网页和终端|More: file layout, web and terminal|wsMoreTools|ws-tray-body|Back to more tools|返回更多工具/);
}
assert.doesNotMatch(files['client.js'], /dh-mode-thumb|\.dh-mode-rail|dh-mode-plate|dh-mode-option|dh-mode-launch|dh-studio-brand/);
assert.doesNotMatch(files['index.js'], /dh-turn-map|dh-map-thumb|dh-mode-switch|dh-home-signature|\btheme\.overrideTokens\b|dswh-frame/);
for (const side of ['client.js', 'index.js']) assert.match(files[side], /dshomeProjectFiles/);
const first = await publish(join(trial, 'A'), files);
await assert.rejects(publish(first, files), /拒绝覆盖/);
const second = await publish(join(trial, 'B'), await assemble());
for (const root of [first, second]) {
  const entries = (await readdir(root, { recursive: true })).map(name => name.replaceAll('\\', '/')).sort();
  assert.deepEqual(entries, ['locale', ...Object.keys(files)].sort());
  for (const [name, expected] of Object.entries(files)) assert.ok((await readFile(join(root, name))).equals(Buffer.from(expected)), name);
}
// A tiny negative-control source tree must not obtain a legacy side entrance.
const mutant = join(trial, 'mutant');
await mkdir(join(mutant, 'src/dshome/entry'), { recursive: true });
await writeFile(join(mutant, 'src/dshome/entry/host.mjs'), "import '../../legacy.mjs';\n", { flag: 'wx' });
await writeFile(join(mutant, 'src/legacy.mjs'), "export const notAllowed = true;\n", { flag: 'wx' });
await assert.rejects(assemble(mutant), /未授权的 host 输入/);
// An allowed adapter directory does not imply the browser half is a Host input.
const crossed = join(trial, 'crossed');
await mkdir(join(crossed, 'src/dshome/entry'), { recursive: true });
await mkdir(join(crossed, 'src/dshome/adapters'));
await writeFile(join(crossed, 'src/dshome/entry/host.mjs'), "import '../adapters/index.mjs';\n", { flag: 'wx' });
await writeFile(join(crossed, 'src/dshome/adapters/index.mjs'), 'export const browserOnly = true;\n', { flag: 'wx' });
await assert.rejects(assemble(crossed), /未授权的 host 输入：src\/dshome\/adapters\/index\.mjs/);
const runner = fileURLToPath(new URL('./sdk.mjs', import.meta.url));
const { error, status } = spawnSync(executable, [runner, trial], { stdio: 'inherit', windowsHide: true, timeout: 60000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_SDK_ROOT: sdk } });
if (error) throw error;
assert.equal(status, 0, 'SDK isolated check failed');
const report = JSON.stringify({ scope: 'Trial only; no rendering or installation', identical: true, sha256: checksums(files) }, null, 2);
await writeFile(join(trial, 'checksums.json'), report + '\n', { flag: 'wx' });
console.log(report);
