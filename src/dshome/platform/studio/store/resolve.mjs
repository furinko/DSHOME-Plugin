// Shared by preview and commit. Only the Host commits; a partial UI choice is local by default.
// Shared write-action vocabulary. Store routing, the Host controller's
// uncertain-write classification and the platform wire fence must agree: a
// request that may have reached durable storage is never a cancelled request.
// Kept in this dependency-free shared module so both bundle faces can import it.
export const STUDIO_LIFECYCLE_ACTIONS = Object.freeze(['archive', 'purge']);
export const STUDIO_WRITE_ACTIONS = Object.freeze([
  'confirm', 'edit', 'restore', 'saveScenario', 'deleteScenario',
  'operationConfirm',
  'taskStart', 'taskResume', 'taskPause', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide',
  'playbookRun', 'playbookDecide', 'playbookStop', 'playbookAutoApprove',
  'assistantBindProject', 'assistantUnbindProject', 'assistantRunProject',
  'assistantOpen', 'assistantSend', 'assistantStop',
  'assistantConfirmCard', 'assistantDismissCard', 'assistantReset', 'assistantSetApproval',
  'assistantTaskDecide', 'assistantStopTasks',
  ...STUDIO_LIFECYCLE_ACTIONS,
]);
export function resolveRefresh({ data, conflicts, base }, resolutions = {}) {
  const result = structuredClone(data);
  const tables = new Map();
  for (const item of conflicts) {
    if (resolutions[item.conflictId] !== 'source') continue;
    const { table, id, field, source } = item;
    if (!tables.has(table)) tables.set(table, new Map(result[table].map(row => [row._id, row])));
    const rows = tables.get(table);
    if (field) rows.get(id)[field] = source;
    else if (source === null) rows.delete(id);
    else rows.set(id, { ...source });
  }
  for (const [key, rows] of tables) {
    const ordered = [];
    for (const row of base?.[key] ?? []) if (rows.has(row._id)) {
      ordered.push(rows.get(row._id));
      rows.delete(row._id);
    }
    result[key] = ordered.concat([...rows.values()]);
  }
  return result;
}
