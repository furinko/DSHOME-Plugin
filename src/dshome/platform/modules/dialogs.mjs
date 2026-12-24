// Native-dialog wrappers for the module desk. Behavior (Escape/backdrop/busy
// gating and the purge acknowledgement) stays controlled props so it can be
// exercised without a live DOM.
export function createDialogs(React, button) {
  const h = React.createElement;
  const { useRef, useLayoutEffect } = React;

  function Dialog({ title, close, children, t, describedBy, alert, closeDisabled }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
      const node = ref.current;
      node.showModal();
      return () => node.close();
    }, []);
    const dismiss = () => { if (!closeDisabled) close(); };
    return h('dialog', { ref, 'aria-label': title, ...(alert ? { role: 'alertdialog' } : {}), 'aria-modal': true,
      ...(describedBy ? { 'aria-describedby': describedBy } : {}),
      onCancel: event => { event.preventDefault(); dismiss(); },
      onKeyDown: e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && ['k', 's'].includes(e.key.toLowerCase())) e.preventDefault();
      },
      onClick: e => { if (e.target === ref.current) dismiss(); } }, h('div', { className: 'whm-form whm-pad' },
      h('div', { className: 'whm-row' }, h('strong', null, title),
        button(t('close'), '×', dismiss, { disabled: !!closeDisabled })), children));
  }

  function PurgeConfirm({ body, busy, cancel, confirm, acknowledged, setAcknowledged, t }) {
    return h(React.Fragment, null,
      h('p', { id: 'whm-purge-body' }, body),
      h('label', { className: 'whm-row' },
        h('input', { type: 'checkbox', checked: !!acknowledged, disabled: busy,
          onChange: e => { if (!busy) setAcknowledged(!!e.target.checked); } }),
        h('span', null, t('purgeAcknowledge'))),
      h('div', { className: 'whm-actions' },
        h('button', { type: 'button', disabled: busy, onClick: () => { if (!busy) cancel(); } }, t('cancel')),
        h('button', { type: 'button', className: 'whm-danger', disabled: busy || !acknowledged,
          'aria-busy': busy || undefined,
          onClick: () => { if (!busy && acknowledged) confirm(); } }, t('purgeConfirmButton'))));
  }

  return { Dialog, PurgeConfirm };
}
