import assert from 'node:assert/strict';

async function frames(page, count = 2) {
  await page.evaluate(async n => {
    await Promise.resolve();
    for (let i = 0; i < n; i++) await new Promise(r => requestAnimationFrame(r));
  }, count);
}

const groupState = page => page.evaluate(() => {
  const group = document.querySelector('[data-chat-group-key="g1"]');
  const body = group.querySelector(':scope > [data-step-process-body]');
  return {
    hiddenValue: body.getAttribute('hidden'),
    rootHidden: group.getAttribute('hidden'),
    summaries: group.querySelectorAll('[data-dshm-summary]').length,
    members: group.querySelectorAll('[data-dshm-member]').length,
    memberFlags: group.querySelectorAll('[data-dshm-head],[data-dshm-tail],[data-dshm-collapsed]').length,
    inert: group.querySelectorAll('[inert]').length,
    assignedIds: group.querySelectorAll('[id^="dshm-"]').length,
    totalSummaries: document.querySelectorAll('[data-dshm-summary]').length,
  };
});

function assertGroupClean(state) {
  assert.equal(state.summaries, 0);
  assert.equal(state.members, 0);
  assert.equal(state.memberFlags, 0);
  assert.equal(state.inert, 0);
  assert.equal(state.assignedIds, 0);
}

export async function runFoldGroupScenarios(page) {
  await page.evaluate(() => {
    fixture.language.set('zh');
    fixture.change({ variant: 'main', phase: 'active', nativeGroup: true });
  });
  await page.locator('[data-dshm-summary]').first().waitFor();
  await page.locator('[data-chat-group-key="g1"] [data-step-process-body]').waitFor({ state: 'attached' });
  await frames(page, 2);

  const initial = await groupState(page);
  assert.equal(initial.hiddenValue, 'until-found');
  assertGroupClean(initial);
  assert.equal(initial.totalSummaries, 1);

  // Streaming childList appends inside a closed native group must not fold anything.
  await page.evaluate(async () => {
    window.__mkRow = (key, kind, turn = 2) => {
      const row = document.createElement('div');
      row.dataset.chatFlowKey = key;
      row.dataset.chatAnchorKey = key;
      row.dataset.chatFlowKind = kind;
      row.dataset.chatTurn = String(turn);
      const slot = document.createElement('div');
      slot.dataset.slot = 'conversation.chat.node';
      const btn = document.createElement('button');
      btn.setAttribute('data-program-call', '');
      btn.dataset.state = 'ok';
      btn.textContent = key;
      slot.append(btn);
      row.append(slot);
      return row;
    };
    const content = document.querySelector('[data-chat-group-key="g1"] [data-step-process-content]');
    content.append(window.__mkRow('g1-s1', 'tool-call'));
    await Promise.resolve();
    content.append(window.__mkRow('g1-s2', 'command'));
    await new Promise(r => setTimeout(r, 0));
    content.append(window.__mkRow('g1-s3', 'context'));
  });
  await frames(page, 2);
  const afterClosedStream = await groupState(page);
  assertGroupClean(afterClosedStream);
  assert.equal(afterClosedStream.totalSummaries, 1);
  console.log('PASS closed native group rows and streaming appends stay unfurled');

  // Expanding the native group (removing hidden="until-found") folds its visible members.
  await page.locator('[data-chat-group-key="g1"]').evaluate(group => {
    group.querySelector(':scope > [data-step-process-body]').removeAttribute('hidden');
    group.removeAttribute('data-chat-paging-anchor');
    group.querySelector('[data-group-header] button').setAttribute('aria-expanded', 'true');
  });
  const groupButton = page.locator('[data-chat-group-key="g1"] [data-dshm-summary]');
  await groupButton.waitFor();
  await frames(page, 2);
  const opened = await groupState(page);
  assert.equal(opened.summaries, 1);
  assert.equal(opened.members, 6);
  assert.equal(opened.memberFlags, 6);
  assert.ok(opened.inert >= 5);
  assert.equal(await page.locator('[data-chat-group-key="g1"] [data-chat-flow-key="g1-a"]').evaluate(el =>
    el === el.querySelector(':scope > [data-dshm-summary]')?.parentElement && !el.hasAttribute('inert')), true);

  // Fold's own `inert` on collapsed non-head rows must never split the group on later updates.
  await page.evaluate(() => {
    const btn = document.querySelector('[data-chat-group-key="g1"] [data-program-call]');
    btn.dataset.state = 'error';
  });
  await frames(page, 3);
  assert.equal(await groupButton.getAttribute('aria-expanded'), 'false');
  assert.match(await groupButton.innerText(), /6 项/);
  assert.match(await groupButton.innerText(), /失败 ×1/);
  assert.equal((await groupState(page)).members, 6);

  // Clicking a summary toggles synchronously without waiting for an animation frame.
  const syncToggle = await groupButton.evaluate(button => {
    button.click();
    const expanded = button.getAttribute('aria-expanded');
    const inertWhileOpen = document.querySelectorAll('[data-chat-group-key="g1"] [inert]').length;
    button.click();
    return {
      expanded,
      inertWhileOpen,
      closedAgain: button.getAttribute('aria-expanded'),
    };
  });
  assert.equal(syncToggle.expanded, 'true');
  assert.equal(syncToggle.inertWhileOpen, 0);
  assert.equal(syncToggle.closedAgain, 'false');
  console.log('PASS expanding native group folds members and click toggles synchronously');

  // Re-hiding the group body removes every fold button, attribute, inert and generated id.
  await page.locator('[data-chat-group-key="g1"]').evaluate(group => {
    group.querySelector(':scope > [data-step-process-body]').setAttribute('hidden', 'until-found');
  });
  await groupButton.waitFor({ state: 'detached' });
  await frames(page, 2);
  const rehidden = await groupState(page);
  assert.equal(rehidden.hiddenValue, 'until-found');
  assertGroupClean(rehidden);

  // Group root `hidden` is respected the same way.
  await page.locator('[data-chat-group-key="g1"]').evaluate(group => {
    group.querySelector(':scope > [data-step-process-body]').removeAttribute('hidden');
  });
  await groupButton.waitFor();
  await page.locator('[data-chat-group-key="g1"]').evaluate(group => {
    group.setAttribute('hidden', 'until-found');
  });
  await groupButton.waitFor({ state: 'detached' });
  await frames(page, 2);
  assertGroupClean(await groupState(page));
  await page.locator('[data-chat-group-key="g1"]').evaluate(group => {
    group.removeAttribute('hidden');
    group.querySelector(':scope > [data-step-process-body]').setAttribute('hidden', 'until-found');
  });
  await frames(page, 2);
  console.log('PASS hiding native group body or root cleans fold buttons, attributes and inert');

  // Microtask-separated childList mutations on visible rows coalesce into one coherent fold.
  const visible = await page.evaluate(async () => {
    const main = document.querySelector('[data-chat-group-key="g1"]').parentElement;
    main.append(window.__mkRow('v-a', 'tool-call', 9), window.__mkRow('v-b', 'command', 9));
    await Promise.resolve();
    main.append(window.__mkRow('v-c', 'tool-call', 9));
    await new Promise(r => setTimeout(r, 0));
    const innerSpan = document.createElement('span');
    innerSpan.textContent = '流式增量';
    main.querySelector('[data-chat-flow-key="v-a"] [data-slot="conversation.chat.node"]').append(innerSpan);
    await Promise.resolve();
    main.append(window.__mkRow('v-d', 'context', 9));
    return true;
  });
  assert.ok(visible);
  await frames(page, 3);

  const coherence = await page.evaluate(() => {
    const summaries = [...document.querySelectorAll('[data-dshm-summary]')];
    const heads = [...document.querySelectorAll('[data-dshm-head]')];
    const keys = ['v-a', 'v-b', 'v-c', 'v-d'];
    const rows = keys.map(key => document.querySelector(`[data-chat-flow-key="${key}"]`));
    const firstButton = rows[0].querySelector(':scope > [data-dshm-summary]');
    return {
      allMembers: rows.every(el => el?.hasAttribute('data-dshm-member')),
      memberTotal: keys.filter(key =>
        document.querySelector(`[data-chat-flow-key="${key}"]`)?.hasAttribute('data-dshm-member')).length,
      buttonOnFirst: !!firstButton && rows.slice(1).every(el => !el.querySelector('[data-dshm-summary]')),
      ariaExpanded: firstButton?.getAttribute('aria-expanded'),
      collapsedCount: rows.filter(el => el.hasAttribute('data-dshm-collapsed')).length,
      noOrphanButtons: summaries.length === heads.length &&
        summaries.every(b => b.parentElement.matches('[data-dshm-head]') && b.parentElement.firstChild === b),
    };
  });
  assert.deepEqual(coherence, {
    allMembers: true, memberTotal: 4, buttonOnFirst: true, ariaExpanded: 'false', collapsedCount: 4, noOrphanButtons: true,
  });

  const visibleSync = await page.locator('[data-chat-flow-key="v-a"] > [data-dshm-summary]').evaluate(button => {
    button.click();
    const open = button.getAttribute('aria-expanded');
    button.click();
    return { open, closed: button.getAttribute('aria-expanded') };
  });
  assert.deepEqual(visibleSync, { open: 'true', closed: 'false' });

  await page.evaluate(() => { delete window.__mkRow; fixture.change({ nativeGroup: false }); });
  await page.locator('[data-chat-group-key="g1"]').waitFor({ state: 'detached' });
  await frames(page, 3);
  assert.equal(await page.evaluate(() => {
    const summaries = [...document.querySelectorAll('[data-dshm-summary]')];
    return summaries.length === document.querySelectorAll('[data-dshm-head]').length &&
      summaries.every(b => b.parentElement.firstChild === b);
  }), true);
  console.log('PASS rAF-batched visible streaming keeps fold state coherent and clicks synchronous');
}

export async function runMapObserverScenario(page) {
  await page.locator('.dh-turn-map[data-live]').waitFor();
  await frames(page, 2);
  const result = await page.evaluate(async () => {
    // Resolves after the frame's rAF and ResizeObserver steps, before the next frame's rAF.
    const afterFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    const port = document.querySelector('[data-conversation-scroll]');
    const main = port.querySelector('[data-slot="conversation.chat.flow"]');
    const footer = port.querySelector(':scope > [data-composer-seat]');
    const nativeObserve = ResizeObserver.prototype.observe;
    const nativeRaf = window.requestAnimationFrame.bind(window);
    const scheduled = [], ranSources = [];
    window.requestAnimationFrame = cb => {
      if (cb.name === 'draw') scheduled.push(new Error().stack ?? '');
      return nativeRaf(ts => {
        if (cb.name === 'draw') ranSources.push(scheduled.shift() ?? '');
        cb(ts);
      });
    };
    const newlyObserved = new Set();
    let track = false, mark = 0;
    ResizeObserver.prototype.observe = function (el) {
      if (track) newlyObserved.add(el);
      return nativeObserve.call(this, el);
    };
    const oldMinHeight = footer.style.minHeight;
    const oldMainPosition = main.style.position;
    try {
      port.scrollTo({ top: 0, behavior: 'instant' });
      await afterFrame();
      await afterFrame();
      await afterFrame();

      track = true;
      // Absolutely positioned non-process rows add no container height and leave fold runs untouched,
      // so the only ResizeObserver entries afterwards are initial deliveries for the new seats.
      main.style.position = 'relative';
      const anchor = main.querySelector('[data-chat-flow-key="step0"]');
      const relTop = anchor.getBoundingClientRect().top - main.getBoundingClientRect().top;
      for (let i = 0; i < 3; i++) {
        const row = document.createElement('div');
        row.dataset.chatFlowKey = 'ro-probe-' + i;
        row.dataset.chatFlowKind = 'user';
        row.dataset.chatTurn = '40';
        row.style.position = 'absolute';
        row.style.left = '0';
        row.style.width = '120px';
        row.style.height = '36px';
        row.style.top = `${relTop + i * 6}px`;
        row.textContent = '观测探针 ' + i;
        main.insertBefore(row, anchor);
      }
      await afterFrame();
      mark = ranSources.length; // frames completed and initial RO deliveries consumed up to here
      await afterFrame();
      await afterFrame();
      const initialWindowSources = ranSources.slice(mark);
      const initialRoDraws = initialWindowSources.filter(source => source.includes('ResizeObserver')).length;
      track = false;

      // A genuine size change on an already-observed element still schedules MEASURE from ResizeObserver.
      const beforeResize = ranSources.length;
      footer.style.minHeight = '160px';
      await afterFrame();
      await afterFrame();
      const resizeSources = ranSources.slice(beforeResize);
      const resizeRoDraws = resizeSources.filter(source => source.includes('ResizeObserver')).length;
      return {
        newCount: newlyObserved.size, initialDraws: initialWindowSources.length, initialRoDraws,
        resizeDraws: resizeSources.length, resizeRoDraws,
      };
    } finally {
      ResizeObserver.prototype.observe = nativeObserve;
      window.requestAnimationFrame = nativeRaf;
      footer.style.minHeight = oldMinHeight;
      for (const el of main.querySelectorAll('[data-chat-flow-key^="ro-probe-"]')) el.remove();
      main.style.position = oldMainPosition;
    }
  });
  await frames(page, 2);
  assert.ok(result.newCount > 0, 'fixture must cause ResizeObserver to observe new row elements: ' + JSON.stringify(result));
  assert.equal(result.initialRoDraws, 0,
    'initial RO notifications must not schedule MEASURE after the page draw: ' + JSON.stringify(result));
  assert.ok(result.resizeRoDraws > 0,
    'real resize after initial delivery still schedules MEASURE from ResizeObserver: ' + JSON.stringify(result));
  console.log('PASS ResizeObserver initial deliveries deduped across page observations, real resizes still measure');
}


export async function runTurnJumpAndNoticeScenarios(page) {
  const assert = (await import('node:assert/strict')).default;
  const trigger = page.locator('.dh-chat-trigger');
  const gone = selector => page.locator(selector).waitFor({ state: 'detached' });
  const visible = selector => page.locator(selector).first().waitFor({ state: 'visible' });

  // 1. Jump from toolkit to transcript turn closes dialog, scrolls and flashes target row.
  await page.evaluate(() => {
    window.fixture.language.set('zh');
    window.fixture.change({ id: 's1', phase: 'active', state: 'ok' });
  });
  await page.waitForFunction(() => document.querySelector('[data-conversation-content]')?.dataset.conversationSession === 's1');
  await page.waitForTimeout(200);
  await trigger.click();
  await visible('dialog.dh-chat-tools');
  const search = page.getByRole('searchbox');
  await search.fill('#30');
  await page.waitForFunction(() => document.querySelectorAll('dialog .dh-turn-jump').length === 1);
  const jumpBtns = page.locator('dialog .dh-turn-jump');
  assert.equal(await jumpBtns.count(), 1, 'one match for #30');
  await jumpBtns.click();
  await gone('dialog.dh-chat-tools');
  await visible('[data-dh-jump-flash]');
  assert.match(await page.locator('[data-dh-jump-flash]').innerText(), /第 30 次检查|30/);
  await page.waitForTimeout(1250);
  assert.equal(await page.locator('[data-dh-jump-flash]').count(), 0, 'jump highlight cleaned up after timeout');

  // 2. Match navigation moves active preview and dialog uses segmented tabs.
  await trigger.click();
  await visible('dialog.dh-chat-tools');
  assert.equal(await page.locator('dialog .dh-chat-seg button[aria-pressed]').count(), 2, 'segmented tab buttons present');
  await search.fill('计划');
  await page.waitForFunction(() => document.querySelectorAll('dialog details').length >= 2);
  await page.locator('dialog button[aria-label="下一个匹配"]').click();
  await page.waitForTimeout(100);
  assert.match(await page.locator('dialog .dh-chat-match-bar p[role="status"]').innerText(), /2\/74/);
  await page.keyboard.press('Escape');
  await gone('dialog.dh-chat-tools');

  // 3. Completion notice shows banner, dismiss button clears it; approval banner persists until viewed.
  await trigger.click();
  await visible('dialog.dh-chat-tools');
  await page.locator('dialog .dh-chat-seg button', { hasText: '提醒设置' }).click();
  await page.getByRole('switch', { name: '当前回合结束' }).check();
  await page.keyboard.press('Escape');
  await gone('dialog.dh-chat-tools');

  await page.evaluate(() => {
    window.fixture.status.set(new Map([['s1', { running: true }]]));
    window.fixture.status.set(new Map([['s1', { running: false }]]));
  });
  await visible('.dh-chat-notice[data-kind="done"]');
  assert.match(await page.locator('.dh-chat-notice').innerText(), /当前回合已完成/);
  await page.locator('.dh-chat-notice-close').click();
  await gone('.dh-chat-notice');
  assert.equal(await trigger.getAttribute('data-notice'), null);

  await page.evaluate(() => {
    window.fixture.status.set(new Map([['s1', { running: true, pendingInteraction: null }]]));
    window.fixture.status.set(new Map([['s1', { running: true, pendingInteraction: { key: 'pw-1', kind: 'approval' } }]]));
  });
  await visible('.dh-chat-notice[data-kind="blocking"]');
  assert.match(await page.locator('.dh-chat-notice').innerText(), /等待确认/);
  await page.locator('.dh-chat-notice-view').click();
  await gone('.dh-chat-notice');
  assert.equal(await trigger.getAttribute('data-notice'), null);
  await page.evaluate(() => {
    window.fixture.status.set(new Map([['s1', { running: true, pendingInteraction: null }]]));
    window.fixture.status.set(new Map([['s1', { running: false }]]));
  });
  console.log('PASS turn jump to transcript with highlight, match navigation, segmented tabs and graded notice banners');
}


export async function runMapPrependScenario(page) {
  const assert = (await import('node:assert/strict')).default;
  await page.evaluate(() => {
    window.fixture.change({ id: 's1', phase: 'active', variant: 'main', nativeGroup: false });
    const port = document.querySelector('[data-conversation-scroll]');
    port.scrollTop = Math.round((port.scrollHeight - port.clientHeight) * 0.5);
  });
  await page.locator('.dh-turn-map[data-live]').waitFor({ state: 'attached' });
  await page.waitForTimeout(150);

  const dBefore = await page.locator('.dh-turn-map svg path').first().getAttribute('d');
  const prep = await page.evaluate(() => {
    const body = document.querySelector('[data-conversation-content]');
    const rowsBox = body.querySelector('[data-chat-flow]:not([data-step-process-content]) > [data-slot="conversation.chat.flow"]')
      ?? body.querySelector('[data-chat-flow]:not([data-step-process-content])');
    const port = document.querySelector('[data-conversation-scroll]');
    port.style.overflowAnchor = 'none';
    const beforeHeight = port.scrollHeight, oldTop = port.scrollTop;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 32; i++) {
      const el = document.createElement('div');
      el.dataset.chatFlowKind = 'user';
      el.dataset.chatFlowKey = 'hist-' + i;
      el.dataset.chatAnchorKey = 'hist-' + i;
      el.style.height = '48px';
      el.textContent = '更早加载的历史消息 ' + i;
      frag.append(el);
    }
    rowsBox.prepend(frag);
    const delta = port.scrollHeight - beforeHeight;
    port.scrollTop = oldTop + delta;
    port.dispatchEvent(new Event('scroll'));
    return { delta, topAfter: port.scrollTop, rangeAfter: port.scrollHeight - port.clientHeight };
  });
  assert.ok(prep.delta > 500, 'prepended rows increased scrollHeight: ' + prep.delta);
  await page.waitForTimeout(200);

  const afterLoad = await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-scroll]');
    const rail = document.querySelector('.dh-turn-map');
    return {
      d: rail.querySelector('svg path').getAttribute('d'),
      now: Number(rail.getAttribute('aria-valuenow')),
      expected: Math.round(port.scrollTop / (port.scrollHeight - port.clientHeight) * 100),
    };
  });
  assert.notEqual(afterLoad.d, dBefore, 'picture cache redrawn after origin shifted on prepend');
  assert.ok(Math.abs(afterLoad.now - afterLoad.expected) <= 1, `aria-valuenow ${afterLoad.now} tracks scroll percent ${afterLoad.expected}`);

  // Press thumb without moving: position must not jump (unified rail-top coordinates).
  const track = await page.locator('.dh-turn-map').boundingBox();
  const thumb = await page.locator('.dh-map-thumb').boundingBox();
  const startTop = await page.locator('[data-conversation-scroll]').evaluate(el => el.scrollTop);
  const grabX = thumb.x + thumb.width / 2, grabY = thumb.y + Math.min(8, thumb.height / 2);
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.waitForTimeout(80);
  const pressedTop = await page.locator('[data-conversation-scroll]').evaluate(el => el.scrollTop);
  assert.ok(Math.abs(pressedTop - startTop) < 3, `pressing thumb must not jump scrollTop (${startTop} -> ${pressedTop})`);

  await page.mouse.move(grabX, grabY + 60, { steps: 6 });
  await page.waitForTimeout(100);
  const dragMid = await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-scroll]');
    const rail = document.querySelector('.dh-turn-map');
    const thumbEl = rail.querySelector('.dh-map-thumb');
    return { top: port.scrollTop, range: port.scrollHeight - port.clientHeight, transform: thumbEl.style.transform };
  });
  assert.ok(dragMid.top > pressedTop + 50, `dragging down increases scrollTop (${pressedTop} -> ${dragMid.top})`);
  await page.mouse.up();
  await page.waitForTimeout(100);

  const endState = await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-scroll]');
    const rail = document.querySelector('.dh-turn-map');
    const thumbEl = rail.querySelector('.dh-map-thumb');
    const m = thumbEl.style.transform.match(/translateY\(([-\d.]+)px\)/);
    const ty = m ? Number(m[1]) : NaN;
    const railH = rail.getBoundingClientRect().height;
    const thumbH = thumbEl.getBoundingClientRect().height;
    const travel = railH - thumbH;
    const actualRatio = travel > 0 ? ty / travel : 0;
    const scrollRatio = port.scrollTop / (port.scrollHeight - port.clientHeight);
    // Cleanup prepended fixture rows.
    for (const el of document.querySelectorAll('[data-chat-flow-key^="hist-"]')) el.remove();
    return { actualRatio, scrollRatio };
  });
  assert.ok(Math.abs(endState.actualRatio - endState.scrollRatio) < 0.03,
    `thumb position matches scroll ratio after release (${endState.actualRatio.toFixed(3)} vs ${endState.scrollRatio.toFixed(3)})`);

  // Holding thumb stationary mid-drag must not oscillate between target and readback.
  const thumb2 = await page.locator('.dh-map-thumb').boundingBox();
  const gx = thumb2.x + thumb2.width / 2, gy = thumb2.y + 10;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx, gy + 30, { steps: 4 });
  await page.waitForTimeout(80);
  const samples = [];
  for (let i = 0; i < 3; i++) {
    samples.push(await page.evaluate(() => ({
      top: document.querySelector('[data-conversation-scroll]').scrollTop,
      transform: document.querySelector('.dh-map-thumb').style.transform,
    })));
    await page.waitForTimeout(60);
  }
  await page.mouse.up();
  assert.equal(samples[0].transform, samples[1].transform, 'thumb transform stable while pointer held still');
  assert.equal(samples[1].transform, samples[2].transform, 'thumb transform stable across extra frames');
  assert.ok(Math.abs(samples[0].top - samples[2].top) < 1, 'scrollTop stable while pointer held still (no ping-pong)');

  // Host virtualizer unmounts inner tick buttons when hidden: node must stay hidden (no hide/show loop).
  const railState = await page.evaluate(async () => {
    const nav = document.querySelector('[data-host-rail]');
    if (!nav) return { missing: true };
    for (const btn of nav.querySelectorAll('button[data-index]')) btn.remove();
    const port = document.querySelector('[data-conversation-scroll]');
    port.dispatchEvent(new Event('scroll'));
    await new Promise(r => setTimeout(r, 150));
    return { display: getComputedStyle(nav).display, decoyDisplay: getComputedStyle(document.querySelector('[data-decoy-rail]')).display };
  });
  assert.ok(!railState.missing, 'native nav exists before button unmount');
  assert.equal(railState.display, 'none', 'native nav stays hidden after virtualizer unmounts buttons');
  assert.notEqual(railState.decoyDisplay, 'none', 'other nav with data-index buttons is not hidden by turn-rail rule');
  console.log('PASS native scrollbar hidden, host tick rail hidden/returned, prepend history redraw & thumb drag sync');
}


export async function runPagingLockScenario(page) {
  const assert = (await import('node:assert/strict')).default;
  // Simulate host paging-preserving lock: cleared by capture wheel intent on scroller,
  // otherwise on scroll force-scrolls back to anchor (mimics ChatViewport.preserve writeback).
  await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-content][data-conversation-variant="main"] [data-conversation-scroll]');
    port.scrollTop = Math.round((port.scrollHeight - port.clientHeight) * 0.4);
  });
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-content][data-conversation-variant="main"] [data-conversation-scroll]');
    const state = window.__simPaging = { anchor: Math.round(port.scrollTop), active: true };
    window.__simOnWheel = e => { if (e.deltaY === 0) state.active = false; };
    window.__simOnScroll = () => { if (state.active) port.scrollTop = state.anchor; };
    port.addEventListener('wheel', window.__simOnWheel, { capture: true, passive: true });
    port.addEventListener('scroll', window.__simOnScroll, { passive: true });
  });
  await page.waitForTimeout(80);

  const thumb = await page.locator('.dh-map-thumb').boundingBox();
  const before = await page.evaluate(() => document.querySelector('[data-conversation-content][data-conversation-variant="main"] [data-conversation-scroll]').scrollTop);
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + 10);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + 10 + i * 14);
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
  await page.waitForTimeout(200);

  const result = await page.evaluate(() => {
    const port = document.querySelector('[data-conversation-content][data-conversation-variant="main"] [data-conversation-scroll]');
    const out = { unlocked: !window.__simPaging.active, after: port.scrollTop, anchor: window.__simPaging.anchor };
    port.removeEventListener('wheel', window.__simOnWheel, { capture: true });
    port.removeEventListener('scroll', window.__simOnScroll);
    delete window.__simPaging; delete window.__simOnWheel; delete window.__simOnScroll;
    return out;
  });
  assert.ok(Math.abs(before - result.anchor) < 2, 'started at anchor');
  assert.ok(result.unlocked, 'minimap pointerdown sent reader-intent signal that unlocked host paging preservation');
  assert.ok(Math.abs(result.after - result.anchor) > 20, `scrolled away from anchor without bounce-back (${result.anchor} -> ${result.after})`);
  console.log('PASS paging-preserving lock released by reader-intent signal and release position holds');
}
