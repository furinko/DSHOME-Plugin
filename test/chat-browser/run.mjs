import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { assemble } from '../../scripts/build-dshome.mjs';
import { mount } from './shell.mjs';
import { runFoldGroupScenarios, runMapObserverScenario, runTurnJumpAndNoticeScenarios, runMapPrependScenario, runPagingLockScenario } from './scenarios.mjs';

const { DSH_INSTALL_DIR, DSH_NODE_EXECUTABLE, DSH_TEST_BROWSER } = process.env;
assert.ok(DSH_INSTALL_DIR && DSH_NODE_EXECUTABLE, 'Set DSH_INSTALL_DIR (ASAR install: .../resources/app.asar/dsh) and DSH_NODE_EXECUTABLE to the 0.4.0-rc.1 SDK and its runtime.');
const sdk = spawnSync(DSH_NODE_EXECUTABLE, [fileURLToPath(new URL('./sdk.mjs', import.meta.url))], {
  windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
if (sdk.error) throw sdk.error;
assert.equal(sdk.status, 0, sdk.stderr);
const { scripts, css, ...runtime } = JSON.parse(sdk.stdout);
const files = await assemble();
const browser = await chromium.launch(DSH_TEST_BROWSER ? { executablePath: DSH_TEST_BROWSER } : { channel: 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 720 } });
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="mount"></div>' }) : route.abort());
  await page.goto('http://local.invalid/');
  await page.addStyleTag({ content: css + `
    body {margin:0;font:14px/1.5 sans-serif;--dsw-alias-brand-primary:#4263eb;--dsw-alias-label-primary:#172444;
      --dsw-alias-label-secondary:#536686;--dsw-alias-label-tertiary:#8195b8;--dsw-alias-bg-base:#f5f8fd;
      --dsw-alias-bg-layer-1:white;--dsw-alias-bg-layer-2:#eff4ff;--dsw-alias-border-l1:#dbe4f2;--dsw-alias-border-l2:#c8d6ef;
      --dsw-alias-bg-overlay:white;--dsw-alias-state-error-primary:#cf2447;
      --dsh-conversation-column-width:100vw;--dsh-conversation-viewport-width:100vw}
    #mount {height:100vh} #controls {display:flex;align-items:center;justify-content:space-between;padding:10px}
    textarea {width:70%;height:80px;margin:12px 15%}
  ` });
  await page.evaluate(() => {
    window.chunks = new Map();
    window.__ModuleLoader__ = { load(unit) {
      const id = unit.chunk ? './' + unit.chunk : unit.id;
      window.chunks.set(id, unit);
      window.chunks.set(id + '/client', unit);
    } };
  });
  for (const content of [...scripts, files['client.js']]) await page.addScriptTag({ content });
  await page.evaluate(mount, runtime);

  const change = patch => page.evaluate(p => fixture.change(p), patch);
  const visible = selector => page.locator(selector).waitFor({ state: 'visible' });
  const gone = selector => page.locator(selector).waitFor({ state: 'detached' });
  const summary = page.locator('[data-dshm-summary]');
  const rail = page.locator('.dh-turn-map[data-live]');
  const top = () => page.locator('[data-conversation-scroll]').evaluate(el => el.scrollTop);
  const button = name => page.getByRole('button', { name, exact: true });
  const input = page.locator('textarea');
  await rail.waitFor();
  await input.fill('draft');
  await page.evaluate(() => { window.original = document.querySelector('textarea'); });
  assert.match(await summary.innerText(), /失败 ×1/);
  assert.equal(await page.locator('[data-dshm-collapsed]').count(), 4);
  assert.ok(await page.locator('[data-slot="conversation.chat.reasoning.body"]').evaluate(el =>
    el.parentElement.clientHeight <= 245 && el.parentElement.scrollHeight > el.parentElement.clientHeight));
  await summary.click();
  await change({ state: 'running' });
  await visible('[data-dshm-status="running"]');
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  await summary.press('Enter');
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('[data-host-rail]').evaluate(el => getComputedStyle(el).display), 'none', 'native tick rail hidden behind minimap');
  assert.notEqual(await page.locator('[data-decoy-rail]').evaluate(el => getComputedStyle(el).display), 'none', 'unrelated nav with data-index buttons stays visible');
  assert.ok(await rail.locator('svg path').evaluateAll(paths => paths.some(p => p.getAttribute('d'))));
  await rail.press('End');
  await page.waitForFunction(() => document.querySelector('.dh-turn-map').ariaValueNow === '100');
  assert.ok(await top() > 300);
  await rail.press('Home');
  assert.equal(await top(), 0);
  const track = await rail.boundingBox();
  await rail.click({ position: { x: 5, y: track.height * 0.8 } });
  assert.ok(await top() > 100);
  await rail.press('Home');
  await page.waitForFunction(() => document.querySelector('.dh-turn-map').ariaValueNow === '0');
  const box = await page.locator('.dh-map-thumb').boundingBox();
  await page.mouse.move(box.x + 5, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, track.y + track.height - 5, { steps: 4 });
  await page.waitForFunction(() => document.querySelector('[data-conversation-scroll]').scrollTop > 100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await top(), 0);
  console.log('PASS native rows, live statuses, reasoning scroll, keyboard, jump and drag cancel');

  await page.evaluate(() => fixture.status.set(new Map([['s1', { running: false }]])));
  const trigger = page.locator('.dh-chat-trigger');
  await visible('[data-notice="notifyOnTurnCompletion"]');
  await trigger.click();
  assert.equal(await page.locator('dialog details').count(), 24);
  await page.getByRole('button', { name: /显示更多/ }).click();
  assert.equal(await page.locator('dialog details').count(), 48);
  const search = page.getByRole('searchbox');
  await search.fill('#23');
  await search.press('Enter');
  assert.match(await page.locator('dialog details[open]').innerText(), /第 23 次/);
  await button('提醒设置').click();
  await page.getByRole('switch', { name: '当前回合结束' }).uncheck();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('dshome-plugin.notify.v2')).notifyOnTurnCompletion), false);
  await page.keyboard.press('Escape');
  await gone('dialog');
  assert.ok(await trigger.evaluate(el => document.activeElement === el));
  await trigger.click();
  await search.fill('计划');
  await change({ id: 's2', state: 'ok' });
  await gone('dialog');
  await summary.waitFor();
  await trigger.click();
  await visible('dialog');
  assert.equal(await search.inputValue(), '');
  assert.equal(await page.locator('dialog details').count(), 0);
  await button('关闭').click();
  await page.evaluate(() => fixture.language.set('en'));
  await visible('.dh-chat-trigger[aria-label="Chat tools"]');
  assert.match(await summary.innerText(), /4 items/);
  console.log('PASS reminders, modal focus, turn search, pagination, language and session isolation');

  const mode = page.locator('.dh-mode-button');
  await mode.click();
  await gone('[data-dshm-summary]');
  await gone('.dh-turn-map');
  await gone('.dh-chat-trigger');
  await mode.click();
  await rail.waitFor();
  await change({ variant: 'embedded' });
  await gone('[data-dshm-summary]');
  await gone('.dh-turn-map');
  assert.notEqual(await page.locator('[data-host-rail]').evaluate(el => getComputedStyle(el).display), 'none', 'native tick rail restored after minimap disposes');
  assert.equal(await page.locator('[data-dshm-member],[inert]').count(), 0);
  await change({ variant: 'main', phase: 'hero' });
  await gone('.dh-turn-map');
  await change({ phase: 'active' });
  await rail.waitFor();
  assert.equal(await input.inputValue(), 'draft');
  assert.ok(await input.evaluate(el => el === window.original));
  console.log('PASS panel switches, embeds, hero and composer identity');
  await runFoldGroupScenarios(page);
  await runMapObserverScenario(page);
  await runTurnJumpAndNoticeScenarios(page);
  await runMapPrependScenario(page);
  await runPagingLockScenario(page);
  await page.evaluate(() => fixture.close());
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
