import { createEngine } from '../engine/index.mjs';

let fallbackId = 0;
function requestId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through to a locally unique id */ }
  return `operation-${Date.now()}-${++fallbackId}`;
}
function codeText(t, code) {
  const key = `Op${code}`;
  const text = t(key);
  return text === key ? t('OpFAILED') : text;
}
function issueOf(t, error) {
  const code = typeof error?.code === 'string' && /^[A-Z_]{2,32}$/.test(error.code) ? error.code : 'FAILED';
  return { code, message: codeText(t, code) };
}
function displayValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}
export function usageText(t, usage) {
  if (usage === null || usage === undefined) return `${t('OpsUsage')}: ${t('OpsUsagePending')}`;
  if (usage.available !== true) return `${t('OpsUsage')}: ${t('OpsUsageUnavailable')}`;
  const parts = [];
  if (Number.isSafeInteger(usage.inputTokens)) parts.push(`${t('OpsUsageInput')} ${usage.inputTokens}`);
  if (Number.isSafeInteger(usage.outputTokens)) parts.push(`${t('OpsUsageOutput')} ${usage.outputTokens}`);
  if (Number.isSafeInteger(usage.cacheReadTokens) || Number.isSafeInteger(usage.cacheWriteTokens)) {
    parts.push(`${t('OpsUsageCache')} ${usage.cacheReadTokens ?? '—'}/${usage.cacheWriteTokens ?? '—'}`);
  }
  if (Number.isSafeInteger(usage.reasoningTokens)) parts.push(`${t('OpsUsageReasoning')} ${usage.reasoningTokens}`);
  if (Number.isSafeInteger(usage.totalTokens)) parts.push(`${t('OpsUsageTotal')} ${usage.totalTokens}`);
  return `${t('OpsUsage')}: ${parts.length ? parts.join(' · ') : t('OpsUsageUnavailable')}`;
}
export function budgetText(t, budget) {
  if (!budget?.limits || !budget?.used || !budget?.remaining) return '';
  const fmt = v => (v === null || v === undefined ? t('OpsUnlimited') : v);
  const reserved = budget.reserved?.tokens ?? 0;
  const showTaskSteps = Number.isSafeInteger(budget.used.taskSteps) && (budget.limits.maxTaskStepsPerHour === null || Number.isSafeInteger(budget.limits.maxTaskStepsPerHour));
  const taskSteps = showTaskSteps
    ? ` · ${t('OpsBudgetTaskSteps')} ${budget.used.taskSteps}/${fmt(budget.limits.maxTaskStepsPerHour)} · ${t('OpsBudgetRemaining')} ${fmt(budget.remaining.taskSteps)}`
    : '';
  return `${t('OpsBudget')}: ${t('OpsBudgetCalls')} ${budget.used.calls}/${fmt(budget.limits.maxCallsPerHour)} · ${t('OpsBudgetRemaining')} ${fmt(budget.remaining.calls)} · ${t('OpsBudgetMakerSteps')} ${budget.used.makerSteps}/${fmt(budget.limits.maxMakerStepsPerHour)} · ${t('OpsBudgetTokensInclCache')} ${budget.used.tokens}/${fmt(budget.limits.maxTokensPerHour)} · ${t('OpsBudgetRemaining')} ${fmt(budget.remaining.tokens)} · ${t('OpsBudgetReserved')} ${reserved} · ${t('OpsBudgetActive')} ${budget.activeCalls ?? 0}${taskSteps}`;
}
function mergeRun(runs, run) {
  if (!run || typeof run.runId !== 'string') return runs;
  return [run, ...runs.filter(item => item.runId !== run.runId)].slice(0, 20);
}
// setTimeout treats delays above the 32-bit signed maximum as 1ms. Clamp long
// waits (far-future nextAt/expiresAt or clock skew) so a timer can never turn
// into a tight retry loop; the effect re-arms for the remaining time.
const TIMER_MAX = 2147483647;
function clampDelay(delay) {
  return Math.max(0, Math.min(Number.isFinite(delay) ? delay : TIMER_MAX, TIMER_MAX));
}
// Poll snapshots change shape on every read (elapsedMs/updatedAt). Only these
// fields describe a real state transition worth reconciling Host status for.
function runSignature(run) {
  if (!run || typeof run.runId !== 'string') return '';
  return JSON.stringify([run.runId, run.status, run.error?.code ?? null, run.uncertain === true,
    run.resultRevision ?? null, run.usage ?? null, Array.isArray(run.events) ? run.events.length : 0]);
}
// Read-only status read shared by the manual refresh button and automatic
// reconciliation. operationList carries the Host budget; triggerStatus carries
// armed counters and pending proposals.
async function fetchOperationStatus(api, id, withTriggers, signal) {
  const result = await api.studio({ action: 'operationList', id }, signal);
  if (signal?.aborted) throw Object.assign(Error('ABORTED'), { code: 'ABORTED' });
  let status = null, statusError = null;
  if (withTriggers) {
    try { status = await api.studio({ action: 'triggerStatus', id }, signal); }
    catch (error) { statusError = error; }
  }
  const listed = Array.isArray(result?.runs) ? result.runs : null;
  const listedBudget = result?.budget ?? null;
  // A Host that returns runs inside triggerStatus did so in the same
  // synchronous snapshot as armed/pending/budget. Prefer that list over the
  // earlier operationList read so the UI never mixes two different moments.
  const atomic = !!(status && Array.isArray(status.runs));
  return {
    runs: atomic ? status.runs : listed,
    budget: atomic ? (status.budget ?? listedBudget) : listedBudget,
    status, statusError, atomic,
  };
}

export function createOperations(React, ui) {
  const { h, box, row, stack, note, btn, select, check, heading, progress, input } = ui;
  return function OperationsPanel({ x, board, request, locked = false }) {
    const { t, api, tab, s, session, snap } = x;
    const [models, setModels] = React.useState(null);
    const [modelsIssue, setModelsIssue] = React.useState(null);
    const [selectedIndex, setSelectedIndex] = React.useState(null);
    const [consentFor, setConsentFor] = React.useState(null);
    const [busy, setBusy] = React.useState('');
    const [issue, setIssue] = React.useState(null);
    const [runs, setRuns] = React.useState([]);
    const [armed, setArmed] = React.useState([]);
    const [triggerKnown, setTriggerKnown] = React.useState(false);
    const [budget, setBudget] = React.useState(null);
    const [pending, setPending] = React.useState({});
    const [armConsentFor, setArmConsentFor] = React.useState(null);
    const [armBudgets, setArmBudgets] = React.useState({});
    const [scheduleTick, setScheduleTick] = React.useState(0);
    // One in-flight write identity per run. A retry after UNCERTAIN must check
    // the receipt of the original write, not submit a fresh confirmation.
    const confirmRequests = React.useRef(null);
    if (confirmRequests.current === null) confirmRequests.current = new Map();
    const mounted = React.useRef(true);
    // Every local action gets its own flight identity. A request that settles
    // after a disconnect (or after a reconnect started a newer action) may only
    // release busy when it is still the current flight.
    const actionFlight = React.useRef(0);
    const confirmLock = React.useRef(null);
    const linkEpoch = React.useRef(0);
    const runSignatures = React.useRef(null);
    if (runSignatures.current === null) runSignatures.current = new Map();
    const statusFlight = React.useRef(null);
    const reconcileQueued = React.useRef(false);
    const statusIssue = React.useRef(null);
    const expiryTried = React.useRef(new Set());
    const nextAtTried = React.useRef(new Map());
    // The Host revokes every arm with the peer connection. Once the studio
    // session reports a disconnect, never keep showing a stale armed badge.
    const linkLost = snap?.issue?.code === 'DISCONNECTED';
    const linkLostRef = React.useRef(linkLost);
    linkLostRef.current = linkLost;
    const releaseAction = flight => {
      if (!mounted.current || actionFlight.current !== flight) return;
      setBusy('');
    };
    const beginAction = label => {
      actionFlight.current += 1;
      const flight = actionFlight.current;
      setBusy(label); setIssue(null);
      return flight;
    };
    const releaseConfirmLock = flight => {
      const held = confirmLock.current;
      if (!held || held.flight !== flight) return;
      confirmLock.current = null;
      tab.unlockOperation(held.token);
    };
    React.useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        statusFlight.current?.ctrl.abort();
        statusFlight.current = null;
      };
    }, []);
    React.useEffect(() => {
      if (!linkLost) return;
      // Every response started before the disconnect belongs to an old link
      // epoch and must never be applied after a later reconnect.
      linkEpoch.current += 1;
      // Local in-flight busy state and the confirm lock die with the link;
      // the flight identity moves on so a late settlement of an old request
      // can never clear the busy of an action started after reconnecting.
      actionFlight.current += 1;
      if (confirmLock.current) releaseConfirmLock(confirmLock.current.flight);
      setBusy('');
      // A route choice or consent given before the disconnect must not be
      // reused after reconnecting; the catalog is reloaded as well.
      setSelectedIndex(null); setConsentFor(null);
      setArmed([]); setPending({}); setTriggerKnown(false); setArmConsentFor(null);
      // Stop every automatic read/poll path; late responses must not update UI.
      statusFlight.current?.ctrl.abort();
      statusFlight.current = null;
      runSignatures.current.clear();
    }, [linkLost]);
    const shownArmed = linkLost ? [] : armed;
    const shownPending = linkLost ? {} : pending;
    const shownKnown = linkLost ? false : triggerKnown;
    const operations = Array.isArray(board.definition.operations) ? board.definition.operations : [];
    const declaredTriggers = Array.isArray(board.definition.triggers)
      ? board.definition.triggers.filter(item => operations.some(op => op.key === item.operation))
      : [];
    const hasTriggers = declaredTriggers.length > 0;
    const triggerSignature = declaredTriggers.map(item => [item.key, item.operation, item.on]).map(item => JSON.stringify(item)).join('|');
    const operation = request ? operations.find(item => item.key === request.key) : null;
    const table = operation ? board.definition.tables.find(item => item.key === operation.table) : null;
    const rawRow = operation && request ? (board.data?.[operation.table] ?? []).find(item => item._id === request.rowId) : null;
    const evaluated = React.useMemo(() => {
      if (!operation || !request) return rawRow;
      try {
        const result = createEngine(board.definition).evaluate(board.data);
        return result.rows[operation.table]?.find(item => item._id === request.rowId) ?? rawRow;
      } catch { return rawRow; }
    }, [board.definition, board.data, operation?.key, request?.rowId]);
    const boardIdRef = React.useRef(board.id);
    boardIdRef.current = board.id;
    const hasTriggersRef = React.useRef(false);
    hasTriggersRef.current = hasTriggers;
    const busyRef = React.useRef('');
    busyRef.current = busy;
    const applyTriggerStatus = result => {
      setArmed(Array.isArray(result?.armed) ? result.armed : []);
      setPending(result?.pending && typeof result.pending === 'object' ? result.pending : {});
      if (result?.budget) setBudget(result.budget);
      setTriggerKnown(true);
    };
    const recordSignatures = list => {
      for (const run of list) {
        if (run && typeof run.runId === 'string') runSignatures.current.set(run.runId, runSignature(run));
      }
    };
    const recordSignature = run => {
      if (run && typeof run.runId === 'string') runSignatures.current.set(run.runId, runSignature(run));
    };
    const applyFetched = (fetched, flight) => {
      if (statusIssue.current) {
        const staleIssue = statusIssue.current;
        statusIssue.current = null;
        setIssue(current => current === staleIssue ? null : current);
      }
      if (Array.isArray(fetched.runs)) {
        setRuns(fetched.runs);
        recordSignatures(fetched.runs);
      }
      if (fetched.budget) setBudget(fetched.budget);
      if (!hasTriggersRef.current) return;
      if (fetched.status) {
        applyTriggerStatus(fetched.status);
        if (!fetched.atomic && Array.isArray(fetched.runs) && fetched.status.pending && typeof fetched.status.pending === 'object') {
          // Fallback for Hosts whose triggerStatus lacks runs: operationList
          // and triggerStatus were two separate reads. If the pending count
          // disagrees with the visible proposals, take at most one follow-up
          // read for this signal. A follow-up never arms another read, so a
          // sticky mismatch can never loop; the next independent signal
          // (manual refresh, action, poll transition, Board revision, timer or
          // reconnect) may try its own single follow-up again.
          const id = boardIdRef.current;
          const pendingCount = Number.isSafeInteger(fetched.status.pending[id]) ? fetched.status.pending[id] : 0;
          const listed = fetched.runs.filter(run => run.boardId === id && run.status === 'proposed');
          if (pendingCount !== listed.length && !flight.followUp) scheduleReconcile({ followUp: true });
        }
      }
      else if (fetched.statusError) {
        setArmed([]); setPending({}); setTriggerKnown(true);
        const nextIssue = issueOf(t, fetched.statusError);
        statusIssue.current = nextIssue;
        setIssue(nextIssue);
      }
    };
    // Read-only reconciliation of runs, Host budget, armed trigger counters
    // and pending proposal count. Manual refresh and automatic signals share
    // this single flight: a newer read supersedes (aborts) an older one so a
    // late manual response can never overwrite fresher automatic results.
    const startStatus = ({ manual = false, followUp = false } = {}) => {
      if (!mounted.current || linkLostRef.current) return;
      const previous = statusFlight.current;
      if (previous) {
        previous.ctrl.abort();
        statusFlight.current = null;
        if (previous.manual) setBusy(current => current === 'list' ? '' : current);
      }
      const ctrl = new AbortController();
      const flight = { ctrl, manual, followUp };
      statusFlight.current = flight;
      const id = boardIdRef.current;
      if (manual) { setBusy('list'); setIssue(null); }
      Promise.resolve().then(async () => {
        const fetched = await fetchOperationStatus(api, id, hasTriggersRef.current, ctrl.signal);
        if (!mounted.current || ctrl.signal.aborted || linkLostRef.current || statusFlight.current !== flight) return;
        applyFetched(fetched, flight);
        if (flight.manual) setBusy(current => current === 'list' ? '' : current);
      }).catch(error => {
        if (!mounted.current || ctrl.signal.aborted || linkLostRef.current || statusFlight.current !== flight) return;
        const nextIssue = issueOf(t, error);
        statusIssue.current = nextIssue;
        setIssue(nextIssue);
        if (flight.manual) setBusy(current => current === 'list' ? '' : current);
      }).finally(() => {
        if (statusFlight.current !== flight) return;
        statusFlight.current = null;
        if (flight.manual) setBusy(current => current === 'list' ? '' : current);
      });
    };
    const reconcile = options => startStatus(options);
    const scheduleReconcile = (options = {}) => {
      if (reconcileQueued.current) return;
      reconcileQueued.current = true;
      Promise.resolve().then(() => {
        reconcileQueued.current = false;
        if (mounted.current && !linkLostRef.current) reconcile(options);
      });
    };
    const refreshRuns = () => {
      if (busyRef.current || linkLostRef.current) return;
      startStatus({ manual: true });
    };
    const loadModels = () => {
      if (busy || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      setModelsIssue(null);
      const flight = beginAction('models');
      let call;
      try { call = api.ai ? api.ai({ action: 'models' }) : Promise.reject(Object.assign(Error('NO_MODEL'), { code: 'NO_MODEL' })); }
      catch (error) { call = Promise.reject(error); }
      Promise.resolve(call).then(({ models: list } = {}) => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        if (!Array.isArray(list)) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setModels(list);
        // A refreshed catalog can reorder or replace routes; never carry a
        // previous model choice or consent across it.
        setSelectedIndex(null);
        setConsentFor(null);
        setArmConsentFor(null);
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        // A failed reload is an unknown catalog: never keep a prior model
        // choice or either consent bound to a route we can no longer verify.
        setModels([]); setModelsIssue(issueOf(t, error));
        setSelectedIndex(null); setConsentFor(null); setArmConsentFor(null);
      }).finally(() => releaseAction(flight));
    };
    // Any published Board revision can fire an edit trigger (or change the
    // declared trigger set), so re-read live status once for that revision.
    React.useEffect(() => {
      if (!operations.length || linkLost) return undefined;
      scheduleReconcile();
      return undefined;
    }, [board.id, board.revision, hasTriggers, triggerSignature, operations.length, linkLost]);
    const activeKey = runs.filter(run => ['queued', 'running'].includes(run.status)).map(run => run.runId).join(',');
    React.useEffect(() => {
      if (!activeKey || linkLost) return undefined;
      const ids = activeKey.split(',');
      const ctrl = new AbortController();
      const timer = setInterval(() => {
        for (const runId of ids) {
          Promise.resolve().then(() => api.studio({ action: 'operationPoll', runId }, ctrl.signal)).then(run => {
            if (!mounted.current || ctrl.signal.aborted || linkLostRef.current) return;
            const next = runSignature(run);
            const previous = runSignatures.current.get(runId);
            runSignatures.current.set(runId, next);
            setRuns(current => mergeRun(current, run));
            // Unchanged 700ms poll snapshots send no extra read; only a real
            // status/usage/error change reconciles budget and trigger counters.
            if (previous !== undefined && previous !== next) scheduleReconcile();
          }).catch(error => {
            if (mounted.current && !ctrl.signal.aborted && !linkLostRef.current) setIssue(issueOf(t, error));
          });
        }
      }, 700);
      return () => { ctrl.abort(); clearInterval(timer); };
    }, [activeKey, linkLost]);
    // Armed interval triggers fire on the Host's own tick. Their snapshots
    // expose `nextAt`, so schedule one read-only refresh just after the earliest
    // due tick, then re-arm from the returned nextAt. This is not a polling
    // loop: disarming removes nextAt and clears the timer, and an idle panel
    // with no armed interval trigger has no timer at all.
    const nextAtKey = linkLost ? '' : armed
      .filter(item => item.boardId === board.id && Number.isFinite(item.nextAt))
      .map(item => `${item.triggerId ?? item.trigger}:${item.nextAt}`).sort().join(',');
    React.useEffect(() => {
      const live = new Set(nextAtKey ? nextAtKey.split(',') : []);
      for (const key of [...nextAtTried.current.keys()]) if (!live.has(key)) nextAtTried.current.delete(key);
    }, [nextAtKey]);
    React.useEffect(() => {
      if (linkLost || !nextAtKey) return undefined;
      const tries = nextAtTried.current;
      const entries = nextAtKey.split(',').map(key => ({
        key, at: Number(key.slice(key.lastIndexOf(':') + 1)), tries: tries.get(key) ?? 0,
      })).filter(entry => Number.isFinite(entry.at) && entry.tries < 3);
      if (!entries.length) return undefined;
      const now = Date.now();
      const next = entries.reduce((a, b) => b.at < a.at ? b : a);
      // The Host monitor ticks every 250ms. Check just after the earliest due
      // time; if nextAt has not advanced yet, make at most three due attempts
      // one second apart, then wait for a real state change instead of looping.
      const delay = clampDelay(next.at > now ? next.at - now + 350 : 1000);
      const timer = setTimeout(() => {
        if (!mounted.current || linkLostRef.current) return;
        const firedAt = Date.now();
        const due = firedAt >= next.at;
        if (due) for (const entry of entries) if (entry.at <= firedAt) tries.set(entry.key, (tries.get(entry.key) ?? 0) + 1);
        setScheduleTick(value => value + 1);
        if (due) scheduleReconcile();
      }, delay);
      return () => clearTimeout(timer);
    }, [nextAtKey, linkLost, board.id, scheduleTick]);
    // Pending proposals can expire on the Host's TTL monitor without any
    // polled active run. Schedule at most one read-only refresh per
    // runId:expiresAt just after the due time; UNCERTAIN proposals are excluded
    // because the Host never expires them and only their receipt settles them.
    // No periodic polling or persistent 1Hz retry loop is added.
    const expiryKey = linkLost ? '' : runs
      .filter(run => run.status === 'proposed' && run.uncertain !== true && Number.isFinite(run.expiresAt))
      .map(run => `${run.runId}:${run.expiresAt}`).sort().join(',');
    React.useEffect(() => {
      const live = new Set(expiryKey ? expiryKey.split(',') : []);
      for (const key of [...expiryTried.current]) if (!live.has(key)) expiryTried.current.delete(key);
    }, [expiryKey]);
    React.useEffect(() => {
      if (linkLost || !expiryKey) return undefined;
      const tried = expiryTried.current;
      const entries = expiryKey.split(',').map(key => ({
        key, at: Number(key.slice(key.lastIndexOf(':') + 1)),
      })).filter(entry => Number.isFinite(entry.at) && !tried.has(entry.key));
      if (!entries.length) return undefined;
      const now = Date.now();
      const next = entries.reduce((a, b) => b.at < a.at ? b : a);
      const delay = clampDelay(next.at > now ? next.at - now + 350 : 1000);
      const timer = setTimeout(() => {
        if (!mounted.current || linkLostRef.current) return;
        const firedAt = Date.now();
        const due = firedAt >= next.at;
        // Each runId:expiresAt is checked at most once. UNCERTAIN proposals are
        // excluded above because the Host never expires them; normal proposals
        // get one deadline read and are not retried in a permanent 1Hz loop.
        if (due) for (const entry of entries) if (entry.at <= firedAt) tried.add(entry.key);
        setScheduleTick(value => value + 1);
        if (due) scheduleReconcile();
      }, delay);
      return () => clearTimeout(timer);
    }, [expiryKey, linkLost, scheduleTick]);
    React.useEffect(() => {
      if (!operations.length || linkLost) return undefined;
      let live = true;
      const epoch = linkEpoch.current;
      const ctrl = new AbortController();
      if (!api.ai) {
        setModels([]); setSelectedIndex(null); setConsentFor(null); setArmConsentFor(null);
        setModelsIssue(issueOf(t, { code: 'NO_MODEL' }));
        return undefined;
      }
      Promise.resolve().then(() => api.ai({ action: 'models' }, ctrl.signal)).then(result => {
        if (!live || ctrl.signal.aborted || linkLostRef.current || epoch !== linkEpoch.current) return;
        if (Array.isArray(result?.models)) {
          setModels(result.models);
          // A changed operations set reloads the catalog; a previous route
          // index/consent may no longer refer to the same provider/model.
          setSelectedIndex(null); setConsentFor(null); setArmConsentFor(null);
          setModelsIssue(null);
        }
        else {
          setModels([]); setSelectedIndex(null); setConsentFor(null); setArmConsentFor(null);
          setModelsIssue(issueOf(t, { code: 'INVALID' }));
        }
      }).catch(error => {
        if (!live || ctrl.signal.aborted || linkLostRef.current || epoch !== linkEpoch.current) return;
        setModels([]); setSelectedIndex(null); setConsentFor(null); setArmConsentFor(null);
        setModelsIssue(issueOf(t, error));
      });
      return () => { live = false; ctrl.abort(); };
    }, [api, operations.length, linkLost]);
    if (!operations.length) return null;
    // No Host write, read or catalog request may be started while busy or
    // disconnected; every action entry below repeats this guard for callers
    // that bypass a disabled button.
    const frozen = !!busy || linkLost;
    const chosen = models && selectedIndex !== null ? models[selectedIndex] : null;
    const consent = !!request && consentFor === request.serial;
    const canStart = !!operation && !!rawRow && !!chosen && consent && !frozen && !locked && !board.archived;
    const startRun = () => {
      if (!canStart || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      const flight = beginAction('start');
      Promise.resolve().then(() => api.studio({
        action: 'operationStart', id: board.id, expectedRevision: board.revision,
        operation: operation.key, rowId: request.rowId,
        provider: chosen.provider, model: chosen.model, consent: true,
      })).then(run => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setRuns(current => mergeRun(current, run));
        recordSignature(run);
        setSelectedIndex(null); setConsentFor(null);
        // A new run reserves Host budget immediately; reconcile the budget bar
        // and run list with the Host instead of waiting for a manual refresh.
        scheduleReconcile();
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setIssue(issueOf(t, error));
        scheduleReconcile();
      }).finally(() => releaseAction(flight));
    };
    const confirmRun = run => {
      if (busy || locked || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      const token = `confirm:${run.runId}`;
      // Synchronous tab-level lock: Canvas/forms/scenarios/save/close refuse
      // edits until this write settles, and the lock lives on the tab rather
      // than on this component mount.
      if (!tab.lockOperation(token)) return;
      const flight = beginAction(token);
      confirmLock.current = { flight, token };
      const requests = confirmRequests.current;
      let requestIdValue = requests.get(run.runId);
      if (!requestIdValue) {
        requestIdValue = requestId();
        requests.set(run.runId, requestIdValue);
      }
      Promise.resolve().then(() => api.studio({
        action: 'operationConfirm', runId: run.runId, expectedRevision: board.revision, requestId: requestIdValue,
      })).then(next => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        if (!next || next.id !== board.id) throw Object.assign(Error('UNCERTAIN'), { code: 'UNCERTAIN' });
        requests.delete(run.runId);
        const current = tab.read();
        // A receipt proves the original write landed; it is not necessarily
        // the latest Board. Never replace a newer local Board with an older
        // receipt: keep it and reload the current revision from the Host.
        const staleReceipt = current.board?.id === board.id && Number.isFinite(next.revision) &&
          Number.isFinite(current.board.revision) && next.revision < current.board.revision;
        if (current.board?.id === board.id && !staleReceipt) tab.replaceBoard(next);
        const confirmedRun = { ...run, status: 'confirmed', error: null, uncertain: false, resultRevision: next.revision };
        setRuns(current => current.map(item => item.runId === run.runId ? { ...item, ...confirmedRun } : item));
        recordSignature(confirmedRun);
        if (session?.reload) void session.reload();
        if (staleReceipt) {
          releaseConfirmLock(flight);
          void tab.load();
        }
        // Write-back settles the pending proposal; reconcile its count, the
        // Host budget and any edit trigger fired by the published revision.
        scheduleReconcile();
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        if (error?.code !== 'UNCERTAIN') requests.delete(run.runId);
        setIssue(issueOf(t, error));
        // A rejected confirmation (STALE/expired/UNCERTAIN) means Host state
        // may have moved on; read the authoritative status without retrying.
        scheduleReconcile();
      }).finally(() => {
        releaseConfirmLock(flight);
        releaseAction(flight);
      });
    };
    const runAction = (run, action) => {
      if (busy || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      const flight = beginAction(`${action}:${run.runId}`);
      Promise.resolve().then(() => api.studio({ action, runId: run.runId })).then(updated => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setRuns(current => mergeRun(current, updated));
        recordSignature(updated);
        // Stopping/discarding releases budget reservations and removes a
        // pending proposal; refresh the Host counters and run list together.
        scheduleReconcile();
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setIssue(issueOf(t, error));
        scheduleReconcile();
      }).finally(() => releaseAction(flight));
    };
    const triggerBudget = key => armBudgets[key] ?? { maxCalls: '10', maxTokens: '50000' };
    const armTrigger = trigger => {
      if (busy || locked || !chosen || armConsentFor !== trigger.key || board.archived || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      const raw = triggerBudget(trigger.key);
      const maxCalls = Number(raw.maxCalls), maxTokens = Number(raw.maxTokens);
      if (!Number.isSafeInteger(maxCalls) || maxCalls < 1 || !Number.isSafeInteger(maxTokens) || maxTokens < 1) return;
      const flight = beginAction(`arm:${trigger.key}`);
      Promise.resolve().then(() => api.studio({
        action: 'triggerArm', id: board.id, expectedRevision: board.revision,
        trigger: trigger.key, provider: chosen.provider, model: chosen.model,
        consent: true, budget: { maxCalls, maxTokens },
      })).then(result => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        if (result?.trigger) {
          setArmed(current => [
            ...current.filter(item => !(item.boardId === board.id && item.trigger === trigger.key)),
            result.trigger,
          ]);
        }
        if (result?.budget) setBudget(result.budget);
        setTriggerKnown(true);
        setArmConsentFor(null);
        scheduleReconcile();
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setIssue(issueOf(t, error));
        scheduleReconcile();
      }).finally(() => releaseAction(flight));
    };
    const disarmTriggers = (triggerId, all = false) => {
      if (busy || linkLostRef.current) return;
      const epoch = linkEpoch.current;
      const flight = beginAction('triggerDisarm');
      const request = all
        ? { action: 'triggerDisarm', id: board.id, all: true }
        : { action: 'triggerDisarm', triggerId };
      Promise.resolve().then(() => api.studio(request)).then(result => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        applyTriggerStatus(result);
        setArmConsentFor(null);
        // Disarming cancels unconfirmed triggered-run proposals on the Host;
        // reload the run list so their localized cancelled reason is visible.
        scheduleReconcile();
      }).catch(error => {
        if (!mounted.current || linkLostRef.current || epoch !== linkEpoch.current) return;
        setIssue(issueOf(t, error));
        scheduleReconcile();
      }).finally(() => releaseAction(flight));
    };
    const opLabel = key => operations.find(item => item.key === key)?.label || key;
    const fieldLabel = (tableKey, fieldKey) => {
      const definition = board.definition.tables.find(item => item.key === tableKey);
      return definition?.fields.find(item => item.key === fieldKey)?.label || `${tableKey}.${fieldKey}`;
    };
    const diffTable = run => {
      if (!['proposed', 'confirmed'].includes(run.status) || !Array.isArray(run.diff)) return null;
      if (!run.diff.length) return note(t('OpsNoDiff'));
      return h('table', { className: 'wsc-diff', 'aria-label': t('OpsDiff') },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, t('OpsField')), h('th', { scope: 'col' }, t('OpsOld')), h('th', { scope: 'col' }, t('OpsNew')))),
        h('tbody', null, run.diff.map((item, index) => h('tr', { key: `${item.table}.${item.id}.${item.field}.${index}` },
          h('th', { scope: 'row' }, fieldLabel(item.table, item.field)),
          h('td', null, h('span', { className: 'wsc-text' }, displayValue(item.old))),
          h('td', null, h('span', { className: 'wsc-text' }, displayValue(item.new)))))));
    };
    return h('div', { className: 'wsc-card', 'data-operations': 'panel', 'aria-label': t('OpsTitle') },
      row(heading(t('OpsTitle')), box('grow'), btn(t('OpsRefresh'), refreshRuns, frozen, 'plain')),
      note(t('OpsHint')),
      busy && h('div', { role: 'status', className: 'wsc-status' }, progress(t('OpsWorking')), t('OpsWorking')),
      issue && h('div', { role: 'alert', className: 'wsc-alert' }, `${issue.message} [${issue.code}]`),
      budget && h('p', { className: 'wsc-note', 'data-ops-budget': 'true' }, budgetText(t, budget)),
      request && operation && table && rawRow && stack(
        h('strong', null, `${operation.label} · ${table.label} · ${request.rowId}`),
        note(t('OpsSendFields')),
        h('ul', { 'aria-label': t('OpsSendFields') }, operation.input.fields.map(key => {
          const field = table.fields.find(item => item.key === key);
          return h('li', { key }, `${field?.label || key}（${key}）: ${displayValue(evaluated?.[key])}`);
        })),
        note(t('OpsDisclosure')),
        models === null
          ? stack(note(t('OpsModelsNeeded')), btn(t('OpsLoadModels'), loadModels, frozen))
          : row(
            h('label', { className: 'wsc-field' }, h('span', null, t('OpsModel')),
              select(selectedIndex === null ? '' : String(selectedIndex),
                [['', t('Choose')], ...models.map((item, index) => [String(index), `${item.name || item.model} · ${item.provider} / ${item.model}`])],
                value => {
                  setSelectedIndex(value === '' ? null : Number(value));
                  // Consent is for one explicit provider/model route and one
                  // request; changing the route invalidates it.
                  setConsentFor(null);
                  setArmConsentFor(null);
                },
                { 'aria-label': t('OpsModel'), disabled: frozen || !models.length })),
            btn(t('OpsReloadModels'), loadModels, frozen, 'plain'),
          ),
        modelsIssue && h('div', { role: 'alert', className: 'wsc-alert' }, `${modelsIssue.message} [${modelsIssue.code}]`),
        models !== null && !models.length && note(t('OpsNoModels')),
        check(t('OpsConsent'), consent, value => setConsentFor(value ? request.serial : null), { disabled: frozen }),
        note(t('OpsNoTools')),
        row(btn(t('OpsStart'), startRun, !canStart, 'primary')),
        locked && note(t('OpsLocked')),
      ),
      hasTriggers && h('div', { className: 'wsc-card', 'data-triggers': 'panel' },
        row(h('strong', null, t('OpsTriggerTitle')), box('grow'),
          btn(t('OpsTriggerDisarmAll'), () => disarmTriggers(null, true),
            frozen || !shownArmed.some(item => item.boardId === board.id), 'plain',
            { title: t('OpsTriggerDisarmCaveat'), 'aria-description': t('OpsTriggerDisarmCaveat') })),
        note(t('OpsTriggerHint')),
        note(t('OpsTriggerDisarmHint')),
        note(`${t('OpsTriggerPending')} · ${Number.isSafeInteger(shownPending[board.id]) ? shownPending[board.id] : runs.filter(run => run.boardId === board.id && run.status === 'proposed').length}`),
        !shownKnown && note(t('OpsTriggerNoStatus')),
        declaredTriggers.map(trigger => {
          const current = shownArmed.find(item => item.boardId === board.id && item.trigger === trigger.key &&
            JSON.stringify(item.condition ?? {}) === JSON.stringify(trigger.on ?? {}));
          const triggerOp = operations.find(item => item.key === trigger.operation);
          const triggerTable = triggerOp ? board.definition.tables.find(item => item.key === triggerOp.table) : null;
          const triggerField = trigger.on?.type === 'edit'
            ? triggerTable?.fields.find(item => item.key === trigger.on.field) : null;
          const condition = trigger.on?.type === 'edit'
            ? `${t('OpsTriggerConditionEdit')} ${triggerField?.label || trigger.on.field}${Object.hasOwn(trigger.on ?? {}, 'to') ? ` = ${displayValue(trigger.on.to)}` : ` · ${t('OpsTriggerAnyValue')}`}`
            : `${t('OpsTriggerConditionInterval')} ${trigger.on?.seconds}s`;
          const sentFields = (triggerOp?.input?.fields ?? []).map(key => {
            const field = triggerTable?.fields.find(item => item.key === key);
            return `${field?.label || key}（${key}）`;
          }).join('、');
          const rawBudget = triggerBudget(trigger.key);
          const maxCalls = Number(rawBudget.maxCalls), maxTokens = Number(rawBudget.maxTokens);
          const canArm = !!chosen && armConsentFor === trigger.key &&
            Number.isSafeInteger(maxCalls) && maxCalls >= 1 && Number.isSafeInteger(maxTokens) && maxTokens >= 1 &&
            !frozen && !locked && !board.archived;
          return h('div', { className: 'wsc-card', key: trigger.key, 'data-trigger': trigger.key,
            'data-armed': current ? 'true' : 'false' },
          row(h('strong', null, trigger.label || trigger.key),
            h('span', { 'data-trigger-state': current ? 'armed' : 'unarmed' }, current ? t('OpsTriggerArmed') : t('OpsTriggerUnarmed'))),
          note(condition),
          note(`${t('OpsTriggerFields')}: ${sentFields || '—'}`),
          current
            ? stack(
              note(`${current.provider} / ${current.model}`),
              note(`${t('OpsBudgetCalls')} ${current.budget?.callsUsed ?? 0}/${current.budget?.maxCalls ?? '—'} · ${t('OpsBudgetRemaining')} ${current.budget?.remainingCalls ?? '—'} · ${t('OpsBudgetTokens')} ${current.budget?.tokensUsed ?? 0}/${current.budget?.maxTokens ?? '—'} · ${t('OpsBudgetRemaining')} ${current.budget?.remainingTokens ?? '—'}`),
              current.lastSkip && note(`${t('OpsTriggerLastSkip')} ${codeText(t, current.lastSkip.code)} [${current.lastSkip.code}]`),
              current.lastRun && note(`${t('OpsStatus')} ${t('OpsStatus_' + current.lastRun.status) || current.lastRun.status}`),
              row(btn(t('OpsTriggerDisarm'), () => disarmTriggers(current.triggerId), frozen, 'plain',
                { 'data-trigger-disarm': trigger.key, title: t('OpsTriggerDisarmCaveat'), 'aria-description': t('OpsTriggerDisarmCaveat') })))
            : stack(
              note(t('OpsTriggerUnarmed')),
              row(
                h('label', { className: 'wsc-field' }, h('span', null, t('OpsTriggerBudgetCalls')),
                  input(rawBudget.maxCalls, value => setArmBudgets(state => ({
                    ...state, [trigger.key]: { ...(state[trigger.key] ?? { maxCalls: '10', maxTokens: '50000' }), maxCalls: value },
                  })), { type: 'number', min: 1, disabled: frozen, 'aria-label': `${t('OpsTriggerBudgetCalls')} · ${trigger.label || trigger.key}` })),
                h('label', { className: 'wsc-field' }, h('span', null, t('OpsTriggerBudgetTokens')),
                  input(rawBudget.maxTokens, value => setArmBudgets(state => ({
                    ...state, [trigger.key]: { ...(state[trigger.key] ?? { maxCalls: '10', maxTokens: '50000' }), maxTokens: value },
                  })), { type: 'number', min: 1, disabled: frozen, 'aria-label': `${t('OpsTriggerBudgetTokens')} · ${trigger.label || trigger.key}` }))),
              check(t('OpsTriggerConsent'), armConsentFor === trigger.key, value => setArmConsentFor(value ? trigger.key : null),
                { disabled: frozen, 'data-trigger-consent': trigger.key }),
              row(btn(t('OpsTriggerArm'), () => armTrigger(trigger), !canArm, 'primary', { 'data-trigger-arm': trigger.key }))));
        })),
      runs.length === 0
        ? note(t('OpsNoRuns'))
        : h('div', { className: 'wsc-stack', 'data-operations-runs': 'true' },
          note(`${t('OpsRuns')} · ${runs.length}`),
          runs.map(run => {
            const active = ['queued', 'running', 'proposed'].includes(run.status);
            const proposed = run.status === 'proposed';
            const stale = proposed && run.baseRevision !== board.revision;
            return h('div', { className: 'wsc-card', key: run.runId, 'data-run': run.runId },
              row(h('strong', null, `${opLabel(run.operation)} · ${run.rowId}`),
                note(`${t('OpsStatus')} ${t('OpsStatus_' + run.status) || run.status} · ${run.provider} / ${run.model}`),
                run.source === 'trigger' && note(`${t('OpsTriggered')} · ${run.trigger || ''}`),
                box('grow'),
                active && btn(t('OpsStop'), () => runAction(run, 'operationStop'), frozen, 'danger')),
              ['queued', 'running'].includes(run.status) && h('div', { role: 'status', className: 'wsc-status' }, progress(t('OpsWorking')), t('OpsWorking')),
              run.error && h('div', { role: 'alert', className: 'wsc-alert' }, `${codeText(t, run.error.code)} [${run.error.code}]`),
              h('p', { className: 'wsc-note', 'data-run-usage': run.runId }, usageText(t, run.usage)),
              run.uncertain && note(t('OpsUncertain')),
              stale && h('div', { role: 'status', className: 'wsc-status' }, t('OpsStaleProposal')),
              diffTable(run),
              run.status === 'confirmed' && note(t('OpsConfirmed')),
              proposed && row(
                btn(t('OpsConfirm'), () => confirmRun(run), frozen || locked, 'primary'),
                btn(t('OpsDiscard'), () => runAction(run, 'operationDiscard'), frozen),
              ));
          })));
  };
}
