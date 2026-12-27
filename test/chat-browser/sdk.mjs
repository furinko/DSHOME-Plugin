// Extract rc.5's installed renderer, React chunks and CSS in memory. The
// Electron subprocess runs as Node and never starts the desktop or a server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { compileFunction } from 'node:vm';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
assert.equal(sdk('./package.json').version, '0.4.0-rc.1');
const read = file => readFileSync(file, 'utf8');
const ui = name => sdk.resolve(`@deepseek-ai/dsh-client-ui-${name}/client`);
const base = dirname(ui('react'));
const scripts = ['rolldown-runtime', 'react', 'react-jsx-runtime', 'react-dom', 'react-dom-client']
  .map(name => read(join(base, `client.${name}.js`)));
scripts.push(read(ui('slots')), read(ui('renderer')));
const cordis = sdk.resolve('@deepseek-ai/cordis');
const cosmokit = createRequire(cordis).resolve('@deepseek-ai/cosmokit');
const classes = {}, css = [];
for (const name of ['primitives', 'conversation', 'chat']) {
  const source = read(ui(name));
  const load = unit => {
    for (const sheet of Object.values(unit.meta?.()?.stylesheets ?? {})) {
      css.push(typeof sheet.text === 'function' ? sheet.text({ asset: () => '' }) : sheet.text);
    }
  };
  compileFunction(source, ['window'])({ __ModuleLoader__: { load } });
  for (const [, key, map] of source.matchAll(/(ConversationRoot|ChatView|TurnNavigator|ReasoningRow)_module_css_default=(\{[^}]+\})/g)) {
    classes[key] = JSON.parse(map.replaceAll('`', '"'));
  }
}
assert.equal(Object.keys(classes).length, 4);
assert.ok(css.length > 0);
process.stdout.write(JSON.stringify({ scripts, cordis: read(cordis), cosmokit: read(cosmokit), classes, css: css.join('\n') }));
