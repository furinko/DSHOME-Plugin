// Extract the installed SDK's renderer React chunks in memory. The harness
// never starts the desktop, a server or a profile; it only resolves the
// installed client packages (rc.2 environment). No version is hard-coded here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const read = file => readFileSync(file, 'utf8');
const ui = name => sdk.resolve(`@deepseek-ai/dsh-client-ui-${name}/client`);
const base = dirname(ui('react'));
const scripts = ['rolldown-runtime', 'react', 'react-jsx-runtime', 'react-dom', 'react-dom-client']
  .map(name => read(join(base, `client.${name}.js`)));
assert.ok(scripts.every(text => text.includes('__ModuleLoader__')), 'React chunks come from the installed SDK');
process.stdout.write(JSON.stringify({ version: sdk('./package.json').version, scripts }));
