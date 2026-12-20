// Node-side loader for the rc.4 compiled CSS used by the Chromium probe.
// It prefers an explicit DSH_MERGE_RC4_CSS_FILE, then extracts from the
// installed SDK through Electron-as-node when the SDK path lives in app.asar.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extractor = join(here, 'extract-rc4-css.cjs');

export function sdkAvailability() {
  const explicit = process.env.DSH_MERGE_RC4_CSS_FILE;
  if (explicit && existsSync(explicit)) return { ok: true, explicit };
  const sdk = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
  if (!sdk) return { ok: false, reason: 'set DSH_SDK_ROOT / DSH_INSTALL_DIR (rc.4) or DSH_MERGE_RC4_CSS_FILE' };
  const asar = /[\\/]app\.asar[\\/]/.test(sdk);
  const executable = asar ? (process.env.DSH_NODE_EXECUTABLE || '') : process.execPath;
  if (!executable) return { ok: false, reason: 'set DSH_NODE_EXECUTABLE so the asar SDK can be read with Electron-as-node' };
  if (existsSync(executable) === false) return { ok: false, reason: `executable not found: ${executable}` };
  return { ok: true, sdk, executable, asar };
}

export function extractRc4Css() {
  const availability = sdkAvailability();
  if (!availability.ok) throw new Error(availability.reason);
  if (availability.explicit) return readFileSync(availability.explicit, 'utf8');
  const result = spawnSync(availability.executable, [extractor, availability.sdk], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`rc.4 CSS extraction failed (${result.status}): ${String(result.stderr).slice(-1200)}`);
  const text = result.stdout;
  const match = /__RC4_CSS_JSON__\r?\n([\s\S]*?)\r?\n__RC4_CSS_END__/.exec(text);
  if (!match) throw new Error(`rc.4 CSS extraction produced no JSON marker: ${text.slice(0, 300)}`);
  const parsed = JSON.parse(match[1]);
  if (!parsed.css || parsed.stylesheets < 20) throw new Error('rc.4 CSS extraction looks incomplete');
  return parsed.css;
}

export const sdkRootForTest = () => sdkAvailability();
export const repoRoot = resolve(here, '../../../');
