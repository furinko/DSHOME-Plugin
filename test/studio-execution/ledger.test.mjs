import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoardLedger, validateBoardLedger, openBoardLedger, trimLedgerForCapacity, estimateLedgerBytes,
  upsertTask, addReceipt, setLedgerHalted, normalizeLedgerOnOpen, countOpenProposals,
  validateTask, validateRunForTask, validateProposalForTask, validatePlan, usageSummary, emptyUsageSummary,
} from '../../src/dshome/platform/studio/execution/ledger.mjs';
import { BOARD_ID, NOW, makeTask, makeRun, makeProposal, terminalTask, usageSummary0 } from './fixtures.mjs';
import { EXECUTION_LIMITS } from '../../src/dshome/platform/studio/execution/contract.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { sampleDefinition } from './fixtures.mjs';

const clone = value => structuredClone(value);
const digest = n => (n % 16).toString(16).repeat(64);
const receipt = (at, digestChar = 'a') => ({ digest: digestChar.repeat(64), kind: 'commit', at, resultRef: `rev:${at}` });
const terminalRun = (taskId, attempt, id = `run-${attempt}`) => makeRun({
  id, taskId, attempt, status: 'completed', startedAt: 1000 + attempt, endedAt: 1001 + attempt,
});

test('ledger shapes validate and default empty ledger is pure JSON', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  assert.deepEqual(ledger, { version: 1, boardId: BOARD_ID, halted: false, tasks: [], receipts: {} });
  assert.deepEqual(validateBoardLedger(ledger), ledger);
  const task = makeTask({ plan: { updatedAt: 1000, items: [{ title: '读合同', status: 'done' }, { title: '写草稿', status: 'in_progress' }] } });
  assert.doesNotThrow(() => validateTask(task));
  validatePlan(task.plan);
  const withTask = upsertTask(ledger, task);
  assert.equal(withTask.tasks.length, 1);
  assert.deepEqual(ledger.tasks, [], 'upsert must not mutate the input ledger');
  assert.equal(withTask.tasks[0].id, task.id);
  const running = withTask.tasks[0].runs[0];
  assert.equal(running.status, 'running');
  assert.throws(() => validateRunForTask({ ...running, status: 'completed' }, task.id), { code: 'INVALID' });
  const terminal = terminalRun(task.id, 2);
  assert.doesNotThrow(() => validateRunForTask(terminal, task.id));
  assert.equal(validateRunForTask(terminal, task.id).id, terminal.id);
  const proposal = makeProposal(task);
  assert.doesNotThrow(() => validateProposalForTask(proposal, task));
  assert.deepEqual(usageSummary([]), emptyUsageSummary());
  assert.deepEqual(usageSummary([{ usage: { inputTokens: 2, outputTokens: 1 } }, { usage: null }]), {
    available: true, calls: 2, unavailableCalls: 1, totals: { inputTokens: 2, outputTokens: 1 },
  });
});

test('unknown versions and malformed stored ledgers are refused as UNAVAILABLE without overwriting raw bytes', () => {
  for (const raw of [
    { version: 2, boardId: BOARD_ID, halted: false, tasks: [], receipts: {} },
    { version: '1', boardId: BOARD_ID, halted: false, tasks: [], receipts: {} },
    { version: 1, boardId: BOARD_ID, tasks: [], receipts: {} },
    { version: 1, boardId: BOARD_ID, halted: false, tasks: [{ id: 'bad' }], receipts: {} },
    { version: 1, boardId: BOARD_ID, halted: true, tasks: [], receipts: {} },
  ]) {
    const before = JSON.stringify(raw);
    assert.throws(() => validateBoardLedger(raw), error => error.code === 'UNAVAILABLE' || error.code === 'INVALID');
    assert.throws(() => openBoardLedger(raw), { code: 'UNAVAILABLE' });
    assert.equal(JSON.stringify(raw), before);
  }
  const valid = createBoardLedger({ boardId: BOARD_ID });
  const opened = openBoardLedger(valid);
  assert.deepEqual(opened, valid);
  opened.tasks.push(makeTask());
  assert.deepEqual(valid.tasks, [], 'opened ledger is an independent copy');
  assert.throws(() => openBoardLedger(valid, { boardId: 'other' }), { code: 'UNAVAILABLE' });
});

test('record validators reject wrong statuses, editions, sizes, shapes and tampered drafts', () => {
  for (const change of [
    t => { t.autonomy = 'auto'; },
    t => { t.status = 'unknown'; },
    t => { t.boardId = ''; },
    t => { t.usageTotals = { available: true }; },
    t => { t.inputs = [{ key: 'contract', table: 'contracts', rowIds: [] }]; },
    t => { t.inputs = Array.from({ length: 5 }, (_, i) => ({ key: `i${i}`, table: 'contracts', rowIds: ['c1'] })); },
    t => { t.inputs = [{ key: 'contract', table: 'contracts', rowIds: Array.from({ length: 9 }, (_, i) => `c${i}`) }]; },
    t => { t.sourceRoot = 'bad\npath'; },
    t => { t.pauseReason = 'whatever'; },
    t => { t.updatedAt = t.createdAt - 1; },
    t => { t.runs[0].status = 'unknown'; },
    t => { t.runs[0].steps = [{ turn: 2, step: 1, startedAt: 1, status: 'running', toolCalls: [] }]; },
    t => { t.runs[0].steps = [{ turn: 1, step: 1, startedAt: 1, status: 'running', toolCalls: [{ callId: 'c', name: 'bad name', status: 'running' }] }]; },
    t => { t.runs[0].steps = [{ turn: 1, step: 1, startedAt: 1, endedAt: 2, status: 'completed', toolCalls: [], usage: { available: false, inputTokens: 1 } }]; },
    t => { t.runs.push(clone(t.runs[0])); },
    t => { t.plan = { updatedAt: 1000, items: Array.from({ length: 17 }, (_, i) => ({ title: `p${i}`, status: 'pending' })) }; },
    t => { t.plan = { updatedAt: 1000, items: [{ title: 'x'.repeat(201), status: 'pending' }] }; },
    t => { t.plan = { updatedAt: 1000, items: [{ title: 'x', status: 'unknown' }] }; },
    t => { t.drafts = [{ draftId: 'd', title: '草稿', kind: 'markdown', currentRevision: 1, label: 'AI 批准', revisions: [{ revision: 1, sha256: 'a'.repeat(64), chars: 1, createdAt: 1, runId: 'run-1', roleKey: 'contract_reviewer', model: 'model-a', provider: 'fixture' }] }]; },
  ]) {
    const task = makeTask(); change(task);
    assert.throws(() => validateTask(task), error => ['INVALID', 'LIMIT', 'CAPACITY', 'DUPLICATE'].includes(error.code), JSON.stringify(task));
  }
  const task = makeTask();
  for (const status of ['committed', 'committing', 'uncertain']) {
    const proposal = makeProposal(task, `p-${status}`, { status });
    assert.throws(() => validateProposalForTask(proposal, task), { code: 'INVALID' });
  }
  const pendingWithCommit = makeProposal(task, 'p-commit', { commit: { requestId: 'tc_1', payloadDigest: 'a'.repeat(64) } });
  assert.throws(() => validateProposalForTask(pendingWithCommit, task), { code: 'INVALID' });
  const tooLongLiteral = makeProposal(task, 'p-long', {
    operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: 'x'.repeat(8193), actionType: 'edit' }],
  });
  assert.throws(() => validateProposalForTask(tooLongLiteral, task), { code: 'LIMIT' });
  const unreferencedDraft = makeProposal(task, 'p-draft', {
    draftRefs: [{ draftId: 'd1', revision: 1, sha256: 'a'.repeat(64), chars: 1 }],
    operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中', actionType: 'edit' }],
  });
  assert.throws(() => validateProposalForTask(unreferencedDraft, task), { code: 'STALE' });
  const locatorReceipt = makeProposal(task, 'p-loc', { sourceLocators: [{ path: 'contracts/a.md', receipt: 'secret' }] });
  assert.throws(() => validateProposalForTask(locatorReceipt, task), { code: 'INVALID' });
  const locatorTraversal = makeProposal(task, 'p-loc2', { sourceLocators: [{ path: '../outside.md' }] });
  assert.throws(() => validateProposalForTask(locatorTraversal, task), { code: 'INVALID' });
});

test('per-ledger quotas reject excess tasks, proposals and receipts; valid limits pass', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const withReceipts = { ...ledger, receipts: Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`r-${i}`, receipt(i)])) };
  assert.throws(() => validateBoardLedger(withReceipts), { code: 'CAPACITY' });
  const withTasks = { ...ledger, tasks: Array.from({ length: 101 }, (_, i) => terminalTask(`t-${i}`, 'completed', i)) };
  assert.throws(() => validateBoardLedger(withTasks), { code: 'INVALID' });
  const nonTerminal = { ...ledger, tasks: Array.from({ length: 9 }, (_, i) => makeTask({ id: `a-${i}`, runs: [], status: 'paused' })) };
  assert.throws(() => validateBoardLedger(nonTerminal), { code: 'CAPACITY' });
  const openTask = makeTask({ id: 'open' });
  openTask.proposals = Array.from({ length: 5 }, (_, i) => makeProposal(openTask, `p-${i}`));
  assert.throws(() => validateBoardLedger({ ...ledger, tasks: [openTask] }), { code: 'CAPACITY' });
  const maxTask = makeTask({ id: 'max' });
  maxTask.proposals = [makeProposal(maxTask, 'p-1')];
  assert.doesNotThrow(() => validateBoardLedger({ ...ledger, tasks: [maxTask] }));
  const history = makeTask({ id: 'history', status: 'completed', runs: [] });
  history.runs = [makeRun({ id: 'run-1', taskId: 'history', attempt: 1, status: 'completed', startedAt: 1000, endedAt: 1001 })];
  history.proposals = Array.from({ length: 9 }, (_, i) => makeProposal(history, `h-${i}`, {
    status: 'rejected', createdAt: 1000 + i, updatedAt: 1000 + i,
  }));
  assert.throws(() => validateBoardLedger({ ...ledger, tasks: [history] }), { code: 'CAPACITY' });
  const eightHistory = clone(history); eightHistory.proposals.pop();
  assert.doesNotThrow(() => validateBoardLedger({ ...ledger, tasks: [eightHistory] }));
});

test('trimming keeps the newest 100 terminal tasks and never removes nonterminal tasks or open proposals', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const tasks = Array.from({ length: 105 }, (_, i) => terminalTask(`t-${String(i).padStart(3, '0')}`, 'completed', 1000 + i));
  const trimmed = trimLedgerForCapacity({ ...ledger, tasks });
  assert.equal(trimmed.tasks.length, 100);
  assert.equal(trimmed.tasks[0].id, 't-005');
  assert.equal(trimmed.tasks.at(-1).id, 't-104');
  assert.equal(tasks.length, 105, 'trim never mutates the input');

  const openOld = terminalTask('open-old', 'completed', 1);
  openOld.runs = [terminalRun('open-old', 1, 'run-old')];
  openOld.proposals = [makeProposal(openOld, 'open-p', { runId: 'run-old' })];
  const withOpen = [...tasks, openOld];
  const kept = trimLedgerForCapacity({ ...ledger, tasks: withOpen });
  assert.equal(kept.tasks.length, 100);
  assert.ok(kept.tasks.some(task => task.id === 'open-old'), 'terminal task with open proposal is protected');
  assert.ok(!kept.tasks.some(task => task.id === 't-005'), 'a different oldest terminal task is trimmed instead');
  assert.equal(countOpenProposals(kept.tasks.find(task => task.id === 'open-old')), 1);

  const nonTerminalOld = makeTask({ id: 'paused-old', status: 'paused', runs: [], createdAt: 1, updatedAt: 1 });
  const keptNon = trimLedgerForCapacity({ ...ledger, tasks: [...tasks, nonTerminalOld] });
  assert.equal(keptNon.tasks.length, 101);
  assert.ok(keptNon.tasks.some(task => task.id === 'paused-old'));
  assert.ok(!keptNon.tasks.some(task => task.id === 't-004'));
  assert.ok(keptNon.tasks.some(task => task.id === 't-005'));
});

test('per-task run/proposal quotas trim oldest terminal records and protect active/open references', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const task = makeTask({ id: 'runs-task' });
  task.runs = Array.from({ length: 22 }, (_, i) => terminalRun(task.id, i + 1));
  const trimmed = trimLedgerForCapacity({ ...ledger, tasks: [task] });
  assert.deepEqual(trimmed.tasks[0].runs.map(run => run.attempt), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);

  const active = makeTask({ id: 'active-task' });
  active.runs = [makeRun({ id: 'run-active', taskId: active.id, attempt: 1, status: 'running' }),
    ...Array.from({ length: 20 }, (_, i) => terminalRun(active.id, i + 2))];
  active.activeRunId = 'run-active';
  const keptActive = trimLedgerForCapacity({ ...ledger, tasks: [active] });
  const ids = keptActive.tasks[0].runs.map(run => run.id);
  assert.equal(keptActive.tasks[0].runs.length, 20);
  assert.equal(keptActive.tasks[0].runs.length, 20);
  assert.ok(ids.includes('run-active'));
  assert.ok(!ids.includes('run-2'), 'oldest terminal non-protected run is trimmed');

  const openTask = makeTask({ id: 'open-task', status: 'awaiting_review', runs: [] });
  openTask.runs = [terminalRun(openTask.id, 1, 'run-old'), ...Array.from({ length: 20 }, (_, i) => terminalRun(openTask.id, i + 2))];
  openTask.proposals = [makeProposal(openTask, 'open-p', { runId: 'run-old' })];
  const keptOpen = trimLedgerForCapacity({ ...ledger, tasks: [openTask] });
  assert.equal(keptOpen.tasks[0].runs.length, 20);
  assert.ok(keptOpen.tasks[0].runs.some(run => run.id === 'run-old'), 'run referenced by an open proposal is preserved');
  assert.equal(keptOpen.tasks[0].proposals[0].id, 'open-p');

  const historyTask = makeTask({ id: 'history-task', status: 'completed', runs: [] });
  historyTask.runs = [terminalRun('history-task', 1, 'run-1')];
  historyTask.proposals = [
    ...Array.from({ length: 10 }, (_, i) => makeProposal(historyTask, `h-${i}`, { status: 'rejected', createdAt: 1000 + i, updatedAt: 1000 + i })),
    makeProposal(historyTask, 'open-h', { createdAt: 2000, updatedAt: 2000 }),
  ];
  const keptHistory = trimLedgerForCapacity({ ...ledger, tasks: [historyTask] });
  const keptProposals = keptHistory.tasks[0].proposals;
  assert.equal(keptProposals.filter(item => item.status === 'pending').length, 1);
  assert.deepEqual(keptProposals.filter(item => item.status === 'rejected').map(item => item.id),
    ['h-2', 'h-3', 'h-4', 'h-5', 'h-6', 'h-7', 'h-8', 'h-9']);
});

test('run trimming protects the source run of retained terminal proposals', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const task = makeTask({ id: 'terminal-ref', status: 'completed', runs: [] });
  task.runs = [terminalRun(task.id, 1, 'run-old'), ...Array.from({ length: 20 }, (_, i) => terminalRun(task.id, i + 2))];
  task.proposals = [makeProposal(task, 'old-rejected', { runId: 'run-old', status: 'rejected', createdAt: 1000, updatedAt: 1000 })];
  const trimmed = trimLedgerForCapacity({ ...ledger, tasks: [task] });
  const kept = trimmed.tasks[0];
  assert.equal(kept.runs.length, 20);
  assert.ok(kept.runs.some(run => run.id === 'run-old'), 'run referenced by a retained terminal proposal stays');
  assert.ok(kept.proposals.some(proposal => proposal.id === 'old-rejected'));
  assert.equal(kept.runs.some(run => run.id === 'run-2'), false, 'the oldest unprotected run is trimmed instead');
  assert.doesNotThrow(() => validateTask(kept));
});

test('approval history has a fixed limit of 64 entries with no silent trimming', () => {
  const task = makeTask({ id: 'approval-cap', status: 'completed', runs: [] });
  const approval = i => ({
    id: `a-${i}`, proposalId: `p-${i}`, decision: 'rejected', actor: 'owner',
    requestId: `req-${i}`, decidedAt: 1000 + i,
  });
  task.approvals = Array.from({ length: 64 }, (_, i) => approval(i));
  assert.doesNotThrow(() => validateTask(clone(task)));
  task.approvals.push(approval(64));
  assert.throws(() => validateTask(task), { code: 'INVALID' });
  assert.equal(task.approvals.length, 65, 'validator never trims or mutates the input');
});

test('receipt FIFO keeps the newest 256 entries and adding a duplicate is rejected', () => {
  let ledger = createBoardLedger({ boardId: BOARD_ID });
  for (let i = 0; i < 260; i++) ledger = addReceipt(ledger, `req-${i}`, receipt(i));
  const keys = Object.keys(ledger.receipts);
  assert.equal(keys.length, 256);
  assert.equal(keys.includes('req-0'), false);
  assert.equal(keys.includes('req-3'), false);
  assert.equal(keys.includes('req-4'), true);
  assert.equal(keys.includes('req-259'), true);
  assert.throws(() => addReceipt(ledger, 'req-259', receipt(999)), { code: 'DUPLICATE' });
});

test('proposal runId and baseRevision must match the owning task run; ghost references are rejected', () => {
  const task = makeTask();
  const ghost = makeProposal(task, 'ghost-run', { runId: 'no-such-run' });
  assert.throws(() => validateProposalForTask(ghost, task), { code: 'REFERENCE' });
  const drifted = makeProposal(task, 'drift', { baseRevision: 2 });
  assert.throws(() => validateProposalForTask(drifted, task), { code: 'STALE' });
  const ok = makeProposal(task, 'ok-run');
  assert.doesNotThrow(() => validateProposalForTask(ok, task));
});

test('run steps may not exceed the run maxSteps; active Run and activeRunId are normalized consistently', () => {
  const task = makeTask();
  task.runs[0].maxSteps = 1;
  task.runs[0].steps = [{ turn: 1, step: 2, startedAt: 1, status: 'running', toolCalls: [] }];
  assert.throws(() => validateTask(task), error => error.code === 'INVALID' || error.code === 'LIMIT');
  const fine = makeTask();
  fine.runs[0].steps = [{ turn: 1, step: 1, startedAt: 1, status: 'completed', endedAt: 2, toolCalls: [] }];
  assert.equal(validateTask(fine).runs[0].steps.length, 1);

  const normalized = makeTask();
  delete normalized.activeRunId;
  assert.equal(validateTask(normalized).activeRunId, 'run-1');
  assert.equal(Object.hasOwn(normalized, 'activeRunId'), false, 'validation never mutates its input');
  const mismatch = makeTask({ activeRunId: 'run-1' });
  mismatch.runs.push(makeRun({ id: 'run-2', taskId: 'task-1', attempt: 2, status: 'running' }));
  assert.throws(() => validateTask(mismatch), { code: 'INVALID' });
  const wrong = makeTask({ activeRunId: 'run-other' });
  assert.throws(() => validateTask(wrong), { code: 'REFERENCE' });
  const terminal = makeTask({ activeRunId: 'run-1' });
  terminal.runs[0] = { ...terminal.runs[0], status: 'completed', endedAt: 1001 };
  assert.throws(() => validateTask(terminal), { code: 'INVALID' });
});

test('adding a receipt at capacity always keeps the new receipt and evicts an existing oldest entry', () => {
  let ledger = createBoardLedger({ boardId: BOARD_ID });
  for (let i = 0; i < 256; i++) ledger = addReceipt(ledger, `req-${i}`, receipt(1000 + i));
  const next = addReceipt(ledger, 'req-late-clock', receipt(1));
  assert.equal(Object.keys(next.receipts).length, 256);
  assert.ok(Object.hasOwn(next.receipts, 'req-late-clock'));
  assert.equal(Object.hasOwn(next.receipts, 'req-0'), false);
  assert.ok(Object.hasOwn(next.receipts, 'req-1'));
  assert.equal(Object.hasOwn(ledger.receipts, 'req-late-clock'), false, 'input ledger is untouched');
});

test('capacity helper estimates UTF-8 JSON bytes and rejects CAPACITY instead of silently dropping unresolved data', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const task = makeTask({ id: 'heavy' });
  task.runs = [terminalRun(task.id, 1)];
  task.runs[0].finalText = '长'.repeat(15000);
  const full = { ...ledger, tasks: [task] };
  assert.equal(estimateLedgerBytes(full), Buffer.byteLength(JSON.stringify(full), 'utf8'));
  assert.ok(estimateLedgerBytes(full) > 45000);
  const before = JSON.stringify(full);
  assert.throws(() => trimLedgerForCapacity(full, { maxBytes: 5000 }), { code: 'CAPACITY' });
  assert.equal(JSON.stringify(full), before);
  assert.throws(() => trimLedgerForCapacity(full, { maxBytes: 0 }), { code: 'INVALID' });
  assert.equal(EXECUTION_LIMITS.ledgerBytes, 4 * 1024 * 1024);
  // A nonterminal task cannot be trimmed to make room, so it still fails CAPACITY.
  assert.throws(() => trimLedgerForCapacity(full, { maxBytes: estimateLedgerBytes(full) - 1 }), { code: 'CAPACITY' });
});

test('upsertTask enforces active limits and stores validated copies; halt toggles are explicit', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  let next = ledger;
  for (let i = 0; i < 8; i++) next = upsertTask(next, makeTask({ id: `active-${i}`, status: 'paused', runs: [] }));
  assert.equal(next.tasks.length, 8);
  assert.throws(() => upsertTask(next, makeTask({ id: 'active-8', status: 'paused', runs: [] })), { code: 'CAPACITY' });
  assert.equal(next.tasks.length, 8);
  const replaced = upsertTask(next, makeTask({ id: 'active-0', status: 'paused', runs: [], revision: 3, title: '改名' }));
  assert.equal(replaced.tasks.find(task => task.id === 'active-0').title, '改名');
  assert.equal(next.tasks.find(task => task.id === 'active-0').title, '合成任务');
  const halted = setLedgerHalted(ledger, true, { now: () => NOW });
  assert.equal(halted.halted, true);
  assert.equal(halted.haltedAt, NOW);
  assert.equal(ledger.halted, false);
  const resumed = setLedgerHalted(halted, false);
  assert.equal(resumed.halted, false);
  assert.equal(Object.hasOwn(resumed, 'haltedAt'), false);
});

test('reopen normalization interrupts active runs, normalizes committing to uncertain, and never writes input', () => {
  const ledger = createBoardLedger({ boardId: BOARD_ID });
  const task = makeTask({ id: 'crash-task', status: 'running', activeRunId: 'run-1' });
  task.runs = [makeRun({ id: 'run-1', taskId: task.id, status: 'running' }),
    makeRun({ id: 'queued-run', taskId: task.id, attempt: 2, status: 'queued', startedAt: undefined })];
  // A valid ledger cannot hold two active runs, so keep the queued one only in a separate case.
  task.runs = [task.runs[0]];
  task.proposals = [makeProposal(task, 'p-commit', {
    status: 'committing', runId: 'run-1',
    commit: { requestId: 'tc_p-commit', payloadDigest: 'c'.repeat(64), startedAt: 990 },
  }), makeProposal(task, 'p-pending', { createdAt: 1001, updatedAt: 1001 })];
  const raw = { ...ledger, tasks: [task] };
  const before = JSON.stringify(raw);
  const normalized = normalizeLedgerOnOpen(raw, { now: () => NOW });
  assert.equal(JSON.stringify(raw), before, 'stored raw bytes are untouched');
  const reopened = normalized.tasks[0];
  assert.equal(reopened.status, 'awaiting_review');
  assert.equal(reopened.pauseReason, 'restart');
  assert.equal(Object.hasOwn(reopened, 'activeRunId'), false);
  assert.equal(reopened.updatedAt, NOW);
  assert.equal(reopened.runs[0].status, 'interrupted');
  assert.equal(reopened.runs[0].endedAt, NOW);
  assert.deepEqual(reopened.runs[0].error, { code: 'INTERRUPTED' });
  const commit = reopened.proposals.find(item => item.id === 'p-commit');
  assert.equal(commit.status, 'uncertain');
  assert.equal(commit.updatedAt, NOW);
  assert.equal(reopened.proposals.find(item => item.id === 'p-pending').status, 'pending');
  assert.doesNotThrow(() => validateBoardLedger(normalized));

  const queuedRun = makeRun({ id: 'run-q', taskId: 'queued-task', status: 'queued' });
  delete queuedRun.startedAt;
  const queueTask = makeTask({ id: 'queued-task', status: 'queued', activeRunId: 'run-q', runs: [queuedRun] });
  const queued = normalizeLedgerOnOpen({ ...ledger, tasks: [queueTask] }, { now: () => NOW + 5 });
  assert.equal(queued.tasks[0].status, 'paused');
  assert.equal(queued.tasks[0].runs[0].status, 'interrupted');
  assert.equal(queued.tasks[0].runs[0].endedAt, NOW + 5);

  const reviewTask = makeTask({ id: 'review-task', status: 'awaiting_review', runs: [
    makeRun({ id: 'run-done', taskId: 'review-task', status: 'completed', endedAt: 1001 }),
  ] });
  reviewTask.proposals = [makeProposal(reviewTask, 'p-c', {
    status: 'committing', runId: 'run-done',
    commit: { requestId: 'tc_p-c', payloadDigest: 'd'.repeat(64) },
  })];
  const review = normalizeLedgerOnOpen({ ...ledger, tasks: [reviewTask] }, { now: () => NOW });
  assert.equal(review.tasks[0].status, 'awaiting_review');
  assert.equal(review.tasks[0].runs[0].status, 'completed');
  assert.equal(review.tasks[0].proposals[0].status, 'uncertain');
});
