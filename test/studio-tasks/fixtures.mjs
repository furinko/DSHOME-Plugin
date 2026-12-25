import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { translator } from '../../src/dshome/platform/studio/client/locale.mjs';
import { createTasks } from '../../src/dshome/platform/studio/client/tasks.mjs';
import { sampleDefinition, boardA, boardB } from '../studio-execution/task-fixtures.mjs';
import { createRuntime, tick } from './runtime.mjs';

export const clone = value => structuredClone(value);
export const definition = () => validateDefinition(clone(sampleDefinition()));
export function boardData() {
  const data = clone(boardA());
  const b = boardB();
  data.items = clone(b.items);
  data.purchase_orders = clone(b.purchase_orders);
  return data;
}
export function makeBoard(overrides = {}) {
  const data = boardData();
  return {
    id: 'board-1', name: '合同审阅台', project: '项目A', revision: 1, archived: false,
    definition: definition(), data, base: clone(data), bindings: {}, evidence: [],
    assumptions: [], checks: [], warnings: [], ...overrides,
  };
}
export function budgetSnapshot(overrides = {}) {
  return {
    limits: {
      maxCallsPerHour: 120, maxMakerStepsPerHour: 60, maxTaskStepsPerHour: 30,
      maxTokensPerHour: 1_000_000, maxTokensPerCall: 16_384, maxActiveCalls: 4,
    },
    used: { calls: 2, makerSteps: 1, taskSteps: 3, tokens: 120 },
    reserved: { tokens: 0 },
    activeCalls: 0,
    remaining: { calls: 118, makerSteps: 59, taskSteps: 27, tokens: 999_880 },
    ...overrides,
  };
}
export const usage0 = () => ({ available: false, calls: 0, unavailableCalls: 0, totals: {} });
export function makeRun(overrides = {}) {
  return {
    id: 'run-1', taskId: 'task-1', attempt: 1, provider: 'fixture', model: 'model-a',
    status: 'completed', baseRevision: 1, maxSteps: 16, maxCalls: 32, maxTokens: 80000,
    timeoutMs: 180000, startedAt: 1000, endedAt: 1200, calls: 2,
    steps: [
      { turn: 1, step: 1, startedAt: 1000, endedAt: 1100, status: 'completed',
        toolCalls: [{ callId: 'c-1', name: 'board_query', status: 'completed', startedAt: 1010, endedAt: 1020 }],
        usage: { available: true, inputTokens: 20, outputTokens: 5 } },
      { turn: 1, step: 2, startedAt: 1110, endedAt: 1180, status: 'completed',
        toolCalls: [{ callId: 'c-2', name: 'proposal_stage', status: 'completed', startedAt: 1120, endedAt: 1130 }],
        usage: { available: true, inputTokens: 10, outputTokens: 5 } },
    ],
    usage: { available: true, calls: 2, unavailableCalls: 0, totals: { inputTokens: 30, outputTokens: 10 } },
    ...overrides,
  };
}
export function makeDraft(overrides = {}) {
  return {
    draftId: 'draft-1', title: '审阅报告', kind: 'markdown', currentRevision: 1,
    label: 'AI 草稿',
    revisions: [{
      revision: 1, sha256: 'a'.repeat(64), chars: 20, createdAt: 1000,
      runId: 'run-1', roleKey: 'contract_reviewer', provider: 'fixture', model: 'model-a',
    }],
    ...overrides,
  };
}
export function makeProposal(task, overrides = {}) {
  const run = task.runs?.[0] ?? { id: 'run-1', baseRevision: 1 };
  return {
    id: 'proposal-1', taskId: task.id, runId: run.id, baseRevision: run.baseRevision, status: 'pending',
    summary: '更新合同风险并新建审阅报告', reason: '依据合同条款',
    operations: [
      { op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中', actionType: 'edit' },
      { op: 'create', table: 'reports', rowId: 'r-new-1', fields: {
        report_code: 'R-1', summary: '条款可控', content: { draftId: 'draft-1', revision: 1 },
      } },
    ],
    draftRefs: [{ draftId: 'draft-1', revision: 1, sha256: 'a'.repeat(64), chars: 20 }],
    sourceLocators: [{ path: 'contracts/acme-nda.md', version: '1', line: 12 }],
    beforePreviews: [{ table: 'contracts', id: 'c1', field: 'risk_level', preview: '低', chars: 1 }],
    createdAt: 1000, updatedAt: 1100,
    ...overrides,
  };
}
export function makeTask(overrides = {}) {
  const base = {
    id: 'task-1', boardId: 'board-1', project: '项目A', templateKey: 'review_contract',
    roleKey: 'contract_reviewer', title: '审阅合同', goalSnapshot: '阅读所选合同并输出审阅报告草稿，等待人工批准。',
    inputs: [{ key: 'contract', table: 'contracts', rowIds: ['c1'] }],
    provider: 'fixture', model: 'model-a', autonomy: 'propose', status: 'awaiting_review',
    revision: 1, usageTotals: { available: true, calls: 2, unavailableCalls: 0, totals: { inputTokens: 30, outputTokens: 10 } },
    createdAt: 1000, updatedAt: 1500,
    plan: { updatedAt: 1400, items: [{ title: '读取合同', status: 'done' }, { title: '起草报告', status: 'in_progress' }] },
    runs: [], drafts: [], proposals: [], approvals: [],
    ...overrides,
  };
  if (!base.runs.length && overrides.runs === undefined) base.runs = [makeRun({ taskId: base.id })];
  return base;
}
export function summaryOf(task) {
  const runs = task.runs ?? [], last = runs.at(-1);
  const open = (task.proposals ?? []).filter(item => ['pending', 'committing', 'uncertain'].includes(item.status));
  return {
    id: task.id, boardId: task.boardId, project: task.project, templateKey: task.templateKey,
    roleKey: task.roleKey, title: task.title, status: task.status, revision: task.revision,
    provider: task.provider, model: task.model, createdAt: task.createdAt, updatedAt: task.updatedAt,
    ...(task.pauseReason ? { pauseReason: task.pauseReason } : {}),
    ...(task.currentRunId ? { currentRunId: task.currentRunId } : {}),
    ...(task.activeRunId ? { activeRunId: task.activeRunId } : {}),
    usageTotals: clone(task.usageTotals),
    ...(task.plan ? { plan: clone(task.plan) } : {}),
    runCount: runs.length,
    ...(last ? { lastRun: {
      id: last.id, attempt: last.attempt, status: last.status, calls: last.calls,
      stepCount: last.steps?.length ?? 0, baseRevision: last.baseRevision,
      usage: clone(last.usage), ...(last.error ? { error: clone(last.error) } : {}),
    } } : {}),
    openProposals: open.length,
    pendingProposals: open.filter(item => item.status === 'pending').length,
    uncertainProposals: open.filter(item => item.status === 'uncertain').length,
    draftCount: task.drafts?.length ?? 0,
  };
}
export function listOk(board, tasks, extra = {}) {
  return {
    ok: true, boardId: board.id, boardRevision: board.revision, archived: board.archived === true,
    halted: false, tasks: tasks.map(task => task.lastRun === undefined ? summaryOf(task) : task),
    budget: budgetSnapshot(), ...extra,
  };
}
export function getOk(board, task, extra = {}) {
  return {
    ok: true, task: clone(task), boardId: board.id, boardRevision: board.revision,
    archived: board.archived === true, halted: false, budget: budgetSnapshot(), ...extra,
  };
}

export const defaultModels = [
  { provider: 'fixture', model: 'model-a', name: 'Model A' },
  { provider: 'fixture', model: 'model-b', name: 'Model B' },
];
export function makeApi({ board, tasks = [], draftText = '', onStudio, onAi, models = defaultModels } = {}) {
  const calls = [], aiCalls = [];
  const api = {
    setDirty() {}, subscribe() { return () => {}; },
    async studio(request, signal) {
      calls.push(clone(request));
      if (onStudio) {
        const custom = await onStudio(request, signal, calls);
        if (custom !== undefined) return custom;
      }
      if (request.action === 'taskList') return listOk(board, tasks);
      if (request.action === 'taskGet') {
        const task = tasks.find(item => item.id === request.taskId);
        if (!task) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
        return getOk(board, task);
      }
      if (request.action === 'taskDraft') {
        const value = typeof draftText === 'function' ? draftText(request) : draftText;
        const text = typeof value === 'string' ? value : (value?.text ?? '');
        const offset = request.offset ?? 0, limit = request.limit ?? 16000;
        const slice = text.slice(offset, offset + limit);
        return {
          ok: true, draftId: request.draftId, revision: request.revision ?? 1,
          sha256: 'a'.repeat(64), chars: text.length, offset, text: slice,
          ...(offset + limit < text.length ? { nextOffset: offset + limit } : {}),
          title: (typeof value === 'object' && value.title) || '审阅报告', label: 'AI 草稿',
        };
      }
      throw Error(`Unexpected request: ${JSON.stringify(request)}`);
    },
    async ai(request) {
      aiCalls.push(clone(request));
      if (onAi) return onAi(request, aiCalls);
      return { models: clone(models) };
    },
  };
  return { api, calls, aiCalls };
}
export function mountTasks(t, { board, api, locale = 'zh', pollMs = 5, issue = null } = {}) {
  const runtime = createRuntime();
  const Tasks = createTasks(runtime.React, controls(runtime.React), { pollMs });
  let currentIssue = issue, currentBoard = board;
  const x = () => ({ api, t: translator(api, locale), state: {}, locale, snap: { issue: currentIssue } });
  const render = () => runtime.update(runtime.h(Tasks, { x: x(), board: currentBoard }));
  const setIssue = value => { currentIssue = value; render(); };
  const setBoard = value => { currentBoard = value; render(); };
  runtime.mount(runtime.h(Tasks, { x: x(), board: currentBoard }));
  t.after(() => runtime.unmount());
  return { runtime, render, setIssue, setBoard };
}
