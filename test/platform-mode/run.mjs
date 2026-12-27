// Node 24: node test/platform-mode/run.mjs <audited TEMP package>
// Pass --sdk to run the DSH 0.4.0-rc.1 SDK preflight only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { DSH_NODE_EXECUTABLE: exe, DSH_INSTALL_DIR: sdk } = process.env;
assert.ok(exe && sdk && /[\\/]app\.asar[\\/]/.test(sdk), 'Requires the installed Desktop runtime');
assert.equal(process.argv.length, 3, 'Pass one audited TEMP build or --sdk');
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
      assert.equal(manifest.engines.dsh, '^0.4.0-rc.1');
      console.log('candidate', manifest.version);
    }
    console.log(name, createHash('sha256').update(bytes).digest('hex'));
  }
}
const cwd = await mkdtemp(join(temp, 'whale-mode-'));
try {
  const script = fileURLToPath(new URL('./sdk.mjs', import.meta.url));
  await mkdir(join(cwd, 'data'));
  const phases = bundle === '--sdk' ? ['preflight'] : ['fresh', 'reopen'];
  for (const phase of phases) {
    const child = spawnSync(exe, [script, bundle, phase], { cwd, timeout: 30000, stdio: 'inherit', windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, TEMP: cwd, TMP: cwd, DSH_INSTALL_DIR: sdk, ELECTRON_RUN_AS_NODE: '1' } });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, `${phase}: SDK worker failed (${child.signal ?? 'exit ' + child.status})`);
    assert.equal(await readFile(join(cwd, phase + '.ok'), 'utf8'), String(child.pid), 'early exit');
  }
  if (bundle !== '--sdk') console.log('PASS isolated SDK & packed callbacks. Synthetic input, no rendered UI.');
} finally {
  const target = await realpath(cwd);
  assert.equal(target, cwd); assert.equal(dirname(target), temp);
  assert.match(basename(target), /^whale-mode-[A-Za-z0-9]{6}$/);
  await rm(target, { recursive: true });
}
