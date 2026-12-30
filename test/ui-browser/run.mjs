// Isolated real-browser UI consistency audit for DSHOME Studio/Center.
// A synthetic in-memory Host API and synthetic boards feed the real client
// components (built from --source) inside headless Edge with the installed
// SDK's React. No profile, user data, desktop process or network is touched.
//
// Usage:
//   Set DSH_INSTALL_DIR (installed DSH SDK, e.g. <install>/resources/app.asar/dsh)
//   and DSH_NODE_EXECUTABLE (that installation's runtime/executable) first, then:
//   node test/ui-browser/run.mjs --source <repo> --out <dir> [--expect-fixed] [--only studio|center]
// Optional DSH_TEST_BROWSER selects a Chromium executable (default: installed Edge).
// No installation path is defaulted or hard-coded; Playwright and esbuild come
// from the repository's node_modules.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { assemble } from '../../scripts/build-dshome.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const args = process.argv.slice(2);
const option = (name, fallback = undefined) => {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? '') : fallback;
};
const flag = name => args.includes(name);
const source = resolve(option('--source', repo));
const outDir = resolve(option('--out', join(process.env.TEMP || '/tmp', 'dshome-ui-audit')));
const expectFixed = flag('--expect-fixed');
const only = option('--only', '');
const widths = [1600, 1024];
const themes = ['light', 'dark'];
const { DSH_INSTALL_DIR, DSH_NODE_EXECUTABLE } = process.env;
assert.ok(DSH_INSTALL_DIR && DSH_NODE_EXECUTABLE, 'Set DSH_INSTALL_DIR (ASAR install: .../resources/app.asar/dsh) and DSH_NODE_EXECUTABLE to the installed DSH SDK and its runtime.');
const sdk = spawnSync(DSH_NODE_EXECUTABLE, [join(here, 'sdk.mjs')], {
  windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR },
});
if (sdk.error) throw sdk.error;
assert.equal(sdk.status, 0, sdk.stderr || 'SDK extraction failed');
const { version: sdkVersion, scripts } = JSON.parse(sdk.stdout);

// The shipped plugin bundle is rebuilt from the same source tree under test.
// It is not deployed; this only proves the audited tree still assembles.
const shipped = await assemble(source);
const shippedMarker = { '收起全部视图': shipped['client.js'].includes('收起全部视图') };

const uiBundle = await build({
  absWorkingDir: source, entryPoints: [join(source, 'test/ui-browser/entry.mjs')], bundle: true, write: false,
  platform: 'browser', target: 'es2022', format: 'cjs', external: ['react'], charset: 'utf8',
  nodePaths: [join(repo, 'node_modules')], logLevel: 'silent', minify: false,
});
assert.equal(uiBundle.outputFiles.length, 1);
const bundleCode = uiBundle.outputFiles[0].text;
const { tokens } = await import(pathToFileURL(join(source, 'src/dshome/platform/theme/palette.mjs')).href);

const stateTokens = {
  light: {
    '--dsw-alias-state-error-primary': '#cf2447', '--dsw-alias-state-warn-primary': '#b45309',
    '--dsw-alias-state-success-primary': '#2f9e6e', '--dsw-alias-state-warn-tertiary': '#fbf0dc',
    '--dsw-alias-state-success-tertiary': '#e3f4ec', '--dsw-alias-state-error-tertiary': '#fbe6ea',
  },
  dark: {
    '--dsw-alias-state-error-primary': '#ff7b93', '--dsw-alias-state-warn-primary': '#f0a54a',
    '--dsw-alias-state-success-primary': '#56c596', '--dsw-alias-state-warn-tertiary': '#3a2c16',
    '--dsw-alias-state-success-tertiary': '#15352a', '--dsw-alias-state-error-tertiary': '#3d1d27',
  },
};
function tokenCss(theme) {
  const vars = Object.entries(tokens).map(([key, value]) => `${key}:${value[theme]}`).join(';');
  const extra = Object.entries(stateTokens[theme]).map(([key, value]) => `${key}:${value}`).join(';');
  return `:root{${vars};${extra}}
    html,body{margin:0;height:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
      font:14px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif}
    #mount{height:100vh;width:100vw;display:flex;min-width:0;overflow:hidden}`;
}

async function scenePage(browser, width, height, theme) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body><div id="mount"></div></body></html>' })
    : route.abort());
  await page.goto('http://localhost/');
  await page.addStyleTag({ content: tokenCss(theme) });
  await page.evaluate(() => {
    window.__uiModules = new Map();
    window.__ModuleLoader__ = { load(unit) {
      const id = unit.chunk ? './' + unit.chunk : unit.id;
      window.__uiModules.set(id, unit);
      window.__uiModules.set(id + '/client', unit);
    } };
  });
  for (const content of scripts) await page.addScriptTag({ content });
  await page.evaluate(() => {
    const chunks = window.__uiModules, modules = new Map();
    function require(id) {
      if (!modules.has(id)) {
        const unit = chunks.get(id);
        if (!unit) throw new Error('missing SDK module ' + id);
        modules.set(id, unit.factory(require));
      }
      return modules.get(id);
    }
    for (const name of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']) {
      modules.set(name, require('./client.' + name.replaceAll('/', '-') + '.js'));
    }
    window.__require = require;
    window.__React = modules.get('react');
    window.__ReactDOM = modules.get('react-dom');
    window.__ReactDOMClient = modules.get('react-dom/client');
  });
  await page.addScriptTag({ content:
    '(function(){const module={exports:{}};const exports=module.exports;' +
    '(function(require,module,exports){' + bundleCode + '\n})(window.__require,module,module.exports);' +
    'window.__ui=module.exports;})();' });
  return { page, errors };
}

async function mountStudio(page, assistantMode = 'resolved') {
  await page.evaluate(async (assistantMode) => {
    const ui = window.__ui, React = window.__React, { createRoot } = window.__ReactDOMClient;
    const f = ui.fixture;
    const board = f.demoBoard(), tasks = f.demoTasks(), snap = f.demoAssistantSnapshot();
    const api = {
      t: (key, fallback) => ui.studioZh['studio' + key] ?? fallback ?? key,
      subscribe() { return () => {}; },
      setDirty() {},
      available() { return true; },
      async ai() { return { models: [{ provider: 'fixture', model: 'demo-1', name: '演示模型' }] }; },
      async studio(req) {
        if (req.action === 'assistantOpen' || req.action === 'assistantGet') {
          if (assistantMode === 'pending') return new Promise(() => {});
          if (assistantMode === 'reject') throw new Error('no host session');
          return structuredClone(snap);
        }
        switch (req.action) {
          case 'list': return { boards: [{ id: board.id, name: board.name, project: board.project, revision: board.revision, archived: false }] };
          case 'get': return structuredClone(board);
          case 'history': return { boards: [] };
          case 'scenarios': return { scenarios: [] };
          case 'taskList': return structuredClone(tasks);
          case 'taskGet': return {
            ok: true, boardId: board.id, boardRevision: board.revision, archived: false, halted: false, budget: tasks.budget,
            task: { ...structuredClone(tasks.tasks[0]), goalSnapshot: '阅读所选合同并输出审阅报告草稿。', runs: [], drafts: [], proposals: [], approvals: [] },
          };
          case 'assistantProjects': return { version: 0, items: [] };
          case 'edit': return structuredClone({ ...board, revision: board.revision + 1 });
          default: return { ok: true };
        }
      },
    };
    const hostBridge = {
      sessions: {
        list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
        retain: () => ({ ready: Promise.resolve(), release() {} }),
      },
      openSession() { return null; },
    };
    const Studio = ui.createStudio(React);
    const root = createRoot(document.getElementById('mount'));
    root.render(React.createElement(Studio, {
      api, state: {}, locale: 'zh', active: true, initialMode: 'open', initialBoardId: board.id,
      navigationKey: 0, reloadEpoch: 0, hostBridge,
    }));
    window.__app = { root, api, board };
  }, assistantMode);
}

async function mountCenter(page) {
  await page.evaluate(async () => {
    const ui = window.__ui, React = window.__React, { createRoot } = window.__ReactDOMClient;
    const app = ui.templates()[0];
    let state = ui.applyCommand(ui.emptyState(), { type: 'create', app });
    const api = {
      t: (_key, fallback) => fallback,
      async load() { return state; },
      async dispatch(command) { state = ui.applyCommand(state, command); return state; },
      subscribe() { return () => {}; },
      async studio() { return { boards: [] }; },
    };
    const session = ui.centerSession(api);
    await session.reload();
    session.update({ home: true, group: 'Home', query: '', sheet: null });
    function StudioStub() { return null; }
    const Center = ui.createCenter(React, StudioStub);
    const localeSnap = { active: 'zh' };
    const host = { publish() {}, leave() { return true; } };
    const root = createRoot(document.getElementById('mount'));
    root.render(React.createElement(Center, {
      api, navigation: host, subscribeLocale: () => () => {}, locale: () => localeSnap, hostBridge: {},
    }));
    window.__center = { session, api };
  });
}

const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

const readSwitcher = page => page.evaluate(() => {
  const button = document.querySelector('[data-assistant-session-switcher-toggle]');
  const id = button?.getAttribute('aria-controls');
  const target = id ? document.getElementById(id) : null;
  return {
    present: !!button,
    text: button ? button.textContent.trim() : '',
    disabled: button?.disabled === true,
    expanded: button?.getAttribute('aria-expanded') ?? null,
    controls: id,
    targetExists: !!target,
    targetHidden: !!target && (target.hidden || target.getClientRects().length === 0),
    targetEmpty: !!target && target.children.length === 0 && (target.textContent || '').trim() === '',
  };
});

// Session switcher without a bound session yet: pending open request (loading)
// and failed open (no session). Its aria-controls must resolve to the hidden
// empty container kept under the drawer, never to a missing id.
async function runAssistantSwitcherState(browser, width, height, theme, shotsDir, measurements, mode, key, shotName) {
  const { page, errors } = await scenePage(browser, width, height, theme);
  try {
    await mountStudio(page, mode);
    await page.waitForSelector('[data-assistant-toggle]');
    await page.locator('[data-assistant-toggle]').click();
    await page.waitForSelector('[data-assistant-session-switcher-toggle]');
    if (mode === 'reject') await page.waitForSelector('[data-assistant-error]');
    await frames(page);
    await page.screenshot({ path: join(shotsDir, shotName + '.png') });
    measurements.push({ scene: 'studio', width, theme, key, value: await readSwitcher(page) });
    measurements.push({ scene: 'studio', width, theme, key: key + 'Errors', value: errors.slice() });
    assert.deepEqual(errors, [], `studio ${key} page errors`);
  } finally {
    await page.close();
  }
}

async function runStudio(browser, width, height, theme, shotsDir, measurements) {
  const { page, errors } = await scenePage(browser, width, height, theme);
  const shot = async name => {
    await frames(page);
    await page.screenshot({ path: join(shotsDir, name + '.png') });
  };
  const record = (key, value) => { measurements.push({ scene: 'studio', width, theme, key, value }); };
  try {
    await mountStudio(page);
    await page.waitForSelector('[data-desk-hero]');
    await page.waitForSelector('.wsv-card');
    await frames(page);
    await shot('01-studio-desk-default');

    record('viewToolbarInitial', await page.evaluate(() => [...document.querySelectorAll('.wsv-viewtools button')].map(button => ({
      text: button.textContent.trim(), aria: button.getAttribute('aria-label'), title: button.getAttribute('title'),
      controls: button.getAttribute('aria-controls'),
      controlsTarget: !!(button.getAttribute('aria-controls') && document.getElementById(button.getAttribute('aria-controls'))),
      disabled: button.disabled,
    }))));
    record('foldInitial', await page.evaluate(() => [...document.querySelectorAll('[data-view-collapse]')].map(button => ({
      key: button.getAttribute('data-view-collapse'), expanded: button.getAttribute('aria-expanded'),
      controls: button.getAttribute('aria-controls'),
      targetExists: !!(button.getAttribute('aria-controls') && document.getElementById(button.getAttribute('aria-controls'))),
      glyph: button.textContent.trim(), title: button.getAttribute('title'), aria: button.getAttribute('aria-label'),
    }))));

    // Project panel disclosure: addressed body target and retained toggle state.
    const projectToggle = page.locator('[data-project-toggle]');
    record('projectClosed', await projectToggle.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetExists: !!target, targetHidden: !!target && target.getClientRects().length === 0 };
    }));
    await projectToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-project-toggle]')?.getAttribute('aria-expanded') === 'true');
    await frames(page);
    record('projectOpen', await projectToggle.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    await projectToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-project-toggle]')?.getAttribute('aria-expanded') === 'false');

    // Collapse all, then inspect hidden region, focusable elements and Tab traversal.
    await page.locator('.wsv-viewtools button').first().click();
    await page.waitForFunction(() => {
      const folds = [...document.querySelectorAll('[data-view-collapse]')];
      return folds.length > 0 && folds.every(button => button.getAttribute('aria-expanded') === 'false');
    });
    await frames(page);
    await shot('02-studio-desk-collapsed');
    record('afterCollapseAll', await page.evaluate(() => {
      const focusable = el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert]');
      const selector = 'a[href],button,input,select,textarea,summary,[tabindex]';
      const folds = [...document.querySelectorAll('[data-view-collapse]')];
      const targets = folds.map(button => button.getAttribute('aria-controls')).filter(Boolean).map(id => document.getElementById(id)).filter(Boolean);
      return {
        expanded: folds.map(button => button.getAttribute('aria-expanded')),
        missingTargets: folds.filter(button => { const id = button.getAttribute('aria-controls'); return !id || !document.getElementById(id); }).length,
        targetsHidden: targets.filter(target => target.hidden || target.getClientRects().length === 0).length,
        focusableInsideCollapsed: targets.reduce((count, target) => count + [...target.querySelectorAll(selector)].filter(focusable).length, 0),
        toolbarDisabled: [...document.querySelectorAll('.wsv-viewtools button')].map(button => button.disabled),
      };
    }));
    // Real Tab traversal: every focused element must be rendered and visible.
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    const tab = { steps: 0, invisible: [], names: [] };
    for (let index = 0; index < 70; index++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return { name: '', visible: true, tag: 'body' };
        const hidden = !!el.closest('[hidden],[inert],[aria-hidden="true"]');
        return { name: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40), visible: el.getClientRects().length > 0 && !hidden, tag: el.tagName };
      });
      tab.steps += 1;
      if (info.name) tab.names.push(info.name);
      if (!info.visible) tab.invisible.push(info.name || info.tag);
    }
    record('tabTraversalCollapsed', { steps: tab.steps, invisibleCount: tab.invisible.length, invisible: tab.invisible.slice(0, 5), samples: [...new Set(tab.names)].slice(0, 12) });

    // Expand all, collapse the last view, then prove a data/ui re-render keeps it collapsed.
    await page.locator('.wsv-viewtools button').nth(1).click();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-view-collapse]')].every(button => button.getAttribute('aria-expanded') === 'true'));
    await page.locator('[data-view="reports_table"] [data-view-collapse]').click();
    await page.waitForFunction(() => document.querySelector('[data-view="reports_table"] [data-view-collapse]').getAttribute('aria-expanded') === 'false');
    const filter = page.locator('[data-view="contracts_table"] input[type="search"]');
    await filter.fill('C-1002');
    await page.waitForFunction(() => document.querySelector('[data-view="contracts_table"]')?.textContent.includes('云服务年度采购'));
    await frames(page);
    record('retainedAfterUiRerender', await page.evaluate(() => ({
      reportsExpanded: document.querySelector('[data-view="reports_table"] [data-view-collapse]').getAttribute('aria-expanded'),
      reportsBodyVisible: (() => { const button = document.querySelector('[data-view="reports_table"] [data-view-collapse]');
        const id = button?.getAttribute('aria-controls'); const body = id && document.getElementById(id);
        return !!body && body.getClientRects().length > 0; })(),
      contractsFilter: document.querySelector('[data-view="contracts_table"] input[type="search"]')?.value,
    })));

    // Desk "More" menu: accessible name and Escape behaviour.
    const more = page.locator('.wsc-desk-actions details.wsc-more');
    record('deskMoreLabels', await more.locator('summary').evaluate(summary => ({
      text: summary.textContent.trim(), aria: summary.getAttribute('aria-label'), title: summary.getAttribute('title'),
    })));
    await more.locator('summary').click();
    await page.waitForFunction(() => document.querySelector('.wsc-desk-actions details.wsc-more')?.open === true);
    await frames(page);
    await shot('03-studio-desk-more-open');
    await page.keyboard.press('Escape');
    await frames(page);
    record('deskMoreEscape', await page.evaluate(() => {
      const details = document.querySelector('.wsc-desk-actions details.wsc-more');
      return { open: details.open, focusOnSummary: document.activeElement === details.querySelector('summary') };
    }));

    // Task panel start form: aria-controls target and focus return on close.
    const meta = page.locator('[data-desk-meta] details.wsc-meta-details').first();
    await meta.locator('summary').first().click();
    await page.waitForSelector('[data-tasks-panel]');
    await page.waitForFunction(() => document.querySelector('[data-tasks-panel] .wsc-task-head-actions button[aria-expanded]'));
    const startButton = page.locator('[data-tasks-panel] .wsc-task-head-actions button[aria-expanded]');
    record('taskStartButtonClosed', await startButton.evaluate(button => ({
      text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'),
      controls: button.getAttribute('aria-controls'),
      targetExists: !!(button.getAttribute('aria-controls') && document.getElementById(button.getAttribute('aria-controls'))),
    })));
    await startButton.click();
    await page.waitForFunction(() => document.querySelector('[data-tasks-panel] .wsc-task-head-actions button[aria-expanded]')?.getAttribute('aria-expanded') === 'true');
    await frames(page);
    await shot('04-studio-desk-task-start');
    record('taskStartButtonOpen', await startButton.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { expanded: button.getAttribute('aria-expanded'), controls: id, targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    await page.getByRole('button', { name: '收起发起表单' }).click();
    await frames(page);
    record('taskStartClosedFocus', await page.evaluate(() => {
      const button = document.querySelector('[data-tasks-panel] .wsc-task-head-actions button[aria-expanded]');
      const active = document.activeElement;
      return { expanded: button.getAttribute('aria-expanded'), focusReturned: active === button,
        activeTag: active?.tagName, activeText: (active?.textContent || '').trim().slice(0, 30) };
    }));

    // Assistant drawer: session switcher, todo toggle, card details, focus return.
    await page.locator('[data-assistant-toggle]').click();
    await page.waitForSelector('[data-assistant-drawer]');
    await page.waitForSelector('[data-assistant-todo-panel]', { state: 'attached' });
    await page.locator('[data-assistant-view="todo"]').click();
    await page.waitForSelector('[data-assistant-todo-panel]', { state: 'visible' });
    await frames(page);
    await shot('05-studio-assistant-open');
    const switcher = page.locator('[data-assistant-session-switcher-toggle]');
    record('switcherClosed', await switcher.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetExists: !!target, targetHidden: !!target && (target.hidden || target.getClientRects().length === 0) };
    }));
    await switcher.click();
    await page.waitForFunction(() => document.querySelector('[data-assistant-session-switcher-toggle]')?.getAttribute('aria-expanded') === 'true');
    await frames(page);
    record('switcherOpen', await switcher.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    await switcher.click();
    await page.waitForFunction(() => document.querySelector('[data-assistant-session-switcher-toggle]')?.getAttribute('aria-expanded') === 'false');

    const todoToggle = page.locator('[data-todo-box-toggle]');
    record('todoOpen', await todoToggle.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { expanded: button.getAttribute('aria-expanded'), aria: button.getAttribute('aria-label'), glyph: button.textContent.trim(),
        controls: id, targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    await todoToggle.click();
    await frames(page);
    record('todoCollapsed', await todoToggle.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      const selector = 'a[href],button,input,select,textarea,summary,[tabindex]';
      const focusable = target ? [...target.querySelectorAll(selector)].filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0) : [];
      return { expanded: button.getAttribute('aria-expanded'), aria: button.getAttribute('aria-label'),
        controls: id, targetExists: !!target, targetHidden: !!target && target.getClientRects().length === 0,
        focusableInside: focusable.length };
    }));
    await todoToggle.click();
    await frames(page);

    const detailButton = page.locator('[data-assistant-card="card-demo-1"]').getByRole('button', { name: '查看详情' });
    record('cardDetailClosed', await detailButton.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { expanded: button.getAttribute('aria-expanded'), controls: id, targetExists: !!target };
    }));
    await detailButton.click();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-assistant-card="card-demo-1"] button')].some(button => button.textContent.trim() === '收起详情'));
    await frames(page);
    record('cardDetailOpen', await page.evaluate(() => {
      const button = [...document.querySelectorAll('[data-assistant-card="card-demo-1"] button')].find(item => item.textContent.trim() === '收起详情');
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { expanded: button.getAttribute('aria-expanded'), controls: id, targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    const execButton = page.locator(`[data-assistant-exec-toggle="card-demo-1"]`);
    record('execClosed', await execButton.evaluate(button => {
      const id = button.getAttribute('aria-controls');
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetExists: !!(id && document.getElementById(id)) };
    }));
    await execButton.click();
    await frames(page);
    record('execOpen', await page.evaluate(() => {
      const button = document.querySelector('[data-assistant-exec-toggle="card-demo-1"]');
      const id = button.getAttribute('aria-controls');
      const target = id ? document.getElementById(id) : null;
      return { text: button.textContent.trim(), expanded: button.getAttribute('aria-expanded'), controls: id,
        targetVisible: !!target && target.getClientRects().length > 0 };
    }));
    await shot('06-studio-assistant-details');

    const drawer = page.locator('[data-assistant-drawer]');
    await drawer.locator('button[aria-label="收起助手"]').click();
    await page.waitForSelector('[data-assistant-drawer]', { state: 'detached' });
    await frames(page);
    record('assistantClosedFocus', await page.evaluate(() => ({
      drawerGone: !document.querySelector('[data-assistant-drawer]'),
      focusReturned: document.activeElement === document.querySelector('[data-assistant-toggle]'),
      activeTag: document.activeElement?.tagName,
      activeLabel: document.activeElement?.getAttribute('aria-label'),
    })));
    record('pageErrors', errors.slice());
    assert.deepEqual(errors, [], 'studio page errors');
  } finally {
    await page.close();
  }
}

async function runCenter(browser, width, height, theme, shotsDir, measurements) {
  const { page, errors } = await scenePage(browser, width, height, theme);
  const shot = async name => { await frames(page); await page.screenshot({ path: join(shotsDir, name + '.png') }); };
  const record = (key, value) => { measurements.push({ scene: 'center', width, theme, key, value }); };
  try {
    await mountCenter(page);
    await page.waitForSelector('.whc-hub:not([hidden])');
    await page.waitForSelector('.whc-card');
    await frames(page);
    await shot('11-center-hub');

    const summary = page.locator('.whc-hub:not([hidden]) .whc-more-menu > summary');
    record('hubMoreLabels', await summary.evaluate(node => ({
      text: node.textContent.trim(), aria: node.getAttribute('aria-label'), title: node.getAttribute('title'),
    })));
    await summary.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.whc-hub:not([hidden]) .whc-more-menu')?.open === true);
    await frames(page);
    await shot('12-center-more-open');
    await page.keyboard.press('Escape');
    await frames(page);
    record('hubMoreEscape', await page.evaluate(() => {
      const hub = document.querySelector('.whc-hub');
      const details = hub.querySelector('.whc-more-menu');
      return { open: details.open, hubVisible: hub.getClientRects().length > 0 && !hub.hidden,
        focusOnSummary: document.activeElement === details.querySelector('summary') };
    }));

    // Restore the hub for the management sheet even in the baseline where Escape navigated away.
    await page.evaluate(async () => {
      const { session } = window.__center;
      session.update({ home: true, group: 'Home', query: '', sheet: null });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await page.waitForSelector('.whc-hub:not([hidden])');
    await page.waitForSelector('.whc-card');
    const opener = page.locator('.whc-hub:not([hidden]) .whc-card button[aria-label^="管理 ·"]').first();
    await opener.focus();
    record('layerOpenerFocus', await opener.evaluate(button => ({
      focused: document.activeElement === button, label: button.getAttribute('aria-label'),
    })));
    await opener.click();
    await page.waitForSelector('[role="dialog"]');
    await frames(page);
    await shot('13-center-manage');
    record('layerCloseLabel', await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const closeButton = dialog.querySelector('.whc-cap button[aria-label]');
      return { label: closeButton?.getAttribute('aria-label'), title: closeButton?.getAttribute('title'), role: dialog.getAttribute('role') };
    }));
    // Tab stays inside the modal layer.
    const trap = { steps: 0, escaped: 0 };
    for (let index = 0; index < 24; index++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return !!dialog && dialog.contains(document.activeElement);
      });
      trap.steps += 1;
      if (!inside) trap.escaped += 1;
    }
    record('layerFocusTrap', trap);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]', { state: 'detached' });
    await frames(page);
    record('layerEscapeFocusReturn', await page.evaluate(() => ({
      dialogGone: !document.querySelector('[role="dialog"]'),
      focusReturned: document.activeElement?.getAttribute('aria-label')?.startsWith('管理 ·') === true,
      activeLabel: document.activeElement?.getAttribute('aria-label'),
      activeTag: document.activeElement?.tagName,
      activeClass: String(document.activeElement?.className || '').slice(0, 80),
    })));
    record('pageErrors', errors.slice());
    assert.deepEqual(errors, [], 'center page errors');
  } finally {
    await page.close();
  }
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const browser = await chromium.launch(process.env.DSH_TEST_BROWSER ? { executablePath: process.env.DSH_TEST_BROWSER } : { channel: 'msedge' });
  const measurements = [];
  const shots = [];
  try {
    for (const width of widths) {
      for (const theme of themes) {
        const shotsDir = join(outDir, `${width}`, theme);
        await mkdir(shotsDir, { recursive: true });
        const height = width >= 1600 ? 1000 : 768;
        if (!only || only === 'studio') {
          await runStudio(browser, width, height, theme, shotsDir, measurements);
          await runAssistantSwitcherState(browser, width, height, theme, shotsDir, measurements, 'pending', 'switcherLoading', '07-studio-assistant-loading');
          await runAssistantSwitcherState(browser, width, height, theme, shotsDir, measurements, 'reject', 'switcherNoSession', '08-studio-assistant-no-session');
          shots.push(`${width}/${theme}/01-studio-desk-default.png`, `${width}/${theme}/02-studio-desk-collapsed.png`,
            `${width}/${theme}/03-studio-desk-more-open.png`, `${width}/${theme}/04-studio-desk-task-start.png`,
            `${width}/${theme}/05-studio-assistant-open.png`, `${width}/${theme}/06-studio-assistant-details.png`,
            `${width}/${theme}/07-studio-assistant-loading.png`, `${width}/${theme}/08-studio-assistant-no-session.png`);
        }
        if (!only || only === 'center') {
          await runCenter(browser, width, height, theme, shotsDir, measurements);
          shots.push(`${width}/${theme}/11-center-hub.png`, `${width}/${theme}/12-center-more-open.png`, `${width}/${theme}/13-center-manage.png`);
        }
      }
    }
  } finally {
    await browser.close();
  }
  await writeFile(join(outDir, 'measurements.json'), JSON.stringify({
    source, sdkVersion, expectFixed, shippedMarker, clientBytes: Buffer.byteLength(shipped['client.js']),
    repoCommit: spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    measuredAt: new Date().toISOString(), shots, measurements,
  }, null, 2));

  const pick = (scene, key, width = 1600, theme = 'light') => measurements.find(item => item.scene === scene && item.key === key && item.width === width && item.theme === theme)?.value;
  const table = { studio: 'light/1600', center: 'light/1600' };
  // Compact console summary for quick reading; the JSON holds every width/theme.
  console.log(JSON.stringify({
    sdkVersion, expectFixed, clientBytes: Buffer.byteLength(shipped['client.js']), shippedMarker,
    studio: {
      toolbar: pick('studio', 'viewToolbarInitial'),
      folds: pick('studio', 'foldInitial'),
      projectClosed: pick('studio', 'projectClosed'),
      projectOpen: pick('studio', 'projectOpen'),
      collapsed: pick('studio', 'afterCollapseAll'),
      tab: pick('studio', 'tabTraversalCollapsed'),
      retained: pick('studio', 'retainedAfterUiRerender'),
      deskMoreLabels: pick('studio', 'deskMoreLabels'),
      deskMoreEscape: pick('studio', 'deskMoreEscape'),
      taskClosed: pick('studio', 'taskStartButtonClosed'),
      taskOpen: pick('studio', 'taskStartButtonOpen'),
      taskFocus: pick('studio', 'taskStartClosedFocus'),
      switcherClosed: pick('studio', 'switcherClosed'),
      switcherOpen: pick('studio', 'switcherOpen'),
      switcherLoading: pick('studio', 'switcherLoading'),
      switcherNoSession: pick('studio', 'switcherNoSession'),
      todoOpen: pick('studio', 'todoOpen'),
      todoCollapsed: pick('studio', 'todoCollapsed'),
      cardDetailClosed: pick('studio', 'cardDetailClosed'),
      cardDetailOpen: pick('studio', 'cardDetailOpen'),
      execClosed: pick('studio', 'execClosed'),
      execOpen: pick('studio', 'execOpen'),
      assistantClosedFocus: pick('studio', 'assistantClosedFocus'),
    },
    center: {
      hubMoreLabels: pick('center', 'hubMoreLabels'),
      hubMoreEscape: pick('center', 'hubMoreEscape'),
      layerCloseLabel: pick('center', 'layerCloseLabel'),
      layerFocusTrap: pick('center', 'layerFocusTrap'),
      layerEscapeFocusReturn: pick('center', 'layerEscapeFocusReturn'),
    },
    table,
    outDir,
  }, null, 2));

  if (!expectFixed) return;
  const failures = [];
  const expect = (label, condition, detail) => { if (!condition) failures.push(`${label}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`); };
  expect('shipped plugin client bundle rebuilt from HEAD contains 收起全部视图', shippedMarker['收起全部视图'] === true, shippedMarker);
  for (const width of widths) for (const theme of themes) {
    const p = (scene, key) => pick(scene, key, width, theme);
    const tag = `${width}/${theme}`;
    if (!only || only === 'studio') {
    const toolbar = p('studio', 'viewToolbarInitial');
    expect(`${tag} toolbar copy`, toolbar[0].text === '收起全部' && toolbar[1].text === '展开全部', toolbar.map(item => item.text));
    expect(`${tag} toolbar names`, toolbar[0].aria === '收起全部视图' && toolbar[1].aria === '展开全部视图' && toolbar[0].title === '收起全部视图' && toolbar[1].title === '展开全部视图', toolbar.map(item => [item.aria, item.title]));
    expect(`${tag} toolbar controls`, toolbar.every(item => item.controlsTarget), toolbar.map(item => item.controls));
    const folds = p('studio', 'foldInitial');
    expect(`${tag} fold controls`, folds.every(item => item.targetExists && item.glyph === '▾'), folds.map(item => [item.key, item.controls, item.glyph]));
    const projectClosed = p('studio', 'projectClosed');
    expect(`${tag} project controls`, projectClosed.expanded === 'false' && projectClosed.text.startsWith('▸') && projectClosed.targetExists && projectClosed.targetHidden, projectClosed);
    const projectOpen = p('studio', 'projectOpen');
    expect(`${tag} project open`, projectOpen.expanded === 'true' && projectOpen.text.startsWith('▾') && projectOpen.targetVisible, projectOpen);
    const collapsed = p('studio', 'afterCollapseAll');
    expect(`${tag} collapsed state`, collapsed.expanded.every(value => value === 'false') && collapsed.missingTargets === 0 && collapsed.focusableInsideCollapsed === 0 && collapsed.targetsHidden === folds.length, collapsed);
    expect(`${tag} collapsed toolbar`, collapsed.toolbarDisabled[0] === true && collapsed.toolbarDisabled[1] === false, collapsed.toolbarDisabled);
    const tab = p('studio', 'tabTraversalCollapsed');
    expect(`${tag} tab traversal`, tab.steps >= 40 && tab.invisibleCount === 0, tab);
    const retained = p('studio', 'retainedAfterUiRerender');
    expect(`${tag} collapse retained`, retained.reportsExpanded === 'false' && !retained.reportsBodyVisible && retained.contractsFilter === 'C-1002', retained);
    const moreLabels = p('studio', 'deskMoreLabels');
    expect(`${tag} desk more name`, moreLabels.aria === '更多操作' && moreLabels.title === '更多操作', moreLabels);
    const moreEscape = p('studio', 'deskMoreEscape');
    expect(`${tag} desk more escape`, moreEscape.open === false && moreEscape.focusOnSummary === true, moreEscape);
    const taskClosed = p('studio', 'taskStartButtonClosed');
    expect(`${tag} task start controls`, taskClosed.controls && taskClosed.targetExists, taskClosed);
    const taskOpen = p('studio', 'taskStartButtonOpen');
    expect(`${tag} task start open target`, taskOpen.expanded === 'true' && taskOpen.targetVisible === true, taskOpen);
    const taskFocus = p('studio', 'taskStartClosedFocus');
    expect(`${tag} task start focus return`, taskFocus.expanded === 'false' && taskFocus.focusReturned === true, taskFocus);
    const swClosed = p('studio', 'switcherClosed');
    expect(`${tag} switcher closed`, swClosed.text.endsWith('▸') && swClosed.expanded === 'false' && swClosed.targetExists && swClosed.targetHidden, swClosed);
    const swOpen = p('studio', 'switcherOpen');
    expect(`${tag} switcher open`, swOpen.text.endsWith('▾') && swOpen.expanded === 'true' && swOpen.targetVisible, swOpen);
    for (const [stateKey, stateLabel] of [['switcherLoading', 'loading'], ['switcherNoSession', 'no session']]) {
      const state = p('studio', stateKey);
      const stateErrors = p('studio', stateKey + 'Errors');
      expect(`${tag} switcher ${stateLabel} controls`, state?.present === true && state.disabled === true && state.expanded === 'false' && !!state.controls && state.targetExists === true && state.targetHidden === true && state.targetEmpty === true, state);
      expect(`${tag} switcher ${stateLabel} page errors`, Array.isArray(stateErrors) && stateErrors.length === 0, stateErrors);
    }
    const todoOpen = p('studio', 'todoOpen');
    expect(`${tag} todo open`, todoOpen.controls && todoOpen.targetVisible && todoOpen.glyph === '▾', todoOpen);
    const todoCollapsed = p('studio', 'todoCollapsed');
    expect(`${tag} todo collapsed`, todoCollapsed.expanded === 'false' && todoCollapsed.targetExists && todoCollapsed.targetHidden && todoCollapsed.focusableInside === 0, todoCollapsed);
    const detailClosed = p('studio', 'cardDetailClosed');
    expect(`${tag} card detail controls`, detailClosed.controls && detailClosed.targetExists, detailClosed);
    const detailOpen = p('studio', 'cardDetailOpen');
    expect(`${tag} card detail open`, detailOpen.expanded === 'true' && detailOpen.targetVisible, detailOpen);
    const execClosed = p('studio', 'execClosed');
    expect(`${tag} exec controls`, execClosed.controls && execClosed.targetExists, execClosed);
    const execOpen = p('studio', 'execOpen');
    expect(`${tag} exec open`, execOpen.expanded === 'true' && execOpen.targetVisible, execOpen);
    const drawerFocus = p('studio', 'assistantClosedFocus');
    expect(`${tag} assistant close focus`, drawerFocus.drawerGone && drawerFocus.focusReturned, drawerFocus);
    }
    if (!only || only === 'center') {
    const hubLabels = p('center', 'hubMoreLabels');
    expect(`${tag} hub more name`, hubLabels.aria === '更多操作' && hubLabels.title === '更多操作', hubLabels);
    const hubEscape = p('center', 'hubMoreEscape');
    expect(`${tag} hub more escape`, hubEscape.open === false && hubEscape.hubVisible === true && hubEscape.focusOnSummary === true, hubEscape);
    const layerLabel = p('center', 'layerCloseLabel');
    expect(`${tag} layer close label`, layerLabel.label === '关闭' && layerLabel.title === '关闭', layerLabel);
    const trap = p('center', 'layerFocusTrap');
    expect(`${tag} layer focus trap`, trap.steps === 24 && trap.escaped === 0, trap);
    const layerFocus = p('center', 'layerEscapeFocusReturn');
    expect(`${tag} layer focus return`, layerFocus.dialogGone && layerFocus.focusReturned, layerFocus);
    }
  }
  if (failures.length) {
    console.error(`FIXED-EXPECTATION FAILURES (${failures.length}):\n` + failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`PASS fixed UI expectations across ${widths.length * themes.length} viewport/theme combinations.`);
  }
}

await main();
