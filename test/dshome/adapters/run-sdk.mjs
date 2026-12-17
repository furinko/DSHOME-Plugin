// Run from the isolated candidate: node test/dshome/adapters/run-sdk.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = process.env.DSH_INSTALL_DIR || process.env.DSH_SDK_ROOT;
if (!root) throw Error('Set DSH_INSTALL_DIR to the installed DSH SDK');
const executable = /[\\/]app\.asar[\\/]/.test(root) ? process.env.DSH_NODE_EXECUTABLE : process.execPath;
if (!executable) throw Error('ASAR SDK needs DSH_NODE_EXECUTABLE');
const path = fileURLToPath(new URL('./integration.mjs', import.meta.url));
const { error, status } = spawnSync(executable, [path], {
  stdio: 'inherit', windowsHide: true, timeout: 90000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_SDK_ROOT: root },
});
if (error) throw error;
process.exitCode = status ?? 1;
