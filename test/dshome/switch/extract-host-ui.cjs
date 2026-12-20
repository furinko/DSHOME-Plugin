// Extract the installed rc.4 sidebar + theme compiled CSS and the bundled
// Montserrat 400/500 fonts for the real-browser r3 brand probe. Runs under
// Electron-as-node when the SDK lives inside app.asar, or plain Node for an
// unpacked SDK. Read-only; writes one JSON document to stdout.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const sdk = process.argv[2] || process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!sdk) throw new Error('rc.4 SDK path required');
const req = createRequire(path.join(sdk, 'package.json'));
const packages = ['@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-theme'];
const sheets = [];
const seen = new Set();
for (const name of packages) {
  const file = req.resolve(`${name}/client`);
  const code = fs.readFileSync(file, 'utf8');
  const records = [];
  vm.compileFunction(code, ['window'], { filename: file })({ __ModuleLoader__: { load: record => records.push(record) } });
  for (const record of records) {
    let meta;
    try { meta = typeof record.meta === 'function' ? record.meta() : undefined; } catch { meta = undefined; }
    const list = meta?.stylesheets;
    if (!list) continue;
    for (const [key, value] of Object.entries(list)) {
      const marker = `${name} :: ${key}`;
      if (seen.has(marker)) continue;
      seen.add(marker);
      const text = typeof value.text === 'function'
        ? value.text({ asset: asset => `data:image/png;base64,${Buffer.from(asset).toString('base64')}` })
        : String(value.text ?? value);
      if (typeof text !== 'string' || !text.length) throw new Error(`empty compiled stylesheet: ${marker}`);
      sheets.push({ package: name, key, text });
    }
  }
}

function findFont(name) {
  const client = req.resolve('@deepseek-ai/dsh-client-ui-theme/client');
  const candidates = [];
  for (const base of [path.dirname(client), path.resolve(path.dirname(client), '..'), path.resolve(path.dirname(client), '../..')]) {
    candidates.push(path.join(base, 'src/styles', name), path.join(base, 'styles', name), path.join(base, name));
  }
  for (const candidate of candidates) if (fs.existsSync(candidate)) return fs.readFileSync(candidate).toString('base64');
  return null;
}
const fonts = { regular: findFont('montserrat-regular.woff2'), medium: findFont('montserrat-medium.woff2') };
if (!fonts.regular || !fonts.medium) throw new Error('bundled Montserrat 400/500 fonts not found in the installed theme package');
const result = { packages, sheets, fonts };
process.stdout.write(`__RC4_HOST_UI_JSON__\n${JSON.stringify(result)}\n__RC4_HOST_UI_END__`);
