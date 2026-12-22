// The real packed API, guard and navigation interact with the source business
// functions used by the center. Not a mounted UI or a model/inference test.
import assert from 'node:assert/strict';
import { panel } from '../platform-acceptance/runtime.mjs';
import { centerSession, navigationState, previewCommand } from '../../src/dshome/platform/center/session.mjs';
import { assistantDraft } from '../../src/dshome/platform/ai/client.mjs';
import { readModule } from '../../src/dshome/platform/core/index.mjs';
import { createQueue, session as boardSession } from '../../src/dshome/platform/modules/drafts.mjs';

export async function exercise({ api: fixture, calls, client, ready }, original, template) {
  const { api, nav, layout, guarded, checkPanel, primary } = fixture;
  const center = centerSession(api);
  const read = () => center.read().state;
  await center.reload();
  assert.deepEqual(read(), original);
  center.connect();
  const publish = () => nav.publish(navigationState(center));
  const first = original.active;
  const before = calls.length;
  const stale = publish();
  // Without a center teardown, a batched detour must retain the same commands.
  layout.selectPanel('other'); checkPanel('other');
  nav.enter(); checkPanel(panel);
  assert.equal(nav.getSnapshot().ready, true, 'lost publisher on an immediate return');
  const make = primary();
  assert.equal(make.props.disabled, false);
  make.props.onClick(new CustomEvent('click', { detail: 0 }));
  assert.equal(center.view().sheet.kind, 'Create');
  // Click before the next publication: the command closure must recheck state.
  assert.equal(await nav.open(first), false);
  center.update({ prompt: 'DRAFT_ONLY' });
  const task = Promise.withResolvers();
  const app = { ...template, name: `Synthetic ${original.revision}` };
  const generating = center.generate(() => task.promise);
  const release = publish();
  assert.equal(guarded(), true);
  assert.equal(primary().props.disabled, true);
  assert.equal(nav.home(), false); assert.equal(nav.create(), false);
  nav.leave(); release(); checkPanel(null);
  assert.equal(nav.getSnapshot().items.length, 0);
  assert.equal(nav.create(), false);
  assert.equal(guarded(), true);
  task.resolve(app); await generating;
  nav.enter(); checkPanel(panel);
  assert.equal(nav.getSnapshot().ready, false, 'retired commands must not come back');
  assert.equal(centerSession(api), center);
  assert.equal(center.view().sheet.kind, 'Preview');
  assert.equal(center.view().prompt, 'DRAFT_ONLY');
  const preview = publish(); stale();
  assert.equal(nav.getSnapshot().ready, true);
  assert.equal(await nav.open(first), false);
  assert.equal(calls.length, before, 'navigation cannot autosubmit a preview');
  const draft = center.view().sheet;
  await center.dispatch(previewCommand(draft, draft.app, read()));
  center.update({ sheet: null, prompt: '', home: false });
  assert.equal(guarded(), false);
  const second = read().active;
  assert.notEqual(first, second);
  preview();
  const board = publish();
  assert.equal(nav.getSnapshot().items.find(row => row.current).id, second);
  const assistant = assistantDraft(api);
  const endpoint = { boardId: second, key: 'memo' };
  center.update({ sheet: { kind: 'Assistant', boardId: second, draft: assistant } });
  assistant.edit(read(), [{ endpoint, includeData: false }], 'UNSENT_ONLY');
  assert.equal(guarded(), true);
  layout.selectPanel('other'); board(); checkPanel('other');
  nav.enter(); checkPanel(panel);
  assert.equal(center.view().sheet.draft.read(read(), endpoint).prompt, 'UNSENT_ONLY');
  center.update({ sheet: null });
  assert.equal(guarded(), false);
  const store = boardSession(api, second);
  const queue = createQueue({ boardId: second, store,
    read: (key, state = read()) => readModule(state, second, key),
    send: center.dispatch, changed() {}, mark: dirty => api.setDirty(second, dirty) });
  const off = center.registerFlush(second, queue.flush);
  try {
    queue.stage('memo', readModule(read(), second, 'memo'), { text: 'RESUME' });
    queue.pause();
    nav.leave(); checkPanel(null); assert.equal(guarded(), true);
    nav.enter(); checkPanel(panel);
    assert.equal(boardSession(api, second).drafts.size, 1);
    const retire = publish();
    const opening = nav.open(first);
    assert.equal(await nav.open(first), false, 'do not double-submit before publication');
    assert.equal(await opening, true);
    assert.equal(read().active, first);
    assert.equal(readModule(read(), second, 'memo').data.text, 'RESUME');
    assert.equal(store.drafts.size, 0); assert.equal(guarded(), false);
    retire(); assert.equal(nav.create(), false);
  } finally { queue.pause(); off(); }

  // Interrupt the real SDK connection while a draft is paused outside Whale.
  // A failed flush must neither replay itself nor switch the user to another desk.
  const offline = boardSession(api, first);
  const edits = createQueue({ boardId: first, store: offline,
    read: (key, state = read()) => readModule(state, first, key),
    send: center.dispatch, changed() {}, mark: dirty => api.setDirty(first, dirty) });
  const unregister = center.registerFlush(first, edits.flush);
  try {
    edits.stage('memo', readModule(read(), first, 'memo'), { text: 'OFFLINE_ONLY' });
    edits.pause();
    nav.leave();
    const connected = ready(2);
    client.connection.reconnect(); await connected;
    nav.enter(); checkPanel(panel);
    assert.equal(center.read().blocked, true);
    await assert.rejects(edits.flush(), { code: 'conflict' });
    await center.reload();
    const retire = publish();
    assert.equal(await nav.open(second), false); assert.equal(read().active, first);
    const [id, draft] = offline.drafts.entries().next().value;
    assert.equal(draft.data.text, 'OFFLINE_ONLY'); assert.ok(draft.error);
    assert.equal(guarded(), true);
    edits.discard(id); assert.equal(guarded(), false);
    retire();
  } finally { edits.pause(); unregister(); }
  assert.ok(!/UNSENT_ONLY|DRAFT_ONLY|OFFLINE_ONLY/.test(JSON.stringify(calls)));
  return read();
}
