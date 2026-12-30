import { DRAFT_LABEL, EXECUTION_LIMITS } from '../execution/contract.mjs';
import { errorInfo, format, timeText } from './task-text.mjs';

const OPEN = new Set(['pending', 'committing', 'uncertain']);
export const isOpenProposal = proposal => OPEN.has(proposal.status);
export const statusTone = status => ['failed', 'cancelled'].includes(status) ? 'danger'
  : status === 'awaiting_review' ? 'warn'
    : status === 'running' || status === 'committing' || status === 'queued' ? 'accent'
      : status === 'completed' ? 'success' : '';

const PROVENANCE = {
  committed: 'TaskProvenanceApproved', rejected: 'TaskProvenanceRejected', pending: 'TaskProvenancePending',
  committing: 'TaskProvenanceUnconfirmed', uncertain: 'TaskProvenanceUnconfirmed',
};

function operationText(t, op) {
  if (op.op === 'create') return `${t('TaskOperationCreate')} · ${op.table} · ${op.rowId}`;
  const label = t(op.actionType === 'transition' ? 'TaskOperationTransition' : 'TaskOperationUpdate');
  return `${label} · ${op.table} · ${op.id} · ${op.field}`;
}

function isDraftRef(value) {
  return isObject(value) && typeof value.draftId === 'string' && Number.isSafeInteger(value.revision);
}
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
// Locators and evidence never carry the authorized root or a receipt capability. The
// ledger already enforces this; strip them again at the render boundary and refuse
// to print any absolute/traversing path, receipt/root-like key or unexpected value.
const UNSAFE_LOCATOR_KEY = /root|receipt/i;
function unsafeLocatorString(value) {
  return value.length > 4096 || value.includes('\0') || /^[A-Za-z]:/.test(value) || /^[\\/]/.test(value) || value.split(/[\\/]/).includes('..');
}
function safeLocator(value, depth = 0) {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return unsafeLocatorString(value) ? undefined : value;
  if (Array.isArray(value)) {
    return value.slice(0, 64).map(item => safeLocator(item, depth + 1)).filter(item => item !== undefined);
  }
  if (!isObject(value)) return undefined;
  const out = Object.create(null);
  for (const [key, item] of Object.entries(value).slice(0, 64)) {
    if (UNSAFE_LOCATOR_KEY.test(key)) continue;
    if (key === 'path' && (typeof item !== 'string' || !item)) continue;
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

const initialDraft = { status: 'loading', text: '', nextOffset: null };

export function createTaskReview(React, ui) {
  const { h, box, row, stack, note, btn, field, area, progress } = ui;

  function DraftContent({ api, t, boardId, taskId, draftId, revision, compact, onOpen, linkLost }) {
    const [state, setState] = React.useState(initialDraft);
    const flight = React.useRef(null);

    async function loadPage(offset) {
      if (flight.current || linkLost) return;
      const ctrl = flight.current = new AbortController();
      if (!offset) setState(initialDraft);
      try {
        const result = await api.studio({
          action: 'taskDraft', id: boardId, taskId, draftId, revision, offset, limit: compact ? 2000 : EXECUTION_LIMITS.draftReadPageChars,
        }, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (result?.ok !== true || typeof result.text !== 'string') throw Object.assign(Error('INVALID'), { code: 'INVALID' });
        setState(previous => ({
          status: 'ready', text: (offset ? previous.text : '') + result.text, nextOffset: result.nextOffset ?? null,
          title: result.title ?? previous.title, label: result.label ?? previous.label,
          chars: result.chars ?? previous.chars, sha: result.sha256 ?? previous.sha,
        }));
      } catch (error) {
        if (!ctrl.signal.aborted) setState(previous => ({
          ...previous, status: offset ? 'ready' : 'error', issue: errorInfo(t, error),
        }));
      } finally {
        if (flight.current === ctrl) flight.current = null;
      }
    }

    React.useEffect(() => {
      if (linkLost) {
        setState(current => ({ ...current, status: current.text ? 'ready' : 'blocked' }));
        return;
      }
      void loadPage(0);
      return () => {
        flight.current?.abort();
        flight.current = null;
      };
    }, [api, boardId, taskId, draftId, revision, compact, linkLost]);

    const name = state.title || t('TaskDraftTitle');
    return stack(
      row(h('strong', null, `${name} · ${state.label || DRAFT_LABEL}`),
        note(state.status === 'ready' && revision !== undefined ? format(t('TaskDraftRevision'), { n: revision }) : '—'),
        note(`${t('TaskDraftChars')} ${state.chars ?? '—'}`)),
      state.sha && note(`${t('TaskDraftSha')} ${state.sha}`),
      state.status === 'loading' && !state.text && h('div', { role: 'status', className: 'wsc-status' }, progress(t('TaskDraftLoading')), t('TaskDraftLoading')),
      state.status === 'blocked' && note(t('TasksDisconnected')),
      state.issue && h('div', { role: 'alert', className: 'wsc-alert' }, state.issue.text, state.issue.help ? ` · ${state.issue.help}` : ''),
      state.status === 'error' && btn(t('TaskDraftRetry'), () => loadPage(0), linkLost, 'plain', {
        'aria-label': `${t('TaskDraftRetry')} · ${name}`,
      }),
      state.text && h('pre', { className: 'wsc-code', 'aria-label': `${t('TaskDraftPreview')} · ${name} · ${t('TaskDraftLabel')}` }, state.text),
      state.nextOffset && compact && note(t('TaskDraftTruncated')),
      state.nextOffset && !compact && btn(t('TaskDraftMore'), () => loadPage(state.nextOffset), linkLost, 'plain', { 'aria-label': `${t('TaskDraftMore')} · ${name}` }),
      !state.nextOffset && state.status === 'ready' && !compact && note(t('TaskDraftNoMore')),
      onOpen && btn(t('TaskDraftOpen'), onOpen, false, 'plain', { 'aria-label': `${t('TaskDraftOpen')} · ${name}` }),
    );
  }

  return function TaskReview({
    api, t, boardId, task, boardRevision, linkLost, archived, halted, busy, decision, onDecision, canDecide, onSubmit,
  }) {
    const [draftSel, setDraftSel] = React.useState(null);
    const openDraft = (draftId, revision) => setDraftSel({ draftId, revision });
    const drafts = Array.isArray(task.drafts) ? task.drafts : [];
    const proposals = Array.isArray(task.proposals) ? task.proposals : [];
    const open = proposals.filter(isOpenProposal);
    const history = proposals.filter(item => !isOpenProposal(item));
    const runs = new Map((task.runs ?? []).map(run => [run.id, run]));
    const approvals = new Map();
    for (const approval of task.approvals ?? []) {
      if (!approvals.has(approval.proposalId)) approvals.set(approval.proposalId, []);
      approvals.get(approval.proposalId).push(approval);
    }

    function renderProposalOperations(proposal) {
      const previews = Array.isArray(proposal.beforePreviews) ? proposal.beforePreviews : [];
      const ops = Array.isArray(proposal.operations) ? proposal.operations : [];
      function valueNode(value) {
        if (isDraftRef(value)) {
          return h('div', { className: 'wsc-stack' },
            note(`${t('TaskDraftRef')} · ${format(t('TaskDraftRefValue'), { id: value.draftId, n: value.revision })}`),
            h(DraftContent, {
              api, t, boardId, taskId: task.id, draftId: value.draftId, revision: value.revision,
              compact: true, linkLost,
              onOpen: () => openDraft(value.draftId, value.revision),
            }));
        }
        return literalNode(h, value, t);
      }
      if (!ops.length) return note(t('TaskNoProposals'));
      return stack(...ops.map((operation, index) => {
        if (operation.op === 'create') {
          const fields = Object.entries(operation.fields ?? {});
          return h('div', { className: 'wsc-card wsc-stack wsc-task-op', key: `${proposal.id}:${index}` },
            h('strong', null, operationText(t, operation)),
            ...fields.map(([name, value]) => h('div', { className: 'wsc-stack', key: name },
              note(`${t('TaskAfter')} · ${name}`), valueNode(value))));
        }
        const before = previews.find(item => item.table === operation.table && item.id === operation.id && item.field === operation.field);
        return h('div', { className: 'wsc-card wsc-stack wsc-task-op', key: `${proposal.id}:${index}` },
          h('strong', null, operationText(t, operation)),
          h('div', { className: 'wsc-stack' },
            note(`${t('TaskBefore')}${before ? ` · ${format(t('TaskOldChars'), { n: before.chars })}` : ''}`),
            before ? literalNode(h, before.preview, t) : note(t('TaskNoBefore')),
            note(t('TaskAfter')),
            valueNode(operation.value)));
      }));
    }

    function renderDecision(proposal) {
      if (decision?.proposalId !== proposal.id) return null;
      const { kind, feedback } = decision;
      const approve = kind === 'approve';
      const label = t(approve ? 'TaskApprove' : 'TaskReject');
      const confirm = t(approve ? 'TaskApproveConfirm' : 'TaskRejectConfirm');
      const cancel = () => onDecision(null);
      const operations = proposal.operations ?? [];
      return h('div', {
        className: 'wsc-task-decision', role: 'group', 'aria-label': `${label} · ${proposal.summary}`,
        onKeyDown: event => { if (event.key === 'Escape') { event.preventDefault?.(); cancel(); } },
      }, h('div', { className: 'wsc-stack' },
        approve && h('strong', null, format(t('TaskApproveChanges'), { n: operations.length, rev: proposal.baseRevision })),
        note(t(approve ? 'TaskApproveHint' : 'TaskRejectHint')),
        approve
          ? h('ul', { 'aria-label': t('TaskApproveChanges') }, ...operations.map((op, index) => h('li', { key: index }, operationText(t, op))))
          : field(t('TaskFeedback'), area(feedback, value => onDecision({ ...decision, feedback: value }), {
              rows: 3, maxLength: EXECUTION_LIMITS.approvalFeedbackChars, 'aria-label': t('TaskFeedback'), disabled: !!busy || linkLost,
            })),
        !approve && note(format(t('TaskFeedbackCount'), { n: feedback.length })),
        row(btn(confirm, () => onSubmit(proposal, kind, feedback), !canDecide(proposal, kind) || feedback.length > EXECUTION_LIMITS.approvalFeedbackChars, 'primary', {
          'aria-label': `${confirm} · ${proposal.summary}`,
        }), btn(t('TaskConfirmCancel'), cancel, false, 'plain'))));
    }

    function renderProposal(proposal) {
      const statusText = t('TaskProposalStatus_' + proposal.status);
      const isPending = proposal.status === 'pending';
      const needsReceipt = proposal.status === 'committing' || proposal.status === 'uncertain';
      const decisionLabel = t(PROVENANCE[proposal.status] ?? 'TaskProvenanceUncommitted');
      const records = approvals.get(proposal.id) ?? [];
      const sourceRun = runs.get(proposal.runId);
      const locators = (Array.isArray(proposal.sourceLocators) ? proposal.sourceLocators : [])
        .map(item => safeLocator(item)).filter(item => item !== undefined);
      const ask = kind => {
        if (canDecide(proposal, kind)) onDecision({ proposalId: proposal.id, kind, feedback: '' });
      };
      return h('div', { className: 'wsc-card wsc-stack wsc-task-proposal', key: proposal.id, 'data-proposal': proposal.id, 'data-status': proposal.status },
        h('div', { className: 'wsc-task-proposal-head' },
          h('strong', null, `${t('TaskProposal')} · ${statusText}`),
          note(`${t('TaskBaseRevision')} v${proposal.baseRevision}`),
          h('span', { className: 'wsc-task-id' }, proposal.id)),
        h('div', { className: 'wsc-stack', style: { gap: '4px' } },
          h('div', { className: 'wsc-task-proposal-summary' }, `${t('TaskProposalSummary')}: ${proposal.summary}`),
          proposal.reason && h('div', null, `${t('TaskProposalReason')}: ${proposal.reason}`)),
        renderProposalOperations(proposal),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskSources')),
          locators.length === 0 ? note(t('TaskSourceNone'))
            : h('pre', { className: 'wsc-code', 'aria-label': t('TaskSources') },
              locators.map(locator => JSON.stringify(locator, null, 2)).join('\n'))),
        h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskProvenance')),
          note(`${format(t('TaskProvenanceRun'), { id: proposal.runId })}${sourceRun ? ` · ${sourceRun.provider} / ${sourceRun.model}` : ''}`),
          note(`${t('TaskDraftLabel')} · ${decisionLabel}`)),
        records.length > 0 && h('div', { className: 'wsc-stack' },
          h('strong', null, t('TaskApprovalHistory')),
          ...records.map(approval => h('div', { key: approval.id }, note([
            `${t('TaskApproval_' + approval.decision)} · ${approval.actor}`,
            timeText(approval.decidedAt),
            Number.isFinite(approval.resultRevision) ? `v${approval.resultRevision}` : '',
            approval.error?.code ? `[${approval.error.code}]` : '',
            approval.feedback ? `${t('TaskFeedback')}: ${approval.feedback}` : '',
          ].filter(Boolean).join(' · '))))),
        isPending && proposal.baseRevision !== boardRevision && box('flag', t('TaskApproveStale')),
        isPending && halted && !archived && box('flag', t('TaskHint_HALTED')),
        needsReceipt && box('flag', `${statusText} · ${t('TaskReconcileHint')}`),
        proposal.status === 'stale' && note(t('TaskStaleHint')),
        isPending && renderDecision(proposal),
        isPending && h('div', { className: 'wsc-task-proposal-actions' },
          btn(t('TaskApprove'), () => ask('approve'), !canDecide(proposal, 'approve'), 'primary', {
            'aria-label': format(t('TaskApproveAria'), { summary: proposal.summary }),
          }),
          btn(t('TaskReject'), () => ask('reject'), !canDecide(proposal, 'reject'), 'danger', {
            'aria-label': format(t('TaskRejectAria'), { summary: proposal.summary }),
          })),
        needsReceipt && h('div', { className: 'wsc-task-proposal-actions' },
          btn(t('TaskReconcile'), () => onSubmit(proposal, 'reconcile'), !canDecide(proposal, 'reconcile'), 'primary', {
            'aria-label': format(t('TaskReconcileAria'), { summary: proposal.summary }),
          })),
        !isOpenProposal(proposal) && note(t('TaskNoActions')));
    }

    const openDraftData = drafts.find(item => item.draftId === draftSel?.draftId);
    const draftRevision = draftSel && openDraftData
      ? (openDraftData.revisions?.some(rev => rev.revision === draftSel.revision) ? draftSel.revision : openDraftData.currentRevision)
      : draftSel?.revision;
    return h(React.Fragment, null,
      h('div', { className: 'wsc-stack' },
        h('h4', { className: 'wsc-task-section-title' }, t('TaskDraftSection')),
        drafts.length === 0 ? note(t('TaskNoDrafts'))
          : drafts.map(draft => h('div', { key: draft.draftId, className: 'wsc-stack' },
            row(h('strong', null, draft.title), note(`${draft.label || DRAFT_LABEL} · ${draft.kind} · ${format(t('TaskDraftRevision'), { n: draft.currentRevision })}`)),
            row(...(draft.revisions ?? []).map(rev => btn(`${t('TaskDraftPreview')} · ${format(t('TaskDraftRevision'), { n: rev.revision })}`, () => openDraft(draft.draftId, rev.revision), linkLost, '', {
              'aria-label': format(t('TaskDraftPreviewAria'), { title: `${draft.title} · r${rev.revision}` }),
              'aria-pressed': draftSel?.draftId === draft.draftId && draftRevision === rev.revision,
            }))),
            draftSel?.draftId === draft.draftId && h(DraftContent, {
              api, t, boardId, taskId: task.id, draftId: draft.draftId, revision: draftRevision,
              linkLost,
            })))),
      h('div', { className: 'wsc-stack' },
        h('h4', { className: 'wsc-task-section-title' }, t('TaskProposals')),
        proposals.length === 0 ? note(t('TaskNoProposals'))
          : stack(
            ...open.map(renderProposal),
            history.length > 0 && h('details', { className: 'wsc-details' },
              h('summary', null, format(t('TaskHistoryProposals'), { n: history.length })),
              stack(...history.map(renderProposal))))));
  };
}
