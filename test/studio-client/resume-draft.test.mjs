import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { preview } from '../../src/dshome/platform/studio/client/preview.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

const boardDef = { version: 3, name: '通用测试台', tables: [], views: [] };
const boardObj = { id: 'b1', name: '通用测试台', project: '', revision: 1, archived: false, definition: boardDef, data: {}, bindings: {}, evidence: [] };

function makeApi() {
  const startRequests = [];
  const api = {
    t: (_k, fb) => fb,
    setDirty() {},
    subscribe() { return () => {}; },
    async studio(req) {
      if (req.action === 'list') return { boards: [{ id: boardObj.id, name: boardObj.name, project: '', revision: 1, archived: false }] };
      if (req.action === 'get') return structuredClone(boardObj);
      if (req.action === 'start') {
        startRequests.push(structuredClone(req));
        return { jobId: 'new-job-' + startRequests.length, status: 'running', revision: 1, events: [] };
      }
      if (req.action === 'poll') return { jobId: req.jobId, status: 'running', revision: 1, events: [] };
      throw new Error('unexpected studio action ' + req.action);
    },
  };
  return { api, startRequests };
}

const tick = () => new Promise(r => setTimeout(r, 20));

test('tab.resumeDraft sends start with server retryOf reference, fresh consent and CAS board revision, and guards invalid states', async t => {
  const { api, startRequests } = makeApi();
  const session = createStudioSession(api, { pollMs: 50, renewMs: 1000 });
  t.after(() => session.dispose());
  await session.reload();
  const tab = session.open('desk', { id: 'b1' });
  for (let i = 0; i < 20 && tab.read().board?.id !== 'b1'; i++) await tick();
  assert.equal(tab.read().board?.id, 'b1');

  tab.set({
    page: 'create',
    form: { ...tab.read().form, prompt: '继续修改这张通用台', model: { provider: 'prov-x', model: 'mod-y' }, root: '' },
    job: { jobId: 'old-failed-job', status: 'failed', revision: 2, events: [], hasWorkDraft: true, error: '制作超时，任务已取消。' },
    lastFailure: { error: '制作超时，任务已取消。' },
    busy: '',
  });

  await tab.resumeDraft();
  assert.equal(startRequests.length, 1);
  const req = startRequests[0];
  assert.equal(req.action, 'start');
  assert.equal(req.retryOf, 'old-failed-job');
  assert.equal(req.consent, true);
  assert.equal(req.provider, 'prov-x');
  assert.equal(req.model, 'mod-y');
  assert.equal(req.id, 'b1');
  assert.equal(req.expectedRevision, 1);
  assert.equal(req.prompt, '继续修改这张通用台');
  assert.equal(tab.read().job?.jobId, 'new-job-1', 'tab now shows new running job');
  assert.equal(tab.read().lastFailure, null, 'old failure cleared on resume');

  // Guard: job without hasWorkDraft does nothing.
  tab.set({ job: { jobId: 'j-no-draft', status: 'failed', hasWorkDraft: false }, busy: '' });
  await tab.resumeDraft();
  // Guard: running job does nothing.
  tab.set({ job: { jobId: 'j-running', status: 'running', hasWorkDraft: true }, busy: '' });
  await tab.resumeDraft();
  // Guard: missing model does nothing and sets NO_MODEL issue.
  tab.set({ job: { jobId: 'j-nomodel', status: 'failed', hasWorkDraft: true }, form: { ...tab.read().form, model: null }, busy: '' });
  await tab.resumeDraft();
  assert.equal(startRequests.length, 1, 'no extra start RPC for guarded states');
});

test('Job view renders continue-draft button only for failed/stopped job with hasWorkDraft and invokes tab.resumeDraft on click', () => {
  const runtime = createRuntime();
  const { Job } = preview(runtime.React, controls(runtime.React));
  const t = key => ({
    Stopped: '任务已停止，未应用草案。', Failed: '制作未完成', BackForm: '返回修改',
    ResumeDraft: '基于当前草案继续修改', ResumeDraftHint: '提示文案',
  })[key] ?? key;

  let calls = 0;
  const sBase = {
    page: 'create', board: boardObj, form: { model: { provider: 'p', model: 'm' } },
    job: { jobId: 'j1', status: 'stopped', revision: 1, events: [], hasWorkDraft: true, error: '手动停止原因' },
    busy: '', stopFailed: false,
  };
  const tab = { stop() {}, resumeDraft() { calls++; } };

  runtime.mount(runtime.h(Job, { x: { s: sBase, t, tab } }));
  const btn = runtime.find(n => n.props?.['data-resume-draft'] === 'true');
  assert.ok(btn, 'resume button rendered when hasWorkDraft');
  assert.equal(runtime.textOf(btn), '基于当前草案继续修改');
  runtime.click(btn);
  assert.equal(calls, 1);

  const sNoDraft = { ...sBase, job: { ...sBase.job, hasWorkDraft: undefined } };
  runtime.update(runtime.h(Job, { x: { s: sNoDraft, t, tab } }));
  assert.equal(runtime.find(n => n.props?.['data-resume-draft'] === 'true'), undefined, 'resume button hidden without server snapshot');

  const sReady = { ...sBase, job: { ...sBase.job, status: 'ready', draft: { definition: boardDef, data: {} } } };
  void sReady;
});


test('resumeDraft appends last supplementary reply from lastFailure or replies once without duplication', async t => {
  const { api, startRequests } = makeApi();
  const session = createStudioSession(api, { pollMs: 50, renewMs: 1000 });
  t.after(() => session.dispose());
  await session.reload();
  const tab = session.open('desk', { id: 'b1' });
  for (let i = 0; i < 20 && tab.read().board?.id !== 'b1'; i++) await tick();

  tab.set({
    page: 'create',
    form: { ...tab.read().form, prompt: '继续修改小说台', model: { provider: 'prov-x', model: 'mod-y' }, root: '' },
    replies: ['旧补充不优先'],
    job: { jobId: 'old-failed-1', status: 'failed', revision: 2, events: [], hasWorkDraft: true, error: 'x [WH-A-BUDGET]' },
    lastFailure: { error: 'x [WH-A-BUDGET]', replies: ['我要 SOTA 级成书质量', '重点加强章节连贯性'] },
    busy: '',
  });
  await tab.resumeDraft();
  assert.equal(startRequests.at(-1).prompt, '继续修改小说台\n补充要求：重点加强章节连贯性', 'prefers lastFailure last reply over older s.replies');
  assert.ok(!tab.read().replies.some(r => r.includes('\n补充要求：')), 'combined prompt is not pushed into replies list');

  tab.set({
    job: { jobId: 'old-failed-2', status: 'failed', revision: 3, events: [], hasWorkDraft: true },
    lastFailure: { error: 'y', replies: [] },
    replies: ['来自会话的补充'],
    busy: '',
  });
  await tab.resumeDraft();
  assert.equal(startRequests.at(-1).prompt, '继续修改小说台\n补充要求：来自会话的补充', 'falls back to s.replies last item');

  tab.set({
    form: { ...tab.read().form, prompt: '继续修改小说台 重点加强章节连贯性' },
    replies: ['重点加强章节连贯性'],
    lastFailure: { error: 'x', replies: ['重点加强章节连贯性'] },
    job: { jobId: 'old-failed-3', status: 'failed', revision: 4, events: [], hasWorkDraft: true },
    busy: '',
  });
  await tab.resumeDraft();
  assert.equal(startRequests.at(-1).prompt, '继续修改小说台 重点加强章节连贯性', 'does not append reply already contained in prompt');
});

test('failed Job view shows recoverable-ended note when snapshot resumable and dedupes OVER_BUDGET tag aliases', async () => {
  const runtime = createRuntime();
  const { Job } = preview(runtime.React, controls(runtime.React));
  const { studioZh } = await import('../../src/dshome/platform/studio/client/locale.mjs');
  const t = key => studioZh['studio' + key] ?? key;
  const tab = { stop() {}, resumeDraft() {} };
  const makeState = hasWorkDraft => ({
    page: 'create', board: boardObj, form: { model: { provider: 'p', model: 'm' } },
    job: { jobId: 'j-b', status: 'failed', revision: 2, events: [], ...(hasWorkDraft ? { hasWorkDraft: true } : {}) },
    lastFailure: { error: '小时模型预算已用完。 [WH-A-BUDGET]', code: 'OVER_BUDGET', events: [], replies: [] },
    busy: '', stopFailed: false,
  });

  runtime.mount(runtime.h(Job, { x: { s: makeState(true), t, tab } }));
  let text = runtime.text();
  assert.ok(text.includes(studioZh.studioEndedRecoverable), 'recoverable snapshot shows recoverable note');
  assert.ok(!text.includes(studioZh.studioEnded), 'recoverable snapshot does not show unrecoverable note');
  assert.ok(!text.includes('小时模型预算已用完。 [WH-A-BUDGET] [OVER_BUDGET]'), 'OVER_BUDGET code not appended redundantly after WH-A-BUDGET');

  runtime.update(runtime.h(Job, { x: { s: makeState(false), t, tab } }));
  text = runtime.text();
  assert.ok(text.includes(studioZh.studioEnded), 'non-recoverable failure shows standard ended note');
});
