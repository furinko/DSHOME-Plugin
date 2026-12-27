import { hasInvisibleText, hasLocalPathOrUrl, hasScriptOrCredential } from '../engine/text-guard.mjs';
import { isSensitive } from '../sources/project.mjs';
import { projectLocation } from '../sources/project-evidence.mjs';

const list = value => Array.isArray(value) ? value : [];
const shell = tool => tool === 'pwsh' || tool === 'bash';
const failed = tool => ({ kind: 'failed', tool });
const command = (tool, code) => ({ kind: 'command', tool, exitCode: Number.isSafeInteger(code) ? code : null });

// Mask only relative references for the absolute-path check. Credentials are
// checked against the original text, including anything inside a reference.
const reference = /(?<![\w.:~\\/])(?:\.\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)+/g;
function safeText(value, limit) {
  if (typeof value !== 'string' || hasInvisibleText(value) || hasScriptOrCredential(value) || isSensitive(value)) return;
  const prose = value.replace(reference, path => path.replaceAll('/', ' '));
  if (/[\\/]/.test(prose) || hasLocalPathOrUrl(prose)) return;
  return value.trim().replace(/\s+/g, ' ').slice(0, limit).toWellFormed() || undefined;
}

export function projectSummary(event) {
  if (event?.type !== 'assistant/message' || event.data?.interrupted) return;
  const message = event.data?.message;
  if (message?.role && message.role !== 'assistant') return;
  const blocks = list(message?.content);
  if (blocks.some(block => block?.type === 'tool-call')) return;
  const text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('');
  if (/-----BEGIN .*PRIVATE KEY-----|<think(?:ing)?>/i.test(text)) return;
  // Keep prose here. The native conversation retains rich tables and code.
  const lines = text.replace(/(?:\x60{3}|~~~)[\s\S]*?(?:\x60{3}|~~~|$)/g, ' ')
    .replace(/\*\*|\x60/g, '').replace(/([:=：])\s*\n/g, '$1 ').split(/\r?\n/);
  return lines.filter(line => !/^\s*(?:\||#{1,6}\s)/.test(line))
    .map(line => safeText(line, 600)).filter(Boolean).join('\n').slice(0, 600).toWellFormed() || undefined;
}

const states = ['active', 'pending', 'blocked', 'paused', 'done'];
const priorities = ['P0', 'P1', 'P2', 'P3', undefined];
const actionable = step => step.status === 'active' || step.status === 'pending';

function compareSteps(a, b) {
  if (actionable(a) && actionable(b) && a.priority !== b.priority) {
    return priorities.indexOf(a.priority) - priorities.indexOf(b.priority);
  }
  return states.indexOf(a.status) - states.indexOf(b.status);
}

// Keep the native order in the panel. Prefer the user's priority, then work
// already in progress. Don't lose an actionable step behind old completed ones.
export function nextStepId(plan) {
  return plan.filter(actionable).sort(compareSteps)[0]?.id ?? null;
}

function limitedPlan(plan) {
  if (plan.length <= 32) return plan;
  const keep = new Set(plan.toSorted(compareSteps).slice(0, 32));
  return plan.filter(s => keep.has(s));
}

export function projectPlan(projections, session, event) {
  let snapshot;
  try { snapshot = projections?.getProjections(session, ['timeline', 'todos']); }
  catch { /* An optional projection may be unavailable during startup. */ }
  const { values, meta, asOfSeq } = snapshot ?? {};
  const newer = event && (asOfSeq === undefined || event.seq > asOfSeq);
  const record = newer && session?.id && event.ignorable === true && event.data?.sessionId === session.id && event.data.version === 1;
  const timeline = !meta?.timeline?.error && values?.timeline;
  const active = record && event.type === 'plugin:timeline/select' ? event.data.treeId : timeline?.activeTreeId;
  const tree = record && event.type === 'plugin:timeline/tree' ? event.data.tree
    : list(timeline?.trees).find(t => t?.id && t.id === active);
  const tasks = list(tree?.tasks).filter(t => t && t.status !== 'retired');
  const parents = new Set(tasks.map(t => t.parent));
  const byId = new Map(tasks.map(t => [t.id, t]));
  function priorityOf(task) {
    // Native priorities apply to descendants unless explicitly overridden.
    for (let i = 0; task && i < byId.size; i++, task = byId.get(task.parent)) {
      if (task.priority && priorities.includes(task.priority)) return task.priority;
    }
  }
  const plan = [], seen = new Set();
  for (const task of tasks) {
    if (parents.has(task.id) || seen.has(task.id) || !states.includes(task.status)) continue;
    const id = safeText(task.id, 128), title = safeText(task.title, 240);
    if (!id || id !== task.id || !title) continue;
    seen.add(id);
    const priority = priorityOf(task);
    plan.push({ id, title, status: task.status, ...(priority && { priority }) });
  }
  // Task IDs are only unique within a tree. An explicitly empty tree also
  // supersedes the previously selected tree, including its pending steps.
  if (tree && Array.isArray(tree.tasks)) {
    return { treeId: safeText(tree.id, 128) ?? null, plan: limitedPlan(plan) };
  }
  const todos = newer && event.type === 'todo/write' ? event.data?.todos : !meta?.todos?.error && values?.todos;
  for (const [i, item] of list(todos).entries()) {
    const title = safeText(item?.content, 240);
    if (!title || !['pending', 'in_progress', 'completed'].includes(item.status)) continue;
    const status = item.status === 'in_progress' ? 'active' : item.status === 'completed' ? 'done' : 'pending';
    plan.push({ id: 'todo-' + (i + 1), title, status });
  }
  return plan.length ? { treeId: null, plan: limitedPlan(plan) } : undefined;
}

function files(roots, kind, entries, cwd) {
  const result = new Map();
  for (const entry of entries) {
    if (entry?.before !== undefined && entry.before === entry.after) continue;
    const at = projectLocation(roots, entry?.path, cwd);
    if (!at?.path) continue;
    result.set(at.root + ':' + at.path, { kind, ...at });
    if (result.size === 24) break;
  }
  return [...result.values()];
}

// A successful dispatch may contain a failed command or a partial patch.
export function toolEvidence(roots, exec, result) {
  const tool = exec?.name;
  if (exec?.host || typeof tool !== 'string' || !/^[a-z][\w.-]{0,63}$/i.test(tool) || isSensitive(tool)) return [];
  if (result?.isError === true) return [failed(tool)];
  if (result?.isError !== false) return [];
  const value = result.value;
  if (shell(tool)) {
    if (typeof value === 'string') return [command(tool, null)];
    if (value?.kind !== 'foreground' || !projectLocation(roots, value.cwd)) return [];
    if (value.aborted || value.timedOut || value.signal || value.stopped || value.sandbox?.denied || value.sandbox?.runnerFailed) {
      return [failed(tool)];
    }
    return [command(tool, value.exitCode)];
  }
  if (tool === 'edit' || tool === 'write') return files(roots, 'changed', [value]);
  if (tool === 'apply_patch' && value?.phase === 'commit') {
    const operations = list(value.operations);
    const partial = value.cancelled || operations.some(op => op?.status !== 'completed');
    const changes = operations.flatMap(op =>
      op?.status === 'completed' || op?.status === 'failed' ? list(op.changes) : []);
    const changed = files(roots, 'changed', changes);
    return partial ? [failed(tool), ...changed.slice(0, 23)] : changed;
  }
  return [];
}

// Called after synchronous Session observers return: the recorder stores the
// workspace summary only after appending the event that announces its seq.
export function eventEvidence(roots, session, event, getService) {
  const data = event?.data;
  if (!data || !session?.id) return [];
  try {
    const directory = getService?.('workingDirectory');
    if (directory?.host?.(session)) return [];
    if (event.type === 'workspace/changes' && Number.isSafeInteger(event.seq) && Number.isSafeInteger(data.turn)) {
      const summary = getService('workspaceChanges')?.summary(session.id, event.seq);
      if (summary && summary.turn === data.turn) return files(roots, 'changed', list(summary.files), summary.cwd);
    }
    if (event.type === 'deliverables/presented') {
      return files(roots, 'presented', list(data.files), directory?.get?.(session) ?? session.header?.cwd);
    }
    if (event.type === 'job/settled' && data.jobId && shell(data.kind) && data.owner === session.id) {
      if (data.status !== 'completed' || data.cause !== 'producer' || !data.producerReported) return [failed(data.kind)];
      // The durable event omits exitCode. Never parse its human-readable detail.
      const job = getService('jobs')?.get(data.jobId, session.id);
      if (job?.id === data.jobId && job.owner === session.id && job.kind === data.kind && job.status === 'completed') {
        return [command(data.kind, job.exitCode)];
      }
    }
  } catch { /* Live projections and finished jobs may already have expired. */ }
  return [];
}
