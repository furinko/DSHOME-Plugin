import { usageText, budgetText } from './operations.mjs';
import { EXECUTION_LIMITS, TASK_BUDGET_DEFAULTS } from '../execution/contract.mjs';
import { createTaskReview, isOpenProposal, statusTone } from './task-review.mjs';
import { renderTaskStart } from './task-start.mjs';
import { codeText, errorInfo, format, timeText } from './task-text.mjs';
import { isLiveView, usePageVisible } from './visibility.mjs';

const TASK_ACTIVE = new Set(['queued', 'running']);
const TASK_TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const CANCELABLE = new Set(['queued', 'running', 'awaiting_review', 'paused', 'failed']);
const RESUMABLE = new Set(['paused', 'failed', 'completed']);
// Only explicit, pre-creation Host rejections may release a start requestId.
// Every other failure (UNCERTAIN, UNAVAILABLE, FAILED, TIMEOUT, unknown code,
// disconnect/abort) might have been accepted and keeps the form locked.
const DETERMINISTIC_START_REJECT = new Set([
  'STALE', 'INVALID', 'DENIED', 'CANCELLED', 'CAPACITY', 'NO_MODEL', 'ROUTE', 'UNSUPPORTED', 'OVER_BUDGET',
]);
const INITIAL_FORM = {
  open: false, templateKey: '', selections: {}, title: '', root: '', consent: false, rootConsent: false,
  models: null, modelIndex: null, modelsBusy: false, modelsIssue: null, uncertain: false, checking: false,
};
let localId = 0;
function newRequestId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  return `task-${Date.now().toString(36)}-${++localId}`;
}

// Ledger usage summaries keep provider fields under `totals`; step usage is
// already flat. Reuse the single usageText formatter for both, never zero-fill.
function usageSummaryText(t, usage) {
  if (usage === null || usage === undefined) return usageText(t, null);
  if (usage.available !== true) return usageText(t, { available: false });
  return usageText(t, { available: true, ...(usage.totals ?? {}) });
}

function taskOverview(tasks = []) {
  const activeTasks = [], historyTasks = [];
  let pendingOverviewTotal = 0, uncertainOverviewTotal = 0, firstReviewTask;
  for (const task of tasks) {
    (TASK_TERMINAL.has(task.status) ? historyTasks : activeTasks).push(task);
    if (Number.isSafeInteger(task.pendingProposals)) pendingOverviewTotal += task.pendingProposals;
    if (Number.isSafeInteger(task.uncertainProposals)) uncertainOverviewTotal += task.uncertainProposals;
    if (task.pendingProposals > 0 || task.uncertainProposals > 0) firstReviewTask ??= task;
  }
  const order = { awaiting_review: 0, running: 1, queued: 2, paused: 3 };
  const newest = (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  activeTasks.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || newest(a, b));
  historyTasks.sort(newest);
  return { activeTasks, historyTasks, pendingOverviewTotal, uncertainOverviewTotal, firstReviewTask };
}

export function createTasks(React, ui, options = {}) {
  const { h, row, note, btn, progress } = ui;
  const TaskReview = createTaskReview(React, ui);
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 5 ? options.pollMs : 750;
  const labelOf = (t, prefix, value) => t(`${prefix}_${value}`);
  const runStatusLabel = (t, runLike) => runLike && runLike.status === 'budget_exhausted' && runLike.error?.code === 'LIMIT'
    ? t('TaskError_LIMIT') : labelOf(t, 'TaskRunStatus', runLike?.status);

  return function Tasks({ x, board }) {
    const { t, api, snap } = x;
    const linkLost = snap?.issue?.code === 'DISCONNECTED';
    const pageVisible = usePageVisible(React);
    const liveView = isLiveView(x.active, pageVisible);
    const liveRef = React.useRef(liveView);
    liveRef.current = liveView;
    const boardArchived = board.archived === true;
    const definitions = board.definition?.execution;
    const templates = Array.isArray(definitions?.tasks) ? definitions.tasks : [];
    const roles = Array.isArray(definitions?.roles) ? definitions.roles : [];
    const roleLabel = key => roles.find(role => role.key === key)?.label || key || '';
    const templateLabel = key => templates.find(template => template.key === key)?.label || key || '';

    const [listData, setListData] = React.useState(null);
    const [listLoading, setListLoading] = React.useState(false);
    const [listIssue, setListIssue] = React.useState(null);
    const [selectedId, setSelectedId] = React.useState(null);
    const [detailData, setDetailData] = React.useState(null);
    const [detailLoading, setDetailLoading] = React.useState(false);
    const [detailIssue, setDetailIssue] = React.useState(null);
    const [busy, setBusy] = React.useState('');
    const [issue, setIssue] = React.useState(null);
    const [notice, setNotice] = React.useState('');
    const [form, setForm] = React.useState(INITIAL_FORM);
    const [confirm, setConfirm] = React.useState(null);
    const [decide, setDecide] = React.useState(null);
    const startFormId = 'wsc-task-start-' + String(React.useId()).replace(/[^a-zA-Z0-9_-]/g, '');
    const startToggle = React.useRef(null);

    const disposed = React.useRef(false);
    const linkRef = React.useRef(linkLost);
    linkRef.current = linkLost;
    const selectedRef = React.useRef(null);
    selectedRef.current = selectedId;
    const listFlight = React.useRef(null);
    const detailFlight = React.useRef(null);
    const writeFlight = React.useRef(null);
    const modelsFlight = React.useRef(null);
    const listFlightDone = React.useRef(null);
    const detailFlightDone = React.useRef(null);
    const wasLiveList = React.useRef(false);
    const startReq = React.useRef(null);
    const checkFlight = React.useRef(null);
    const lockedRef = React.useRef(false);
    lockedRef.current = form.uncertain === true;
    const boardIdLive = React.useRef(board.id);
    boardIdLive.current = board.id;
    const boardGen = React.useRef(0);
    const onCurrentBoard = generation => !disposed.current && boardIdLive.current === board.id && boardGen.current === generation;
    const updateForm = patch => setForm(current => ({ ...current, ...patch }));
    const lockedNow = () => disposed.current || linkRef.current || lockedRef.current;

    // Board revision and safety flags come from both snapshots defensively:
    // the highest revision wins and either snapshot reporting archived/halted
    // keeps write controls disabled, so a briefly older list/detail response
    // can never re-enable stale approve/resume/pause buttons.
    const revisionNumbers = [listData?.boardRevision, detailData?.boardRevision, board.revision]
      .filter(value => Number.isSafeInteger(value) && value >= 0);
    const boardRevision = revisionNumbers.length ? Math.max(...revisionNumbers) : board.revision;
    const archived = listData?.archived === true || detailData?.archived === true || boardArchived;
    const halted = listData?.halted === true || detailData?.halted === true;
    const haltedAt = listData?.haltedAt ?? detailData?.haltedAt;
    const budget = listData?.budget ?? detailData?.budget;
    const busyNow = !!busy;
    const writesBlocked = archived || linkLost || busyNow;

    async function loadList({ quiet = false, writer = null, keepOnHide = false } = {}) {
      if (disposed.current || linkRef.current || writeFlight.current !== writer) return null;
      if (!quiet) setListLoading(true);
      while (listFlight.current) {
        if (quiet) return null;
        const pending = listFlightDone.current;
        if (!pending) break;
        await pending;
        if (disposed.current || linkRef.current || writeFlight.current !== writer) return null;
      }
      const ctrl = new AbortController();
      ctrl.quiet = quiet;
      ctrl.keepOnHide = keepOnHide || !!writer;
      listFlight.current = ctrl;
      let settleDone;
      const done = new Promise(resolve => { settleDone = resolve; });
      listFlightDone.current = done;
      if (!quiet) setListLoading(true);
      try {
        const result = await api.studio({ action: 'taskList', id: board.id }, ctrl.signal);
        if (disposed.current || ctrl.signal.aborted) return null;
        if (!result || result.ok !== true || !Array.isArray(result.tasks)) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setListData(result);
        setListIssue(null);
        if (selectedRef.current && !result.tasks.some(task => task.id === selectedRef.current)) {
          selectedRef.current = null;
          setSelectedId(null);
          setDetailData(null);
          setDecide(null);
        }
        return result;
      } catch (error) {
        if (disposed.current || ctrl.signal.aborted || linkRef.current) return null;
        setListIssue(errorInfo(t, error));
        return null;
      } finally {
        if (listFlight.current === ctrl) {
          listFlight.current = null;
          if (!disposed.current && !ctrl.signal.aborted && !quiet) setListLoading(false);
        }
        if (listFlightDone.current === done) listFlightDone.current = null;
        settleDone();
      }
    }
    async function loadDetail(id, { quiet = false, writer = null, keepOnHide = false } = {}) {
      if (!id || disposed.current || linkRef.current || writeFlight.current !== writer) return null;
      if (!quiet) setDetailLoading(true);
      while (detailFlight.current) {
        if (quiet) return null;
        const pending = detailFlightDone.current;
        if (!pending) break;
        await pending;
        if (disposed.current || linkRef.current || writeFlight.current !== writer) return null;
      }
      const ctrl = new AbortController();
      ctrl.quiet = quiet;
      ctrl.keepOnHide = keepOnHide || !!writer;
      detailFlight.current = ctrl;
      let settleDone;
      const done = new Promise(resolve => { settleDone = resolve; });
      detailFlightDone.current = done;
      if (!quiet) setDetailLoading(true);
      try {
        const result = await api.studio({ action: 'taskGet', id: board.id, taskId: id }, ctrl.signal);
        if (disposed.current || ctrl.signal.aborted) return null;
        if (!result || result.ok !== true || !result.task || result.task.id !== id) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        if (selectedRef.current === id) {
          setDetailData(result);
          setDetailIssue(null);
        }
        return result;
      } catch (error) {
        if (disposed.current || ctrl.signal.aborted || linkRef.current) return null;
        if (selectedRef.current === id) {
          if (writer) setDetailData(null);
          setDetailIssue(errorInfo(t, error));
        }
        return null;
      } finally {
        if (detailFlight.current === ctrl) {
          detailFlight.current = null;
          if (!disposed.current && !ctrl.signal.aborted && !quiet) setDetailLoading(false);
        }
        if (detailFlightDone.current === done) detailFlightDone.current = null;
        settleDone();
      }
    }
    async function refreshBoth({ quiet = false } = {}) {
      if (disposed.current || linkRef.current) return;
      const listed = await loadList({ quiet });
      if (listed && selectedRef.current) await loadDetail(selectedRef.current, { quiet });
    }
    async function write(label, request) {
      if (disposed.current || linkRef.current || writeFlight.current) return;
      const generation = boardGen.current;
      const ctrl = writeFlight.current = new AbortController();
      const current = () => onCurrentBoard(generation) && !ctrl.signal.aborted && !linkRef.current;
      // A task can change without a board revision. Only reads issued after the
      // write may re-enable controls, even when an old transport ignores abort.
      if (checkFlight.current) updateForm({ checking: false });
      abortRequests({ readsOnly: true });
      setListLoading(false);
      setDetailLoading(false);
      setBusy(label);
      setIssue(null);
      setNotice('');
      try {
        let outcome;
        try { outcome = { ok: true, result: await api.studio(request, ctrl.signal) }; }
        catch (error) { outcome = { ok: false, error }; }
        if (!current()) return;
        if (!outcome.ok) setIssue(errorInfo(t, outcome.error));
        const refresh = { quiet: true, writer: ctrl };
        const listed = await loadList(refresh);
        const selected = selectedRef.current;
        const target = outcome.result?.task;
        const switchTask = request.action === 'taskStart' && target?.id && target.id !== selected;
        const detail = current() && selected && !switchTask ? await loadDetail(selected, refresh) : null;
        if (!current()) return;
        const latest = target && (detail?.task?.id === target.id ? detail.task : listed?.tasks.find(item => item.id === target.id));
        return { ...outcome, status: latest?.status ?? target?.status };
      } finally {
        if (writeFlight.current === ctrl) {
          writeFlight.current = null;
          if (!disposed.current) setBusy('');
        }
      }
    }

    function abortRequests({ readsOnly = false } = {}) {
      const flights = [listFlight, detailFlight];
      if (!readsOnly) flights.push(writeFlight, modelsFlight);
      for (const flight of flights) {
        flight.current?.abort();
        flight.current = null;
      }
      listFlightDone.current = detailFlightDone.current = checkFlight.current = null;
    }
    function abortQuietReads() {
      const listCtrl = listFlight.current;
      if (listCtrl?.quiet && !listCtrl.keepOnHide) {
        listCtrl.abort();
        if (listFlight.current === listCtrl) listFlight.current = null;
      }
      const detailCtrl = detailFlight.current;
      if (detailCtrl?.quiet && !detailCtrl.keepOnHide) {
        detailCtrl.abort();
        if (detailFlight.current === detailCtrl) detailFlight.current = null;
      }
    }
    React.useEffect(() => {
      if (!linkLost) return;
      // The host may have accepted the request even if the transport never acknowledges abort.
      const lostStart = busy === 'task:start' && startReq.current;
      abortRequests();
      setBusy('');
      setListLoading(false);
      setDetailLoading(false);
      updateForm({ modelsBusy: false, checking: false, ...(lostStart && { uncertain: true }) });
    }, [linkLost]);
    // Reset board-scoped view state only when switching boards. A disconnect
    // keeps the last snapshot visible and frozen instead of clearing selection.
    React.useEffect(() => {
      disposed.current = false;
      boardGen.current += 1;
      wasLiveList.current = false;
      setBusy('');
      setListLoading(false);
      setDetailLoading(false);
      setListData(null);
      setListIssue(null);
      setSelectedId(null);
      selectedRef.current = null;
      setDetailData(null);
      setDetailIssue(null);
      setIssue(null);
      setNotice('');
      setConfirm(null);
      setDecide(null);
      setForm(INITIAL_FORM);
      startReq.current = null;
      return () => {
        disposed.current = true;
        abortRequests();
      };
    }, [board.id]);
    // Load on mount/board change, explicit reconnect and return to a live view.
    React.useEffect(() => {
      if (linkLost || !liveView) return undefined;
      const quiet = wasLiveList.current;
      wasLiveList.current = true;
      void refreshBoth({ quiet });
      return undefined;
    }, [board.id, linkLost, liveView]);
    React.useEffect(() => {
      if (!liveView) abortQuietReads();
    }, [liveView]);
    // Load detail when the selected task changes.
    React.useEffect(() => {
      if (!selectedId || linkLost || !liveRef.current) return undefined;
      void loadDetail(selectedId);
      return () => {
        detailFlight.current?.abort();
        detailFlight.current = null;
      };
    }, [selectedId, board.id, linkLost]);
    // One in-flight poll while any task is queued/running; no timer when idle.
    const active = Array.isArray(listData?.tasks) && listData.tasks.some(task => TASK_ACTIVE.has(task.status));
    React.useEffect(() => {
      if (!active || linkLost || !liveView) return undefined;
      let cancelled = false;
      let timer = null;
      const tick = async () => {
        if (cancelled || disposed.current || linkRef.current || !liveRef.current) return;
        await loadList({ quiet: true });
        const id = selectedRef.current;
        if (id && !cancelled && !disposed.current && !linkRef.current && liveRef.current) await loadDetail(id, { quiet: true });
        if (!cancelled && !disposed.current && !linkRef.current && liveRef.current) timer = setTimeout(tick, pollMs);
      };
      timer = setTimeout(tick, pollMs);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        abortQuietReads();
      };
    }, [active, linkLost, board.id, pollMs, liveView]);

    async function loadModels() {
      // While an UNCERTAIN start is locked, loading the catalog must not clear
      // the chosen route, consent or the saved idempotent start request.
      if (lockedNow() || modelsFlight.current) return;
      const ctrl = modelsFlight.current = new AbortController();
      updateForm({ modelsBusy: true, modelsIssue: null });
      try {
        if (!api.ai) throw Object.assign(Error('NO_MODEL'), { code: 'NO_MODEL' });
        const result = await api.ai({ action: 'models' }, ctrl.signal);
        if (ctrl.signal.aborted || lockedNow()) return;
        if (!Array.isArray(result?.models)) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setForm(current => current.uncertain
          ? current
          : { ...current, models: result.models, modelIndex: null, consent: false });
      } catch (error) {
        if (ctrl.signal.aborted || lockedNow()) return;
        setForm(current => current.uncertain
          ? current
          : { ...current, models: [], modelsIssue: errorInfo(t, error), modelIndex: null });
      } finally {
        if (modelsFlight.current === ctrl) {
          modelsFlight.current = null;
          updateForm({ modelsBusy: false });
        }
      }
    }

    function editStart(patch) {
      if (lockedNow() || writeFlight.current || busy) return false;
      startReq.current = null;
      updateForm(patch);
      if ('templateKey' in patch) setIssue(null);
      return true;
    }

    function openStart(templateKey = '') {
      // A pending receipt locks every entry point to the form.
      if (writesBlocked || halted || lockedNow() || !templates.length) return;
      if (templateKey && !templates.some(tp => tp.key === templateKey)) return;
      setConfirm(null);
      if (!templateKey && form.open) { updateForm({ open: false }); return; }
      setNotice('');
      setDecide(null);
      editStart({
        open: true, templateKey, selections: {}, root: '', rootConsent: false, consent: false, checking: false,
        ...(!templateKey && { title: '', modelIndex: null }),
      });
      if (!form.models) loadModels();
    }

    async function submitStart(fields) {
      if (lockedNow() || writeBlockedNow() || halted || !form.open) return;
      // An unchanged form reuses the original revision even after the board moves.
      const key = JSON.stringify(fields);
      if (startReq.current?.key !== key) {
        const request = { action: 'taskStart', id: board.id, expectedRevision: boardRevision, requestId: newRequestId(), ...fields };
        startReq.current = { key, request };
      }
      const outcome = await write('task:start', startReq.current.request);
      if (!outcome) return;
      const started = outcome.result?.task;
      if (started?.id) {
        startReq.current = null;
        updateForm({ open: false, uncertain: false, checking: false });
        if (selectedRef.current !== started.id) {
          selectedRef.current = started.id;
          setSelectedId(started.id);
          setDetailData(null);
        }
        setDecide(null);
        setConfirm(null);
        if (TASK_ACTIVE.has(outcome.status)) setNotice(t('TaskNoticeStarted'));
        return;
      }
      if (DETERMINISTIC_START_REJECT.has(outcome.error?.code)) {
        startReq.current = null;
      } else {
        // A success response without a task ID cannot prove that nothing was created.
        lockedRef.current = true;
        updateForm({ uncertain: true });
        if (outcome.ok) setIssue(errorInfo(t, { code: 'INVALID' }));
      }
    }
    async function checkUncertain() {
      // Explicit human verification: wait for any single-flight list poll to
      // settle, then perform a fresh read of this exact board. A failed,
      // disconnected, superseded or unmounted check keeps the form locked and
      // preserves the original requestId.
      if (disposed.current || linkRef.current || checkFlight.current) return;
      const startedGen = boardGen.current;
      const token = {};
      const sameBoard = () => checkFlight.current === token && !linkRef.current && onCurrentBoard(startedGen);
      checkFlight.current = token;
      updateForm({ checking: true });
      try {
        for (let attempt = 0; attempt < 8 && listFlightDone.current; attempt++) {
          const pending = listFlightDone.current;
          await pending;
          if (!sameBoard()) return;
        }
        if (!sameBoard()) return;
        const listed = await loadList({ keepOnHide: true });
        if (!listed || !sameBoard()) return;
        if (selectedRef.current) {
          await loadDetail(selectedRef.current, { quiet: true, keepOnHide: true });
          if (!sameBoard()) return;
        }
        setForm(current => (current.uncertain ? { ...current, uncertain: false } : current));
      } finally {
        if (checkFlight.current === token) {
          checkFlight.current = null;
          if (onCurrentBoard(startedGen)) updateForm({ checking: false });
        }
      }
    }
    function selectTask(id) {
      if (disposed.current || linkLost || writeFlight.current) return;
      const changed = selectedRef.current !== id;
      selectedRef.current = id;
      setSelectedId(id);
      if (changed) {
        setDetailData(null);
        setDecide(null);
        setConfirm(null);
        setIssue(null);
        setNotice('');
      }
      setDetailIssue(null);
      if (!changed) void loadDetail(id);
    }
    const detail = detailData?.task?.id === selectedId ? detailData : null;
    const task = detail?.task;
    const canPause = item => !writesBlocked && !halted && TASK_ACTIVE.has(item.status);
    const canResume = item => !writesBlocked && !halted && RESUMABLE.has(item.status)
      && !item.proposals?.some(isOpenProposal)
      && templates.some(tp => tp.key === item.templateKey && tp.role === item.roleKey)
      && roles.some(role => role.key === item.roleKey);
    const canCancel = item => !writesBlocked && CANCELABLE.has(item.status);

    function canDecide(proposal, kind) {
      if (writesBlocked) return false;
      if (kind === 'reconcile') return proposal.status === 'committing' || proposal.status === 'uncertain';
      if (proposal.status !== 'pending') return false;
      return kind === 'reject' || (kind === 'approve' && !halted && proposal.baseRevision === boardRevision);
    }

    const askControl = (kind, taskId) => {
      if (writesBlocked) return;
      setDecide(null);
      setConfirm({ kind, taskId });
      setIssue(null);
      setNotice('');
    };
    async function performControl() {
      const pending = confirm;
      if (!pending || writeBlockedNow()) return;
      const kind = pending.kind;
      let request;
      if (kind === 'pause') request = { action: 'taskPause', id: board.id, taskId: pending.taskId, requestId: newRequestId() };
      else if (kind === 'cancel') request = { action: 'taskCancel', id: board.id, taskId: pending.taskId, requestId: newRequestId() };
      else if (kind === 'resume') request = { action: 'taskResume', id: board.id, taskId: pending.taskId, expectedRevision: boardRevision, requestId: newRequestId() };
      else if (kind === 'stopAll') request = { action: 'taskStopAll', id: board.id, requestId: newRequestId() };
      else if (kind === 'enable') request = { action: 'taskEnable', id: board.id, requestId: newRequestId() };
      if (!request) return;
      setConfirm(null);
      const outcome = await write(`task:${kind}`, request);
      if (!outcome?.ok) return;
      const key = {
        pause: outcome.status === 'paused' && 'TaskNoticePaused',
        resume: TASK_ACTIVE.has(outcome.status) && 'TaskNoticeResumed',
        cancel: outcome.status === 'cancelled' && 'TaskNoticeCancelled',
        stopAll: outcome.result?.halted === true && 'TaskNoticeHalted',
        enable: outcome.result?.halted === false && 'TaskNoticeEnabled',
      }[kind];
      if (key) setNotice(t(key));
    }
    function writeBlockedNow() {
      return disposed.current || linkRef.current || !!writeFlight.current || writesBlocked;
    }
    async function submitDecision(proposal, decision, feedback) {
      if (writeBlockedNow() || !canDecide(proposal, decision)) return;
      if (decision === 'reject' && typeof feedback === 'string' && feedback.length > EXECUTION_LIMITS.approvalFeedbackChars) return;
      setDecide(null);
      const request = {
        action: 'taskDecide', id: board.id, expectedRevision: boardRevision, requestId: newRequestId(),
        proposalId: proposal.id, decision,
      };
      if (decision === 'reject' && typeof feedback === 'string' && feedback.length > 0) request.feedback = feedback;
      const outcome = await write(`task:decide:${decision}`, request);
      if (!outcome) return;
      if (outcome.ok) {
        const result = outcome.result ?? {};
        if (result.outcome === 'committed') {
          const revision = result.resultRevision ?? result.proposal?.resultRevision;
          setNotice(format(t('TaskNoticeCommitted'), { rev: revision ?? '—' }));
        } else if (result.outcome === 'rejected') setNotice(t('TaskNoticeRejected'));
        else if (result.outcome === 'stale') setNotice(t('TaskNoticeStale'));
      }
    }

    function changeDecision(next) {
      if (next && writesBlocked) return;
      if (next && !decide) {
        setConfirm(null);
        setIssue(null);
        setNotice('');
      }
      setDecide(next);
    }

    function renderConfirm() {
      if (!confirm) return null;
      const labels = {
        pause: ['TaskPauseConfirm', 'TaskPauseHint'], resume: ['TaskResumeConfirm', 'TaskResumeHint'],
        cancel: ['TaskCancelConfirm', 'TaskCancelHint'], stopAll: ['TaskStopAllConfirm', 'TaskStopAllHint'],
        enable: ['TaskEnableConfirm', 'TaskEnableHint'],
      }[confirm.kind];
      if (!labels) return null;
      const taskRow = detail?.task?.id === confirm.taskId ? detail.task
        : listData?.tasks?.find(item => item.id === confirm.taskId);
      const context = taskRow?.title || board.name || '';
      // Disconnection/archive must be visible on the confirmation button too;
      // performControl keeps its own synchronous guard as the write boundary.
      const confirmDisabled = writesBlocked;
      return h('div', { className: 'wsc-confirm', role: 'group', 'aria-label': t('TaskConfirmGroup'),
        onKeyDown: event => {
          if (event.key !== 'Escape' || busy) return;
          event.preventDefault?.();
          setConfirm(null);
        } },
        h('div', { className: 'wsc-stack' },
          note(t(labels[1])),
          row(btn(t(labels[0]), performControl, confirmDisabled, 'danger', {
            'aria-label': `${t(labels[0])}${context ? ` · ${context}` : ''}`,
          }), btn(t('TaskConfirmCancel'), () => setConfirm(null), !!busy, 'plain'))));
    }

    function renderTaskCard(taskSummary) {
      const last = taskSummary.lastRun;
      const title = taskSummary.title || templateLabel(taskSummary.templateKey) || taskSummary.id;
      const statusText = labelOf(t, 'TaskStatus', taskSummary.status);
      const role = roleLabel(taskSummary.roleKey);
      const steps = last && Number.isSafeInteger(last.stepCount) ? last.stepCount : t('TaskUnavailable');
      return h('div', { className: 'wsc-card wsc-stack wsc-task-card', key: taskSummary.id, 'data-task-card': taskSummary.id, 'data-status': taskSummary.status },
        h('div', { className: 'wsc-task-card-head' },
          btn(h(React.Fragment, null,
            h('strong', { className: 'wsc-task-card-title' }, title),
            h('span', { className: 'wsc-task-select-hint' }, `${t('TaskSelect')} →`)),
            () => selectTask(taskSummary.id), linkLost || busyNow, 'wsc-task-select', {
              'aria-label': format(t('TaskSelectAria'), { name: title }), 'aria-pressed': selectedId === taskSummary.id,
              'data-task-select': taskSummary.id,
            }),
          h('span', { className: 'wsc-task-status', 'data-tone': statusTone(taskSummary.status), 'data-task-status': taskSummary.status }, statusText)),
        h('div', { className: 'wsc-task-facts' },
          note(`${t('TaskLastRun')}: ${last ? `${runStatusLabel(t, last)} · ${t('TaskSteps')} ${steps} · ${t('TaskBudgetCalls')} ${Number.isSafeInteger(last.calls) ? last.calls : t('TaskUnavailable')}` : t('TaskNoRuns')}`),
          note(`${t('TaskPending')} ${taskSummary.pendingProposals ?? 0}${taskSummary.uncertainProposals ? ` · ${t('TaskUncertainCount')} ${taskSummary.uncertainProposals}` : ''} · ${t('TaskDrafts')} ${taskSummary.draftCount ?? 0}`),
          note(`${t('TaskTaskUsage')}: ${usageSummaryText(t, taskSummary.usageTotals)}`),
          note(`${t('TaskUpdated')} ${timeText(taskSummary.updatedAt)}`)),
        last?.error?.code && h('div', { role: 'alert', className: 'wsc-alert' }, `${t('TaskError')}: ${codeText(t, last.error.code)}`),
        h('div', { className: 'wsc-task-card-foot' },
          h('span', { className: 'wsc-task-role' }, role ? `${t('TaskRole')} · ${role}` : '')));
    }
    function renderTaskDetail() {
      if (!selectedId) return null;
      if (!task) {
        return h('div', { className: 'wsc-card wsc-stack', 'aria-label': t('TaskDetail'), 'data-task-detail': selectedId },
          detailIssue ? h('div', { role: 'alert', className: 'wsc-alert' },
            `${detailIssue.text}${detailIssue.help ? ` · ${detailIssue.help}` : ''}`,
            btn(t('TasksReload'), () => { if (selectedRef.current) void loadDetail(selectedRef.current); }, !!busy || linkLost, '', { 'aria-label': t('TasksReload') })) :
            (detailLoading || linkLost) && h('div', { role: 'status', className: 'wsc-status' }, progress(t('TasksLoading')), t('TasksLoading')));
      }
      const statusText = labelOf(t, 'TaskStatus', task.status);
      const title = task.title || templateLabel(task.templateKey) || task.id;
      const plan = Array.isArray(task.plan?.items) ? task.plan.items : [];
      const runs = Array.isArray(task.runs) ? task.runs : [];
      const callsUsed = runs.reduce((sum, run) => sum + (Number.isSafeInteger(run.calls) ? run.calls : 0), 0);
      const totalTokText = TASK_BUDGET_DEFAULTS.maxTokens === null ? t('OpsUnlimited') : `≤ ${TASK_BUDGET_DEFAULTS.maxTokens}`;
      const budgetLine = `${t('TaskBudget')}: ${t('TaskBudgetRuns')} ${runs.length}/${TASK_BUDGET_DEFAULTS.maxRuns} (${t('TaskBudgetRemaining')} ${Math.max(0, TASK_BUDGET_DEFAULTS.maxRuns - runs.length)}) · ${t('TaskBudgetCalls')} ${callsUsed}/${TASK_BUDGET_DEFAULTS.maxCalls} (${t('TaskBudgetRemaining')} ${Math.max(0, TASK_BUDGET_DEFAULTS.maxCalls - callsUsed)}) · ${t('TaskBudgetTokens')} ${totalTokText}`;
      const taskPauseDisabled = !canPause(task);
      const taskResumeDisabled = !canResume(task);
      const taskCancelDisabled = !canCancel(task);
      return h('div', { className: 'wsc-card wsc-stack wsc-task-detail', 'aria-label': t('TaskDetail'), 'data-task-detail': task.id, 'data-status': task.status },
        h('div', { className: 'wsc-task-detail-head' },
          h('strong', { className: 'wsc-task-detail-title' }, `${t('TaskDetail')} · ${title}`),
          h('span', { className: 'wsc-task-status', 'data-tone': statusTone(task.status), 'data-task-status': task.status }, statusText),
          h('span', { className: 'wsc-task-id' }, task.id)),
        h('div', { className: 'wsc-task-goal' },
          h('span', { className: 'wsc-task-label' }, t('TaskGoal')),
          h('p', null, task.goalSnapshot)),
        h('div', { className: 'wsc-task-meta' },
          h('span', null, `${t('TaskRole')} · ${roleLabel(task.roleKey)}`),
          h('span', null, `${t('TaskTemplate')} · ${templateLabel(task.templateKey)}`),
          h('span', null, `${task.provider} / ${task.model}`)),
        task.pauseReason && h('div', { className: 'wsc-task-callout wsc-flag' }, note(`${t('TaskPauseReason')} · ${labelOf(t, 'TaskPauseReason', task.pauseReason.replace(/-/g, '_'))}`)),
        h('div', { className: 'wsc-task-facts-block' },
          note(`${t('TaskTaskUsage')}: ${usageSummaryText(t, task.usageTotals)}`),
          note(budgetLine),
          note(t('TaskUsageNote'))),
        h('div', { className: 'wsc-task-actions' },
          btn(t('TaskPause'), () => askControl('pause', task.id), taskPauseDisabled, '', { 'aria-label': `${t('TaskPause')} · ${title}` }),
          btn(t('TaskResume'), () => askControl('resume', task.id), taskResumeDisabled, 'primary', { 'aria-label': `${t('TaskResume')} · ${title}` }),
          btn(t('TaskCancel'), () => askControl('cancel', task.id), taskCancelDisabled, 'danger', { 'aria-label': `${t('TaskCancel')} · ${title}` })),
        (RESUMABLE.has(task.status) && halted) ? h('div', { className: 'wsc-task-callout wsc-flag' }, note(t('TaskHint_HALTED'))) : null,
        h('div', { className: 'wsc-task-section' },
          h('h4', { className: 'wsc-task-section-title' }, t('TaskPlan')),
          plan.length === 0 ? note(t('TaskNoPlan'))
            : h('ul', { 'aria-label': t('TaskPlan'), className: 'wsc-task-plan' }, ...plan.map((item, index) => h('li', { key: index }, `${item.title} · ${labelOf(t, 'TaskPlan', item.status)}`)))),
        h('div', { className: 'wsc-task-section' },
          h('h4', { className: 'wsc-task-section-title' }, t('TaskRunDetails')),
          runs.length === 0 ? note(t('TaskNoRuns'))
            : runs.map((run, index) => h('details', { key: run.id, className: 'wsc-task-run', open: index === runs.length - 1 || undefined },
              h('summary', null, `${format(t('TaskRunLine'), { attempt: run.attempt })} · ${runStatusLabel(t, run)} · ${run.provider} / ${run.model}`),
              h('div', { className: 'wsc-stack' },
                note(`${t('TaskRunBase')} v${run.baseRevision} · ${t('TaskSteps')} ${Number.isSafeInteger(run.steps?.length) ? run.steps.length : t('TaskUnavailable')} · ${t('TaskBudgetCalls')} ${run.calls} · ${t('TaskRunLimits')} ${run.maxSteps}/${run.maxCalls}/${run.maxTokens === null ? t('OpsUnlimited') : run.maxTokens}/${run.timeoutMs === null ? t('OpsUnlimited') : `${run.timeoutMs}ms`}`),
                note(`${t('TaskRunUsage')}: ${usageSummaryText(t, run.usage)}`),
                run.error?.code && h('div', { role: 'alert', className: 'wsc-alert' }, `${t('TaskError')}: ${codeText(t, run.error.code)}`),
                run.finalText !== undefined && note(`${t('TaskFinalText')}: ${run.finalText}`),
                (run.steps ?? []).map(step => h('div', { key: step.step, className: 'wsc-stack' },
                  note(`${format(t('TaskStepLine'), { step: step.step })} · ${labelOf(t, 'TaskRunStatus', step.status)} · ${timeText(step.startedAt)}${step.endedAt ? ` → ${timeText(step.endedAt)}` : ''}`),
                  step.usage && note(`${t('TaskRunUsage')}: ${usageText(t, step.usage)}`),
                  ...(step.toolCalls ?? []).map(call => h('div', { key: call.callId },
                    note(`${t('TaskToolCall')}: ${call.name} · ${labelOf(t, 'TaskRunStatus', call.status)}${call.code ? ` · ${call.code}` : ''}${call.startedAt ? ` · ${timeText(call.startedAt)}${call.endedAt ? ` → ${timeText(call.endedAt)}` : ''}` : ''}`))))))))),
        h(TaskReview, {
          key: task.id, api, t, boardId: board.id, task, boardRevision, linkLost, archived, halted, busy,
          decision: decide, onDecision: changeDecision, canDecide, onSubmit: submitDecision,
        }),
        task.archived === true ? note(t('TasksArchived')) : null);
    }

    const { activeTasks, historyTasks, pendingOverviewTotal, uncertainOverviewTotal, firstReviewTask } =
      React.useMemo(() => taskOverview(listData?.tasks), [listData?.tasks]);
    return h('section', { className: 'wsc-card wsc-stack', 'aria-label': t('TasksTitle'), 'data-tasks-panel': 'true' },
      h('div', { className: 'wsc-task-head' },
        h('h3', { className: 'wsc-task-title' }, t('TasksTitle')),
        h('span', { className: 'wsc-task-rev' }, `${t('TaskBoardRevision')} · v${boardRevision}`),
        halted && h('strong', { className: 'wsc-flag wsc-task-halted' }, `${t('TasksHalted')}${haltedAt ? ` · ${t('TasksHaltedAt')} ${timeText(haltedAt)}` : ''}`),
        h('div', { className: 'wsc-task-head-actions' },
          btn(t('TasksReload'), () => { void refreshBoth(); }, listLoading || !!busy || linkLost, '', { 'aria-label': t('TasksReload') }),
          btn(t('TasksStartOpen'), () => openStart(), archived || halted || !!busy || linkLost || templates.length === 0 || form.uncertain, 'primary', {
            ref: startToggle, 'aria-label': t('TasksStartOpen'), 'aria-expanded': form.open, 'aria-controls': startFormId,
          }),
          btn(t('TasksStopAll'), () => askControl('stopAll', null), archived || halted || !!busy || linkLost, 'danger', {
            'aria-label': t('TasksStopAll'),
          }),
          btn(t('TaskEnable'), () => askControl('enable', null), !halted || archived || !!busy || linkLost, 'primary', {
            'aria-label': t('TaskEnable'),
          }))),
      note(t('TasksHint')),
      (pendingOverviewTotal > 0 || uncertainOverviewTotal > 0) && h('div', { className: 'wsc-task-callout wsc-flag', 'data-pending-overview': 'true' },
        h('div', { className: 'wsc-stack', style: { gap: '2px' } },
          pendingOverviewTotal > 0 && note(format(t('TaskPendingOverview'), { n: pendingOverviewTotal })),
          uncertainOverviewTotal > 0 && note(format(t('TaskUncertainOverview'), { m: uncertainOverviewTotal }))),
        row(btn(t('TaskViewPending'), () => { if (firstReviewTask) selectTask(firstReviewTask.id); }, !firstReviewTask || linkLost || busyNow, 'primary', {
          'aria-label': t('TaskViewPending'),
        }))),
      templates.length > 0 && h('details', { className: 'wsc-details wsc-task-templates', 'aria-label': t('TasksTemplates'), open: true },
        h('summary', null, `${t('TasksTemplates')} · ${templates.length}`),
        h('div', { className: 'wsc-stack' },
          ...templates.map(tp => h('div', { key: tp.key, className: 'wsc-task-template' },
            h('div', { className: 'wsc-row' }, h('strong', null, tp.label), h('div', { className: 'wsc-grow' }),
              btn(t('TaskStartThis'), () => openStart(tp.key), archived || halted || !!busy || linkLost || form.uncertain, 'plain', {
                'aria-label': `${t('TaskStartThis')} · ${tp.label}`,
              })),
            note(`${t('TaskRole')} · ${roleLabel(tp.role)} · ${t('TaskGoal')} · ${tp.goal}`))))),
      archived && note(t('TasksArchived')),
      linkLost && h('div', { role: 'alert', className: 'wsc-alert' }, t('TasksDisconnected')),
      budget && h('div', { className: 'wsc-task-facts-block wsc-task-budget' }, note(budgetText(t, budget))),
      issue && h('div', { role: 'alert', className: 'wsc-alert' },
        h('div', null, issue.text), issue.help && h('div', null, issue.help)),
      notice && h('div', { role: 'status', className: 'wsc-status' }, notice),
      renderConfirm(),
      h('div', { id: startFormId, hidden: !form.open || undefined },
        form.open && renderTaskStart(ui, {
          t, board, templates, roleLabel, form, busy, archived, halted, linkLost,
          onEdit: patch => {
            if (editStart(patch) && patch?.open === false) startToggle.current?.focus?.();
          }, loadModels, checkUncertain, onSubmit: submitStart,
        })),
      listIssue && h('div', { role: 'alert', className: 'wsc-alert' },
        `${listIssue.text}${listIssue.help ? ` · ${listIssue.help}` : ''}`,
        btn(t('TasksReload'), () => { void refreshBoth(); }, !!busy || linkLost, '', { 'aria-label': t('TasksReload') })),
      listLoading && !listData && h('div', { role: 'status', className: 'wsc-status' }, progress(t('TasksLoading')), t('TasksLoading')),
      listData && activeTasks.length > 0 && h('div', { className: 'wsc-task-section' },
        h('h4', { className: 'wsc-task-section-title' }, t('TasksActive')),
        h('div', { className: 'wsc-cards' }, ...activeTasks.map(renderTaskCard))),
      listData && historyTasks.length > 0 && h('details', { className: 'wsc-details' },
        h('summary', null, format(t('TasksHistoryCount'), { n: historyTasks.length })),
        h('div', { className: 'wsc-cards' }, ...historyTasks.map(renderTaskCard))),
      listData && listData.tasks.length === 0 && !listIssue && h('div', { className: 'wsc-empty-lib wsc-empty-compact wsc-task-empty' },
        h('p', { className: 'wsc-empty-hint' }, t('TasksEmpty'))),
      renderTaskDetail());
  };
}
