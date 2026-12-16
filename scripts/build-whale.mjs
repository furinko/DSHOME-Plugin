// Standalone native bundle. Never run the whole-window build or read its outputs.
import { build } from 'esbuild';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const [target, ...extra] = process.argv.slice(2);
if (!target || extra.length || !isAbsolute(target) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(target))) {
  throw Error('用法：node scripts/build-whale.mjs <不存在的本地绝对目录>');
}
const out = resolve(target);
const existing = await lstat(out).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (existing) throw Error('目标已存在，拒绝覆盖。请选择新目录。');

const read = name => readFile(join(root, name), 'utf8');
const manifest = JSON.parse(await read('whale-native/manifest.json'));
const { name } = manifest;
const protocol = '@deepseek-ai/dsh-typert-protocol';
const localPath = spec => relative(root, fileURLToPath(import.meta.resolve(spec))).replaceAll('\\', '/');
const remoteInfo = localPath(`${protocol}/remote-info`);
const zod = localPath('zod/package.json').slice(0, -'package.json'.length);

async function bundle(face) {
  const client = face === 'client';
  const entry = `whale-native/${face}.mjs`;
  const result = await build({
    absWorkingDir: root, entryPoints: [entry], bundle: true, write: false, metafile: true,
    platform: client ? 'browser' : 'node', target: client ? 'es2022' : 'node22',
    charset: 'utf8', minifyWhitespace: true, legalComments: 'inline',
    ...(client ? {
      format: 'cjs', external: ['react'], minifySyntax: true,
      // This local CommonJS module is created only by the DSH loader's lazy factory.
      banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){\nconst module = { exports: {} };` },
      footer: { js: 'return module.exports;\n}});' },
    } : { format: 'esm' }),
  });
  // Do not drag in the old shell, the Cordis-dependent protocol root or another client runtime.
  for (const source of Object.keys(result.metafile.inputs)) {
    if (source !== entry && !source.startsWith('src/whale/') && source !== remoteInfo && !source.startsWith(zod)) {
      throw Error(`非鲸鱼构建依赖：${source}`);
    }
  }
  const [output] = Object.values(result.metafile.outputs);
  if (result.outputFiles.length !== 1 || output.imports.some(item => item.path !== (client ? 'react' : 'node:crypto'))) {
    throw Error(`${face} 构建包含未声明的运行时依赖或附加文件`);
  }
  const text = result.outputFiles[0].text;
  if (client) new Script(text, { filename: 'client.js' });
  return text;
}

const files = {
  'index.js': await bundle('host'),
  'client.js': await bundle('client'),
  'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n      config: {}\n`,
  'icon.svg': await read('whale-native/icon.svg'),
  'locale/en.json': await read('whale-native/locale/en.json'),
  'locale/zh.json': await read('whale-native/locale/zh.json'),
  'README.md': await read('docs/WHALE.md'),
  LICENSE: await read('LICENSE') + '\nZod\n' + await read(zod + 'LICENSE')
    + `\n${protocol}/remote-info\n` + await read(join(dirname(localPath(`${protocol}/package.json`)), 'LICENSE')),
};
manifest.files = Object.keys(files);
// Build fully in memory, reserve the target exclusively, publish its manifest last.
// Never remove a partial directory or recurse into a pre-existing one.
await mkdir(out);
await mkdir(join(out, 'locale'));
for (const [path, body] of Object.entries(files)) await writeFile(join(out, path), body, { flag: 'wx' });
await writeFile(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(`Built ${name}@${manifest.version} (${manifest.files.length + 1} files): ${out}`);
