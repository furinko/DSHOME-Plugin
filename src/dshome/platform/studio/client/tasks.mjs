import { usageText, budgetText } from './operations.mjs';
import { DRAFT_LABEL, TASK_BUDGET_DEFAULTS, TASK_RUN_DEFAULTS } from '../execution/contract.mjs';

const TASK_ACTIVE = new Set(['queued', 'running']);
const TASK_TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const PROPOSAL_OPEN = new Set(['pending', 'committing', 'uncertain']);
const CANCELABLE = new Set(['queued', 'running', 'awaiting_review', 'paused', 'failed']);
const RESUMABLE = new Set(['paused', 'failed', 'completed']);
// Only explicit, pre-creation Host rejections may release a start requestId.
// Every other failure (UNCERTAIN, UNAVAILABLE, FAILED, TIMEOUT, unknown code,
// disconnect/abort) might have been accepted and keeps the form locked.
const DETERMINISTIC_START_REJECT = new Set([
  'STALE', 'INVALID', 'DENIED', 'CANCELLED', 'CAPACITY', 'NO_MODEL', 'ROUTE', 'UNSUPPORTED', 'OVER_BUDGET',
]);
const HINTS = {
  STALE: 'TaskStaleHint', UNCERTAIN: 'TaskUncertainHint', DENIED: 'TaskDeniedHint',
  CANCELLED: 'TaskCancelledHint', CAPACITY: 'TaskCapacityHint', NO_MODEL: 'TaskNoModelHint',
  ROUTE: 'TaskNoModelHint', UNSUPPORTED: 'TaskUnsupportedHint', OVER_BUDGET: 'TaskOverBudgetHint',
  INVALID: 'TaskInvalidHint', NOT_FOUND: 'TaskNotFoundHint',
};
const CODE_RE = /^[A-Z][A-Z0-9_]{1,39}$/;
let localId = 0;
function newRequestId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  return `task-${Date.now().toString(36)}-${++localId}`;
}
const format = (template, values) => String(template).replace(/%([a-z]+)%/g, (match, key) => (key in values ? String(values[key]) : match));
const pad2 = value => String(value).padStart(2, '0');
function timeText(at) {
  if (!Number.isFinite(at)) return '—';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
function codeLabel(t, code) {
  const name = CODE_RE.test(String(code ?? '')) ? String(code) : 'FAILED';
  const opKey = `Op${name}`;
  let text = t(opKey);
  if (!text || text === opKey) {
    let ownKey = `TaskCode_${name}`;
    text = t(ownKey);
    if (!text || text === ownKey) {
      ownKey = `TaskError_${name}`;
      text = t(ownKey);
    }
    if (!text || text === ownKey) text = t('TaskErrorGeneric');
  }
  return text;
}
function codeText(t, code) {
  const name = CODE_RE.test(String(code ?? '')) ? String(code) : 'FAILED';
  return `${codeLabel(t, name)} [${name}]`;
}
function hintText(t, code) {
  const key = HINTS[code] || 'TaskHintGeneric';
  const text = t(key);
  return text && text !== key ? text : '';
}
function errorInfo(t, error) {
  const raw = typeof error?.code === 'string' && CODE_RE.test(error.code) ? error.code : 'FAILED';
  return { code: raw, text: codeText(t, raw), help: hintText(t, raw) };
}
// Ledger usage summaries keep provider fields under `totals`; step usage is
// already flat. Reuse the single usageText formatter for both, never zero-fill.
function usageSummaryText(t, usage) {
  if (usage === null || usage === undefined) return usageText(t, null);
  if (usage.available !== true) return usageText(t, { available: false });
  return usageText(t, { available: true, ...(usage.totals ?? {}) });
}
function isDraftRef(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof value.draftId === 'string' && Number.isSafeInteger(value.revision);
}
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
// Locators and evidence never carry the authorized root or a receipt capability. The
// ledger already enforces this; strip them again at the render boundary and refuse
// to print any absolute/traversing path, receipt/root-like key or unexpected value.
const UNSAFE_LOCATOR_KEY = /root|receipt/i;
function unsafeLocatorString(value) {
  return value.length > 4096 || value.includes('\0') || /^[A-Za-z]:/.test(value) || /^[\\/]/.test(value);
}
function safeLocator(value, depth = 0) {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return unsafeLocatorString(value) ? undefined : value;
  if (Array.isArray(value)) {
    return value.slice(0, 64).map(item => safeLocator(item, depth + 1)).filter(item => item !== undefined);
  }
  if (!isObject(value)) return undefined;
  const out = {};
  for (const [key, item] of Object.entries(value).slice(0, 64)) {
    if (UNSAFE_LOCATOR_KEY.test(key)) continue;
    if (key === 'path') {
      if (typeof item === 'string' && item.length > 0 && item.length <= 4096 && !item.includes('\0')
        && !item.startsWith('/') && !item.startsWith('\\')
        && !/^[A-Za-z]:/.test(item) && !item.split(/[\\/]/).includes('..')) out.path = item;
      continue;
    }
    const clean = safeLocator(item, depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}
function literalNode(h, value, t) {
  if (value === null || value === undefined) return h('span', { className: 'wsc-note' }, t('TaskNone'));
  if (typeof value === 'string') return h('pre', { className: 'wsc-code' }, value);
  if (typeof value === 'number' || typeof value === 'boolean') return h('span', null, String(value));
  return h('pre', { className: 'wsc-code' }, JSON.stringify(value));
}

export function createTasks(React, ui, options = {}) {
  const { h, box, row, stack, note, btn, field, input, area, select, check, progress } = ui;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 5 ? options.pollMs : 750;
  const labelOf = (t, prefix, value) => t(prefix ? `${prefix}_${value}` : String(value));
  const runStatusLabel = (t, runLike) => runLike && runLike.status === 'budget_exhausted' && runLike.error?.code === 'LIMIT'
    ? t('TaskError_LIMIT') : labelOf(t, 'TaskRunStatus', runLike?.status);

  function DraftContent({ api, t, boardId, taskId, draftId, revision, limit, compact, onOpen, linkLost }) {
    const [state, setState] = React.useState({ status: 'loading', text: '', nextOffset: null, chars: null, sha: null, title: '', label: DRAFT_LABEL, issue: null });
    const [retryTick, setRetryTick] = React.useState(0);
    const alive = React.useRef(true);
    const flight = React.useRef(null);
    const more = React.useRef(false);
    React.useEffect(() => {
      alive.current = true;
      if (linkLost) { setState(current => ({ ...current, status: current.text ? 'ready' : 'blocked' })); return () => { alive.current = false; }; }
      const ctrl = flight.current = new AbortController();
      setState(current => ({
        ...current, status: 'loading', issue: null, text: '', nextOffset: null, chars: null, sha: null,
        title: '', label: DRAFT_LABEL,
      }));
      Promise.resolve().then(() => api.studio({
        action: 'taskDraft', id: boardId, taskId, draftId, revision, offset: 0, limit: Math.min(limit ?? 16000, 16000),
      }, ctrl.signal)).then(result => {
        if (!alive.current || ctrl.signal.aborted) return;
        if (!result || result.ok !== true || typeof result.text !== 'string') throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setState({
          status: 'ready', text: result.text, nextOffset: result.nextOffset ?? null, chars: result.chars ?? null,
          sha: result.sha256 ?? null, title: result.title || '', label: result.label || DRAFT_LABEL, issue: null,
        });
      }).catch(error => {
        if (!alive.current || ctrl.signal.aborted || linkLost) return;
        setState(current => ({ ...current, status: 'error', issue: errorInfo(t, error) }));
      }).finally(() => {
        if (flight.current === ctrl) flight.current = null;
      });
      return () => {
        alive.current = false;
        ctrl.abort();
        flight.current?.abort();
        if (flight.current === ctrl) flight.current = null;
      };
    }, [api, boardId, taskId, draftId, revision, linkLost, retryTick]);
    const loadMore = () => {
      if (more.current || linkLost || !state.nextOffset) return;
      more.current = true;
      const ctrl = new AbortController();
      flight.current = ctrl;
      Promise.resolve().then(() => api.studio({
        action: 'taskDraft', id: boardId, taskId, draftId, revision, offset: state.nextOffset, limit: 16000,
      }, ctrl.signal)).then(result => {
        if (!alive.current || ctrl.signal.aborted) return;
        if (!result || result.ok !== true || typeof result.text !== 'string') throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setState(current => ({ ...current, status: 'ready', text: current.text + result.text, nextOffset: result.nextOffset ?? null, issue: null }));
      }).catch(error => {
        if (!alive.current || ctrl.signal.aborted) return;
        setState(current => ({ ...current, issue: errorInfo(t, error) }));
      }).finally(() => {
        more.current = false;
        if (flight.current === ctrl) flight.current = null;
      });
    };
    const name = state.title || t('TaskDraftTitle');
    return stack(
      row(h('strong', null, `${name} · ${state.label || DRAFT_LABEL}`),
        note(state.status === 'ready' && revision !== undefined ? format(t('TaskDraftRevision'), { n: revision }) : '—'),
        note(`${t('TaskDraftChars')} ${state.chars ?? '—'}`)),
      state.sha && note(`${t('TaskDraftSha')} ${state.sha}`),
      state.status === 'loading' && !state.text && h('div', { role: 'status', className: 'wsc-status' }, progress(t('TaskDraftLoading')), t('TaskDraftLoading')),
      state.status === 'blocked' && note(t('TasksDisconnected')),
      state.issue && h('div', { role: 'alert', className: 'wsc-alert' }, state.issue.text, state.issue.help ? ` · ${state.issue.help}` : ''),
      state.status === 'error' && btn(t('TaskDraftRetry'), () => setRetryTick(value => value + 1), linkLost, 'plain', {
        'aria-label': `${t('TaskDraftRetry')} · ${name}`,
      }),
      state.text && h('pre', { className: 'wsc-code', 'aria-label': `${t('TaskDraftPreview')} · ${name} · ${t('TaskDraftLabel')}` }, state.text),
      state.nextOffset && compact && note(t('TaskDraftTruncated')),
      state.nextOffset && !compact && btn(t('TaskDraftMore'), loadMore, linkLost || !state.nextOffset, 'plain', { 'aria-label': `${t('TaskDraftMore')} · ${name}` }),
      !state.nextOffset && state.status === 'ready' && !compact && note(t('TaskDraftNoMore')),
      onOpen && btn(t('TaskDraftOpen'), onOpen, false, 'plain', { 'aria-label': `${t('TaskDraftOpen')} · ${name}` }),
    );
  }

  return function Tasks({ x, board }) {
    const { t, api, snap } = x;
    const linkLost = snap?.issue?.code === 'DISCONNECTED';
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
    const [accounts, setAccounts] = React.useState({
      startOpen: false, templateKey: '', selections: {}, title: '', root: '', consent: false, rootConsent: false,
      models: null, modelIndex: null, modelsBusy: false, modelsIssue: null, startUncertain: false, startChecking: false,
    });
    const [confirm, setConfirm] = React.useState(null);
    const [decide, setDecide] = React.useState(null);
    const [draftSel, setDraftSel] = React.useState(null);

    const disposed = React.useRef(false);
    const linkRef = React.useRef(linkLost);
    linkRef.current = linkLost;
    const selectedRef = React.useRef(null);
    selectedRef.current = selectedId;
    const listDataRef = React.useRef(null);
    listDataRef.current = listData;
    const detailRef = React.useRef(null);
    detailRef.current = detailData;
    const listFlight = React.useRef(null);
    const detailFlight = React.useRef(null);
    const writeFlight = React.useRef(null);
    const modelsFlight = React.useRef(null);
    const listFlightDone = React.useRef(null);
    const startReq = React.useRef(null);
    const checkFlight = React.useRef(null);
    const lockedRef = React.useRef(false);
    lockedRef.current = accounts.startUncertain === true;
    const boardIdLive = React.useRef(board.id);
    boardIdLive.current = board.id;
    const boardGen = React.useRef(0);
    const setAccount = patch => setAccounts(current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }));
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

    async function loadList({ quiet = false } = {}) {
      if (disposed.current || linkRef.current || listFlight.current) return null;
      const ctrl = new AbortController();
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
          setDraftSel(null);
          setDecide(null);
        }
        return result;
      } catch (error) {
        if (disposed.current || ctrl.signal.aborted || linkRef.current) return null;
        setListIssue(errorInfo(t, error));
        return null;
      } finally {
        if (listFlight.current === ctrl) listFlight.current = null;
        if (listFlightDone.current === done) listFlightDone.current = null;
        settleDone();
        if (!disposed.current && !ctrl.signal.aborted && !quiet) setListLoading(false);
      }
    }
    async function loadDetail(id, { quiet = false } = {}) {
      if (!id || disposed.current || linkRef.current || detailFlight.current) return null;
      const ctrl = new AbortController();
      detailFlight.current = ctrl;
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
        if (selectedRef.current === id) setDetailIssue(errorInfo(t, error));
        return null;
      } finally {
        if (detailFlight.current === ctrl) detailFlight.current = null;
        if (!disposed.current && !ctrl.signal.aborted && !quiet) setDetailLoading(false);
      }
    }
    async function refreshBoth() {
      if (disposed.current || linkRef.current) return;
      const listed = await loadList();
      if (listed && selectedRef.current) await loadDetail(selectedRef.current);
    }
    async function refreshAfterWrite(id) {
      if (disposed.current || linkRef.current) return;
      await loadList({ quiet: true });
      const want = id ?? selectedRef.current;
      if (want && !disposed.current && !linkRef.current) await loadDetail(want, { quiet: true });
    }
    async function write(label, request) {
      if (disposed.current || linkRef.current || writeFlight.current) return { ok: false, skipped: true };
      const ctrl = writeFlight.current = new AbortController();
      setBusy(label);
      setIssue(null);
      setNotice('');
      try {
        const result = await api.studio(request, ctrl.signal);
        if (disposed.current || ctrl.signal.aborted) return { ok: false, aborted: true };
        return { ok: true, result };
      } catch (error) {
        if (disposed.current || ctrl.signal.aborted || linkRef.current) return { ok: false, aborted: true };
        setIssue(errorInfo(t, error));
        return { ok: false, error };
      } finally {
        if (writeFlight.current === ctrl) {
          writeFlight.current = null;
          if (!disposed.current) setBusy('');
        }
      }
    }

    // Unmount and disconnect both abort in-flight reads/writes and freeze actions.
    React.useEffect(() => {
      disposed.current = false;
      return () => {
        disposed.current = true;
        for (const current of [listFlight.current, detailFlight.current, writeFlight.current, modelsFlight.current]) {
          try { current?.abort(); } catch { /* best effort */ }
        }
        listFlight.current = detailFlight.current = writeFlight.current = modelsFlight.current = null;
      };
    }, []);
    React.useEffect(() => {
      if (!linkLost) return undefined;
      for (const current of [listFlight.current, detailFlight.current, writeFlight.current, modelsFlight.current]) {
        try { current?.abort(); } catch { /* best effort */ }
      }
      listFlight.current = detailFlight.current = writeFlight.current = modelsFlight.current = null;
      setBusy('');
      setListLoading(false);
      setDetailLoading(false);
      setAccounts(current => ({ ...current, modelsBusy: false }));
      return undefined;
    }, [linkLost]);
    // Reset board-scoped view state only when switching boards. A disconnect
    // keeps the last snapshot visible and frozen instead of clearing selection.
    React.useEffect(() => {
      disposed.current = false;
      boardGen.current += 1;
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
      setDraftSel(null);
      setAccounts({
        startOpen: false, templateKey: '', selections: {}, title: '', root: '', consent: false, rootConsent: false,
        models: null, modelIndex: null, modelsBusy: false, modelsIssue: null, startUncertain: false, startChecking: false,
      });
      startReq.current = null;
      checkFlight.current = null;
      return () => {
        boardGen.current += 1;
        listFlight.current?.abort();
        detailFlight.current?.abort();
        listFlight.current = null;
        detailFlight.current = null;
      };
    }, [board.id]);
    // Load on mount/board change and reload only after an explicit reconnect.
    React.useEffect(() => {
      if (linkLost) return undefined;
      void refreshBoth();
      return undefined;
    }, [board.id, linkLost]);
    // Load detail when the selected task changes.
    React.useEffect(() => {
      if (!selectedId || linkLost) return undefined;
      void loadDetail(selectedId);
      return () => {
        detailFlight.current?.abort();
        detailFlight.current = null;
      };
    }, [selectedId, board.id, linkLost]);
    // One in-flight poll while any task is queued/running; no timer when idle.
    const active = Array.isArray(listData?.tasks) && listData.tasks.some(task => TASK_ACTIVE.has(task.status));
    React.useEffect(() => {
      if (!active || linkLost) return undefined;
      let cancelled = false;
      let timer = null;
      const tick = async () => {
        if (cancelled || disposed.current || linkRef.current) return;
        await loadList({ quiet: true });
        const id = selectedRef.current;
        if (id && !cancelled && !disposed.current && !linkRef.current) await loadDetail(id, { quiet: true });
        if (!cancelled && !disposed.current && !linkRef.current) timer = setTimeout(tick, pollMs);
      };
      timer = setTimeout(tick, pollMs);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [active, linkLost, board.id, pollMs]);

    function loadModels() {
      // While an UNCERTAIN start is locked, loading the catalog must not clear
      // the chosen route, consent or the saved idempotent start request.
      if (disposed.current || linkRef.current || modelsFlight.current || lockedRef.current) return;
      const ctrl = modelsFlight.current = new AbortController();
      setAccount({ modelsBusy: true, modelsIssue: null });
      let call;
      try {
        call = api.ai ? api.ai({ action: 'models' }) : Promise.reject(Object.assign(Error('NO_MODEL'), { code: 'NO_MODEL' }));
      } catch (error) { call = Promise.reject(error); }
      Promise.resolve(call).then(result => {
        if (disposed.current || ctrl.signal.aborted || linkRef.current || modelsFlight.current !== ctrl) return;
        if (!Array.isArray(result?.models)) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setAccount(current => current.startUncertain
          ? current
          : { ...current, models: result.models, modelIndex: null, consent: false });
      }).catch(error => {
        if (disposed.current || ctrl.signal.aborted || linkRef.current || modelsFlight.current !== ctrl) return;
        setAccount(current => current.startUncertain
          ? current
          : { ...current, models: [], modelsIssue: errorInfo(t, error), modelIndex: null });
      }).finally(() => {
        if (modelsFlight.current === ctrl) modelsFlight.current = null;
        if (!disposed.current && !ctrl.signal.aborted) setAccount({ modelsBusy: false });
      });
    }

    const template = templates.find(item => item.key === accounts.templateKey) || null;
    const templateInputs = Array.isArray(template?.inputs) ? template.inputs : [];
    const rowsFor = inputDef => Array.isArray(board.data?.[inputDef.table]) ? board.data[inputDef.table] : [];
    const inputProblems = {};
    for (const inputDef of templateInputs) {
      const rows = rowsFor(inputDef);
      const chosen = Array.isArray(accounts.selections[inputDef.key]) ? accounts.selections[inputDef.key] : [];
      const required = inputDef.required !== false;
      const multiple = inputDef.multiple === true;
      let problem = '';
      if (required && chosen.length === 0) problem = t('TaskInputMissing');
      else if (chosen.some(id => !rows.some(rowData => rowData._id === id))) problem = t('TaskInputRowMissing');
      else if (!multiple && chosen.length > 1) problem = t('TaskInputSingle');
      else if (chosen.length > 8) problem = t('TaskInputTooMany');
      if (problem) inputProblems[inputDef.key] = problem;
    }
    const chosenModel = accounts.modelIndex !== null && Array.isArray(accounts.models) ? accounts.models[accounts.modelIndex] : null;
    const rootValue = accounts.root.trim();
    const rootNeedsConsent = Boolean(template?.allowRoot === true && rootValue);
    const startLocked = accounts.startUncertain === true;
    const formValid = Boolean(template && chosenModel && accounts.consent
      && (!rootNeedsConsent || accounts.rootConsent)
      && Object.keys(inputProblems).length === 0
      && !startLocked);
    const startDisabled = !formValid || !!(busy || accounts.modelsBusy || accounts.startChecking) || archived || halted || linkLost;
    function startKey(request) {
      // expectedRevision is server state, not form input: when the board moved
      // while an UNCERTAIN start awaited explicit verification, an unchanged
      // form still replays the original request body and requestId.
      const { expectedRevision, ...rest } = request;
      return JSON.stringify(rest);
    }
    function buildStartRequest() {
      if (!template || !chosenModel) return null;
      const chosenInputs = [];
      for (const inputDef of templateInputs) {
        const ids = Array.isArray(accounts.selections[inputDef.key]) ? accounts.selections[inputDef.key] : [];
        if (!ids.length) {
          if (inputDef.required !== false) return null;
          continue;
        }
        const rows = rowsFor(inputDef);
        if (ids.length > 8 || (inputDef.multiple !== true && ids.length !== 1) || ids.some(id => !rows.some(rowData => rowData._id === id))) return null;
        chosenInputs.push({ key: inputDef.key, rowIds: [...ids] });
      }
      const request = {
        action: 'taskStart', id: board.id, expectedRevision: boardRevision,
        templateKey: template.key,
        ...(chosenInputs.length ? { inputs: chosenInputs } : {}),
        provider: chosenModel.provider, model: chosenModel.model, consent: true,
      };
      const taskTitle = accounts.title.trim();
      if (taskTitle) request.title = taskTitle.slice(0, 160);
      if (template.allowRoot === true && rootValue) {
        if (!accounts.rootConsent) return null;
        request.root = rootValue;
      }
      return request;
    }
    function openStart() {
      // An unconfirmed start keeps the form (and its original request) locked:
      // closing/reopening is not an escape hatch that drops the requestId.
      if (writesBlocked || !templates.length || lockedNow()) return;
      if (accounts.startOpen) { setAccount({ startOpen: false }); setConfirm(null); return; }
      setIssue(null);
      setNotice('');
      setConfirm(null);
      setDecide(null);
      setAccount({
        startOpen: true, templateKey: '', selections: {}, title: '', root: '', consent: false, rootConsent: false,
        modelIndex: null, startChecking: false,
      });
      startReq.current = null;
      if (accounts.models === null) loadModels();
    }
    function openStartFor(key) {
      if (writesBlocked || !templates.length || lockedNow()) return;
      if (!templates.some(tp => tp.key === key)) return;
      setIssue(null);
      setNotice('');
      setConfirm(null);
      setDecide(null);
      setAccount({
        startOpen: true, templateKey: key, selections: {}, root: '', rootConsent: false, consent: false,
      });
      startReq.current = null;
      if (accounts.models === null) loadModels();
    }
    async function submitStart() {
      if (disposed.current || linkRef.current || writeFlight.current || busy || lockedNow() || !formValid || !template) return;
      if (archived || halted) return;
      const base = buildStartRequest();
      if (!base) return;
      const key = startKey(base);
      let stored = startReq.current;
      if (!stored || stored.key !== key) stored = { key, requestId: newRequestId(), base };
      startReq.current = stored;
      // Reuse the exact original body (including its expectedRevision) and
      // requestId so the Host can replay its receipt instead of creating a
      // second task when the first start actually succeeded.
      const outcome = await write('task:start', { ...stored.base, requestId: stored.requestId });
      if (outcome.ok) {
        const started = outcome.result?.task;
        if (!started?.id) {
          // ok:true without a task id is not proof that nothing was created;
          // keep the idempotent request and make the human verify.
          startReq.current = stored;
          setAccount({ startUncertain: true });
          setIssue(errorInfo(t, { code: 'INVALID' }));
          return;
        }
        startReq.current = null;
        setAccount({ startOpen: false, startUncertain: false, startChecking: false });
        selectedRef.current = started.id;
        setSelectedId(started.id);
        setDetailData(null);
        setDraftSel(null);
        setDecide(null);
        setConfirm(null);
        setNotice(t('TaskNoticeStarted'));
        await refreshAfterWrite(started.id);
      } else if (outcome.aborted) {
        // Unmount discards everything; a disconnect/abort after dispatch may
        // already have been accepted by the Host, so keep the original
        // request and require explicit verification after reconnect.
        if (disposed.current) return;
        startReq.current = stored;
        setAccount({ startUncertain: true });
      } else if (outcome.error) {
        const code = typeof outcome.error?.code === 'string' ? outcome.error.code : 'FAILED';
        if (DETERMINISTIC_START_REJECT.has(code)) {
          startReq.current = null;
        } else {
          startReq.current = stored;
          setAccount({ startUncertain: true });
        }
        await refreshAfterWrite(null);
      }
    }
    async function checkUncertain() {
      // Explicit human verification: wait for any single-flight list poll to
      // settle, then perform a fresh read of this exact board. A failed,
      // disconnected, superseded or unmounted check keeps the form locked and
      // preserves the original requestId.
      if (disposed.current || linkRef.current || checkFlight.current) return;
      const startedBoard = board.id;
      const startedGen = boardGen.current;
      const token = { boardId: startedBoard, gen: startedGen };
      const sameBoard = () => !disposed.current && !linkRef.current
        && boardIdLive.current === startedBoard && boardGen.current === startedGen;
      checkFlight.current = token;
      setAccount({ startChecking: true });
      try {
        for (let attempt = 0; attempt < 8 && listFlightDone.current; attempt++) {
          const pending = listFlightDone.current;
          await pending;
          if (!sameBoard()) return;
        }
        if (!sameBoard()) return;
        const listed = await loadList();
        if (!listed || !sameBoard()) return;
        if (selectedRef.current) {
          await loadDetail(selectedRef.current, { quiet: true });
          if (!sameBoard()) return;
        }
        setAccount(current => (current.startUncertain ? { ...current, startUncertain: false } : current));
      } finally {
        if (checkFlight.current === token) checkFlight.current = null;
        if (!disposed.current && boardIdLive.current === startedBoard && boardGen.current === startedGen) {
          setAccount({ startChecking: false });
        }
      }
    }
    function selectTask(id) {
      if (disposed.current || linkLost) return;
      const changed = selectedRef.current !== id;
      selectedRef.current = id;
      setSelectedId(id);
      if (changed) {
        setDetailData(null);
        setDraftSel(null);
        setDecide(null);
        setConfirm(null);
        setIssue(null);
        setNotice('');
      }
      setDetailIssue(null);
      if (!changed) void loadDetail(id);
    }
    function currentTask() {
      if (detailData?.task && detailData.task.id === selectedId) return detailData;
      return null;
    }
    const detail = currentTask();
    const task = detail?.task ?? null;
    const openProposalsOf = taskData => (taskData?.proposals ?? []).filter(item => PROPOSAL_OPEN.has(item.status));
    const templateExistsFor = taskData => Boolean(templates.find(item => item.key === taskData.templateKey && item.role === taskData.roleKey));
    const roleExistsFor = taskData => Boolean(roles.find(item => item.key === taskData.roleKey));
    const canPause = taskData => !archived && !halted && !writesBlocked && TASK_ACTIVE.has(taskData.status);
    const canResume = taskData => !archived && !halted && !writesBlocked && RESUMABLE.has(taskData.status)
      && openProposalsOf(taskData).length === 0 && templateExistsFor(taskData) && roleExistsFor(taskData);
    const canCancel = taskData => !archived && !writesBlocked && CANCELABLE.has(taskData.status);
    const canDecideApprove = proposal => !archived && !halted && !writesBlocked && proposal.status === 'pending'
      && proposal.baseRevision === boardRevision;
    const canDecideReject = proposal => !archived && !writesBlocked && proposal.status === 'pending';
    const canDecideReconcile = proposal => !archived && !writesBlocked
      && (proposal.status === 'committing' || proposal.status === 'uncertain');
    const askControl = (kind, taskId) => {
      if (writesBlocked) return;
      setDecide(null);
      setConfirm({ kind, taskId, proposalId: null });
      setIssue(null);
      setNotice('');
    };
    async function performControl() {
      const pending = confirm;
      if (!pending || writedBlockedNow()) return;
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
      if (outcome.ok) {
        const key = { pause: 'TaskNoticePaused', resume: 'TaskNoticeResumed', cancel: 'TaskNoticeCancelled', stopAll: 'TaskNoticeHalted', enable: 'TaskNoticeEnabled' }[kind];
        if (key) setNotice(t(key));
      }
      await refreshAfterWrite(kind === 'stopAll' || kind === 'enable' ? selectedRef.current : pending.taskId);
    }
    function writedBlockedNow() {
      return disposed.current || linkRef.current || !!writeFlight.current || archived;
    }
    async function submitDecision(proposal, decision, feedback) {
      if (disposed.current || linkRef.current || writeFlight.current || busy || archived) return;
      if (decision === 'approve' && !canDecideApprove(proposal)) return;
      if (decision === 'reject' && !canDecideReject(proposal)) return;
      if (decision === 'reconcile' && !canDecideReconcile(proposal)) return;
      if (decision === 'reject' && typeof feedback === 'string' && feedback.length > 2000) return;
      setDecide(null);
      const request = {
        action: 'taskDecide', id: board.id, expectedRevision: boardRevision, requestId: newRequestId(),
        proposalId: proposal.id, decision,
      };
      if (decision === 'reject' && typeof feedback === 'string' && feedback.length > 0) request.feedback = feedback;
      const outcome = await write(`task:decide:${decision}`, request);
      if (outcome.ok) {
        const result = outcome.result ?? {};
        if (result.outcome === 'committed') {
          const revision = result.resultRevision ?? result.proposal?.resultRevision;
          setNotice(format(t('TaskNoticeCommitted'), { rev: revision ?? '—' }));
        } else if (result.outcome === 'rejected') setNotice(t('TaskNoticeRejected'));
        else if (result.outcome === 'stale') setNotice(t('TaskNoticeStale'));
      }
      await refreshAfterWrite(selectedRef.current);
    }
    function askDecide(proposal, kind) {
      if (writesBlocked) return;
      if (kind === 'approve' && !canDecideApprove(proposal)) return;
      if (kind === 'reject' && !canDecideReject(proposal)) return;
      setConfirm(null);
      setIssue(null);
      setNotice('');
      setDecide({ proposalId: proposal.id, kind, feedback: '' });
    }
    function openDraft(draftId, revision) {
      setDraftSel({ draftId, revision });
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
      const confirmDisabled = writesBlocked || linkLost || archived;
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

    function renderStartForm() {
      if (!accounts.startOpen) return null;
      const templateOptions = [['', t('TaskTemplateChoose')], ...templates.map(tp => [tp.key, tp.label])];
      const modelChoices = accounts.models?.map((item, index) => [String(index), `${item.name || item.model} · ${item.provider} / ${item.model}`]);
      const tokText = v => (v === null ? t('OpsUnlimited') : `${v} tokens`);
      const budgetTextValue = format(t('TaskBudgetNote'), {
        runs: TASK_BUDGET_DEFAULTS.maxRuns, calls: TASK_BUDGET_DEFAULTS.maxCalls,
        tokens: tokText(TASK_BUDGET_DEFAULTS.maxTokens), steps: TASK_RUN_DEFAULTS.maxSteps,
        runcalls: TASK_RUN_DEFAULTS.maxCalls, runtokens: tokText(TASK_RUN_DEFAULTS.maxTokensPerRun),
        timeout: TASK_RUN_DEFAULTS.timeoutMs === null ? t('OpsUnlimited') : `${Math.round(TASK_RUN_DEFAULTS.timeoutMs / 1000)}s`,
      });
      return h('div', { className: 'wsc-card wsc-stack', role: 'group', 'aria-label': t('TasksStartTitle') },
        row(h('strong', null, t('TasksStartTitle')), h('div', { className: 'wsc-grow' }),
          btn(t('TasksStartClose'), () => { if (lockedNow() || busy) return; setAccount({ startOpen: false }); }, !!busy || startLocked, 'plain')),
        field(t('TaskTemplate'), select(accounts.templateKey, templateOptions, value => {
          if (lockedNow() || busy) return;
          startReq.current = null;
          setAccount({
            templateKey: value, selections: {}, root: '', rootConsent: false, consent: false,
          });
          setIssue(null);
        }, { 'aria-label': t('TaskTemplate'), disabled: !!busy || linkLost || startLocked })),
        template && h('div', { className: 'wsc-stack' },
          note(`${t('TaskRole')} · ${roleLabel(template.role)}`),
          note(`${t('TaskGoal')} · ${template.goal}`),
          templateInputs.length > 0 && h('div', { className: 'wsc-stack' },
            h('strong', null, t('TaskInputs')),
            ...templateInputs.map(inputDef => {
              const rows = rowsFor(inputDef);
              const chosen = Array.isArray(accounts.selections[inputDef.key]) ? accounts.selections[inputDef.key] : [];
              const problem = inputProblems[inputDef.key];
              const tableDef = board.definition?.tables?.find(item => item.key === inputDef.table);
              const primary = tableDef?.primary;
              const rowName = rowData => {
                const value = primary ? rowData[primary] : (rowData.name ?? rowData.title ?? rowData.code);
                return `${value !== undefined && value !== null && value !== '' ? value : rowData._id} · ${rowData._id}`;
              };
              if (inputDef.multiple === true) {
                return h('fieldset', { className: 'wsc-field', key: inputDef.key },
                  h('legend', null, `${inputDef.label}${inputDef.required !== false ? ` · ${t('TaskInputRequired')}` : ''} · ${t('TaskInputMultiple')}`),
                  rows.length === 0 && note(t('TaskInputRowMissing')),
                  ...rows.map(rowData => h('div', { key: rowData._id, className: 'wsc-check-row' },
                    check(rowName(rowData), chosen.includes(rowData._id), checked => {
                    if (lockedNow() || busy) return;
                    const next = checked ? [...chosen, rowData._id] : chosen.filter(id => id !== rowData._id);
                    if (next.length > 8) return;
                    setAccount({ selections: { ...accounts.selections, [inputDef.key]: next } });
                    startReq.current = null;
                  }, { disabled: !!busy || linkLost || startLocked, 'aria-label': `${inputDef.label} · ${rowName(rowData)}` }))),
                  problem && h('div', { role: 'alert', className: 'wsc-alert' }, problem));
              }
              return h('div', { className: 'wsc-field', key: inputDef.key },
                field(`${inputDef.label}${inputDef.required !== false ? ` · ${t('TaskInputRequired')}` : ''}`,
                  select(chosen[0] ?? '', [['', t('TaskInputChoose')], ...rows.map(rowData => [rowData._id, rowName(rowData)])], value => {
                    if (lockedNow() || busy) return;
                    setAccount({ selections: { ...accounts.selections, [inputDef.key]: value ? [value] : [] } });
                    startReq.current = null;
                  }, { 'aria-label': inputDef.label, disabled: !!busy || linkLost || startLocked })),
                problem && h('div', { role: 'alert', className: 'wsc-alert' }, problem));
            })),
          field(t('TaskTitle'), input(accounts.title, value => {
            if (lockedNow() || busy) return;
            startReq.current = null;
            setAccount({ title: value });
          }, { maxLength: 160, placeholder: t('TaskTitlePlaceholder'), 'aria-label': t('TaskTitle'), disabled: !!busy || linkLost || startLocked })),
          template.allowRoot === true && h('div', { className: 'wsc-stack' },
            field(t('TaskRoot'), input(accounts.root, value => {
              if (lockedNow() || busy) return;
              startReq.current = null;
              // Consent is bound to the exact directory text the user saw:
              // every root change (including clearing it) revokes prior consent.
              setAccount({ root: value, rootConsent: false });
            }, { maxLength: 2048, 'aria-label': t('TaskRoot'), disabled: !!busy || linkLost || startLocked })),
            note(t('TaskRootHint')),
            check(t('TaskRootConsent'), accounts.rootConsent, checked => {
              if (lockedNow() || busy || !rootValue) return;
              startReq.current = null;
              setAccount({ rootConsent: checked });
            }, { disabled: !!busy || linkLost || !rootValue || startLocked })),
          h('div', { className: 'wsc-stack' },
            h('strong', null, t('TaskModel')),
            accounts.models === null && note(t('TaskModelsNeeded')),
            accounts.models !== null && accounts.models.length === 0 && note(t('TaskNoModels')),
            accounts.models !== null && accounts.models.length > 0 && select(accounts.modelIndex === null ? '' : String(accounts.modelIndex),
              [['', t('TaskInputChoose')], ...modelChoices], value => {
                if (lockedNow() || busy || accounts.modelsBusy) return;
                startReq.current = null;
                setAccount({ modelIndex: value === '' ? null : Number(value), consent: false });
              }, { 'aria-label': t('TaskModel'), disabled: !!busy || accounts.modelsBusy || linkLost || startLocked }),
            row(
              accounts.models === null
                ? btn(t('TaskLoadModels'), loadModels, accounts.modelsBusy || !!busy || linkLost || startLocked)
                : btn(t('TaskReloadModels'), loadModels, accounts.modelsBusy || !!busy || linkLost || startLocked, 'plain'),
              accounts.modelsBusy && progress(t('TaskModelsLoading'))),
            accounts.modelsIssue && h('div', { role: 'alert', className: 'wsc-alert' }, accounts.modelsIssue.text, accounts.modelsIssue.help ? ` · ${accounts.modelsIssue.help}` : '')),
          note(t('TaskStartPrivacy')),
          note(budgetTextValue),
          check(t('TaskConsent'), accounts.consent, checked => {
            if (lockedNow() || busy) return;
            startReq.current = null;
            setAccount({ consent: checked });
          }, { disabled: !!busy || linkLost || startLocked }),
          accounts.startUncertain && h('div', { role: 'alert', className: 'wsc-alert' },
            note(t('TaskStartUncertain')),
            row(btn(t('TaskStartCheck'), () => { void checkUncertain(); }, !!busy || linkLost || accounts.startChecking),
              accounts.startChecking && progress(t('TaskStartChecking')))),
          row(btn(t('TaskStartConsent'), submitStart, startDisabled || !!busy, 'primary', {
            'aria-label': t('TaskStartConsent'),
          }), busy === 'task:start' && row(progress(t('TaskStartBusy')), note(t('TaskStartBusy'))))),
        listData?.archived || archived ? note(t('TasksArchived')) : null);
    }

    function renderProposalOperations(taskData, proposal) {
      const previews = Array.isArray(proposal.beforePreviews) ? proposal.beforePreviews : [];
      const ops = Array.isArray(proposal.operations) ? proposal.operations : [];
      function valueNode(value) {
        if (isDraftRef(value)) {
          return h('div', { className: 'wsc-stack' },
            note(`${t('TaskDraftRef')} · ${format(t('TaskDraftRefValue'), { id: value.draftId, n: value.revision })}`),
            h(DraftContent, {
              api, t, boardId: board.id, taskId: taskData.id, draftId: value.draftId, revision: value.revision,
              limit: 2000, compact: true, linkLost,
              onOpen: () => openDraft(value.draftId, value.revision),
            }));
        }
        return literalNode(h, value, t);
      }
      if (!ops.length) return note(t('TaskNoProposals'));
      return stack(...ops.map((operation, index) => {
        if (operation.op === 'create') {
          const fields = Object.entries(operation.fields ?? {});
          return h('div', { className: 'wsc-card wsc-stack', key: `${proposal.id}:${index}` },
            h('strong', null, `${t('TaskOperationCreate')} · ${operation.table} · ${operation.rowId}`),
            ...fields.map(([name, value]) => h('div', { className: 'wsc-stack', key: name },
              note(`${t('TaskAfter')} · ${name}`), valueNode(value))));
        }
        const before = previews.find(item => item.table === operation.table && item.id === operation.id && item.field === operation.field);
        const label = operation.actionType === 'transition' ? t('TaskOperationTransition') : t('TaskOperationUpdate');
        return h('div', { className: 'wsc-card wsc-stack', key: `${proposal.id}:${index}` },
          h('strong', null, `${label} · ${operation.table} · ${operation.id} · ${operation.field}`),
          h('div', { className: 'wsc-stack' },
            note(`${t('TaskBefore')}${before ? ` · ${format(t('TaskOldChars'), { n: before.chars })}` : ''}`),
            before ? literalNode(h, before.preview, t) : note(t('TaskNoBefore')),
            note(t('TaskAfter')),
            valueNode(operation.value)));
      }));
    }
    function renderProposal(taskData, proposal) {
      const statusText = labelOf(t, 'TaskProposalStatus', proposal.status);
      const isPending = proposal.status === 'pending';
      const staleBase = proposal.baseRevision !== boardRevision;
      const approvals = (taskData.approvals ?? []).filter(item => item.proposalId === proposal.id);
      const sourceRun = (taskData.runs ?? []).find(item => item.id === proposal.runId);
      const deciding = decide && decide.proposalId === proposal.id ? decide : null;
      const locators = (Array.isArray(proposal.sourceLocators) ? proposal.sourceLocators : [])
        .map(locator => safeLocator(locator)).filter(locator => locator !== undefined);
      const rejectAllowed = canDecideReject(proposal);
      const approveAllowed = canDecideApprove(proposal);
      const reconcileAllowed = canDecideReconcile(proposal);
      const decisionLabel = proposal.status === 'committed' ? t('TaskProvenanceApproved')
        : proposal.status === 'rejected' ? t('TaskProvenanceRejected')
          : proposal.status === 'pending' ? t('TaskProvenancePending')
            : (proposal.status === 'committing' || proposal.status === 'uncertain') ? t('TaskProvenanceUnconfirmed')
              : t('TaskProvenanceUncommitted');
      return h('div', { className: 'wsc-card wsc-stack', key: proposal.id, 'data-proposal': proposal.id },
        row(h('strong', null, `${t('TaskProposal')} · ${statusText}`),
          note(`${t('TaskBaseRevision')} v${proposal.baseRevision}`), h('div', { className: 'wsc-grow' }),
          note(proposal.id)),
        h('div', { className: 'wsc-stack' },
          h('div', null, `${t('TaskProposalSummary')}: ${proposal.summary}`),
          proposal.reason && h('div', null, `${t('TaskProposalReason')}: ${proposal.reason}`)),
        renderProposalOperations(taskData, proposal),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskSources')),
          locators.length === 0 ? note(t('TaskSourceNone'))
            : h('pre', { className: 'wsc-code', 'aria-label': t('TaskSources') },
              locators.map(locator => JSON.stringify(safeLocator(locator), null, 2)).join('\n'))),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskProvenance')),
          note(`${format(t('TaskProvenanceRun'), { id: proposal.runId })}${sourceRun ? ` · ${sourceRun.provider} / ${sourceRun.model}` : ''}`),
          note(`${t('TaskDraftLabel')} · ${decisionLabel}`)),
        approvals.length > 0 && h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskApprovalHistory')),
          ...approvals.map(approval => h('div', { key: approval.id }, note([
            `${labelOf(t, 'TaskApproval', approval.decision)} · ${approval.actor}`,
            timeText(approval.decidedAt),
            Number.isFinite(approval.resultRevision) ? `v${approval.resultRevision}` : '',
            approval.error?.code ? `[${approval.error.code}]` : '',
            approval.feedback ? `${t('TaskFeedback')}: ${approval.feedback}` : '',
          ].filter(Boolean).join(' · '))))),
        isPending && staleBase && box('flag', t('TaskApproveStale')),
        isPending && (approvingDisabledHint(proposal)),
        (proposal.status === 'committing' || proposal.status === 'uncertain') && box('flag',
          `${t('TaskProposalStatus_' + proposal.status)} · ${t('TaskReconcileHint')}`),
        proposal.status === 'stale' && note(t('TaskStaleHint')),
        deciding?.kind === 'approve' && h('div', {
          className: 'wsc-flag', role: 'group', 'aria-label': `${t('TaskApprove')} · ${proposal.summary}`,
          onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault?.(); setDecide(null); } },
        }, h('div', { className: 'wsc-stack' },
          h('strong', null, format(t('TaskApproveChanges'), { n: (proposal.operations ?? []).length, rev: proposal.baseRevision })),
          note(t('TaskApproveHint')),
          h('ul', { 'aria-label': t('TaskApproveChanges') }, ...(proposal.operations ?? []).map((operation, index) => h('li', { key: index },
            `${operation.op === 'create' ? t('TaskOperationCreate') : operation.actionType === 'transition' ? t('TaskOperationTransition') : t('TaskOperationUpdate')} · ${operation.table} · ${operation.op === 'create' ? operation.rowId : `${operation.id} · ${operation.field}`}`))),
          row(btn(t('TaskApproveConfirm'), () => submitDecision(proposal, 'approve', ''), !approveAllowed, 'primary', {
            'aria-label': `${t('TaskApproveConfirm')} · ${proposal.summary}`,
          }), btn(t('TaskConfirmCancel'), () => setDecide(null), false, 'plain')))),
        deciding?.kind === 'reject' && h('div', {
          className: 'wsc-flag', role: 'group', 'aria-label': `${t('TaskReject')} · ${proposal.summary}`,
          onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault?.(); setDecide(null); } },
        }, h('div', { className: 'wsc-stack' },
          note(t('TaskRejectHint')),
          field(t('TaskFeedback'), area(deciding.feedback, value => setDecide(current => current ? { ...current, feedback: value } : current), {
            rows: 3, maxLength: 2000, 'aria-label': t('TaskFeedback'), disabled: !!busy || linkLost,
          })),
          note(format(t('TaskFeedbackCount'), { n: deciding.feedback.length })),
          row(btn(t('TaskRejectConfirm'), () => submitDecision(proposal, 'reject', deciding.feedback), !rejectAllowed || deciding.feedback.length > 2000, 'primary', {
            'aria-label': `${t('TaskRejectConfirm')} · ${proposal.summary}`,
          }), btn(t('TaskConfirmCancel'), () => setDecide(null), false, 'plain')))),
        isPending && row(
          btn(t('TaskApprove'), () => askDecide(proposal, 'approve'), !approveAllowed, 'primary', {
            'aria-label': format(t('TaskApproveAria'), { summary: proposal.summary }),
          }),
          btn(t('TaskReject'), () => askDecide(proposal, 'reject'), !rejectAllowed, 'danger', {
            'aria-label': format(t('TaskRejectAria'), { summary: proposal.summary }),
          })),
        (proposal.status === 'committing' || proposal.status === 'uncertain') && row(
          btn(t('TaskReconcile'), () => submitDecision(proposal, 'reconcile', ''), !reconcileAllowed, 'primary', {
            'aria-label': format(t('TaskReconcileAria'), { summary: proposal.summary }),
          })),
        (proposal.status === 'committed' || proposal.status === 'rejected' || proposal.status === 'stale' || proposal.status === 'withdrawn')
          && note(t('TaskNoActions')));
    }
    function approvingDisabledHint(proposal) {
      if (proposal.status !== 'pending' || archived) return null;
      if (halted) return box('flag', t('TaskHint_HALTED'));
      return null;
    }
    function renderTaskCard(taskSummary) {
      const last = taskSummary.lastRun;
      const title = taskSummary.title || templateLabel(taskSummary.templateKey) || taskSummary.id;
      const summaryNote = `${labelOf(t, 'TaskStatus', taskSummary.status)} · ${roleLabel(taskSummary.roleKey)}`;
      const steps = last && Number.isSafeInteger(last.stepCount) ? last.stepCount : t('TaskUnavailable');
      return h('div', { className: 'wsc-card wsc-stack', key: taskSummary.id, 'data-task-card': taskSummary.id },
        row(btn(`${t('TaskSelect')} · ${title}`, () => selectTask(taskSummary.id), linkLost, 'plain', {
          'aria-label': format(t('TaskSelectAria'), { name: title }), 'aria-pressed': selectedId === taskSummary.id,
        }), h('strong', null, title)),
        note(summaryNote),
        note(`${t('TaskLastRun')}: ${last ? `${runStatusLabel(t, last)} · ${t('TaskSteps')} ${steps} · ${t('TaskBudgetCalls')} ${Number.isSafeInteger(last.calls) ? last.calls : t('TaskUnavailable')}` : t('TaskNoRuns')}`),
        note(`${t('TaskPending')} ${taskSummary.pendingProposals ?? 0}${taskSummary.uncertainProposals ? ` · ${t('TaskUncertainCount')} ${taskSummary.uncertainProposals}` : ''} · ${t('TaskDrafts')} ${taskSummary.draftCount ?? 0}`),
        note(`${t('TaskTaskUsage')}: ${usageSummaryText(t, taskSummary.usageTotals)}`),
        last?.error?.code && h('div', { role: 'alert', className: 'wsc-alert' }, `${t('TaskError')}: ${codeText(t, last.error.code)}`),
        note(`${t('TaskUpdated')} ${timeText(taskSummary.updatedAt)}`));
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
      const drafts = Array.isArray(task.drafts) ? task.drafts : [];
      const proposals = Array.isArray(task.proposals) ? task.proposals : [];
      const open = proposals.filter(item => PROPOSAL_OPEN.has(item.status));
      const history = proposals.filter(item => !PROPOSAL_OPEN.has(item.status));
      const callsUsed = runs.reduce((sum, run) => sum + (Number.isSafeInteger(run.calls) ? run.calls : 0), 0);
      const totalTokText = TASK_BUDGET_DEFAULTS.maxTokens === null ? t('OpsUnlimited') : `≤ ${TASK_BUDGET_DEFAULTS.maxTokens}`;
      const budgetLine = `${t('TaskBudget')}: ${t('TaskBudgetRuns')} ${runs.length}/${TASK_BUDGET_DEFAULTS.maxRuns} (${t('TaskBudgetRemaining')} ${Math.max(0, TASK_BUDGET_DEFAULTS.maxRuns - runs.length)}) · ${t('TaskBudgetCalls')} ${callsUsed}/${TASK_BUDGET_DEFAULTS.maxCalls} (${t('TaskBudgetRemaining')} ${Math.max(0, TASK_BUDGET_DEFAULTS.maxCalls - callsUsed)}) · ${t('TaskBudgetTokens')} ${totalTokText}`;
      const taskPauseDisabled = !canPause(task);
      const taskResumeDisabled = !canResume(task);
      const taskCancelDisabled = !canCancel(task);
      const openDraftData = drafts.find(item => item.draftId === draftSel?.draftId);
      const draftRevision = draftSel && openDraftData
        ? (openDraftData.revisions?.some(rev => rev.revision === draftSel.revision) ? draftSel.revision : openDraftData.currentRevision)
        : draftSel?.revision;
      return h('div', { className: 'wsc-card wsc-stack', 'aria-label': t('TaskDetail'), 'data-task-detail': task.id },
        row(h('strong', null, `${t('TaskDetail')} · ${title}`), note(statusText), note(task.id)),
        note(`${t('TaskGoal')}: ${task.goalSnapshot}`),
        note(`${t('TaskRole')} · ${roleLabel(task.roleKey)} · ${t('TaskTemplate')} · ${templateLabel(task.templateKey)} · ${task.provider} / ${task.model}`),
        task.pauseReason && note(`${t('TaskPauseReason')} · ${labelOf(t, 'TaskPauseReason', task.pauseReason.replace(/-/g, '_'))}`),
        note(`${t('TaskTaskUsage')}: ${usageSummaryText(t, task.usageTotals)}`),
        note(budgetLine),
        note(t('TaskUsageNote')),
        row(
          btn(t('TaskPause'), () => askControl('pause', task.id), taskPauseDisabled, '', { 'aria-label': `${t('TaskPause')} · ${title}` }),
          btn(t('TaskResume'), () => askControl('resume', task.id), taskResumeDisabled, 'primary', { 'aria-label': `${t('TaskResume')} · ${title}` }),
          btn(t('TaskCancel'), () => askControl('cancel', task.id), taskCancelDisabled, 'danger', { 'aria-label': `${t('TaskCancel')} · ${title}` })),
        (RESUMABLE.has(task.status) && !taskResumeDisabled && halted) ? note(t('TaskHint_HALTED')) : null,
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskPlan')),
          plan.length === 0 ? note(t('TaskNoPlan'))
            : h('ul', { 'aria-label': t('TaskPlan') }, ...plan.map((item, index) => h('li', { key: index }, `${item.title} · ${labelOf(t, 'TaskPlan', item.status)}`)))),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskRunDetails')),
          runs.length === 0 ? note(t('TaskNoRuns'))
            : runs.map((run, index) => h('details', { key: run.id, open: index === runs.length - 1 || undefined },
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
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskDraftSection')),
          drafts.length === 0 ? note(t('TaskNoDrafts'))
            : drafts.map(draft => h('div', { key: draft.draftId, className: 'wsc-stack' },
              row(h('strong', null, draft.title), note(`${draft.label || DRAFT_LABEL} · ${draft.kind} · ${format(t('TaskDraftRevision'), { n: draft.currentRevision })}`)),
              row(...(draft.revisions ?? []).map(rev => btn(`${t('TaskDraftPreview')} · ${format(t('TaskDraftRevision'), { n: rev.revision })}`, () => openDraft(draft.draftId, rev.revision), linkLost, '', {
                'aria-label': format(t('TaskDraftPreviewAria'), { title: `${draft.title} · r${rev.revision}` }),
                'aria-pressed': draftSel?.draftId === draft.draftId && draftRevision === rev.revision,
              }))),
              draftSel?.draftId === draft.draftId && h(DraftContent, {
                api, t, boardId: board.id, taskId: task.id, draftId: draft.draftId, revision: draftRevision,
                limit: 16000, compact: false, linkLost,
              })))),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskProposals')),
          proposals.length === 0 ? note(t('TaskNoProposals'))
            : stack(
              ...open.map(proposal => renderProposal(task, proposal)),
              history.length > 0 && h('details', { className: 'wsc-details' },
                h('summary', null, format(t('TaskHistoryProposals'), { n: history.length })),
                stack(...history.map(proposal => renderProposal(task, proposal)))))),
        task.archived === true ? note(t('TasksArchived')) : null);
    }

    const activeTasks = Array.isArray(listData?.tasks)
      ? listData.tasks.filter(item => !TASK_TERMINAL.has(item.status)).sort((a, b) => {
        const order = { awaiting_review: 0, running: 1, queued: 2, paused: 3 };
        const delta = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        return delta || (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      })
      : [];
    const historyTasks = Array.isArray(listData?.tasks)
      ? listData.tasks.filter(item => TASK_TERMINAL.has(item.status)).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      : [];
    const boardTaskSummaries = Array.isArray(listData?.tasks) ? listData.tasks : [];
    const pendingOverviewTotal = boardTaskSummaries.reduce((sum, item) => sum + (Number.isSafeInteger(item.pendingProposals) ? item.pendingProposals : 0), 0);
    const uncertainOverviewTotal = boardTaskSummaries.reduce((sum, item) => sum + (Number.isSafeInteger(item.uncertainProposals) ? item.uncertainProposals : 0), 0);
    const firstReviewTask = boardTaskSummaries.find(item => (item.pendingProposals ?? 0) > 0 || (item.uncertainProposals ?? 0) > 0);
    return h('section', { className: 'wsc-card wsc-stack', 'aria-label': t('TasksTitle'), 'data-tasks-panel': 'true' },
      row(h('h3', { className: 'wsc-title' }, t('TasksTitle')),
        note(`${t('TaskBoardRevision')} · v${boardRevision}`),
        halted && h('strong', { className: 'wsc-flag' }, `${t('TasksHalted')}${haltedAt ? ` · ${t('TasksHaltedAt')} ${timeText(haltedAt)}` : ''}`),
        h('div', { className: 'wsc-grow' }),
        btn(t('TasksReload'), () => { void refreshBoth(); }, listLoading || !!busy || linkLost, '', { 'aria-label': t('TasksReload') }),
        btn(t('TasksStartOpen'), openStart, archived || halted || !!busy || linkLost || templates.length === 0 || accounts.startUncertain, 'primary', {
          'aria-label': t('TasksStartOpen'), 'aria-expanded': accounts.startOpen,
        }),
        btn(t('TasksStopAll'), () => askControl('stopAll', null), archived || halted || !!busy || linkLost, 'danger', {
          'aria-label': t('TasksStopAll'),
        }),
        btn(t('TaskEnable'), () => askControl('enable', null), !halted || archived || !!busy || linkLost, 'primary', {
          'aria-label': t('TaskEnable'),
        })),
      note(t('TasksHint')),
      (pendingOverviewTotal > 0 || uncertainOverviewTotal > 0) && h('div', { className: 'wsc-flag wsc-stack', 'data-pending-overview': 'true' },
        pendingOverviewTotal > 0 && note(format(t('TaskPendingOverview'), { n: pendingOverviewTotal })),
        uncertainOverviewTotal > 0 && note(format(t('TaskUncertainOverview'), { m: uncertainOverviewTotal })),
        row(btn(t('TaskViewPending'), () => { if (firstReviewTask) selectTask(firstReviewTask.id); }, !firstReviewTask || linkLost, 'primary', {
          'aria-label': t('TaskViewPending'),
        }))),
      templates.length > 0 && h('details', { className: 'wsc-details', 'aria-label': t('TasksTemplates'), open: true },
        h('summary', null, `${t('TasksTemplates')} · ${templates.length}`),
        h('div', { className: 'wsc-stack' },
          ...templates.map(tp => h('div', { key: tp.key, className: 'wsc-stack' },
            row(h('strong', null, tp.label), h('div', { className: 'wsc-grow' }),
              btn(t('TaskStartThis'), () => openStartFor(tp.key), archived || halted || !!busy || linkLost || accounts.startUncertain, 'plain', {
                'aria-label': `${t('TaskStartThis')} · ${tp.label}`,
              })),
            note(`${t('TaskRole')} · ${roleLabel(tp.role)} · ${t('TaskGoal')} · ${tp.goal}`))))),
      archived && note(t('TasksArchived')),
      linkLost && h('div', { role: 'alert', className: 'wsc-alert' }, t('TasksDisconnected')),
      budget && note(budgetText(t, budget)),
      issue && h('div', { role: 'alert', className: 'wsc-alert' },
        h('div', null, issue.text), issue.help && h('div', null, issue.help)),
      notice && h('div', { role: 'status', className: 'wsc-status' }, notice),
      renderConfirm(),
      renderStartForm(),
      listIssue && h('div', { role: 'alert', className: 'wsc-alert' },
        `${listIssue.text}${listIssue.help ? ` · ${listIssue.help}` : ''}`,
        btn(t('TasksReload'), () => { void refreshBoth(); }, !!busy || linkLost, '', { 'aria-label': t('TasksReload') })),
      listLoading && !listData && h('div', { role: 'status', className: 'wsc-status' }, progress(t('TasksLoading')), t('TasksLoading')),
      listData && activeTasks.length > 0 && h('div', { className: 'wsc-stack' },
        h('strong', null, t('TasksActive')),
        h('div', { className: 'wsc-cards' }, ...activeTasks.map(renderTaskCard))),
      listData && historyTasks.length > 0 && h('details', { className: 'wsc-details' },
        h('summary', null, format(t('TasksHistoryCount'), { n: historyTasks.length })),
        h('div', { className: 'wsc-cards' }, ...historyTasks.map(renderTaskCard))),
      listData && listData.tasks.length === 0 && !listIssue && note(t('TasksEmpty')),
      renderTaskDetail());
  };
}
