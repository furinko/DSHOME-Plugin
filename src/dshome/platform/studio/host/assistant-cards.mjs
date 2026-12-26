import { sameData } from '../../core/data.mjs';
import { buildExecutionSummaryModel } from '../execution/model.mjs';
import { editData, revisionOf } from '../store/model.mjs';
import { concealPaths, safeMessage } from './assistant-core.mjs';

export function cardHasRemove(card) {
  const acts = Array.isArray(card?.actions) ? card.actions : [];
  const prev = Array.isArray(card?.previewOps) ? card.previewOps : [];
  return acts.some(a => a?.type === 'remove') || prev.some(o => o?.op === 'remove');
}

export function cardAutoEligible(mode, card) {
  if (!card || card.status !== 'pending' || card.manualOnly) return false;
  if (mode !== 'data' && mode !== 'all') return false;
  if (card.kind === 'design') return mode === 'all';
  if (card.kind === 'data') return !cardHasRemove(card);
  return false;
}

export const needsReview = card => ['pending', 'committing', 'uncertain'].includes(card.status);

export function requireReview(card, message = '此卡含恢复的草稿，请核对修改后手动确认。') {
  card.manualOnly = true;
  card.message = message;
}

export function publicCard(card) {
  const base = {
    cardId: card.cardId, kind: card.kind, boardId: card.boardId, boardName: card.boardName,
    baseRevision: card.baseRevision, title: card.title, summary: card.summary,
    status: card.status, message: card.message ?? null,
    resultRevision: card.resultRevision ?? null, createdAt: card.createdAt,
  };
  if (card.kind === 'design') {
    return { ...base, diff: card.diff, stats: card.stats, executionSummary: card.executionSummary };
  }
  return {
    ...base, ops: card.previewOps.slice(0, 40), opsCount: card.previewOps.length,
    hasRemove: cardHasRemove(card),
  };
}

const MAX_PREVIEW = 120;
export const textOf = value => value === null || value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value));
const previewOf = value => textOf(value).slice(0, MAX_PREVIEW);

function rowOperation(op, table, row) {
  const label = row[table.primary] ?? row.title ?? row.name ?? row.code ?? row._id;
  return { op, table: table.key, tableLabel: table.label, id: row._id, rowLabel: String(label).slice(0, 80) };
}

export function dataPreview(board, actions) {
  const afterData = editData(board, actions);
  const previewOps = [], detailOps = [];
  for (const table of board.definition.tables) {
    const beforeRows = new Map((board.data[table.key] ?? []).map(r => [r._id, r]));
    const afterRows = new Map((afterData[table.key] ?? []).map(r => [r._id, r]));
    const fields = table.fields.filter(f => !f.formula);
    for (const row of afterRows.values()) {
      if (beforeRows.has(row._id)) continue;
      const op = rowOperation('add', table, row);
      const added = fields.filter(f => row[f.key] !== undefined).map(({ key, label }) => ({
        key, label, afterPreview: previewOf(row[key]), afterChars: textOf(row[key]).length, value: row[key],
      }));
      previewOps.push({ ...op, fields: added.map(({ value, ...rest }) => rest) });
      detailOps.push({ ...op, fields: added });
    }
    for (const row of beforeRows.values()) {
      const next = afterRows.get(row._id);
      if (!next) {
        const op = rowOperation('remove', table, row);
        previewOps.push(op);
        detailOps.push({ ...op, snapshot: fields.map(({ key, label }) => ({ key, label, value: row[key] ?? null })) });
        continue;
      }
      const changes = [];
      for (const { key, label } of fields) {
        const before = row[key] ?? null, after = next[key] ?? null;
        if (!sameData(before, after)) changes.push({ key, fieldLabel: label, before, after });
      }
      if (!changes.length) continue;
      const op = rowOperation('edit', table, row);
      detailOps.push({ ...op, changes });
      previewOps.push({ ...op, changes: changes.map(({ key, fieldLabel, before, after }) => ({
        field: key, fieldLabel, beforePreview: previewOf(before), afterPreview: previewOf(after), afterChars: textOf(after).length,
      })) });
    }
  }
  return { previewOps, detailOps };
}

export function definitionChanges(base, next) {
  const out = [], removals = [];
  if (base.name !== next.name) out.push(`工作台名称：「${base.name}」→「${next.name}」`);
  const baseTables = new Map(base.tables.map(t => [t.key, t]));
  const nextTables = new Map(next.tables.map(t => [t.key, t]));
  for (const t of next.tables) {
    const old = baseTables.get(t.key);
    if (!old) { out.push(`新增表「${t.label}」(${t.key})，含 ${t.fields.length} 个字段`); continue; }
    if (!old.scan && t.scan) removals.push(`表「${t.label}」改为扫描表，原存储行将被移除`);
    const removed = old.fields.filter(f => !t.fields.some(n => n.key === f.key)).map(f => f.label || f.key);
    const added = t.fields.filter(f => !old.fields.some(o => o.key === f.key)).map(f => f.label || f.key);
    const changed = [];
    for (const f of t.fields) {
      const prev = old.fields.find(x => x.key === f.key);
      if (!prev || sameData(prev, f)) continue;
      if (!prev.formula && f.formula) removals.push(`表「${t.label}」字段「${f.label}」改为公式，原值将被移除`);
      else changed.push(f.label || f.key);
    }
    if (old.primary !== t.primary) out.push(`表「${t.label}」主键变更：${old.primary ?? '无'} → ${t.primary ?? '无'}`);
    if (added.length) out.push(`表「${t.label}」新增字段：${added.join('、')}`);
    if (removed.length) removals.push(`表「${t.label}」移除字段：${removed.join('、')}`);
    if (changed.length) out.push(`表「${t.label}」调整字段：${changed.join('、')}`);
  }
  for (const old of base.tables) if (!nextTables.has(old.key)) removals.push(`删除表「${old.label}」(${old.key})`);
  const baseViews = new Map(base.views.map(v => [v.key, v]));
  const addedViews = next.views.filter(v => !baseViews.has(v.key)).map(v => v.title || v.key);
  const removedViews = base.views.filter(v => !next.views.some(n => n.key === v.key)).map(v => v.title || v.key);
  const changedViews = next.views.filter(v => {
    const o = baseViews.get(v.key);
    return o && !sameData(o, v);
  }).map(v => v.title || v.key);
  if (addedViews.length) out.push(`新增视图：${addedViews.join('、')}`);
  if (removedViews.length) out.push(`移除视图：${removedViews.join('、')}`);
  if (changedViews.length) out.push(`调整视图：${changedViews.join('、')}`);
  for (const [key, label] of Object.entries({
    actions: '手工动作', operations: '作业', triggers: '触发器', playbook: '阶段流程', layout: '页面布局',
  })) {
    if (!sameData(base[key], next[key])) out.push(`${label}(${key})已调整`);
  }
  const hasExec = d => Boolean(d.execution);
  if (hasExec(base) !== hasExec(next)) out.push(next.execution ? '新增受控执行(execution@1)定义' : '移除受控执行定义');
  else if (next.execution && !sameData(base.execution, next.execution)) {
    const br = base.execution.roles.map(r => r.key), nr = next.execution.roles.map(r => r.key);
    const changedRoles = next.execution.roles.filter(r => !sameData(r, base.execution.roles.find(o => o.key === r.key))).map(r => r.label || r.key);
    const parts = [];
    if (!sameData(br, nr)) parts.push(`角色清单调整为 ${nr.join('、')}`);
    if (changedRoles.length) parts.push(`角色权限/指令/限额调整：${changedRoles.join('、')}`);
    if (!sameData(base.execution.tasks, next.execution.tasks)) parts.push('任务模板(tasks)有调整');
    out.push(...(parts.length ? parts : ['受控执行配置已调整']));
  }
  // A whole-array replacement can remove stored values without an explicit remove operation.
  const diff = removals.concat(out);
  return { diff: diff.length ? diff : ['定义细节有调整'], removesData: removals.length > 0 };
}

export function designPreview(base, def) {
  const stats = {
    tables: def.tables.length, views: def.views.length, actions: def.actions?.length ?? 0,
    roles: def.execution?.roles?.length ?? 0, tasks: def.execution?.tasks?.length ?? 0,
  };
  const { diff, removesData } = definitionChanges(base, def);
  return {
    diff: diff.slice(0, 30), stats, executionSummary: buildExecutionSummaryModel(def),
    ...(removesData && { manualOnly: true, message: '此改动会移除表、字段或原始值，请核对后手动确认。' }),
  };
}

function commandFor(card) {
  const request = { id: card.boardId, expectedRevision: card.baseRevision, requestId: 'asrc_' + (card.commandId ?? card.cardId) };
  return card.kind === 'design'
    ? { ...request, action: 'revise', draft: { definition: card.draftDefinition, data: {} } }
    : { ...request, action: 'edit', actions: card.actions };
}

function uncertain(card) {
  card.status = 'uncertain';
  card.message = '写入结果待核对。请核对回执和工作台，勿重复提交。';
}

function reviewUnpublished(card, command, current) {
  if (current.id !== card.boardId || current.revision !== card.baseRevision || current.archived) return uncertain(card);
  // Rebuild the user's preview from the command, never trust a cached v1 diff.
  try {
    const preview = card.kind === 'design'
      ? designPreview(current.definition, revisionOf(current, command.draft).definition)
      : dataPreview(current, command.actions);
    Object.assign(card, preview, { status: 'pending', boardName: current.name });
    requireReview(card);
  } catch {
    card.status = 'failed';
    card.message = '恢复的修改无法通过校验，请基于当前工作台重新生成确认卡。';
  }
}

// Store verifies the entire command against its durable receipt, including on a
// replay. Recovery never issues a write, even when no receipt can be found.
export async function settleCard(card, store, { authorized, approvalActive }, now, recover) {
  const command = commandFor(card);
  let board, stale = false;
  if (!recover) {
    // The approval gates publication, not the subsequent read-only receipt check.
    const canWrite = approvalActive ? () => approvalActive() && authorized() : authorized;
    try {
      board = await store.run(command, canWrite);
    } catch (err) {
      if (err?.code === 'DENIED' && approvalActive?.() === false) {
        card.status = 'pending';
        return requireReview(card, '自动审批已撤回，本卡尚未写入。请核对后手动确认。');
      }
      if (['INVALID', 'CAPACITY', 'NOT_FOUND', 'DENIED'].includes(err?.code)) {
        card.status = 'failed';
        card.message = '写入未完成：' + concealPaths(err.publicMessage || safeMessage(err.code), 200);
        return;
      }
      stale = err?.code === 'STALE';
    }
  }
  if (!board) {
    try {
      board = await store.run({ action: 'receipt', requestId: command.requestId, command }, authorized);
      if (board === null && stale) {
        card.status = 'stale';
        card.message = '工作台版本已变动，请基于最新版本重新生成确认卡。';
        return;
      }
      if (board === null && recover) {
        const current = await store.run({ action: 'get', id: card.boardId }, authorized);
        return reviewUnpublished(card, command, current);
      }
    } catch { return uncertain(card); }
  }
  if (!board || board.id !== card.boardId || board.revision !== card.baseRevision + 1) return uncertain(card);
  card.status = 'committed';
  card.message = null;
  card.resultRevision = board.revision;
  card.committedAt = now();
  return board;
}

export function releaseDesign(s, card) {
  if (card.kind !== 'design') return;
  if (s.designDrafts.get(card.boardId)?.baseRevision === card.baseRevision) s.designDrafts.delete(card.boardId);
  if (card.status !== 'committed') return;
  for (const other of s.cards.values()) {
    if (other.kind === 'design' && other.boardId === card.boardId && other.status === 'pending' && other.baseRevision <= card.baseRevision) {
      other.status = 'superseded';
      other.message = '同板已有新确认卡被应用。';
    }
  }
}
