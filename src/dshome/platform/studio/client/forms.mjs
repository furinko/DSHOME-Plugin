import { sameData } from '../../core/data.mjs';

// An extracted folder is only a suggestion. Preparation is local; only a later
// click on the review card can turn the displayed scope into a start request.
const multipleFolders = text => (text.match(/[a-z]:[\\/]|(?:^|[\s“‘"'\x60：])\/(?!\/)[^\s/]/giu)?.length ?? 0) > 1;
export function suggestFolder(text) {
  if (multipleFolders(text)) return '';
  const candidate = text.match(/(?:[a-z]:[\\/]|(?:^|[\s“‘"'`：])\/(?!\/))[^\r\n"'“”‘’`<>|，。！？；、]*/iu)?.[0];
  return (candidate || '').replace(/^[“‘"'`：]/u, '').trim().replace(/[,;.!?]+$/u, '');
}
const unquote = s => s.trim().replace(/^[“"'`]|[”"'`]$/gu, '').trim();
export function review(form, t) {
  const root = unquote(form.root);
  let prompt = form.prompt.trim();
  if (multipleFolders(root)) throw Error(t('OtherPath'));
  if (root) {
    if (!/^(?:[a-z]:[\\/]|\/(?!\/)).+/iu.test(root) || root.length > 2048 || /[\u0000-\u001f]/u.test(root)) throw Error(t('BadRoot'));
    const pattern = root.replace(/[\\/]+$/u, '').split(/[\\/]+/u).map(fragment => fragment.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[\\\\/]+');
    if (!pattern) throw Error(t('BadRoot'));
    prompt = prompt.replace(new RegExp(pattern, 'giu'), t('ProjectAlias'));
  }
  if (/[a-z]:[\\/]|\\\\|file:\/\/|(?:^|[\s"“'：])\/(?!\/)[^/\s]+\//iu.test(prompt)) throw Error(t('OtherPath'));
  if (!prompt || prompt.length > 4000) throw Error(t('BadPrompt'));
  const { provider, model } = form.model || {};
  if (!provider || !model) throw Error(t('NoModel'));
  return { prompt, provider, model, ...(root ? { root } : {}) };
}
export function target({ form, board }) {
  if (board) return { id: board.id, expectedRevision: board.revision };
  const project = form.project.trim();
  return project ? { project } : {};
}
export function request(s) {
  const { page, board, form } = s;
  switch (page) {
    case 'create':
      if (!s.checking?.model) throw Error('Consent');
      return { action: 'start', ...s.checking, ...target(s), consent: true };
    case 'refresh': return { action: page, ...target(s), root: unquote(form.root), consent: true };
    case 'manual': return { action: page, definition: form.definition, ...(!board && { data: form.data || {} }), ...target(s) };
    case 'upgrade': return { action: page, boardId: form.boardId, ...target(s) };
    case 'compose': return { action: page, name: form.name.trim(), selections: form.parts.map(({ id, revision, keys, views }) => ({ id, revision, ...(keys.length !== views.length && { keys }) })), ...target(s) };
    case 'import': return { action: page, text: form.text, ...target(s) };
    default: throw Error('INVALID');
  }
}
export function caption(board) {
  return `${board.name} · ${board.project ? board.project + ' · ' : ''}v${board.revision}`;
}
export function measure(draft) {
  const { definition, data } = draft;
  return {
    tables: definition.tables.length, views: definition.views.length,
    records: Object.values(data).reduce((n, rows) => n + rows.length, 0),
    bytes: new TextEncoder().encode(JSON.stringify({ definition, data })).length,
  };
}
export function definitionChanges(old, next) {
  if (!old) return [];
  const changes = [];
  function compare(group, key, before, after, kind = 'edit') {
    if (sameData(before, after)) return;
    const item = after ?? before;
    changes.push({ group, key, label: item.title || item.label, before, after,
      kind: before === undefined ? 'add' : after === undefined ? 'remove' : kind });
  }
  const byKey = (list = []) => new Map(list.map(item => [item.key, item]));
  function collection(group, oldItems, newItems, parent = '') {
    const a = byKey(oldItems), b = byKey(newItems);
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const before = a.get(key), after = b.get(key);
      if (group === 'Table' && before && after) {
        const { fields: left, ...oldTable } = before, { fields: right, ...newTable } = after;
        compare(group, key, oldTable, newTable);
        collection('OpsField', left, right, key);
      } else compare(group, parent ? parent + '.' + key : key, before, after);
    }
    // An insertion or removal alone does not reorder the surviving items.
    compare(group, parent, [...a.keys()].filter(k => b.has(k)), [...b.keys()].filter(k => a.has(k)), 'reorder');
  }
  compare('DesignName', '', old.name, next.name);
  collection('Table', old.tables, next.tables);
  collection('View', old.views, next.views);
  collection('DesignActions', old.actions, next.actions);
  collection('OpsTitle', old.operations, next.operations);
  collection('DesignTriggers', old.triggers, next.triggers);
  collection('TaskRole', old.execution?.roles, next.execution?.roles);
  collection('TasksTitle', old.execution?.tasks, next.execution?.tasks);
  collection('DesignStages', old.playbook?.stages, next.playbook?.stages);
  compare('DesignLayout', '', old.layout, next.layout);
  compare('DesignExtensions', '', old.extensions, next.extensions);
  return changes;
}
