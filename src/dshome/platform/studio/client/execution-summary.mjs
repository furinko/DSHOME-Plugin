// Pure, display-only model of an execution@1 definition for the preview panel.
// Reads only the already validated definition structure and shared constants;
// never touches task RPCs, ledger state or browser/Host globals.
import { resolveRunLimits } from '../execution/contract.mjs';

export function buildExecutionSummaryModel(definition) {
  const execution = definition?.execution;
  if (!execution || typeof execution !== 'object' || !Array.isArray(execution.roles) || !Array.isArray(execution.tasks)) return null;
  const tables = new Map((Array.isArray(definition.tables) ? definition.tables : []).map(table => [table.key, table]));
  const mapGrants = list => (Array.isArray(list) ? list : []).map(item => {
    const table = tables.get(item.table);
    return {
      table: item.table,
      tableLabel: table?.label || item.table,
      fields: (Array.isArray(item.fields) ? item.fields : []).map(key => {
        const field = table?.fields?.find(fieldDef => fieldDef.key === key);
        return { key, label: field?.label || key };
      }),
    };
  });
  const roles = execution.roles.map(role => {
    const grants = role.grants ?? {};
    const propose = grants.propose ?? {};
    let limits;
    try { limits = resolveRunLimits(role.limits ?? {}); }
    catch { limits = { maxSteps: role.limits?.maxSteps ?? 16, maxCalls: role.limits?.maxCalls ?? 32, timeoutMs: role.limits?.timeoutMs ?? 180000, maxTokensPerRun: role.limits?.maxTokensPerRun ?? 80000 }; }
    return {
      key: role.key,
      label: role.label || role.key,
      read: mapGrants(grants.read),
      create: mapGrants(propose.create),
      update: mapGrants(propose.update),
      projectRead: grants.projectRead === true,
      draftWrite: grants.draftWrite !== false,
      limits: {
        maxSteps: limits.maxSteps,
        maxToolSteps: Math.max(0, limits.maxSteps - 1),
        maxCalls: limits.maxCalls,
        timeoutMs: limits.timeoutMs,
        maxTokensPerRun: limits.maxTokensPerRun,
      },
    };
  });
  const roleLabelOf = key => roles.find(role => role.key === key)?.label || key;
  const tasks = execution.tasks.map(task => ({
    key: task.key,
    label: task.label || task.key,
    roleKey: task.role,
    roleLabel: roleLabelOf(task.role),
    goal: task.goal,
    allowRoot: task.allowRoot === true,
    inputs: (Array.isArray(task.inputs) ? task.inputs : []).map(input => ({
      key: input.key,
      label: input.label || input.key,
      tableLabel: tables.get(input.table)?.label || input.table,
      required: input.required !== false,
      multiple: input.multiple === true,
    })),
  }));
  return { roles, tasks };
}
