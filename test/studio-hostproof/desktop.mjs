// Deliberate subset of rc.4 dsh-base + dsh-web-app Host rows. No profile
// loading, account adapter, shell tool, model provider, GUI or telemetry.
// The caller already installed storage, RPC, the gateway and the kernel.
import assert from 'node:assert/strict';

export async function desktopRows({ ctx, root, use }, timeline = {}) {
  await use('agent-default-model', {provider:'deepseek-official', model:'deepseek-flash'});
  await use('session-title-first-prompt-llm', {targetWords:5,targetCjkCharacters:10,maxInputBytes:4096,
    maxOutputTokens:4096,timeoutMs:60000});
  await use('session-query-sqlite', {path:':memory:',openAt:'never'});
  await use('session-projection-cache', {writeEveryEvents:200,writeIntervalMs:5000});
  await use('sandbox-policy', {mode:'workspace-write',workspaceRoot:root});
  await use('user-approval', {policy:'ask'});
  if (process.platform === 'win32') {
    // Permission preset selection uses shell.sandboxMode; the corresponding
    // PowerShell tool is NOT mounted, and no command is requested.
    for (const row of ['subprocess-local','sandbox-local','pwsh-sandbox']) await use(row);
    await use('permission-presets',{presets:{
      'read-only':{sandbox:'read-only',approval:'ask'}, 'workspace-write':{sandbox:'workspace-write',approval:'ask'},
      'danger-full-access':{sandbox:'danger-full-access',approval:'never'},
    }});
    assert.ok(ctx.get('permissionPresets'));
  }
  for (const row of ['deepseek-llm-api-extensions','session-log-deepseek','workspace','session-reference',
    'session-turn-outline','session-stats','session-checkpoint-policy','skill','mcp-resources','token-meter',
    'goal','goal-round-driver','jobs-local','tool-call-timeout-policy','subagent','action-cards',
    'deliverable-file-references']) await use(row);
  await use('agent-team',{maxTasks:256});
  await use('tool-agent-team');
  await use('tool-workspace-dependencies', {source:root});
  await use('repeat-tool-reminder',{thresholds:[3,5,8],exclude:['todo_write','team_task_update','update_goal'],
    restartCountAfter:['wait_agent','job_output','ask_user_question'],argumentsPreviewChars:500});
  // Timeline is optional, not part of dsh-base. It contributes a required
  // context and root tools, even to a kernel with no explicitly selected preset.
  await use('timeline',timeline);
  assert.ok(ctx.get('timeline'));
  assert.ok(ctx.tools.getAll().some(tool => tool.name === 'timeline_tree'));
  assert.ok(ctx.tools.getAll().some(tool => tool.name === 'load_workspace_dependencies'));
  assert.equal(ctx.get('profileContext'), undefined);
  assert.equal(ctx.get('credentials'), undefined);
  const created = [];
  ctx.on('agent/created', ({agent}) => {
    created.push({preset:ctx.agentPresets.composedPreset(agent.ctx),tools:ctx.tools.getAll(agent).map(t => t.name),
      messages:agent.session.deriveMessages().map(m => m.source?.kind)});
  });
  return created;
}
