// From the source root: node test/dshome/data/run-sdk.mjs
// Use only the installation SDK. Electron's Node mode can resolve ASAR modules.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!root) throw Error('Set DSH_SDK_ROOT or DSH_INSTALL_DIR to the installed @deepseek-ai/dsh SDK.');
const asar = /[\\/]app\.asar[\\/]/.test(root);
const executable = asar ? process.env.DSH_NODE_EXECUTABLE : process.execPath;
if (!executable) throw Error('ASAR SDK needs DSH_NODE_EXECUTABLE.');
const { error, status } = spawnSync(executable, [fileURLToPath(new URL('./integration.mjs', import.meta.url))], {
  stdio: 'inherit', windowsHide: true, timeout: 90000,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_SDK_ROOT: root },
});
if (error) throw error;
process.exitCode = status ?? 1;
