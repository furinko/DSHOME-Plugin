import { validateApp } from '../apps/index.mjs';
import { isArchived } from '../core/model.mjs';
import { excerpt, identity, maxSteps, recipe, scopeOf, snapshot } from './route.mjs';

const labels = {
  Assistant: ['建议助手', 'Assistant'], Close: ['关闭', 'Close'], None: ['无项目', 'No project'],
  Flow: ['接力流程', 'Relay'], Model: ['模型', 'Model'], Choose: ['请选择', 'Choose'],
  Role: ['职责（可选）', 'Role (optional)'], Remove: ['移除', 'Remove'], Add: ['添加下一步', 'Add next step'],
  When: ['上一步建议包含以下文字时继续；留空总是继续', 'Continue if prior answer contains this text; empty means always'],
  Data: ['附上该模块已保存内容', 'Include saved module data'], Board: ['附上该台同项目模块已保存内容', 'Include saved modules in the same project on this board'],
  Scope: ['每一步向所选模型发送问题、该步职责和上一步建议。勾选内容还会发送最多 4000 字符（含草稿），后续模型也可能看到其中信息。可能计费。', 'Each model receives your question, its role and the previous suggestion. Optional excerpts include up to 4,000 characters of saved data including drafts; later models may see that information too. Charges may apply.'],
  Manual: ['手动发起后按顺序自动接力，条件不满足即结束。只返回建议，不执行操作。', 'Start manually. The relay ends at the first unmet condition. Suggestions only, no actions.'],
  Save: ['保存流程', 'Save flow'], Saved: ['已保存流程，不含授权。', 'Saved without permission.'],
  Grant: ['授权此流程', 'Authorize flow'], Revoke: ['撤销授权', 'Revoke'], Active: ['已授权 · 重启后失效', 'Authorized until restart'],
  Changed: ['流程已修改，请重新授权后再提问。', 'Flow changed. Authorize it again before asking.'],
  Restore: ['查看当前授权流程', 'Show authorized flow'], Preview: ['预览将发送的摘录', 'Preview excerpt'], Empty: ['暂无已保存的内容', 'No saved data'],
  NoModel: ['没有可用模型，请在 DSH 配置后重试。', 'No models available. Configure a model in DSH and retry.'],
  Retry: ['重试模型列表', 'Reload models'], Source: ['关联正文与曲线请选其来源模块，不附带独立旧稿。', 'Choose the source of linked editors and charts. Dormant drafts are not sent.'],
  Question: ['你的问题', 'Your question'], Ask: ['发起接力', 'Start relay'], Stop: ['停止', 'Stop'],
  History: ['近期任务', 'Recent tasks'], Refresh: ['刷新', 'Refresh'], waiting: ['等待', 'Waiting'], running: ['处理中', 'Running'],
  stopped: ['已停止', 'Stopped'], done: ['已完成', 'Done'], skipped: ['未触发', 'Skipped'], failed: ['未完成', 'Failed'],
  Missing: ['端点已关闭或项目不一致', 'Closed or in another project'], MissingModel: ['模型不可用', 'Model unavailable'],
  NoTarget: ['可打开同一项目的其他台，再添加助手。', 'Open another board in this project to add assistants.'],
  DraftExpired: ['连接、项目或接力对象已变化，未带入上次的临时输入。', 'The connection, project or relay endpoint changed. Previous draft inputs were not restored.'],
};
const dictionary = index => Object.fromEntries(Object.entries(labels).map(([k, pair]) => ['ai' + k, pair[index]]));
export const aiZh = dictionary(0);
export const aiEn = dictionary(1);

export async function designApp(api, prompt, { provider, model, signal } = {}) {
  const request = { action: 'design', prompt };
  if (provider !== undefined || model !== undefined) Object.assign(request, { provider, model });
  const result = await api.ai(request, signal);
  signal?.throwIfAborted();
  return validateApp(result.app);
}

function choices(state, from) {
  const project = scopeOf(state, from).project, out = new Map();
  for (const board of state.boards) {
    if (isArchived(state, board) || !state.open.includes(board.id)) continue;
    for (const item of [null, ...board.app.modules]) {
      if (item?.config?.source) continue;
      const point = item ? { boardId: board.id, key: item.key } : { boardId: board.id };
      if (scopeOf(state, point).project === project) out.set(identity(point), {
        point, label: `${board.name}${item ? ' / ' + item.title : ''} · ${board.id}${item ? ':' + item.key : ''}`,
      });
    }
  }
  return out;
}

// A modal may outlive an async reload. Resolve only from the latest catalog;
// do not trust the board object captured when the user opened the sheet.
export function assistantTarget(state, boardId, moduleKey) {
  const board = state.boards.find(item => item.id === boardId);
  if (!board || isArchived(state, board) || !state.open.includes(board.id) ||
      (moduleKey && !board.app.modules.some(item => item.key === moduleKey && !item.config?.source))) return null;
  const point = moduleKey ? { boardId, key: moduleKey } : { boardId };
  return { board, key: `${identity(point)}:${scopeOf(state, point).epoch}` };
}

const blank = endpoint => ({ endpoint, provider: '', model: '', role: '', includeData: false, when: '' });

// One pocket per open sheet. Only input handlers can write it, never a
// request callback. No grant, task, response, excerpt or command is retained.
export function assistantDraft(api) {
  let value, expired = false, closed = false;
  const clear = (close = false) => {
    if (closed) return;
    closed = close;
    expired = !!value;
    value = undefined;
    api.setDirty?.('center:assistant', false);
  };
  return {
    clear,
    get hasInput() { return !!value || expired; },
    edit(state, steps, prompt) {
      if (closed) return;
      try {
        const { binding } = snapshot(state, steps);
        value = { binding, steps, prompt };
        api.setDirty?.('center:assistant', true);
      } catch { clear(); } // detached endpoint, including a different project
    },
    read(state, from) {
      if (!value || identity(from) !== identity(value.steps[0].endpoint)) return;
      try {
        if (snapshot(state, value.steps).binding === value.binding) return value;
      } catch { /* Never restore a closed or retired endpoint. */ }
    },
  };
}

const modelId = step => step.model ? JSON.stringify([step.provider, step.model]) : '';
const card = { display: 'grid', gap: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 12,
  padding: 12, background: 'var(--dsw-alias-bg-layer-1)', minWidth: 0, overflowWrap: 'anywhere' };

export function createAssistant(React) {
  const { createElement: h, useState, useEffect, useRef } = React;
  const row = (...kids) => h('div', { className: 'whc-row' }, ...kids);
  const button = (title, onClick, disabled = false, primary = false) => h('button', {
    type: 'button', className: 'whc-btn' + (primary ? ' primary' : ''), disabled, onClick }, title);
  const field = (label, child) => h('label', { className: 'whc-field' }, h('span', null, label), child);
  const note = value => h('div', { className: 'whc-note' }, value);
  const select = (value, options, change, disabled) => h('select', { className: 'whc-input', value,
    disabled, onChange: event => change(event.target.value) },
  options.map(([id, title]) => h('option', { key: id, value: id }, title)));

  function Assistant({ state, board, moduleKey, api, dispatch, onClose, draft }) {
    const t = key => api.t?.('ai' + key, aiZh['ai' + key]) ?? aiZh['ai' + key];
    const from = moduleKey ? { boardId: board.id, key: moduleKey } : { boardId: board.id };
    const id = identity(from), pref = 'aiRoute_' + (moduleKey || '');
    const points = choices(state, from), label = point => points.get(identity(point))?.label || t('Missing');
    const [initial] = useState(() => draft?.read(state, from));
    const [expired] = useState(() => !initial && draft?.hasInput);
    const [steps, setSteps] = useState(() => {
      if (initial) return initial.steps;
      try {
        const saved = recipe(board.prefs[pref]);
        if (identity(saved[0].endpoint) === id) return saved;
      } catch { /* No usable recipe. Never restore authority from preferences. */ }
      return [blank(from)];
    });
    const [models, setModels] = useState([]), [status, setStatus] = useState({ tasks: [] });
    const [round, setRound] = useState(0), [loading, setLoading] = useState(true);
    const [prompt, setPrompt] = useState(initial?.prompt ?? ''), [reply, setReply] = useState(null);
    const [error, setError] = useState(''), [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false), [task, setTask] = useState('');
    const current = useRef(null), seq = useRef(0), life = useRef(null);
    const grant = status.grant, authorized = grant && JSON.stringify(steps) === JSON.stringify(grant.steps);
    const valid = steps.every(step => points.has(identity(step.endpoint)) && models.some(m => modelId(m) === modelId(step)));
    const unused = [...points].filter(([key]) => !steps.some(step => identity(step.endpoint) === key));
    const refresh = async () => {
      const generation = ++seq.current;
      try {
        if (!life.current || life.current.signal.aborted) return;
        const result = await api.ai({ action: 'status', endpoint: from }, life.current.signal);
        if (generation === seq.current) setStatus(result);
      } catch (e) { if (generation === seq.current) setError(e.message); }
    };
    useEffect(() => {
      const ctrl = new AbortController();
      life.current = ctrl;
      return () => { ctrl.abort(); current.current?.abort(); seq.current++; };
    }, [api, id]);
    useEffect(() => {
      const ctrl = new AbortController();
      setLoading(true); setError('');
      api.ai({ action: 'models' }, ctrl.signal).then(({ models }) => {
        if (!ctrl.signal.aborted) setModels(models);
      }, e => { if (!ctrl.signal.aborted) setError(e.message); })
        .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
      return () => ctrl.abort();
    }, [api, id, round]);
    useEffect(() => { refresh(); setReply(null); }, [api, id, state.revision]);
    const command = async fn => {
      setMessage(''); setError(''); setBusy(true);
      try { await fn(); } catch (e) { setError(e.message); }
      finally { setBusy(false); await refresh(); }
    };
    const ask = () => command(async () => {
      const taskId = crypto.randomUUID(), ctrl = new AbortController();
      current.current = ctrl;
      setTask(taskId); setReply(null);
      try {
        const result = await api.ai({ action: 'ask', taskId, grantId: grant.grantId, prompt, revision: state.revision }, ctrl.signal);
        if (!ctrl.signal.aborted) setReply({ ...result, revision: state.revision });
      } finally { setTask(''); current.current = null; }
    });
    const stop = async taskId => {
      if (task === taskId) current.current?.abort();
      try { await api.ai({ action: 'stop', taskId }); } catch (e) { setError(e.message); }
      await refresh();
    };
    const edit = next => { draft?.edit(state, next, prompt); setSteps(next); setReply(null); setMessage(''); };
    const question = text => { draft?.edit(state, steps, text); setPrompt(text); };
    const renderStep = (step, i) => {
      const update = changes => edit(steps.map((item, index) => index === i ? { ...item, ...changes } : item));
      const key = identity(step.endpoint);
      const options = [[key, label(step.endpoint)], ...unused.map(([key, value]) => [key, value.label])];
      const list = models.map(m => [modelId(m), `${m.provider} / ${m.name} · ${m.model}`]);
      if (step.model && !list.some(([key]) => key === modelId(step))) list.unshift([modelId(step), t('MissingModel')]);
      return h('div', { key, style: card },
        row(h('strong', null, `${i + 1} · ${label(step.endpoint)}`), i > 0 && button(t('Remove'), () => edit(steps.filter(item => item !== step)), busy)),
        i > 0 && field(t('Assistant'), select(key, options, k => update({ endpoint: points.get(k).point, includeData: false }), busy)),
        field(t('Model'), select(modelId(step), [['', t('Choose')], ...list], value => {
          const [provider, model] = value ? JSON.parse(value) : ['', '']; update({ provider, model });
        }, busy)),
        field(t('Role'), h('input', { className: 'whc-input', value: step.role, disabled: busy, maxLength: 400, onChange: e => update({ role: e.target.value }) })),
        i > 0 && field(t('When'), h('input', { className: 'whc-input', value: step.when, disabled: busy, maxLength: 80, onChange: e => update({ when: e.target.value }) })),
        h('label', { className: 'whc-check' }, h('input', { type: 'checkbox', checked: step.includeData, disabled: busy,
          onChange: e => update({ includeData: e.target.checked }) }), t(step.endpoint.key ? 'Data' : 'Board')),
        step.includeData && points.has(key) && h('details', null, h('summary', null, t('Preview')),
          h('div', { style: { whiteSpace: 'pre-wrap', maxHeight: 140, overflow: 'auto' } }, excerpt(state, step) || t('Empty'))));
    };
    return h('div', { style: { display: 'grid', gap: 12, minWidth: 0, overflowWrap: 'anywhere' } },
      h('header', { className: 'whc-cap' }, h('h2', null, t('Assistant')), button(t('Close'), onClose)),
      expired && note(t('DraftExpired')),
      note(`${label(from)} · ${scopeOf(state, from).project || t('None')}`),
      h('strong', null, t('Flow')), note(t('Manual')), note(t('Source')),
      loading ? h('progress', { 'aria-label': t('running') }) : !models.length && row(note(t('NoModel')), button(t('Retry'), () => setRound(n => n + 1))),
      ...steps.map(renderStep),
      steps.length < maxSteps && (unused.length ? button(t('Add'), () => edit([...steps, blank(unused[0][1].point)]), busy) : note(t('NoTarget'))),
      note(t('Scope')),
      row(button(t('Save'), () => command(async () => {
        await dispatch({ type: 'prefs', boardId: board.id, prefs: { [pref]: recipe(steps) } }); setMessage(t('Saved'));
      }), busy || !valid),
      !authorized && button(t('Grant'), () => command(async () => {
        await api.ai({ action: 'grant', revision: state.revision, steps, ...(grant ? { previousId: grant.grantId } : {}) }, life.current.signal);
      }), busy || !valid, true),
      grant && button(t('Revoke'), () => command(async () => {
        current.current?.abort(); setReply(null); await api.ai({ action: 'revoke', grantId: grant.grantId });
      }), busy && !task)),
      grant && note(t(authorized ? 'Active' : 'Changed')),
      grant && !authorized && button(t('Restore'), () => edit(recipe(grant.steps)), busy),
      field(t('Question'), h('textarea', { className: 'whc-input', rows: 3, maxLength: 6000, value: prompt, disabled: busy, onChange: e => question(e.target.value) })),
      row(button(t('Ask'), ask, busy || !prompt.trim() || !valid || !authorized, true),
        busy && h('progress', { 'aria-label': t('running') }), task && button(t('Stop'), () => stop(task))),
      error && h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } }, error),
      message && h('div', { role: 'status' }, message),
      reply?.revision === state.revision && reply.results.map(item => h('article', { key: identity(item.endpoint), style: card },
        h('strong', null, label(item.endpoint)), h('div', { style: { whiteSpace: 'pre-wrap' } }, item.text))),
      row(h('strong', null, t('History')), button(t('Refresh'), refresh)),
      ...status.tasks.map(item => h('div', { key: item.taskId, style: card },
        row(new Date(item.started).toLocaleString(), t(item.status), item.status === 'running' && button(t('Stop'), () => stop(item.taskId))),
        note(item.taskId), item.steps.map(step => `${label(step.endpoint)} · ${t(step.status)}`).join(' → '))));
  }
  return function AssistantBoundary(props) {
    const { state, moduleKey, api, onClose } = props;
    const target = assistantTarget(state, props.board?.id, moduleKey);
    if (!target) {
      return row(note(api.t('aiMissing', aiZh.aiMissing)), button(api.t('aiClose', aiZh.aiClose), onClose));
    }
    return h(Assistant, { ...props, ...target });
  };
}
