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
function mergeRun(runs, run) {
  if (!run || typeof run.runId !== 'string') return runs;
  return [run, ...runs.filter(item => item.runId !== run.runId)].slice(0, 20);
}

export function createOperations(React, ui) {
  const { h, box, row, stack, note, btn, select, check, heading, progress } = ui;
  return function OperationsPanel({ x, board, request, locked = false }) {
    const { t, api, tab, s, session } = x;
    const [models, setModels] = React.useState(null);
    const [modelsIssue, setModelsIssue] = React.useState(null);
    const [selectedIndex, setSelectedIndex] = React.useState(null);
    const [consentFor, setConsentFor] = React.useState(null);
    const [busy, setBusy] = React.useState('');
    const [issue, setIssue] = React.useState(null);
    const [runs, setRuns] = React.useState([]);
    // One in-flight write identity per run. A retry after UNCERTAIN must check
    // the receipt of the original write, not submit a fresh confirmation.
    const confirmRequests = React.useRef(null);
    if (confirmRequests.current === null) confirmRequests.current = new Map();
    const mounted = React.useRef(true);
    React.useEffect(() => () => { mounted.current = false; }, []);
    const operations = Array.isArray(board.definition.operations) ? board.definition.operations : [];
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
    const loadModels = () => {
      if (busy) return;
      setBusy('models'); setIssue(null); setModelsIssue(null);
      let call;
      try { call = api.ai ? api.ai({ action: 'models' }) : Promise.reject(Object.assign(Error('NO_MODEL'), { code: 'NO_MODEL' })); }
      catch (error) { call = Promise.reject(error); }
      Promise.resolve(call).then(({ models: list } = {}) => {
        if (!mounted.current) return;
        if (!Array.isArray(list)) throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setModels(list);
        // A refreshed catalog can reorder or replace routes; never carry a
        // previous model choice or consent across it.
        setSelectedIndex(null);
        setConsentFor(null);
        setBusy('');
      }).catch(error => {
        if (!mounted.current) return;
        setModels([]); setModelsIssue(issueOf(t, error)); setBusy('');
      });
    };
    const refreshRuns = () => {
      if (busy) return;
      setBusy('list'); setIssue(null);
      Promise.resolve().then(() => api.studio({ action: 'operationList', id: board.id })).then(result => {
        if (!mounted.current) return;
        if (Array.isArray(result?.runs)) setRuns(result.runs);
        setBusy('');
      }).catch(error => {
        if (!mounted.current) return;
        setIssue(issueOf(t, error)); setBusy('');
      });
    };
    const activeKey = runs.filter(run => ['queued', 'running'].includes(run.status)).map(run => run.runId).join(',');
    React.useEffect(() => {
      if (!activeKey) return undefined;
      const ids = activeKey.split(',');
      const ctrl = new AbortController();
      const timer = setInterval(() => {
        for (const runId of ids) {
          Promise.resolve().then(() => api.studio({ action: 'operationPoll', runId }, ctrl.signal)).then(run => {
            if (mounted.current && !ctrl.signal.aborted) setRuns(current => mergeRun(current, run));
          }).catch(error => {
            if (mounted.current && !ctrl.signal.aborted) setIssue(issueOf(t, error));
          });
        }
      }, 700);
      return () => { ctrl.abort(); clearInterval(timer); };
    }, [activeKey]);
    React.useEffect(() => {
      if (!operations.length) return undefined;
      let live = true;
      const ctrl = new AbortController();
      Promise.resolve().then(() => api.studio({ action: 'operationList', id: board.id }, ctrl.signal)).then(result => {
        if (live && !ctrl.signal.aborted && Array.isArray(result?.runs)) setRuns(result.runs);
      }).catch(error => {
        if (live && !ctrl.signal.aborted) setIssue(issueOf(t, error));
      });
      return () => { live = false; ctrl.abort(); };
    }, [board.id]);
    React.useEffect(() => {
      if (!operations.length) return undefined;
      let live = true;
      const ctrl = new AbortController();
      if (!api.ai) {
        setModels([]); setModelsIssue(issueOf(t, { code: 'NO_MODEL' }));
        return undefined;
      }
      Promise.resolve().then(() => api.ai({ action: 'models' }, ctrl.signal)).then(result => {
        if (!live || ctrl.signal.aborted) return;
        if (Array.isArray(result?.models)) setModels(result.models);
        else { setModels([]); setModelsIssue(issueOf(t, { code: 'INVALID' })); }
      }).catch(error => {
        if (!live || ctrl.signal.aborted) return;
        setModels([]); setModelsIssue(issueOf(t, error));
      });
      return () => { live = false; ctrl.abort(); };
    }, [api, operations.length]);
    if (!operations.length) return null;
    const chosen = models && selectedIndex !== null ? models[selectedIndex] : null;
    const consent = !!request && consentFor === request.serial;
    const canStart = !!operation && !!rawRow && !!chosen && consent && !busy && !locked && !board.archived;
    const startRun = () => {
      if (!canStart) return;
      setBusy('start'); setIssue(null);
      Promise.resolve().then(() => api.studio({
        action: 'operationStart', id: board.id, expectedRevision: board.revision,
        operation: operation.key, rowId: request.rowId,
        provider: chosen.provider, model: chosen.model, consent: true,
      })).then(run => {
        if (!mounted.current) return;
        setRuns(current => mergeRun(current, run));
        setBusy(''); setSelectedIndex(null); setConsentFor(null);
      }).catch(error => {
        if (!mounted.current) return;
        setIssue(issueOf(t, error)); setBusy('');
      });
    };
    const confirmRun = run => {
      if (busy || locked) return;
      const token = `confirm:${run.runId}`;
      // Synchronous tab-level lock: Canvas/forms/scenarios/save/close refuse
      // edits until this write settles, and the lock lives on the tab rather
      // than on this component mount.
      if (!tab.lockOperation(token)) return;
      setBusy(`confirm:${run.runId}`); setIssue(null);
      const requests = confirmRequests.current;
      let requestIdValue = requests.get(run.runId);
      if (!requestIdValue) {
        requestIdValue = requestId();
        requests.set(run.runId, requestIdValue);
      }
      Promise.resolve().then(() => api.studio({
        action: 'operationConfirm', runId: run.runId, expectedRevision: board.revision, requestId: requestIdValue,
      })).then(next => {
        if (!mounted.current) return;
        if (!next || next.id !== board.id) throw Object.assign(Error('UNCERTAIN'), { code: 'UNCERTAIN' });
        requests.delete(run.runId);
        const current = tab.read();
        // A receipt proves the original write landed; it is not necessarily
        // the latest Board. Never replace a newer local Board with an older
        // receipt: keep it and reload the current revision from the Host.
        const staleReceipt = current.board?.id === board.id && Number.isFinite(next.revision) &&
          Number.isFinite(current.board.revision) && next.revision < current.board.revision;
        if (current.board?.id === board.id && !staleReceipt) tab.replaceBoard(next);
        setRuns(current => current.map(item => item.runId === run.runId
          ? { ...item, status: 'confirmed', error: null, uncertain: false, resultRevision: next.revision } : item));
        setBusy('');
        if (session?.reload) void session.reload();
        if (staleReceipt) {
          tab.unlockOperation(token);
          void tab.load();
        }
      }).catch(error => {
        if (!mounted.current) return;
        if (error?.code !== 'UNCERTAIN') requests.delete(run.runId);
        setIssue(issueOf(t, error)); setBusy('');
      }).finally(() => tab.unlockOperation(token));
    };
    const runAction = (run, action) => {
      if (busy) return;
      setBusy(`${action}:${run.runId}`); setIssue(null);
      Promise.resolve().then(() => api.studio({ action, runId: run.runId })).then(updated => {
        if (!mounted.current) return;
        setRuns(current => mergeRun(current, updated));
        setBusy('');
      }).catch(error => {
        if (!mounted.current) return;
        setIssue(issueOf(t, error)); setBusy('');
      });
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
      row(heading(t('OpsTitle')), box('grow'), btn(t('OpsRefresh'), refreshRuns, !!busy, 'plain')),
      note(t('OpsHint')),
      busy && h('div', { role: 'status', className: 'wsc-status' }, progress(t('OpsWorking')), t('OpsWorking')),
      issue && h('div', { role: 'alert', className: 'wsc-alert' }, `${issue.message} [${issue.code}]`),
      request && operation && table && rawRow && stack(
        h('strong', null, `${operation.label} · ${table.label} · ${request.rowId}`),
        note(t('OpsSendFields')),
        h('ul', { 'aria-label': t('OpsSendFields') }, operation.input.fields.map(key => {
          const field = table.fields.find(item => item.key === key);
          return h('li', { key }, `${field?.label || key}（${key}）: ${displayValue(evaluated?.[key])}`);
        })),
        note(t('OpsDisclosure')),
        models === null
          ? stack(note(t('OpsModelsNeeded')), btn(t('OpsLoadModels'), loadModels, !!busy))
          : row(
            h('label', { className: 'wsc-field' }, h('span', null, t('OpsModel')),
              select(selectedIndex === null ? '' : String(selectedIndex),
                [['', t('Choose')], ...models.map((item, index) => [String(index), `${item.name || item.model} · ${item.provider} / ${item.model}`])],
                value => {
                  setSelectedIndex(value === '' ? null : Number(value));
                  // Consent is for one explicit provider/model route and one
                  // request; changing the route invalidates it.
                  setConsentFor(null);
                },
                { 'aria-label': t('OpsModel'), disabled: !!busy || !models.length })),
            btn(t('OpsReloadModels'), loadModels, !!busy, 'plain'),
          ),
        modelsIssue && h('div', { role: 'alert', className: 'wsc-alert' }, `${modelsIssue.message} [${modelsIssue.code}]`),
        models !== null && !models.length && note(t('OpsNoModels')),
        check(t('OpsConsent'), consent, value => setConsentFor(value ? request.serial : null), { disabled: !!busy }),
        note(t('OpsNoTools')),
        row(btn(t('OpsStart'), startRun, !canStart, 'primary')),
        locked && note(t('OpsLocked')),
      ),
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
                box('grow'),
                active && btn(t('OpsStop'), () => runAction(run, 'operationStop'), !!busy, 'danger')),
              ['queued', 'running'].includes(run.status) && h('div', { role: 'status', className: 'wsc-status' }, progress(t('OpsWorking')), t('OpsWorking')),
              run.error && h('div', { role: 'alert', className: 'wsc-alert' }, `${codeText(t, run.error.code)} [${run.error.code}]`),
              run.uncertain && note(t('OpsUncertain')),
              stale && h('div', { role: 'status', className: 'wsc-status' }, t('OpsStaleProposal')),
              diffTable(run),
              run.status === 'confirmed' && note(t('OpsConfirmed')),
              proposed && row(
                btn(t('OpsConfirm'), () => confirmRun(run), !!busy || locked, 'primary'),
                btn(t('OpsDiscard'), () => runAction(run, 'operationDiscard'), !!busy),
              ));
          })));
  };
}
