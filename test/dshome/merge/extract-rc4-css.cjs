// Extract the installed rc.4 packages' real compiled CSS (the `meta().stylesheets`
// text functions shipped in each client bundle) for the isomorphic Chromium
// probe. Runs under Electron-as-node when the SDK lives inside app.asar, or
// under plain Node when DSH_SDK_ROOT points at an unpacked SDK.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const sdk = process.argv[2] || process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!sdk) throw new Error('rc.4 SDK path required');
const out = process.argv[3];
const req = createRequire(path.join(sdk, 'package.json'));
const packages = [
  '@deepseek-ai/dsh-client-ui-chat',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-conversation',
];
const chunks = [];
const seen = new Set();
for (const name of packages) {
  const file = req.resolve(`${name}/client`);
  const code = fs.readFileSync(file, 'utf8');
  const records = [];
  vm.compileFunction(code, ['window'], { filename: file })({ __ModuleLoader__: { load: record => records.push(record) } });
  for (const record of records) {
    let meta;
    try { meta = typeof record.meta === 'function' ? record.meta() : undefined; } catch (_error) { meta = undefined; }
    const sheets = meta?.stylesheets;
    if (!sheets) continue;
    for (const [key, value] of Object.entries(sheets)) {
      const marker = `${name} :: ${key}`;
      if (seen.has(marker)) continue;
      seen.add(marker);
      const text = typeof value.text === 'function'
        ? value.text({ asset: asset => `data:image/png;base64,${Buffer.from(asset).toString('base64')}` })
        : String(value.text ?? value);
      if (typeof text !== 'string' || !text.length) throw new Error(`empty compiled stylesheet: ${marker}`);
      chunks.push(`/* ${marker} */\n${text}`);
    }
  }
}
const result = { packages, stylesheets: chunks.length, css: chunks.join('\n') };
if (out) {
  fs.writeFileSync(out, result.css, 'utf8');
  process.stdout.write(JSON.stringify({ out, packages, stylesheets: result.stylesheets, bytes: Buffer.byteLength(result.css) }));
} else {
  process.stdout.write(`__RC4_CSS_JSON__\n${JSON.stringify(result)}\n__RC4_CSS_END__`);
}
