import { EXECUTION_LIMITS, TASK_BUDGET_DEFAULTS, TASK_RUN_DEFAULTS } from '../execution/contract.mjs';
import { format } from './task-text.mjs';

function budgetNote(t) {
  const tokText = v => (v === null ? t('OpsUnlimited') : `${v} tokens`);
  return format(t('TaskBudgetNote'), {
    runs: TASK_BUDGET_DEFAULTS.maxRuns, calls: TASK_BUDGET_DEFAULTS.maxCalls,
    tokens: tokText(TASK_BUDGET_DEFAULTS.maxTokens), steps: TASK_RUN_DEFAULTS.maxSteps,
    runcalls: TASK_RUN_DEFAULTS.maxCalls, runtokens: tokText(TASK_RUN_DEFAULTS.maxTokensPerRun),
    timeout: TASK_RUN_DEFAULTS.timeoutMs === null ? t('OpsUnlimited') : `${Math.round(TASK_RUN_DEFAULTS.timeoutMs / 1000)}s`,
  });
}

function inputState(t, board, selections, def) {
  const rows = Array.isArray(board.data?.[def.table]) ? board.data[def.table] : [];
  const chosen = Array.isArray(selections[def.key]) ? selections[def.key] : [];
  let issue;
  if (!chosen.length && def.required !== false) issue = t('TaskInputMissing');
  else if (chosen.some(id => !rows.some(row => row._id === id))) issue = t('TaskInputRowMissing');
  else if (chosen.length > 1 && def.multiple !== true) issue = t('TaskInputSingle');
  else if (chosen.length > EXECUTION_LIMITS.inputRows) issue = t('TaskInputTooMany');
  return { def, rows, chosen, issue };
}

export function renderTaskStart(ui, {
  t, board, templates, roleLabel, form, busy, archived, halted, linkLost, onEdit, loadModels, checkUncertain, onSubmit,
}) {
  const { h, row, note, btn, field, input, select, check, progress } = ui;
  const template = templates.find(item => item.key === form.templateKey);
  const inputs = Array.isArray(template?.inputs) ? template.inputs.map(def => inputState(t, board, form.selections, def)) : [];
  const route = form.modelIndex === null ? null : form.models?.[form.modelIndex];
  const root = template?.allowRoot === true ? form.root.trim() : '';
  const disabled = !!busy || linkLost || form.uncertain;
  const modelsDisabled = disabled || form.modelsBusy;
  const submitDisabled = modelsDisabled || archived || halted || form.checking
    || !template || !route || !form.consent || (!!root && !form.rootConsent) || inputs.some(item => item.issue);

  function submit() {
    if (submitDisabled) return;
    const chosen = inputs.filter(item => item.chosen.length).map(({ def, chosen }) => ({ key: def.key, rowIds: [...chosen] }));
    const title = form.title.trim().slice(0, 160);
    return onSubmit({
      templateKey: template.key, provider: route.provider, model: route.model, consent: true,
      ...(chosen.length && { inputs: chosen }), ...(title && { title }), ...(root && { root }),
    });
  }

  function renderInput({ def, rows, chosen, issue }) {
    const primary = board.definition.tables?.find(item => item.key === def.table)?.primary;
    const label = def.label + (def.required === false ? '' : ` · ${t('TaskInputRequired')}`);
    const rowName = data => {
      const value = primary ? data[primary] : (data.name ?? data.title ?? data.code);
      return `${value !== undefined && value !== null && value !== '' ? value : data._id} · ${data._id}`;
    };
    const choose = ids => {
      if (ids.length <= EXECUTION_LIMITS.inputRows) onEdit({ selections: { ...form.selections, [def.key]: ids } });
    };
    const alert = issue && h('div', { role: 'alert', className: 'wsc-alert' }, issue);
    if (def.multiple) {
      return h('fieldset', { className: 'wsc-field', key: def.key },
        h('legend', null, `${label} · ${t('TaskInputMultiple')}`),
        !rows.length && note(t('TaskInputRowMissing')),
        ...rows.map(data => {
          const name = rowName(data);
          return h('div', { key: data._id, className: 'wsc-check-row' },
            check(name, chosen.includes(data._id), checked => {
              choose(checked ? [...chosen, data._id] : chosen.filter(id => id !== data._id));
            }, { disabled, 'aria-label': `${def.label} · ${name}` }));
        }), alert);
    }
    const choices = [['', t('TaskInputChoose')], ...rows.map(data => [data._id, rowName(data)])];
    return h('div', { className: 'wsc-field', key: def.key },
      field(label, select(chosen[0] ?? '', choices, value => choose(value ? [value] : []),
        { 'aria-label': def.label, disabled })), alert);
  }

  const modelChoices = form.models?.map((item, index) => [String(index), `${item.name || item.model} · ${item.provider} / ${item.model}`]);
  return h('div', { className: 'wsc-card wsc-stack', role: 'group', 'aria-label': t('TasksStartTitle') },
    row(h('strong', null, t('TasksStartTitle')), h('div', { className: 'wsc-grow' }),
      btn(t('TasksStartClose'), () => onEdit({ open: false }), disabled, 'plain')),
    field(t('TaskTemplate'), select(form.templateKey, [['', t('TaskTemplateChoose')], ...templates.map(tp => [tp.key, tp.label])],
      templateKey => onEdit({ templateKey, selections: {}, root: '', rootConsent: false, consent: false }),
      { 'aria-label': t('TaskTemplate'), disabled })),
    template && h('div', { className: 'wsc-stack' },
      note(`${t('TaskRole')} · ${roleLabel(template.role)}`),
      note(`${t('TaskGoal')} · ${template.goal}`),
      inputs.length > 0 && h('div', { className: 'wsc-stack' }, h('strong', null, t('TaskInputs')), ...inputs.map(renderInput)),
      field(t('TaskTitle'), input(form.title, title => onEdit({ title }),
        { maxLength: 160, placeholder: t('TaskTitlePlaceholder'), 'aria-label': t('TaskTitle'), disabled })),
      template.allowRoot === true && h('div', { className: 'wsc-stack' },
        field(t('TaskRoot'), input(form.root, value => onEdit({ root: value, rootConsent: false }),
          { maxLength: 2048, 'aria-label': t('TaskRoot'), disabled })),
        note(t('TaskRootHint')),
        check(t('TaskRootConsent'), form.rootConsent, rootConsent => { if (root) onEdit({ rootConsent }); }, { disabled: disabled || !root })),
      h('div', { className: 'wsc-stack' },
        h('strong', null, t('TaskModel')),
        form.models === null && note(t('TaskModelsNeeded')),
        form.models?.length === 0 && note(t('TaskNoModels')),
        modelChoices?.length > 0 && select(String(form.modelIndex ?? ''), [['', t('TaskInputChoose')], ...modelChoices], value => {
          if (!modelsDisabled) onEdit({ modelIndex: value === '' ? null : Number(value), consent: false });
        }, { 'aria-label': t('TaskModel'), disabled: modelsDisabled }),
        row(btn(t(form.models ? 'TaskReloadModels' : 'TaskLoadModels'), loadModels, modelsDisabled, form.models ? 'plain' : ''),
          form.modelsBusy && progress(t('TaskModelsLoading'))),
        form.modelsIssue && h('div', { role: 'alert', className: 'wsc-alert' }, form.modelsIssue.text, form.modelsIssue.help ? ` · ${form.modelsIssue.help}` : '')),
      note(t('TaskStartPrivacy')),
      note(budgetNote(t)),
      check(t('TaskConsent'), form.consent, consent => onEdit({ consent }), { disabled }),
      form.uncertain && h('div', { role: 'alert', className: 'wsc-alert' },
        note(t('TaskStartUncertain')),
        row(btn(t('TaskStartCheck'), checkUncertain, !!busy || linkLost || form.checking),
          form.checking && progress(t('TaskStartChecking')))),
      row(btn(t('TaskStartConsent'), submit, submitDisabled, 'primary', { 'aria-label': t('TaskStartConsent') }),
        busy === 'task:start' && row(progress(t('TaskStartBusy')), note(t('TaskStartBusy'))))),
    archived && note(t('TasksArchived')));
}
