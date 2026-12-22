// node test/platform-acceptance/run.mjs <audited TEMP candidate> <audited TEMP preview.30>
// Never install either bundle. Each phase gets a NEW Electron-as-Node process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const temp = await realpath(tmpdir());
const { DSH_NODE_EXECUTABLE: executable, DSH_INSTALL_DIR: sdk } = process.env;
assert.ok(executable && sdk && /[\\/]app\.asar[\\/]/.test(sdk), 'Requires the installed Desktop runtime');
assert.equal(process.argv.length, 4, 'Pass candidate and preview.30 package directories explicitly');
async function check(dir, base) {
  const root = await realpath(dir), rel = relative(temp, root);
  assert.ok(rel && !isAbsolute(rel) && !rel.split(sep).includes('..'), 'Use audited TEMP builds only');
  for (const file of ['package.json', 'index.js', 'client.js']) assert.equal(await realpath(join(root, file)), join(root, file));
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'dshome-plugin');
  assert.equal(manifest.engines.dsh, '0.3.0-rc.4');
  if (base) assert.equal(manifest.version, '0.5.0-preview.30-novel.1');
  const digest = async name => createHash('sha256').update(await readFile(join(root, name))).digest('hex');
  const host = await digest('index.js'), client = await digest('client.js');
  if (base) {
    assert.equal(host, '89fc251c3a917a7c2d4ad8faae265a2c367cd1aedccea2aa905efd595b2c69ed');
    assert.equal(client, '1aa1a2f2f0838f2ed14616a3768f40d9d8ae38f1ef353b84496e1491799bdb71');
  }
  console.log(base ? 'baseline' : 'candidate', manifest.version, { host, client });
  return root;
}
const candidate = await check(process.argv[2], false), baseline = await check(process.argv[3], true);
const work = await mkdtemp(join(temp, 'whale-acceptance-'));
const worker = fileURLToPath(new URL('./phase.mjs', import.meta.url));
try {
  for (const [phase, bundle] of [['seed', baseline], ['write', candidate], ['rollback', baseline], ['reopen', candidate]]) {
    const child = spawnSync(executable, [worker, phase, bundle, work], {
      cwd: work, windowsHide: true, timeout: 30000, stdio: 'inherit',
      env: { SystemRoot: process.env.SystemRoot, TEMP: work, TMP: work,
        ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: sdk },
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, `${phase}: child failed, signal=${child.signal}`);
    assert.equal(await readFile(join(work, phase + '.ok'), 'utf8'), String(child.pid), `${phase}: child exited early`);
  }
} finally {
  const target = await realpath(work);
  assert.equal(target, work); assert.equal(dirname(target), temp);
  assert.match(basename(target), /^whale-acceptance-[A-Za-z0-9]{6}$/);
  await rm(target, { recursive: true });
}
console.log('PASS: isolated SDK, synthetic input/transport/provider. Not a live Desktop, network or model test.');
