import { eventEvidence, nextStepId, projectPlan, projectSummary, toolEvidence } from './project-evidence.mjs';
import { check } from './requests.mjs';

// A committed card is a reason to check the last blocker, never proof that
// the work is done. Intervening plans and user turns supersede that target.
export function reviewStepId({ treeId, commit, pending, runs, plan }) {
  if (!treeId || !commit || pending) return null;
  const last = runs.find(r => r.mode !== 'sync');
  if (last?.mode !== 'execute' || last.status !== 'completed'
      || last.treeId !== treeId || last.resultRevision !== commit.revision) return null;
  return plan.find(step => step.id === last.stepId && step.status === 'blocked')?.id ?? null;
}

export function startRun(project, id, mode, at, turn = null) {
  const run = { id, mode, turn, at, status: turn === null ? 'queued' : 'running', summary: '', evidence: [] };
  // The user approves the step visible at dispatch. A subsequent priority
  // change must not silently switch the task in the middle of the turn.
  if (mode === 'execute') {
    run.stepId = nextStepId(project.plan);
    if (project.treeId) run.treeId = project.treeId;
    check(!project.plan.length || run.stepId, 'INVALID', '当前计划没有可执行的步骤，请先规划或在项目对话中核对状态。');
  }
  if (mode === 'sync') run.stepId = reviewStepId(project);
  project.runs.unshift(run);
  project.runs.length = Math.min(8, project.runs.length);
  return run;
}

export const activeRun = project => project.runs.find(r => r.status === 'queued' || r.status === 'running');

// Retain failures first, then verified outcomes, without reordering the history.
function priority(e) {
  if (e.kind === 'failed') return 4;
  if (e.kind === 'changed') return 0;
  if (e.kind === 'presented' || e.exitCode === 0) return 2;
  return e.exitCode == null ? 1 : 3;
}

export function limitedEvidence(items, limit) {
  if (items.length <= limit) return items;
  return items.map((_, i) => i)
    .sort((a, b) => priority(items[b]) - priority(items[a]) || b - a)
    .slice(0, limit).sort((a, b) => a - b).map(i => items[i]);
}

function remember(map, key, call) {
  map.delete(key);
  map.set(key, call);
  if (map.size > 96) map.delete(map.keys().next().value);
  return call;
}

// An inbox claim can be rejected before user/message. Only the admitted
// request becomes running, and only that turn may settle it.
export function trackProject(project, get, now, changed) {
  const calls = new Map(), jobs = new Map();
  const byTurn = n => n != null && project.runs.find(r => r.turn === n);
  const pending = id => project.runs.find(r => r.id === id && r.turn === null && ['queued', 'unknown'].includes(r.status));
  let turn = activeRun(project)?.turn ?? null, claimed;

  function record(run, items, call) {
    if (!run || !items.length) return;
    let updated = false;
    for (const item of items) {
      if (item.path && run.evidence.some(e => e.kind === item.kind && e.root === item.root && e.path === item.path)) continue;
      // A foreground shell may also settle a host job under the same call.
      if (call && !item.path) {
        if (call.receipt && priority(call.receipt) >= priority(item)) continue;
        const index = run.evidence.indexOf(call.receipt);
        if (index >= 0) run.evidence.splice(index, 1);
        call.receipt = item;
      }
      run.evidence.push(item);
      updated = true;
    }
    if (!updated) return;
    run.evidence = limitedEvidence(run.evidence, 24);
    changed();
  }

  function admit(source) {
    const prior = byTurn(turn);
    const run = pending(source.rpcId);
    if (run) {
      // The SDK admits native steering before the queued prompt in one step.
      if (prior && prior.mode !== 'chat') return;
      project.runs = [run, ...project.runs.filter(r => r !== prior && r !== run)];
      run.turn = turn;
      run.status = 'running';
    } else {
      if (prior || claimed || source.rpcId?.startsWith('wp_')) return;
      startRun(project, 'chat-' + turn, 'chat', now(), turn);
    }
    changed();
  }

  function invocation({ callId, rootCallId }) {
    const call = calls.get(callId);
    if (call) return call;
    const root = calls.get(rootCallId);
    if (!root) return;
    remember(calls, rootCallId, root);
    return remember(calls, callId, {turn: root.turn});
  }

  function readPlan(session, event) {
    const snapshot = projectPlan(get('sessionProjections'), session, event);
    if (snapshot && (snapshot.treeId !== project.treeId || JSON.stringify(snapshot.plan) !== JSON.stringify(project.plan))) {
      Object.assign(project, snapshot);
      changed();
    }
  }

  function event(session, event) {
    const {type, data} = event;
    if (type === 'turn/start') {
      turn = data.turn;
      claimed = undefined;
      calls.clear();
      return;
    }
    if (type === 'agent/inbox/claimed' && turn === data.turn) {
      const id = data.message?.source?.rpcId;
      if (pending(id)) claimed = id;
      return;
    }
    if (type === 'user/message' && turn !== null && ['user', 'retry', 'user-rpc'].includes(data.source?.kind)) {
      return admit(data.source);
    }
    if (type === 'turn/end') {
      if (turn !== data.turn) return;
      const reason = data.reason?.kind;
      const run = byTurn(turn) ?? pending(claimed);
      turn = null;
      claimed = undefined;
      if (!run || (run.turn !== null && run.status !== 'running')) return;
      run.status = reason === 'completed' ? (run.turn === null ? 'unknown' : 'completed')
        : reason === 'blocked' ? 'blocked' : reason === 'aborted' ? 'aborted' : 'error';
      readPlan(session, event);
      changed();
      return;
    }
    if (type === 'todo/write' || type.startsWith('plugin:timeline/')) {
      // Read after the host has folded the event, including manual priority changes.
      queueMicrotask(() => readPlan(session, event));
      return;
    }
    if (type === 'assistant/message') {
      const run = byTurn(data.turn);
      const summary = run && projectSummary(event);
      if (summary) { run.summary = summary; changed(); }
      return;
    }
    if (type === 'tool/call' && data.turn === turn) {
      remember(calls, data.callId, {turn});
    } else if (type === 'job/registered' && data.owner === session.id && data.toolCall) {
      // Model call IDs may repeat. Only a host job ID survives the next turn.
      const call = invocation(data.toolCall);
      if (call) remember(jobs, data.jobId, call);
    } else if (type === 'job/settled' && data.owner === session.id) {
      const call = jobs.get(data.jobId);
      jobs.delete(data.jobId);
      if (call) record(byTurn(call.turn), eventEvidence(project.roots, session, event, get), call);
    } else if (type === 'workspace/changes' || type === 'deliverables/presented') {
      // workspaceChanges stores its summary immediately *after* emitting.
      queueMicrotask(() => record(byTurn(data.turn), eventEvidence(project.roots, session, event, get)));
    }
  }

  function tool(exec, result) {
    const call = invocation(exec);
    if (call) record(byTurn(call.turn), toolEvidence(project.roots, exec, result), call);
  }
  return { event, tool, readPlan };
}
