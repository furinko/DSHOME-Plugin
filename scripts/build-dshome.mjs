// Independent, offline package build. No dependency installation, legacy
// build, copy from generated lib/, source mutation, recursive mkdir, overwrite
// or cleanup on failure.
import { build, version } from 'esbuild';
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const repo = resolve(fileURLToPath(new URL('../', import.meta.url)));
const name = 'dshome-plugin';
const protocol = '@deepseek-ai/dsh-typert-protocol';
const locate = specifier => fileURLToPath(import.meta.resolve(specifier));
const remoteInfo = locate(`${protocol}/remote-info`);
const zod = dirname(locate('zod/package.json'));
const acorn = locate('acorn');
const read = path => readFile(path, 'utf8');
const inside = (base, target) => {
  const path = relative(base, target);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
};

// Shared, client-only and host-only platform inputs. Studio areas are checked
// separately below so a page can never pull in host code or Node built-ins.
const hostPlatform = /^src\/dshome\/platform\/(host|wire|shared\/[a-z0-9-]+|core\/[a-z0-9-]+|apps\/[a-z0-9-]+|modules\/model|ai\/(index|llm|usage|route))\.mjs$/;
const clientPlatform = /^src\/dshome\/platform\/(client|bridge|mode-locale|switch|wire|shared\/[a-z0-9-]+|core\/[a-z0-9-]+|apps\/[a-z0-9-]+|theme\/[a-z0-9-]+|motion\/[a-z0-9-]+|center\/[a-z0-9-]+|modules\/[a-z0-9-]+|navigation\/[a-z0-9-]+|ai\/(client|usage|route))\.mjs$/;

const chat = /^src\/dshome\/chat\/(?:(?:fold|map)\/)?[a-z-]+\.mjs$/;

async function bundle(source, face, pluginVersion) {
  const client = face === 'client';
  const result = await build({
    absWorkingDir: source, entryPoints: [`src/dshome/entry/${face}.mjs`],
    nodePaths: [join(repo, 'node_modules')], bundle: true, write: false, metafile: true,
    platform: client ? 'browser' : 'node', target: client ? 'es2022' : 'node22',
    charset: 'utf8', minifyWhitespace: true, legalComments: 'inline', logLevel: 'silent',
    ...(client ? {
      format: 'cjs', external: ['react'], minifySyntax: true,
      define: { __DSHOME_VERSION__: JSON.stringify(pluginVersion) },
      banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){\nconst module = { exports: {} };` },
      footer: { js: 'return module.exports;\n}});' },
    } : { format: 'esm' }),
  });
  if (result.warnings.length) throw Error(result.warnings.map(item => item.text).join('; '));
  const inputs = Object.keys(result.metafile.inputs);
  const ownEntry = `src/dshome/entry/${face}.mjs`;
  for (const input of inputs) {
    const path = resolve(source, input);
    if (path === remoteInfo || path === acorn || inside(zod, path)) continue;
    const local = relative(source, path).replaceAll('\\', '/');
    if (local === ownEntry) continue;
    // Only the client entry may compose these two independent module graphs.
    const inChat = client && chat.test(local);
    for (const edge of result.metafile.inputs[input].imports) {
      if (inChat !== chat.test(edge.path)) throw Error(`会话与工作台不得交叉引用：${local} → ${edge.path}`);
    }
    if (inChat) continue;
    const studio = local.match(/^src\/dshome\/platform\/studio\/([a-z]+)\/([a-z0-9-]+)\.mjs$/);
    if (studio) {
      const [, area, file] = studio;
      // Only the dependency-free public stage dictionary crosses the Agent boundary.
      if (area === 'agent' && file === 'stages') {
        if (result.metafile.inputs[input].imports.length) throw Error(`制作诊断词典不得引入依赖：${input}`);
        continue;
      }
      const shared = ['engine', 'portable'].includes(area) || (area === 'canvas' && file === 'index') ||
        (area === 'store' && file === 'resolve') || (area === 'scenarios' && file === 'model') || (area === 'binding' && file === 'tables') ||
        (area === 'execution' && ['contract', 'model'].includes(file));
      const allowed = client ? ['client', 'views', 'editor', 'canvas', 'scenarios'] : ['host', 'agent', 'maker', 'sources', 'store', 'execution'];
      if (!shared && !allowed.includes(area) && !(area === 'binding' && file === face)) throw Error(`未授权的 ${face} 输入：${input}`);
      const builtins = client || shared || area === 'binding' ? [] : area === 'sources' ?
        ['node:crypto', 'node:fs', 'node:fs/promises', 'node:path', 'node:zlib'] :
        (area === 'host' && ['assistant', 'assistant-state'].includes(file)) ? ['node:crypto', 'node:fs/promises', 'node:path'] : ['node:crypto'];
      for (const edge of result.metafile.inputs[input].imports) {
        if (edge.external && !builtins.includes(edge.path)) {
          throw Error(`未授权的 Studio 外部依赖：${edge.path}`);
        }
      }
      continue;
    }
    if ((client ? clientPlatform : hostPlatform).test(local)) continue;
    throw Error(`未授权的 ${face} 输入：${input}`);
  }
  const required = client
    ? ['entry/client.mjs', 'chat/index.mjs', 'chat/fold/index.mjs', 'chat/map/index.mjs',
      'platform/client.mjs', 'platform/mode-locale.mjs', 'platform/bridge.mjs',
      'platform/wire.mjs', 'platform/switch.mjs', 'platform/theme/index.mjs', 'platform/theme/palette.mjs',
      'platform/theme/styles.mjs', 'platform/theme/fish.mjs', 'platform/shared/data.mjs', 'platform/shared/guard.mjs',
      'platform/core/index.mjs', 'platform/apps/index.mjs', 'platform/ai/client.mjs', 'platform/center/index.mjs',
      'platform/modules/index.mjs', 'platform/navigation/index.mjs', 'platform/motion/effects.mjs']
    : ['entry/host.mjs', 'platform/host.mjs', 'platform/wire.mjs', 'platform/shared/data.mjs',
      'platform/shared/guard.mjs', 'platform/core/index.mjs', 'platform/apps/index.mjs', 'platform/ai/index.mjs',
      'platform/ai/llm.mjs', 'platform/ai/usage.mjs'];
  const studio = client ? ['client/index', 'views/index', 'editor/index', 'canvas/render', 'store/resolve',
    'scenarios/index', 'scenarios/session', 'binding/client']
    : ['host/index', 'agent/index', 'maker/index', 'sources/index', 'sources/xlsx', 'store/index', 'portable/index',
      'store/scenarios', 'binding/host', 'host/preflight'];
  studio.push('scenarios/model', 'binding/tables', 'agent/stages');
  required.push(...studio.map(path => `platform/studio/${path}.mjs`));
  for (const path of required) if (!inputs.includes(`src/dshome/${path}`)) throw Error(`缺少 ${face} 输入：${path}`);
  const [output] = Object.values(result.metafile.outputs);
  for (const path of studio) {
    if (!output.inputs[`src/dshome/platform/studio/${path}.mjs`]?.bytesInOutput) throw Error(`未打入 ${face}：${path}`);
  }
  const external = client ? ['react'] : ['node:crypto', 'node:child_process', 'node:fs', 'node:fs/promises', 'node:path', 'node:url', 'node:zlib'];
  if (result.outputFiles.length !== 1 || !output.imports.length || output.imports.some(item => !external.includes(item.path))) {
    throw Error(`${face} 必须是无附加文件的单脚本，仅允许外部 ${external}`);
  }
  const text = result.outputFiles[0].text;
  if (client) new Script(text, { filename: 'client.js' });
  else parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
  return text;
}

// The CLI always uses this checkout. An isolated test can supply a new source
// tree to the in-memory compiler without changing module resolution in place.
export async function assemble(source = repo) {
  if (version !== '0.25.12') throw Error('esbuild 版本应为 0.25.12');
  for (const [dependency, expected] of [[protocol, '0.2.1-rc.2'], ['zod', '4.4.3'], ['acorn', '8.15.0']]) {
    if (JSON.parse(await read(locate(`${dependency}/package.json`))).version !== expected) throw Error(`${dependency} 版本不符`);
  }
  const asset = path => read(join(repo, 'bundle/dshome', path));
  const manifest = JSON.parse(await asset('manifest.json'));
  const keys = ['name', 'version', 'description', 'private', 'type', 'license', 'engines', 'exports', 'dsh'];
  if (Object.keys(manifest).some(key => !keys.includes(key)) || manifest.name !== name ||
      manifest.type !== 'module' || manifest.engines?.dsh !== '^0.4.0-rc.1' ||
      manifest.dsh?.bundle?.patch !== './cordis.patch.yml' || manifest.dsh.client?.platform !== 'web' ||
      manifest.exports?.['.'] !== './index.js' || manifest.exports['./client'] !== './client.js') {
    throw Error('单包清单不符合精确版本、入口或无钩子约定');
  }
  const files = {
    'index.js': await bundle(source, 'host', manifest.version),
    'client.js': await bundle(source, 'client', manifest.version),
    'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n      config: {}\n`,
    'icon.svg': await asset('icon.svg'),
    'locale/en.json': await asset('locale/en.json'),
    'locale/zh.json': await asset('locale/zh.json'),
    'README.md': await read(join(repo, 'docs/DSHOME-C.md')),
    LICENSE: await read(join(repo, 'LICENSE')) + '\nZod\n' + await read(join(zod, 'LICENSE'))
      + '\nAcorn\n' + await read(join(dirname(locate('acorn/package.json')), 'LICENSE'))
      + `\n${protocol}/remote-info\n` + await read(join(dirname(locate(`${protocol}/package.json`)), 'LICENSE'))
      + '\n' + await asset('NOTICE'),
  };
  for (const locale of ['en', 'zh']) {
    const { meta } = JSON.parse(files[`locale/${locale}.json`]);
    if (!meta?.title || !meta.description) throw Error(`缺少 ${locale} 展示信息`);
  }
  if (!files['icon.svg'].startsWith('<svg ') || Buffer.byteLength(files['icon.svg']) > 256 * 1024) throw Error('图标无效');
  manifest.files = Object.keys(files);
  files['package.json'] = JSON.stringify(manifest, null, 2) + '\n';
  return files;
}

export function checksums(files) {
  return Object.fromEntries(Object.entries(files).map(([path, body]) => [path, createHash('sha256').update(body).digest('hex')]));
}

export async function checkTarget(target) {
  if (!target || !isAbsolute(target) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(target))) {
    throw Error('请指定一个尚不存在的仓外本地绝对目录。');
  }
  const out = resolve(target), parent = dirname(out);
  const blocked = ['.git', '.dsh', 'node_modules'];
  const roots = [repo, await realpath(repo), process.env.DSH_INSTALL_DIR, process.env.DSH_PROFILE_DIR, process.env.DSH_HOME];
  if (relative(parent, await realpath(parent)) || roots.some(base => base && inside(base, out))
      || out.split(sep).some(part => blocked.includes(part.toLowerCase()))
      || (process.platform === 'win32' && out.slice(3).split(sep).some(part => /[. ]$|[<>:"|?*]/.test(part)))) {
    throw Error('禁止写入源码、宿主、用户配置、依赖或重定向目录。');
  }
  const exists = await lstat(out).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (exists) throw Error('目标已存在，拒绝覆盖。');
  return out;
}

export async function publish(target, files) {
  const out = await checkTarget(target);
  const { ['package.json']: manifest, ...assets } = files;
  const expected = ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/en.json', 'locale/zh.json', 'README.md', 'LICENSE'];
  if (!manifest || Object.keys(assets).length !== expected.length || expected.some(path => !assets[path])) throw Error('分发文件清单不符');
  await mkdir(out);
  await mkdir(join(out, 'locale'));
  for (const path of expected) await writeFile(join(out, path), assets[path], { flag: 'wx' });
  await writeFile(join(out, 'package.json'), manifest, { flag: 'wx' });
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('用法：node scripts/build-dshome.mjs <尚不存在的仓外绝对目录>');
  const target = await checkTarget(process.argv[2]);
  const files = await assemble();
  const out = await publish(target, files);
  console.log(JSON.stringify({ name, out, sha256: checksums(files) }, null, 2));
}
