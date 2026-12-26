const HINTS = {
  STALE: 'TaskStaleHint', UNCERTAIN: 'TaskUncertainHint', DENIED: 'TaskDeniedHint',
  CANCELLED: 'TaskCancelledHint', CAPACITY: 'TaskCapacityHint', NO_MODEL: 'TaskNoModelHint',
  ROUTE: 'TaskNoModelHint', UNSUPPORTED: 'TaskUnsupportedHint', OVER_BUDGET: 'TaskOverBudgetHint',
  INVALID: 'TaskInvalidHint', NOT_FOUND: 'TaskNotFoundHint',
};
const CODE_RE = /^[A-Z][A-Z0-9_]{1,39}$/;

export const format = (template, values) => String(template).replace(/%([a-z]+)%/g, (match, key) => (key in values ? String(values[key]) : match));
const pad2 = value => String(value).padStart(2, '0');
export function timeText(at) {
  if (!Number.isFinite(at)) return '—';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function errorCode(code) {
  return typeof code === 'string' && CODE_RE.test(code) ? code : 'FAILED';
}

export function codeText(t, code) {
  const name = errorCode(code);
  for (const key of [`Op${name}`, `TaskCode_${name}`, `TaskError_${name}`]) {
    const text = t(key);
    if (text && text !== key) return `${text} [${name}]`;
  }
  return `${t('TaskErrorGeneric')} [${name}]`;
}

export function errorInfo(t, error) {
  const code = errorCode(error?.code);
  const key = HINTS[code] ?? 'TaskHintGeneric';
  const help = t(key);
  return { code, text: codeText(t, code), help: help && help !== key ? help : '' };
}
