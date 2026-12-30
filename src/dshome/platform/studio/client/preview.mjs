import { createStudioViews } from '../views/index.mjs';
import { createEditor } from '../editor/index.mjs';
import { createScenarios } from '../scenarios/index.mjs';
import { canBind } from '../binding/client.mjs';
import { scenarioBusy } from './session.mjs';
import { missingInputs } from '../portable/inputs.mjs';
import { resolveRefresh } from '../store/resolve.mjs';
import { caption, definitionChanges, measure } from './forms.mjs';
import { createOperations, usageText, budgetText } from './operations.mjs';
import { createTasks } from './tasks.mjs';
import { createPlaybookPanel } from './playbook.mjs';
import { createProjectPanel } from './projects.mjs';
import { failureReason } from './locale.mjs';
import { buildExecutionSummaryModel } from './execution-summary.mjs';

export const hasAuthoringNotes = draft => [draft.warnings, draft.assumptions, draft.checks].some(list => list?.length);

export function renderExecutionSummaryNode(model, ui, t) {
  const { h, box, note } = ui;
  if (!model) return null;
  const grantsText = list => list.length
    ? list.map(item => `${item.tableLabel} (${item.fields.map(field => field.label).join(', ')})`).join('; ')
    : t('ExecNoGrants');
  return h('div', { className: 'wsc-card wsc-stack', 'aria-label': t('ExecSummaryTitle'), 'data-execution-summary': 'true' },
    h('strong', null, t('ExecSummaryTitle')),
    box('flag', t('ExecSummaryProposeOnly')),
    ...model.roles.map(role => h('div', { className: 'wsc-stack', key: role.key },
      h('strong', null, `${t('TaskRole')}: ${role.label} (${role.key})`),
      note(`${t('ExecRoleRead')}: ${grantsText(role.read)}`),
      note(`${t('ExecRoleCreate')}: ${grantsText(role.create)}`),
      note(`${t('ExecRoleUpdate')}: ${grantsText(role.update)}`),
      note([role.projectRead ? t('ExecFlagProjectRead') : t('ExecFlagNoProjectRead'), role.draftWrite ? t('ExecFlagDraftWrite') : ''].filter(Boolean).join(' · ')),
      note(`${t('ExecLimits')}: maxSteps=${role.limits.maxSteps} (${t('ExecToolSteps').replaceAll('%k%', String(role.limits.maxToolSteps))}) · maxCalls=${role.limits.maxCalls} · ${role.limits.timeoutMs === null ? t('OpsUnlimited') : `${role.limits.timeoutMs}ms`} · maxTokensPerRun=${role.limits.maxTokensPerRun === null ? t('OpsUnlimited') : role.limits.maxTokensPerRun}`))),
    h('div', { className: 'wsc-stack' },
      h('strong', null, t('ExecTasksList')),
      ...model.tasks.map(task => h('div', { key: task.key, className: 'wsc-stack' },
        note(`${task.label} · ${t('TaskRole')}: ${task.roleLabel} · ${task.allowRoot ? t('ExecAllowRoot') : t('ExecNoRoot')}`),
        task.inputs.length > 0 && note(task.inputs.map(input =>
          `${input.label} (${input.tableLabel} · ${input.required ? t('ExecRequired') : t('ExecOptional')}${input.multiple ? ` · ${t('ExecMultiple')}` : ''})`).join(', '))))),
  );
}

export function buildDeskMetaSummary(t, board) {
  const tables = board.definition.tables.length, views = board.definition.views.length;
  const warnings = board?.warnings?.length ?? 0, assumptions = board?.assumptions?.length ?? 0;
  return t('DeskMetaOverview') + ' · ' + [
    tables + ' ' + t('Table'), views + ' ' + t('View'),
    ...(warnings ? [t('Warnings') + ' ' + warnings] : []),
    ...(assumptions ? [t('DeskAssumptionsShort') + ' ' + assumptions] : []),
  ].join(' · ');
}

export function preview(React, ui, options = {}) {
  const { h, row, stack, box, heading, btn, note, field, area, summary, progress, Paged } = ui;
  const Views = createStudioViews(React);
  const Editor = createEditor(React);
  const Scenarios = createScenarios(React);
  const Operations = createOperations(React, ui, { pollMs: options.operationPollMs });
  const Tasks = createTasks(React, ui, { pollMs: options.taskPollMs });
  const PlaybookPanel = createPlaybookPanel(React, ui, { pollMs: options.playbookPollMs });
  const ProjectPanel = createProjectPanel(React, ui, options);
  function UsagePanel({ t, job }) {
    if (!job?.usage && !job?.budget) return null;
    const lines = [];
    if (job.usage) {
      if (job.usage.available) lines.push(usageText(t, { available: true, ...(job.usage.totals ?? {}) }));
      else lines.push(usageText(t, { available: false }));
      if (job.usage.unavailableCalls) {
        lines.push(`${t('OpsUsageUnavailable')} × ${job.usage.unavailableCalls}`);
      }
      for (const call of job.usage.calls ?? []) {
        const label = call.step !== undefined ? `${t('OpsUsageStep')} ${call.step}` : t('OpsUsageCall');
        const retry = call.attempt ? ` (${t('OpsUsageRetry')})` : '';
        const value = call.usage?.available
          ? usageText(t, call.usage).replace(`${t('OpsUsage')}: `, '')
          : t('OpsUsageUnavailable');
        lines.push(`${label}${retry}: ${value}`);
      }
    } else {
      lines.push(usageText(t, null));
    }
    if (job.budget) lines.push(budgetText(t, job.budget));
    return h('div', { className: 'wsc-stack', 'data-job-usage': 'true' }, ...lines.filter(Boolean).map((line, index) => note(line)));
  }
  function item(value) {
    return typeof value === 'object' && value != null ? h('pre', { className: 'wsc-code' }, JSON.stringify(value, null, 2)) : note(String(value));
  }
  function DesignReview({ t, review, views, trial }) {
    if (!review?.cases.length) return note(t('MakerNoReview'));
    const titles = new Map(views.map(v => [v.key, v.title]));
    const covered = new Set(review.cases.flatMap(test => test.views));
    const unchecked = views.filter(view => !covered.has(view.key));
    return h('section', { className: 'wsc-review', 'aria-label': t('MakerReview') },
      row(h('h3', null, t('MakerReview')), box('grow'), review.repairs > 0 && note(t('MakerRepairs') + ' · ' + review.repairs)),
      h('dl', null,
        h('dt', null, t('TaskGoal')), h('dd', null, review.goal),
        h('dt', null, t('MakerApproach')), h('dd', null, review.approach)),
      summary(t('MakerCases') + ' · ' + review.cases.length,
        h('ol', null, ...review.cases.map((test, i) => h('li', { key: i },
          h('strong', null, test.name), note([
            t('TaskSteps') + ' ' + test.steps, t('MakerAssertions') + ' ' + test.assertions,
            ...test.views.map(key => titles.get(key) ?? key),
          ].join(' · '))))), true),
      unchecked.length > 0 && summary(t('MakerUnverified') + ' · ' + unchecked.length,
        note(unchecked.map(view => view.title).join(' · '))),
      note(t('MakerReviewScope')), trial && box('flag', t('MakerReviewTrial')));
  }
  function changeDetail(t, change) {
    const { kind, group, label, key, before, after } = change;
    const title = [t(kind), t(group), label, key && '(' + key + ')'].filter(Boolean).join(' · ');
    return summary(title, box('grid',
      before !== undefined && stack(h('b', null, t('TaskBefore')), item(before)),
      after !== undefined && stack(h('b', null, t('TaskAfter')), item(after))));
  }
  function Facts({ draft, old, t }) {
    const stats = React.useMemo(() => measure(draft), [draft]);
    const diff = React.useMemo(() => definitionChanges(old, draft.definition), [old, draft.definition]);
    const bindings = Object.entries(draft.bindings || {});
    const group = (key, list, open = false) => list?.length ? summary(`${t(key)} · ${list.length}`,
      h(Paged, { items: list, t, render: item }), open) : null;
    return stack(box('stats', `${t('Table')}  ${stats.tables}`, `${t('View')}  ${stats.views}`,
      `${t('Rows')}  ${stats.records}`, `${t('Size')}  ${Math.ceil(stats.bytes / 1024)} KiB`),
    diff.length > 0 && summary(`${t('ChangeSet')} · ${diff.length}`,
      h(Paged, { items: diff, t, render: change => changeDetail(t, change) }), diff.some(d => d.kind === 'remove')),
    hasAuthoringNotes(draft) && box('flag', t('StaticNotes')),
    group('Warnings', draft.warnings, false), group('Assumptions', draft.assumptions, false),
    summary(t('Provenance'), stack(!bindings.length && !draft.evidence?.length && note(t('NoEvidence')),
      ...bindings.map(([table, source]) => summary(`${table} · ${source.path} · ${source.sheet}`, item(source))),
      group('Mappings', draft.mappings, true), group('Evidence', draft.evidence), group('Checks', draft.checks, true))));
  }
  function Differences({ x }) {
    const { s, tab, t } = x, { conflicts, changes } = s.job.refresh;
    const unresolved = conflicts.filter(c => !s.resolutions[c.conflictId]).length;
    const values = change => {
      const { table, id, field, kind, conflictId } = change;
      const choice = s.resolutions[conflictId];
      const value = (label, v) => stack(h('b', null, t(label)), v == null ? note(t('Missing')) : item(v));
      return box('card', h('strong', null, [t(kind), table, id, field].filter(Boolean).join(' · ')),
        box('grid', value('Base', change.base), value('Current', change.local), value('New', change.source)),
        conflictId && row(...['local', 'source'].map(side => btn(t(side === 'local' ? 'Local' : 'Incoming'),
          () => tab.resolve(conflictId, side), !!s.trial || !s.valid, '', { 'aria-pressed': side === choice }))));
    };
    return stack(!!conflicts.length && stack(h('b', null, `${t('Conflicts')} · ${unresolved}/${conflicts.length}`), note(t('ConflictHint')),
      h(Paged, { t, items: conflicts, render: values })),
    summary(`${t('Changes')} · ${changes.length}`, h(Paged, { t, items: changes, render: values })));
  }
  function Canvas({ x, draft, data, baseline, readOnly = false, desk = false, onOperation, viewFilterKeys = null, stageFilterLabel = '', emptyActionForView = null }) {
    const { locale, tab, s, validity } = x;
    const instance = s.instance;
    return h(Views, { key: instance, draftOwner: tab, instance, definition: draft.definition, data, locale, sources: draft, baseline,
      readOnly, hideAuthoringNotes: true, busy: !!s.busy || !!s.pending || s.stale || scenarioBusy(s) || !!s.opConfirm,
      onOperation, viewFilterKeys, stageFilterLabel, emptyActionForView,
      ...(!readOnly && { onValidityChange: validity, onAction: (action, next) => tab.action(instance, action, next) }),
      ...(desk && { ui: s.ui, onUiChange: ui => { if (tab.read().instance === instance) tab.set({ ui }); } }) });
  }
  function Followup({ x }) {
    const { t, s, tab } = x, { job, form } = s;
    if (job.questionKind === 'capability_gap') {
      return stack(heading(t('CapabilityGap')), note(t('CapabilityGapHint')),
        Array.isArray(job.questionGaps) && job.questionGaps.length > 0 && h('ul', { 'aria-label': t('CapabilityGapList') },
          job.questionGaps.map((gap, index) => h('li', { key: index }, gap))),
        box('text', job.question), note(t('CapabilityGapNext')));
    }
    const question = job.status === 'question';
    return stack(question ? stack(heading(t('Question')), box('text', job.question)) : note(t('ReviseLabel')),
      !question && box('flag', t('ReviseRisk')),
      field(t('Reply'), area(form.reply, reply => tab.amend({ reply }), { rows: 3, maxLength: 4000 })),
      note(t('FollowupScope')), note(t('Budget')), row(btn(t(question ? 'Answer' : 'Revise'), () => tab.revise(form.reply), !form.reply.trim() || !!s.trial || !s.valid || s.stale, 'primary')));
  }
  function Job({ x }) {
    const { s, t, tab } = x, { job, page, board, form } = s;
    const { events = [], draft, refresh, status } = job;
    const base = React.useMemo(() => refresh ? resolveRefresh(refresh, s.resolutions) : draft?.data,
      [refresh, s.resolutions, draft]);
    const log = ui.log(t, events, status === 'running');
    if (s.stopFailed && !s.busy) return box('form', heading(t('StopFailed')), btn(t('RetryStop'), tab.stop, false, 'danger'));
    const activity = t(page === 'bind' ? 'Binding' : page === 'refresh' ? 'Reading' : 'Running');
    if (status === 'running') return box('form', box('hero', heading(activity),
      page === 'create' && note(t('Budget')),
      !s.stalled && progress(activity), h('div', { role: 'status' }, events.at(-1)?.message),
      h(UsagePanel, { t, job }),
      row(btn(t(s.expired ? 'BackForm' : 'Stop'), tab.stop, false, 'danger'), s.stalled && !s.expired && btn(t('RetryPoll'), tab.poll))), log);
    if (status === 'question') return box('form', box('hero', h(Followup, { x }), btn(t('Stop'), tab.stop), h(UsagePanel, { t, job })), log);
    const resume = job.hasWorkDraft && ['failed','stopped'].includes(status)
      ? stack(note(t('ResumeDraftHint')), row(btn(t('ResumeDraft'), () => tab.resumeDraft(), !!s.busy || !s.form.model?.model, 'primary', { 'data-resume-draft': 'true' }))) : null;
    if (status === 'failed' && s.lastFailure) return box('form', heading(t('Failed')),
      row(btn(t('BackForm'), tab.stop)), resume, h(UsagePanel, { t, job }), ui.failedRun(t, s.lastFailure, false, Boolean(resume)));
    if (status !== 'ready' || !draft) return box('form', heading(t(status === 'stopped' ? 'Stopped' : 'Failed')),
      h('div', { role: 'alert' }, failureReason(t, job.error)), resume, h(UsagePanel, { t, job }), log, btn(t('BackForm'), tab.stop));
    if (s.amendment) return stack(row(heading(t('EditDraft')), box('grow'),
      btn(t('CancelEdit'), tab.cancelDraftEdit), btn(t('Check'), tab.previewAmendment, !s.valid || s.stale, 'primary')),
    h(Editor, { definition: s.amendment, data: draft.data, onChange: amendment => tab.set({ amendment }),
      onValidityChange: x.validity, locale: x.locale, disabled: !!s.busy || s.stale }));
    const unresolved = refresh?.conflicts.some(c => !s.resolutions[c.conflictId]);
    const portable = ['compose', 'import'].includes(page);
    const missing = portable ? missingInputs(draft.definition) : [];
    const readonly = portable && draft.definition.tables.some(table => !table.scan && (table.readonly || table.fields.some(f => f.readonly && !f.formula)));
    return stack(box('card', row(heading(draft.definition.name), note(t('Preview')), board && note(t('MakerBasedOn') + ' v' + board.revision), box('grow'),
      refresh ? btn(t('CancelRefresh'), () => x.ask('CancelRefresh', () => tab.cancelRefresh(s.instance), 'CancelRefreshHint'))
        : btn(t('DropDraft'), () => x.ask('DropDraft', tab.stop)),
      refresh && btn(t('EditRefresh'), () => x.ask('EditRefresh', () => tab.editRefresh(s.instance), 'EditRefreshHint'), false, 'plain'),
      !refresh && btn(t('EditDraft'), tab.editDraft, !s.valid || !!s.trial || !!form.reply.trim() || s.stale),
      btn(t(refresh ? 'ApplyRefresh' : board ? 'Apply' : 'Confirm'), tab.confirm,
        unresolved || !s.valid || !!s.trial || !!form.reply.trim() || s.stale, 'primary')),
    refresh && note(t('RefreshNotes')),
    note(t('Trial')), (!s.valid || s.trial) && row(btn(t('ResetTrial'), tab.untrial), note(t('InvalidApply'))),
    s.stale && box('flag', t('ExpiredDraft')), portable && note(t('BindHint')),
    missing.length > 0 && box('flag', t('NoInput') + missing.map(table => table.label).join(' · ')),
    readonly && box('flag', t('ReadOnly')),
    page === 'create' && !s.stale && h(DesignReview, { t, review: job.review, views: draft.definition.views, trial: s.trial }),
    renderExecutionSummaryNode(buildExecutionSummaryModel(draft.definition), ui, t),
    h(Facts, { draft, old: board?.definition, t }), refresh && h(Differences, { x }),
    page === 'create' && summary(t('Revise'), h(Followup, { x }), !!form.reply)),
    h(Canvas, { x, draft, data: s.trial ?? base, baseline: refresh?.base ?? job.base ?? draft.base ?? draft.data }),
    log, h(UsagePanel, { t, job }));
  }
  function Desk({ x }) {
    const { t, tab, s, session } = x, { board } = s;
    const [opRequest, setOpRequest] = React.useState(null);
    const [stageViewFilter, setStageViewFilter] = React.useState(null);
    const stageRunRef = React.useRef(null);
    if (!board) return s.busy ? null : btn(t('Reread'), tab.load);
    const archived = board.archived === true;
    const unsaved = !!s.changes.length, invalid = !s.valid;
    const locked = unsaved || invalid || s.stale || scenarioBusy(s) || !!s.opConfirm;
    const opsLocked = locked || !!s.busy || !!s.pending;
    const hasOperations = Array.isArray(board.definition.operations) && board.definition.operations.length > 0;
    const hasExecution = Array.isArray(board.definition.extensions)
      && board.definition.extensions.some(ext => ext?.key === 'execution' && ext?.version === 1);
    const copy = () => session.open('compose', { name: `${board.name} · ${t('SaveAs')}`,
      parts: [{ id: board.id, revision: board.revision, views: board.definition.views, keys: board.definition.views.map(v => v.key) }] });
    const metaSummary = buildDeskMetaSummary(t, board);
    const reread = () => (unsaved || invalid) ? x.ask('Reread', tab.load) : tab.load();
    const modifyTitle = x.locale === 'en'
      ? 'Let the assistant change workbench structure and views; edit table data directly in the cells below'
      : '让制作助手修改工作台结构与视图；修改表格数据请直接在下方单元格编辑';
    return h('div', { className: 'wsc-stack wsc-desk' },
      h('div', { className: 'wsc-desk-hero', 'data-desk-hero': 'true' },
        h('div', { className: 'wsc-desk-titlebar' },
          heading(board.name), note([board.project, `v${board.revision}`].filter(Boolean).join(' · ')), box('grow'),
          archived && btn(t('RestoreAction'), () => { if (session.checkLifecycle(board.id)) void session.restore(board.id); }, !!s.busy || !!s.pending || !!s.opConfirm, 'primary'),
          !archived && unsaved && btn(t('RollbackEdits'), () => x.ask('RollbackEdits', tab.reset), !!s.busy, 'plain')),
        h('div', { className: 'wsc-desk-actions' },
          !archived && btn(t('Modify'), () => tab.begin('create'), locked, 'wsc-desk-modify', { 'data-desk-modify': 'true', title: modifyTitle }),
          !archived && unsaved && btn(t('Save') + (s.changes.length ? ` · ${s.changes.length}` : ''), tab.edit, !s.valid || !s.changes.length || s.stale, 'wsc-cta', { 'data-desk-save': 'true' }),
          h('details', { className: 'wsc-more', onKeyDown: event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.preventDefault(); event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector(':scope > summary')?.focus?.();
          } },
            h('summary', { className: 'wsc-btn', 'data-desk-more': 'true', title: t('DeskMoreActions'), 'aria-label': t('DeskMoreActions') }, t('DeskMoreActions') + ' ⋯'),
            h('div', { className: 'wsc-more-menu' },
              !archived && btn(t('Edit'), () => tab.begin('manual', { definition: board.definition }), locked),
              !archived && canBind(board) && btn(t('Bind'), () => tab.begin('bind'), locked),
              !archived && !!Object.keys(board.bindings || {}).length && btn(t('Refresh'), () => tab.begin('refresh'), locked),
              btn(t('Share'), tab.share, locked), !archived && btn(t('SaveAs'), copy, locked), btn(t('History'), tab.history, locked),
              btn(t('Reread'), reread, scenarioBusy(s), 'plain'),
              h('div', { className: 'wsc-more-danger' },
                !archived && btn(t('ArchiveWorkbench'), () => x.askLifecycle({ kind: 'archive', id: board.id, name: board.name, archived: false }), !!s.busy || !!s.pending || !!s.opConfirm),
                btn(t('PurgeAction'), () => x.askLifecycle({ kind: 'purge', id: board.id, name: board.name }), !!s.busy || !!s.pending || !!s.opConfirm, 'danger')))))),
      archived && note(t('ArchivedReadOnly')),
      !archived && unsaved && h('p', { className: 'wsc-note wsc-desk-unsaved' }, t('UnsavedHint')),
      !archived && invalid && h('p', { className: 'wsc-note wsc-desk-invalid', role: 'status' }, t('Invalid')),
      scenarioBusy(s) && note(t('ScenarioBusy')),
      h(ProjectPanel, { key: 'project-' + board.id, x, locked: opsLocked }),
      hasExecution && h(PlaybookPanel, { key: board.id, api: x.api, board, active: x.active !== false, selected: s.ui?.selected ?? {}, locale: x.locale, dirty: unsaved || !!s.busy || s.stale,
        onStageFocusChange: setStageViewFilter, runStageRef: stageRunRef,
        onBoardRevisionChange: rev => { if (!unsaved && !invalid && rev !== board.revision) tab.load(); } }),
      h('div', { 'data-desk-canvas': 'true' }, h(Canvas, { x, draft: board, data: s.data, baseline: board.base, desk: true, readOnly: archived,
        viewFilterKeys: stageViewFilter?.keys ?? null, stageFilterLabel: stageViewFilter?.label ?? '', emptyActionForView: stageViewFilter?.emptyActionForView,
        onOperation: archived ? undefined : (key, rowId) => setOpRequest({ key, rowId, serial: Date.now() + Math.random() }) })),
      hasOperations && h(Operations, { x, board, request: opRequest, locked: opsLocked }),
      h('div', { className: 'wsc-stack wsc-desk-meta', 'data-desk-meta': 'true' },
        hasExecution && h('details', { className: 'wsc-details wsc-meta-details' },
          h('summary', null, `${t('TasksTitle')} · ${t('DeskTasksMeta')}`),
          h('div', { className: 'wsc-meta-body' }, h(Tasks, { key: board.id, x, board }))),
        archived
          ? note(t('ArchivedScenariosNote'))
          : h('details', { className: 'wsc-details wsc-meta-details' },
              h('summary', null, t('DeskScenariosMeta')),
              h('div', { className: 'wsc-meta-body' }, h(Scenarios, { key: `${board.id}:${board.revision}`, board, data: s.data, ui: s.ui, locale: x.locale, state: s.scenario, unsaved: !!s.changes.length,
                run: (r, signal) => x.api.studio(r, signal), busy: unsaved || invalid || s.stale || !!s.busy || !!s.pending || !!s.opConfirm,
                onChange: next => tab.scenario(s.instance, next), onApply: actions => tab.applyScenario(s.instance, actions) }))),
        h('details', { className: 'wsc-details wsc-meta-details' },
          h('summary', null, metaSummary),
          h('div', { className: 'wsc-meta-body' }, h(Facts, { draft: board, t })))));
  }
  function History({ x }) {
    const { t, s, tab } = x, { snapshot, history } = s.form;
    const archived = s.board?.archived === true;
    return stack(heading(t('History')), note(t('HistoryHint')),
      row(...(history || []).map(b => btn(caption(b) + (b.archived ? ` · ${t('ArchivedLabel')}` : ''), () => tab.inspect(b.revision), false, '', { 'aria-pressed': b.revision === snapshot?.revision }))),
      snapshot && stack(row(h('strong', null, `${t('Snapshot')} · v${snapshot.revision}`), box('grow'),
        btn(t('Restore'), () => tab.restore(snapshot.revision), s.stale || snapshot.revision === s.board.revision || archived || snapshot.archived === true, 'primary')),
      (archived || snapshot.archived === true) && box('flag', t('ArchivedRestoreBlocked')),
      h(Facts, { draft: snapshot, old: s.board.definition, t }),
      h(Canvas, { x, draft: snapshot, data: snapshot.data, baseline: snapshot.base, readOnly: true })));
  }
  return { Job, Desk, History };
}
