import { randomUUID } from 'node:crypto';
import { agentFailure, probeError } from './preflight.mjs';
import { check, failure, problem, bytes, description } from './requests.mjs';
import { amendDraft, clean, checkedDraft, draftOf, fromSource, localDraft, refreshDraft, verifyEvidence } from './drafts.mjs';
import { aggregateUsage } from '../../ai/usage.mjs';
import { createModelBudget } from '../engine/budget.mjs';

const timeout = null, expiry = null;
const leaseMs = 300_000;
const background = new Set(['start','refresh','bind']);
const inactive = job => ['failed','stopped','committed'].includes(job.status);
const archivedMessage = '工作台已归档，只读。请先恢复（取消归档）后再修改。';
function referencesBoard(job, id) {
  const input = job.input;
  return input?.id === id ||
    (input?.action === 'compose' && Array.isArray(input.selections) && input.selections.some(part => part.id === id)) ||
    job.board?.id === id || job.boardId === id;
}
function forget(job) {
  clearTimeout(job.timer);
  clearInterval(job.monitor);
  job.peer?.removeEventListener('abort', job.disconnect);
  job.controller.abort();
  job.source?.revoke();
  delete job.source;
  delete job.board;
  delete job.draft;
  delete job.proposal;
  delete job.review;
  delete job.receipts;
  delete job.refresh;
  delete job.input;
  delete job.question;
  delete job.transcript;
  if (job.status === 'committed') delete job.savedWork;
}
function end(job, status, message) {
  job.status = status;
  if (message) job.error = message;
  forget(job);
}
function snapshot(job, budget) {
  const {jobId, status, revision, events} = job;
  const result = { jobId, status, revision, events };
  for (const key of ['error','errorCode','question','questionKind','questionGaps','refresh','boardId']) if (job[key] !== undefined) result[key] = job[key];
  if (['failed','stopped'].includes(status) && job.savedWork) result.hasWorkDraft = true;
  if (job.usage) result.usage = job.usage;
  if (job.modelJob || job.usage) result.budget = budget?.snapshot();
  if (status === 'ready') {
    result.draft = clean(job.draft);
    if (job.review) result.review = job.review;
  }
  return result;
}
function active(job) {
  try {
    const now = Date.now();
    return now < job.expiresAt && now < job.leaseUntil && now < job.turnUntil &&
      !job.controller.signal.aborted && !job.peer?.aborted && job.owner() === true;
  }
  catch { return false; }
}
function leaseExpiredMessage() {
  return `超过 ${Math.round(leaseMs / 1000)} 秒未收到页面续期或轮询（可能因窗口休眠、后台节流或网络中断），任务已停止，未应用草案。`;
}
function sweepJob(job) {
  if (inactive(job)) return;
  const now = Date.now(), expired = [];
  if (Number.isFinite(job.leaseUntil) && now >= job.leaseUntil) expired.push([job.leaseUntil, 'lease']);
  if (Number.isFinite(job.turnUntil) && now >= job.turnUntil) expired.push([job.turnUntil, 'turn']);
  if (now >= job.expiresAt) expired.push([job.expiresAt, 'expiry']);
  if (expired.length) {
    expired.sort((a, b) => a[0] - b[0]);
    const kind = expired[0][1];
    if (kind === 'turn') { end(job, 'failed', '制作超时，任务已取消。'); return; }
    if (kind === 'lease') { end(job, 'stopped', leaseExpiredMessage()); return; }
    end(job, 'stopped', '任务已超过最长保留时间，已停止，未应用草案。');
    return;
  }
  const ownerOk = (() => { try { return job.owner() === true; } catch { return false; } })();
  if (job.peer?.aborted || job.controller.signal.aborted) {
    end(job, 'stopped', '连接已断开或已被重置，任务已停止，未应用草案。');
    return;
  }
  if (!ownerOk) end(job, 'stopped', '本次操作授权已失效，任务已停止，未应用草案。');
}
function assertLive(job) {
  if (active(job)) return;
  sweepJob(job);
  if (!inactive(job)) job.disconnect();
  throw problem('CANCELLED', '任务已停止或本次授权已过期，请重新确认。');
}
function log(job, message) {
  if (message && typeof message === 'string') {
    job.events.push({message:message.slice(0, 512)});
    if (job.events.length > 100) job.events.shift();
  }
}
function prepare(job, ports, draft, amended = false, budget, review) {
  assertLive(job);
  // Keep task receipts in memory separately: neither the browser nor storage
  // receives a token. A follow-up turn uses the original maker draft.
  job.receipts = verifyEvidence(draft, job.source, job.board);
  if (!amended && ['start','bind'].includes(job.input.action)) {
    check(!job.source || job.receipts.length, 'DENIED', '已授权的项目任务缺少实际来源，请重新调查。');
  }
  if (job.input.action === 'bind') {
    for (const item of job.input.bindings) {
      const binding = draft.bindings?.[item.table];
      check(binding?.receipt && binding.version === item.version && binding.path === item.path,
        'STALE', '来源或映射已改变，请重新查看表头。');
    }
  }
  job.proposal = draft;
  job.review = review;
  job.draft = checkedDraft(ports, draft, job.input.action === 'refresh' ? null : job.board);
  if (!job.board) {
    check(bytes(clean(job.draft)) + bytes(job.draft.data) + 1024 <= 32 * 1024 * 1024, 'CAPACITY');
  }
  job.status = 'ready';
  check(bytes(snapshot(job, budget)) <= 63 * 1024 * 1024, 'CAPACITY');
  log(job, '草案已通过结构及计算检查，请预览并核对来源。');
}

async function make(job, ports, load, budget, taskTimeout) {
  const r = job.input, signal = job.controller.signal;
  const onProgress = event => {
    if (active(job) && job.status === 'running') log(job, typeof event === 'string' ? event : event?.message);
  };
  const onUsage = event => {
    if (!active(job) || job.status !== 'running') return;
    const entries = job.usageEvents ??= [];
    entries.push({
      ...(Number.isSafeInteger(event?.step) ? { step: event.step } : {}),
      ...(event?.attempt === true ? { attempt: true } : {}),
      usage: event?.usage,
    });
    if (entries.length > 128) entries.splice(0, entries.length - 128);
    job.usage = aggregateUsage(entries);
  };
  if (r.id) {
    const board = await load(r.id, r.expectedRevision);
    assertLive(job);
    check(board.archived !== true, 'INVALID', archivedMessage);
    job.board = board;
  }
  assertLive(job);
  if (r.action === 'start') {
    try { await ports.authorizeModel({provider:r.provider, model:r.model}, signal); }
    catch { throw probeError('ROUTE'); }
    assertLive(job);
  }
  if (r.root && !job.source) {
    onProgress('正在核验本次只读目录授权。');
    const source = await fromSource(() => ports.openSources({ root:r.root, signal, authorized:() => active(job) }));
    if (!active(job)) source.revoke();
    assertLive(job);
    job.source = source;
  }
  if (r.action === 'bind') {
    const draft = await fromSource(() => ports.bindDraft(job.board,job.source,r.bindings));
    prepare(job, ports, draft, false, budget);
    return;
  }
  if (r.action === 'refresh') {
    const { draft, receipts } = await fromSource(() => refreshDraft(job.board, job.source, onProgress));
    assertLive(job);
    const refresh = await ports.store.run({action:'previewRefresh', id:r.id, expectedRevision:r.expectedRevision,
      draft:clean(draft)}, () => active(job));
    assertLive(job);
    job.refresh = refresh;
    prepare(job, ports, draft, false, budget);
    job.receipts = [...new Set([...job.receipts, ...receipts])];
    return;
  }
  const previous = job.proposal ?? (job.board ? draftOf(job.board) : undefined);
  const output = await ports.make({prompt:job.transcript, provider:r.provider, model:r.model, signal,
    onProgress, onUsage, budget, source:job.source, draft:previous && structuredClone(previous), requireReview:true,
    timeoutMs:taskTimeout, maxSteps:null, ...(job.savedWork && {...structuredClone(job.savedWork),resuming:true}),
    onDraft:(seedDefinition,seedReview) => {
      if (!signal.aborted && (seedDefinition || seedReview)) job.savedWork = {seedDefinition,seedReview};
    }});
  assertLive(job);
  if (output.kind === 'question') {
    check(typeof output.question === 'string' && output.question.trim() && output.question.length <= 1000);
    if (output.questionKind !== undefined) {
      check(['ambiguity','missing_source','capability_gap'].includes(output.questionKind), 'INVALID', '问题类型无效。');
    }
    if (output.gaps !== undefined) {
            check(Array.isArray(output.gaps) && output.gaps.length > 0 && output.gaps.length <= 8 &&
        output.gaps.every(item => typeof item === 'string' && item.trim() && item.length <= 200 && !/[\u0000-\u001f]/.test(item)),
      'INVALID', '能力缺口列表无效。');
    }
    job.status = 'question';
    job.question = output.question;
    if (output.questionKind !== undefined) job.questionKind = output.questionKind;
    else delete job.questionKind;
    if (output.gaps !== undefined) job.questionGaps = [...output.gaps];
    else delete job.questionGaps;
    return;
  }
  check(output.kind === 'draft');
  prepare(job, ports, output.draft, false, budget, output.review);
}

export function createJobs(ports, { taskTimeout = timeout, taskExpiry = expiry } = {}, budget = createModelBudget()) {
  const jobs = new Map(), pending = new Set();
  function allocate(r, peer, owner) {
    for (const job of jobs.values()) {
      if (jobs.size < 24) break;
      if (inactive(job)) job.disconnect();
    }
    check(jobs.size < 24 && [...jobs.values()].filter(job => !inactive(job)).length < 6,
      'CAPACITY', '待处理草案较多，请先关闭或确认已有草案。');
    const now = Date.now();
    const job = { jobId:randomUUID(), status:'running', revision:1, input:r, events:[],
      boardId:r.id, baseRevision:r.expectedRevision,
      modelJob: ['start','refresh','revise'].includes(r.action),
      expiresAt:taskExpiry === null ? Infinity : now + taskExpiry, turnUntil:Infinity,
      leaseUntil:background.has(r.action) ? now + leaseMs : Infinity,
      peer, owner, controller:new AbortController() };
    job.disconnect = () => {
      if (!inactive(job)) end(job, 'stopped', '连接已断开或任务已被清理，任务已停止，未应用草案。');
      jobs.delete(job.jobId);
      clearTimeout(job.expiry);
    };
    peer?.addEventListener('abort', job.disconnect, {once:true});
    job.monitor = setInterval(() => { sweepJob(job); }, 1000);
    job.monitor.unref?.();
    job.expiry = taskExpiry === null ? null : setTimeout(() => { sweepJob(job); }, taskExpiry);
    if (job.expiry) job.expiry.unref?.();
    jobs.set(job.jobId, job);
    return job;
  }
  function lookup(r, peer) {
    const job = jobs.get(r.jobId);
    check(job && peer === job.peer, 'NOT_FOUND');
    if ('revision' in r) check(job.revision === r.revision, 'STALE');
    if (!inactive(job)) {
      if (r.action === 'poll' && !active(job)) sweepJob(job);
      if (!inactive(job)) assertLive(job);
      if (job.leaseUntil !== Infinity && ['poll','renew','revise','amend','confirm'].includes(r.action)) {
        job.leaseUntil = Date.now() + leaseMs;
      }
    }
    return job;
  }
  function start(job, prompt) {
    const r = job.input;
    if (r.action === 'start') {
      const text = description(prompt, r.root);
      const next = job.transcript ? [job.transcript, ...(job.question ? [`助手提问：${job.question}`] : []), `用户补充：${text}`].join('\n') : text;
      check(next.length <= 16000, 'CAPACITY', '本次制作对话较长，请精简说明。');
      job.transcript = next;
    }
    if (job.status === 'ready') delete job.savedWork;
    delete job.question;
    job.status = 'running';
    delete job.errorCode;
    log(job, r.action === 'start' ? '准备独立制作任务。' : '准备核对项目来源。');
    job.turnUntil = taskTimeout === null ? Infinity : Date.now() + taskTimeout;
    const timer = taskTimeout === null ? null : setTimeout(() => { if (!inactive(job)) end(job, 'failed', '制作超时，任务已取消。'); }, taskTimeout);
    if (timer) timer.unref?.();
    job.timer = timer;
    const load = (id, version) => ports.load(id, version, () => active(job));
    const task = make(job, ports, load, budget, taskTimeout).catch(e => {
      if (inactive(job)) return;
      const mapped = e?.code === 'AGENT_TIMEOUT'
        ? problem('TIMEOUT', '制作超时，任务已取消。')
        : e?.code === 'AGENT_OVER_BUDGET'
        ? problem('OVER_BUDGET', '模型调用预算已耗尽（达到已配置的调用或 token 配额），未自动重试。 [WH-A-BUDGET]')
        : e?.code === 'AGENT_CAPACITY'
          ? problem('CAPACITY', '当前模型调用并发已达上限，已停止且不会自动重试。 [WH-A-CAPACITY]')
          : agentFailure(e) ?? failure(e);
      job.errorCode = mapped.code;
      end(job, 'failed', mapped.publicMessage);
    }).finally(() => {
      clearTimeout(timer);
      if (job.timer === timer) job.turnUntil = Infinity;
      pending.delete(task);
    });
    pending.add(task);
  }
  async function begin(r, access) {
    const {peer, owner, signal, authorized} = access;
    const job = allocate(r, peer, owner);
    try {
      if (r.action === 'start' && r.retryOf) {
        const prior = jobs.get(r.retryOf);
        check(prior && prior !== job && prior.peer === peer, 'NOT_FOUND');
        check(['failed', 'stopped'].includes(prior.status) && prior.savedWork, 'STALE', '可续改的工作草案快照不存在或原任务状态已变化，请重新发起。');
        check((prior.boardId ?? undefined) === (job.boardId ?? undefined), 'STALE', '续改目标工作台与原任务不一致。');
        check((prior.baseRevision ?? undefined) === (job.baseRevision ?? undefined), 'STALE', '工作台基线版本已变化，请先核对最新版本后重新发起。');
        job.savedWork = prior.savedWork;
      }
      if (background.has(r.action)) start(job, r.prompt);
      else {
        const load = (id, rev) => ports.load(id, rev, () => authorized() && active(job));
        if (r.id) {
          job.board = await load(r.id, r.expectedRevision);
          if (r.action !== 'inspectBinding') check(job.board.archived !== true, 'INVALID', archivedMessage);
        }
        if (r.action === 'inspectBinding') {
          job.turnUntil = Date.now() + leaseMs;
          const live = () => authorized() && active(job);
          const linked = AbortSignal.any([signal,job.controller.signal]);
          const source = await fromSource(() => ports.openSources({root:r.root,signal:linked,authorized:live}));
          try {
            check(live(), 'CANCELLED');
            const info = await fromSource(() => ports.inspectBinding(job.board,source,r.path));
            check(live(), 'CANCELLED');
            return {path:info.path, version:info.version, sheets:info.sheets.map(({name,columns,count,firstRow,formulaCount}) =>
              ({name,columns,count,firstRow,formulaCount}))};
          } finally { source.revoke(); job.disconnect(); }
        }
        const draft = await localDraft(ports, r, job.board, job, load, signal);
        check(authorized(), 'CANCELLED');
        prepare(job, ports, draft, false, budget);
      }
      return snapshot(job, budget);
    } catch (e) { job.disconnect(); throw e; }
  }
  async function commit(job, r, { signal, authorized }) {
    const signature = JSON.stringify([r.requestId, r.resolutions ?? null]);
    if (job.status === 'committed') {
      check(signature === job.signature, 'STALE');
      return ports.store.run({action:'receipt', requestId:r.requestId}, authorized);
    }
    check(job.status === 'ready' && !job.committing, 'STALE');
    job.committing = true;
    const input = job.input;
    const canWrite = () => authorized() && active(job);
    try {
      check(!('resolutions' in r) || input.action === 'refresh');
      if (input.action === 'upgrade') {
        const state = await ports.loadLegacy(signal);
        check(state.revision === job.legacyVersion, 'STALE');
      }
      if (input.action === 'compose') for (const selected of input.selections) {
        await ports.load(selected.id, selected.revision, canWrite);
      }
      check(canWrite(), 'CANCELLED');
      if (job.source) check(await fromSource(() => job.source.verify(job.receipts)) === true, 'STALE');
      check(canWrite(), 'CANCELLED');
      const { mappings, base, ...draft } = clean(job.draft);
      const payload = { draft, requestId:r.requestId };
      const target = input.id ? { id:input.id, expectedRevision:input.expectedRevision } : {};
      const command = input.action === 'refresh' ? { action:'refresh', ...payload, ...target, resolutions:r.resolutions ?? {} }
        : input.id ? { action:'revise', ...payload, ...target } : { action:'create', ...payload, project:input.project ?? '' };
      const board = await ports.store.run(command, canWrite);
      check(canWrite(), 'UNCERTAIN');
      job.signature = signature;
      job.boardId = board.id;
      end(job, 'committed');
      return board;
    } catch (e) {
      if (e.code === 'UNCERTAIN' && !inactive(job)) end(job, 'failed', problem('UNCERTAIN').publicMessage);
      throw e;
    } finally { job.committing = false; }
  }
  return {
    revoke(peer) {
      for (const job of jobs.values()) if (job.peer === peer) job.disconnect();
    },
    recheck(peer) {
      for (const job of jobs.values()) {
        if (job.peer !== peer) continue;
        try { if (job.owner() === true) continue; } catch { /* fail closed */ }
        job.disconnect();
      }
    },
    activeFor(id) {
      return [...jobs.values()].filter(job => !inactive(job) && referencesBoard(job, id));
    },
    dropTarget(id) {
      for (const job of [...jobs.values()]) if (referencesBoard(job, id)) {
        try { job.disconnect(); } catch { /* best-effort memory cleanup after commit */ }
      }
    },
    cancelLegacy(ids) {
      const list = Array.isArray(ids) ? ids : [ids];
      for (const job of [...jobs.values()]) {
        try {
          if (job.input?.action === 'upgrade' && list.includes(job.input.boardId)) job.disconnect();
        } catch { /* memory-only cancellation must never affect the platform transaction */ }
      }
    },
    async run(r, access) {
      if (!r.jobId) return begin(r, access);
      const job = lookup(r, access.peer);
      if (r.action === 'renew') {
        check(!inactive(job) && Number.isFinite(job.leaseUntil), 'CANCELLED');
        return { alive:true };
      }
      if (r.action === 'confirm') return commit(job, r, access);
      if (r.action === 'stop' && !inactive(job)) end(job, 'stopped', '已收到停止指令，任务已停止，未应用草案。');
      if (r.action === 'amend') {
        check(job.status === 'ready' && !job.committing && job.input.action !== 'refresh', 'STALE');
        const draft = amendDraft(job.proposal, r.definition, job.draft.base);
        const next = {...job, events:[...job.events], revision:job.revision+1};
        prepare(next, ports, draft, true, budget);
        next.receipts = [...new Set([...job.receipts,...next.receipts])];
        Object.assign(job, next);
      }
      if (r.action === 'revise') {
        check(['ready','question'].includes(job.status) && job.input.action === 'start' && !job.committing, 'STALE');
        start(job, r.prompt);
        job.revision++;
      }
      return snapshot(job, budget);
    },
    async dispose() {
      for (const job of jobs.values()) job.disconnect();
      await Promise.allSettled([...pending]);
    },
  };
}
