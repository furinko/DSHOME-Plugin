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
if (!sdk) throw Error('Set DSH_SDK_ROOT to the installed DSH 0.3.0-rc.5 SDK.');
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
assert.equal(pkg.name, 'dshome-plugin'); assert.equal(pkg.engines.dsh, '0.3.0-rc.5');
assert.equal(pkg.version, '0.5.0-preview.33-whale.5');
assert.match(files['client.js'], /dshome-whale-platform/);
assert.doesNotMatch(files['client.js'], /sidebar\.panellist/);
for (const marker of ['sidebar.workspaces', 'sidebar.footer.action', 'dh-legacy-entry', 'dh-make-board', 'selectPanel'])
  assert.ok(files['client.js'].includes(marker), marker);
assert.match(files['index.js'], /dshome_platform/);
// Legacy session tools belong to the plugin lifetime, never each new agent.
assert.doesNotMatch(files['index.js'], /agents?\/created/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /制作工作台.*会话工作台/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /New board.*Session desk/);
assert.match(files['client.js'], /正在切换会话/);
assert.match(files['client.js'], /dswh-assist-bar/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /「新建会话」右侧同行并排一枚 104×38 的「聊天／工作台」单拨动按钮；整个按钮任意位置点一下即可进入鲸鱼工作台或返回聊天/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /a single 104×38 Chat \/ Desk toggle button sits beside New Session on the same row: click anywhere on the button to open Whale Desk or return to chat/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /折叠摘要用文字显示失败、已停止、运行中、准备中的工具计数/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /collapsed summaries spell out failed, stopped, running and preparing tool counts/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /诊断默认关闭，仅在页面内存中按需开启/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /Minimap diagnostics are off by default and stay in page memory when explicitly enabled/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /新建笔记按会话递增唯一命名，预览与删除不回收序号，同页合计仍限 24 份文档/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /New notes use a monotonic unique name per session; previews and deletions never recycle numbers, and the shared page limit stays 24 documents/);
assert.match(JSON.parse(files['locale/zh.json']).meta.description, /窄宽时异常摘要可换行且状态计数不折断，中性摘要仍单行省略/);
assert.match(JSON.parse(files['locale/en.json']).meta.description, /At narrow widths abnormal summaries may wrap while each status count stays unbroken; neutral summaries keep the single-line ellipsis/);
assert.doesNotMatch(files['locale/zh.json'], /第二行|两段拨动|蓝色选中片|选中片标出|按钮右侧|版本号右侧|右侧的开关/);
assert.doesNotMatch(files['locale/en.json'], /two-segment|second row below New Session|blue selected plate|right of the toggle|right of the version|version in the left sidebar/i);
assert.match(files['README.md'], /「新建会话」右侧同行并排一枚 104×38 的「聊天／工作台」（Chat／Desk）单拨动按钮/);
assert.match(files['README.md'], /整个按钮就是同一个原生按钮热区/);
assert.match(files['README.md'], /没有状态提示时实时状态区仅对读屏可见、不占高；有提示时在工具栏下方另起整行并在宽度内换行/);
assert.match(files['README.md'], /## 主聊天：过程行合并折叠/);
assert.match(files['README.md'], /至少相邻 2 条才折叠为一条摘要/);
assert.match(files['README.md'], /思考区（`\[data-variant="think"\]`）、用户与助手正文/);
assert.match(files['README.md'], /失败 ×N · 已停止 ×N · 运行中 ×N · 准备中 ×N/);
assert.match(files['README.md'], /data-dshm-status="error"/);
assert.match(files['README.md'], /切换会话或切换语言导致控制器重连时复位/);
assert.match(files['README.md'], /不包含正文、工具名、参数、输出或错误首行/);
assert.match(files['README.md'], /只列出现过的状态，零计数不显示/);
assert.match(files['README.md'], /中性摘要（没有失败、已停止、运行中、准备中任一状态）保持单个纯文本节点，仍是 `white-space: nowrap` 的单行省略/);
assert.match(files['README.md'], /异常摘要（出现任一非 ok 工具状态，按钮带 `data-dshm-status`）在窄宽下允许换行/);
assert.match(files['README.md'], /每个状态词连同计数（如 `失败 ×1` \/ `Failed ×1`）是独立的 `inline-block` 不可折断 token（`white-space: nowrap`）/);
assert.match(files['README.md'], /摘要的完整可见文字仍与按钮的可访问名逐字一致，含失败时的错误色保留/);
assert.match(files['README.md'], /开发、审阅、专注三个预设按钮的 `aria-pressed` 采用严格规则/);
assert.match(files['README.md'], /点击预设会写入精确整数配置并清除 fit/);
assert.match(files['README.md'], /默认的 `aria-description` 只说明这些导航操作/);
assert.match(files['README.md'], /普通拖动以及按住 Shift 或 Ctrl 的拖动默认走同一条实时导航路径/);
assert.match(files['README.md'], /setMinimapDiagnostics\(true\)/);
assert.match(files['README.md'], /globalThis\.__DSHOME_MINIMAP_DIAGNOSTICS__ = true/);
assert.match(files['README.md'], /诊断默认关闭，仅在页面内存中、不持久化/);
assert.match(files['README.md'], /Shift 新路径.*Ctrl 原路径/);
assert.match(files['README.md'], /工具箱新建笔记命名/);
assert.match(files['README.md'], /按会话（shelf）各自维护独立的内存序号/);
assert.match(files['README.md'], /不回收、不回退旧号/);
assert.match(files['README.md'], /同页各会话合计最多 24 份文档的容量上限/);
assert.match(files['README.md'], /已消耗的序号不复用/);
assert.doesNotMatch(files['README.md'], /按住 Shift 拖动测当前默认路径|按住 Ctrl 拖动测原路径|失败 ×N \/ 已停止 ×N/);
const repoReadme = await readFile(new URL('../../../README.md', import.meta.url), 'utf8');
assert.ok(repoReadme.includes(`## 当前候选：${pkg.version}（鲸鱼制作区与通用工作台）`));
assert.match(repoReadme, /小地图默认导航与诊断/);
assert.match(repoReadme, /工具箱新建笔记命名/);
assert.match(repoReadme, /预设按钮的按下/);
assert.doesNotMatch(files['README.md'], /100×30|两段拨动|蓝色选中片|下方的第二行|按钮右侧|版本号右边|版本号右侧|滑块在右、灯暗|滑块在左、灯亮|CSS 锚点时开关在新会话同行/);
assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-theme'));
assert.match(files.LICENSE, /FishLogo[\s\S]+Copyright \(c\) 2026 DeepSeek[\s\S]+Permission is hereby granted/);
assert.ok(files['README.md'].includes(pkg.version));
assert.match(files['README.md'], /24 步、64 次工具调用。[^\n]*第 23 步[^\n]*试算和校验都不等于提交/);
assert.match(files['README.md'], /取消刷新，返回工作台[^\n]+已保存版本不变/);
for (const script of ['index.js', 'client.js']) assert.ok(files[script].includes('WH-A-LIMIT'), script);
assert.match(files['client.js'], /dswh-canvas/);
assert.match(files['index.js'], /重新打开「会话工作台」并核对场景 ID 和修订号/);
assert.doesNotMatch(files['client.js'], /鲸鱼 · 工作区|Whale · Workspace|dswh-project|whaleStudioMode|whaleDestination/);
assert.deepEqual(Object.keys(files), [...pkg.files, 'package.json']);
assert.ok(!pkg.scripts && !pkg.dependencies && !pkg.peerDependencies);
assert.equal(files['cordis.patch.yml'], '- insert:\n    - id: dshome-plugin\n      name: dshome-plugin\n      config: {}\n');
assert.doesNotMatch(files['icon.svg'], /<(?:script|foreignObject|image|style)|\bon\w+=/i);
for (const file of ['client.js', 'index.js']) {
  assert.doesNotMatch(files[file], /ui-brand-official|dualShellP0|DSHOMEWorkbenchV2|sidebar\.right\.pane|sourceMappingURL|[A-Z]:\\\\Users/i);
}
assert.deepEqual([...new Set(Array.from(files['client.js'].matchAll(/\brequire\("([^"]+)"\)/g), m => m[1]))], ['react']);
assert.doesNotMatch(files['client.js'], /node:crypto|node:fs|node:zlib|createWorkbenchFiles\(/);
assert.match(files['index.js'], /node:zlib/);
assert.match(files['client.js'], /dh-mode-session/);
assert.doesNotMatch(files['client.js'], /__DSHOME_VERSION__|\.toggleSidebar\(|\.toggleExpanded\(|\.setTheme\(|\.closeRightbar\(|\.setSidebar\(|\.setRightbar\(|data-side="sidebar"|shell\.leading|--dsh-windows-sidebar-width|grid-template-columns: 0px minmax/);
for (const marker of [pkg.version, 'dh-mode-seat', 'dh-mode-button', 'dh-mode-thumb', 'dh-mode-labels', 'dh-mode-label', 'dh-mode-badge', 'dh-mode-status', 'dh-mode-status-glyph', '--dshome-mode-field', '--dshome-mode-ink', '--dshome-mode-focus', '--dshome-mode-disabled-field', '模式：聊天／工作台', 'Mode: Chat / Desk', '当前模式：聊天。按一下切换到鲸鱼工作台。', 'Current mode: Whale Desk. Press to switch to Chat.', 'dh-home-signature', 'sidebar.brand.name', 'conversation.hero.brand.mark',
  '[data-side="rightbar"]', '@scope ([data-conversation-content]', 'grid-column: 2 / -1;', '> [data-rightbar-col] { display: none !important; }',
  'dh-turn-map', 'dh-map-thumb', '--dshome-mode-thumb', '--dshome-mode-on-ink', '--dshome-mode-hover-field', '--dshome-mode-active-border', 'sidebar.session.action', '鲸鱼工作台', 'mapName',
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
assert.doesNotMatch(files['client.js'], /dh-mode-control|dh-mode-pill|dh-mode-option|--dshome-seg-|\.dh-mode-rail|dh-mode-plate|dh-mode-switch|dh-mode-track|dh-mode-grip|dh-mode-lamp|dh-mode-caption|dh-mode-launch|dh-studio-brand/);
assert.doesNotMatch(files['index.js'], /dh-turn-map|dh-map-thumb|dh-mode-switch|dh-home-signature|\btheme\.overrideTokens\b|dswh-frame/);
for (const side of ['client.js', 'index.js']) assert.match(files[side], /dshomeProjectFiles/);
const first = await publish(join(trial, 'A'), files);
await assert.rejects(publish(first, files), /拒绝覆盖/);
const second = await publish(join(trial, 'B'), await assemble());
for (const root of [first, second]) {
  const entries = (await readdir(root, { recursive: true })).map(name => name.replaceAll('\\', '/')).sort();
  assert.deepEqual(entries, ['locale', ...(process.env.DSHOME_STUDIO_SOURCE ? ['studio'] : []), ...Object.keys(files)].sort());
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
const escaped = join(trial, 'escaped');
await mkdir(join(escaped, 'src/dshome/entry'), { recursive: true });
await mkdir(join(escaped, 'src/dshome/platform'));
await writeFile(join(escaped, 'src/dshome/entry/host.mjs'), "import '../platform/client.mjs';\n", { flag: 'wx' });
await writeFile(join(escaped, 'src/dshome/platform/client.mjs'), 'export const browserOnly = true;\n', { flag: 'wx' });
await assert.rejects(assemble(escaped), /未授权的 host 输入：src\/dshome\/platform\/client\.mjs/);
// The original project adapter's child-process permission must not reach the maker.
const illicit = join(trial, 'illicit');
await mkdir(join(illicit, 'src/dshome/entry'), { recursive: true });
await mkdir(join(illicit, 'src/dshome/platform/studio/maker'), { recursive: true });
await writeFile(join(illicit, 'src/dshome/entry/host.mjs'), "import '../platform/studio/maker/index.mjs';\n", { flag: 'wx' });
await writeFile(join(illicit, 'src/dshome/platform/studio/maker/index.mjs'), "import 'node:child_process';\n", { flag: 'wx' });
await assert.rejects(assemble(illicit), /未授权的 Studio 外部依赖：node:child_process/);
const stages = join(trial, 'stages');
await mkdir(join(stages, 'src/dshome/entry'), { recursive: true });
await mkdir(join(stages, 'src/dshome/platform/studio/agent'), { recursive: true });
await writeFile(join(stages, 'src/dshome/entry/host.mjs'), "import '../platform/studio/agent/stages.mjs';\n", { flag: 'wx' });
await writeFile(join(stages, 'src/dshome/platform/studio/agent/stages.mjs'), "import 'node:crypto';\n", { flag: 'wx' });
await assert.rejects(assemble(stages), /制作诊断词典不得引入依赖/);
const runner = fileURLToPath(new URL('./sdk.mjs', import.meta.url));
const { error, status } = spawnSync(executable, [runner, trial], { stdio: 'inherit', windowsHide: true, timeout: 60000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_SDK_ROOT: sdk } });
if (error) throw error;
assert.equal(status, 0, 'SDK isolated check failed');
const report = JSON.stringify({ scope: 'Trial only; no rendering or installation', identical: true, sha256: checksums(files) }, null, 2);
await writeFile(join(trial, 'checksums.json'), report + '\n', { flag: 'wx' });
console.log(report);
