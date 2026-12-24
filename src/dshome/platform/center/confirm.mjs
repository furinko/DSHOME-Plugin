// Confirmation dialog body shared by the center's archive/purge actions.
// Pure render from x: the acknowledgement lives on the sheet so a test can
// drive it without a DOM or a React runtime.
export function createConfirm(ui) {
  const { h, el, button, row, check } = ui;
  function Confirm({ x }) {
    const { t, sheet, busy, amend, run, update } = x;
    const ready = !sheet.danger || !!sheet.acknowledged;
    const close = () => { if (!busy) update({ sheet: sheet.back || null }); };
    const submit = () => { if (busy || !ready) return; run(() => sheet.action()); };
    return el('div', 'stack', h('p', { id: 'whc-confirm-body' }, sheet.body),
      sheet.danger && check(t('PurgeAcknowledge'), !!sheet.acknowledged, value => amend({ acknowledged: value })),
      row(button(t('Cancel'), close, '', { disabled: busy, 'data-first': true }),
        button(t(sheet.labelKey), submit, sheet.danger ? 'danger' : 'primary', {
          disabled: busy || !ready, 'aria-busy': busy || undefined })));
  }
  return Confirm;
}
