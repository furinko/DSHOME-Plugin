// Node 24: node test/platform-mode/run.mjs <audited TEMP package> [audited preview.31 directory]
// Replace the first argument with --sdk to preflight rc.4 (and optionally seed from 31) only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { DSH_NODE_EXECUTABLE: exe, DSH_INSTALL_DIR: sdk } = process.env;
assert.ok(exe && sdk && /[\\/]app\.asar[\\/]/.test(sdk), 'Requires the installed Desktop runtime');
assert.ok([3, 4].includes(process.argv.length), 'Pass one audited TEMP build or --sdk, optionally followed by preview.31');
const temp = await realpath(tmpdir());
const bundle = process.argv[2] === '--sdk' ? '--sdk' : await realpath(process.argv[2]);
if (bundle !== '--sdk') {
  const rel = relative(temp, bundle);
  assert.ok(rel && !isAbsolute(rel) && !rel.split(sep).includes('..'), 'Use a TEMP build, not a live install');
  for (const name of ['package.json', 'client.js', 'index.js']) {
    const path = join(bundle, name);
    assert.equal(await realpath(path), path);
    const bytes = await readFile(path);
    if (name === 'package.json') {
      const manifest = JSON.parse(bytes);
      assert.equal(manifest.name, 'dshome-plugin');
      assert.equal(manifest.engines.dsh, '0.3.0-rc.4');
      console.log('candidate', manifest.version);
    }
    console.log(name, createHash('sha256').update(bytes).digest('hex'));
  }
}
const cwd = await mkdtemp(join(temp, 'whale-mode-'));
try {
  const script = fileURLToPath(new URL('./sdk.mjs', import.meta.url));
  const previous = join(cwd, 'preview31');
  if (process.argv[3]) {
    await mkdir(previous);
    // Only these published bytes may be copied. Never load a module from the live directory.
    for (const [name, expected] of Object.entries({
      'package.json': 'bd528ea1d909bd2801bc52dfb2916f986f2f756f71c1c78b506cae2fbb07a149',
      'index.js': 'e93252eb03c7fbff45b377aec13f9b26144d64ec895341b09f4fd770c8480005',
      'client.js': '74fa6b532b560109450c4d635ea0b6c898a02fc27a1140a3123541a741dff36e',
    })) {
      const bytes = await readFile(join(process.argv[3], name));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `not audited preview.31: ${name}`);
      await writeFile(join(previous, name), bytes, { flag: 'wx' });
    }
  }
  await mkdir(join(cwd, 'data'));
  const phases = bundle === '--sdk' ? [process.argv[3] ? 'seed' : 'preflight']
    : process.argv[3] ? ['seed', 'write', 'rollback', 'reopen'] : ['fresh', 'reopen'];
  for (const phase of phases) {
    const pkg = ['seed', 'rollback'].includes(phase) ? previous : bundle;
    const child = spawnSync(exe, [script, pkg, phase], { cwd, timeout: 30000, stdio: 'inherit', windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, TEMP: cwd, TMP: cwd, DSH_INSTALL_DIR: sdk, ELECTRON_RUN_AS_NODE: '1' } });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, `${phase}: SDK worker failed (${child.signal ?? 'exit ' + child.status})`);
    assert.equal(await readFile(join(cwd, phase + '.ok'), 'utf8'), String(child.pid), 'early exit');
  }
  if (bundle !== '--sdk') console.log('PASS isolated SDK & packed callbacks + source sessions. Synthetic input, no rendered UI.');
} finally {
  const target = await realpath(cwd);
  assert.equal(target, cwd); assert.equal(dirname(target), temp);
  assert.match(basename(target), /^whale-mode-[A-Za-z0-9]{6}$/);
  await rm(target, { recursive: true });
}
