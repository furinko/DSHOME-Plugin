// Node-side loader for the rc.4 host sidebar/theme CSS used by the r3 brand
// browser probe. Mirrors merge/rc4-css.mjs: explicit cached JSON first, then
// Electron-as-node against the installed SDK. Read-only.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extractor = join(here, 'extract-host-ui.cjs');

export function hostUiAvailability() {
  const explicit = process.env.DSHOME_R3_HOST_UI_JSON;
  if (explicit && existsSync(explicit)) return { ok: true, explicit };
  const sdk = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
  if (!sdk) return { ok: false, reason: 'set DSH_SDK_ROOT / DSH_INSTALL_DIR (rc.4) or DSHOME_R3_HOST_UI_JSON' };
  const asar = /[\\/]app\.asar[\\/]/.test(sdk);
  const executable = asar ? (process.env.DSH_NODE_EXECUTABLE || '') : process.execPath;
  if (!executable) return { ok: false, reason: 'set DSH_NODE_EXECUTABLE so the asar SDK can be read with Electron-as-node' };
  if (!existsSync(executable)) return { ok: false, reason: `executable not found: ${executable}` };
  return { ok: true, sdk, executable, asar };
}

export function extractHostUi() {
  const availability = hostUiAvailability();
  if (!availability.ok) throw new Error(availability.reason);
  if (availability.explicit) return JSON.parse(readFileSync(availability.explicit, 'utf8'));
  const result = spawnSync(availability.executable, [extractor, availability.sdk], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`rc.4 host UI extraction failed (${result.status}): ${String(result.stderr).slice(-1200)}`);
  const match = /__RC4_HOST_UI_JSON__\r?\n([\s\S]*?)\r?\n__RC4_HOST_UI_END__/.exec(result.stdout);
  if (!match) throw new Error(`rc.4 host UI extraction produced no JSON marker: ${String(result.stdout).slice(0, 300)}`);
  const parsed = JSON.parse(match[1]);
  if (!parsed.sheets?.some(sheet => sheet.key.endsWith('SidebarRoot.module.css'))) throw new Error('rc.4 host UI extraction is missing the sidebar stylesheet');
  if (!parsed.fonts?.regular || !parsed.fonts?.medium) throw new Error('rc.4 host UI extraction is missing Montserrat 400/500');
  return parsed;
}
