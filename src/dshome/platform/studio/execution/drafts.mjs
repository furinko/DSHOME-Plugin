// Content-addressed draft revisions. Blobs are written before the ledger
// reference; storage, clock and id generation are injected by the caller.
import { createHash, randomUUID } from 'node:crypto';
import { ensure, own, shape } from '../engine/guard.mjs';
import { EXECUTION_LIMITS as X, DRAFT_KINDS, DRAFT_LABEL } from './contract.mjs';
import { isProposalOpen } from './model.mjs';
import { validateTask } from './ledger.mjs';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function ok(condition, message, code = 'INVALID') {
  if (!condition) fail(code, message);
}
function stamp(now) {
  const at = typeof now === 'function' ? now() : now;
  ok(Number.isSafeInteger(at) && at >= 0, '时钟须返回安全非负整数时间戳', 'INVALID');
  return at;
}
function validId(value) {
  return typeof value === 'string' && ID.test(value);
}
function checkDraftId(value) {
  ok(validId(value), '草稿 ID 格式无效', 'INVALID');
}
function checkTitle(value) {
  ok(typeof value === 'string' && value.trim().length > 0 && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value),
    '草稿标题须为 1–160 字符单行文字', 'INVALID');
}
function checkKind(value) {
  ok(DRAFT_KINDS.includes(value), '草稿类型须为 markdown/text/json', 'INVALID');
}

export function sha256Hex(value) {
  ok(typeof value === 'string', '摘要输入须为字符串', 'INVALID');
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function makeDraftBlob(content, { kind = 'markdown', title = '草稿', createdAt } = {}) {
  ok(typeof content === 'string', '草稿正文须为字符串', 'INVALID');
  ok(content.length <= X.draftMaxChars, `单草稿最多 ${X.draftMaxChars} 字符`, 'LIMIT');
  checkKind(kind);
  checkTitle(title);
  ok(Number.isSafeInteger(createdAt) && createdAt >= 0, 'createdAt 须为非负整数', 'INVALID');
  return {
    sha256: sha256Hex(content),
    kind,
    title,
    chars: content.length,
    bytes: Buffer.byteLength(content, 'utf8'),
    content,
    createdAt,
  };
}

export function validateDraftBlob(blob) {
  shape(blob, ['sha256', 'kind', 'title', 'chars', 'bytes', 'content', 'createdAt'], 'blob');
  for (const name of ['sha256', 'kind', 'title', 'chars', 'bytes', 'content', 'createdAt']) {
    ok(own(blob, name), `草稿 blob 缺少 ${name}`, 'INVALID');
  }
  ok(typeof blob.sha256 === 'string' && /^[a-f0-9]{64}$/.test(blob.sha256), '草稿 blob sha256 无效', 'UNAVAILABLE');
  checkKind(blob.kind);
  checkTitle(blob.title);
  ok(typeof blob.content === 'string', '草稿 blob 正文无效', 'UNAVAILABLE');
  ok(Number.isSafeInteger(blob.chars) && blob.chars === blob.content.length && blob.chars <= X.draftMaxChars,
    '草稿 blob 字符数不符或超限', 'UNAVAILABLE');
  ok(Number.isSafeInteger(blob.bytes) && blob.bytes === Buffer.byteLength(blob.content, 'utf8'),
    '草稿 blob 字节数不符', 'UNAVAILABLE');
  ok(blob.sha256 === sha256Hex(blob.content), '草稿 blob 内容摘要不符', 'UNAVAILABLE');
  ok(Number.isSafeInteger(blob.createdAt) && blob.createdAt >= 0, '草稿 blob 时间无效', 'UNAVAILABLE');
  return blob;
}

async function readBlob(storage, sha256) {
  ok(storage && typeof storage.get === 'function', '草稿存储不可读', 'UNAVAILABLE');
  const blob = await storage.get(sha256);
  ok(blob !== undefined && blob !== null, '草稿 blob 不存在', 'UNAVAILABLE');
  validateDraftBlob(blob);
  ok(blob.sha256 === sha256, '草稿 blob 键与摘要不符', 'UNAVAILABLE');
  return blob;
}

async function putBlob(storage, blob) {
  ok(storage && typeof storage.put === 'function', '草稿存储不可写', 'UNAVAILABLE');
  validateDraftBlob(blob);
  if (typeof storage.get === 'function') {
    const existing = await storage.get(blob.sha256);
    if (existing !== undefined && existing !== null) {
      validateDraftBlob(existing);
      ok(existing.sha256 === blob.sha256 && existing.content === blob.content, '内容寻址草稿 blob 不可变', 'UNAVAILABLE');
      return existing;
    }
  }
  await storage.put(blob.sha256, blob);
  return blob;
}

function totalDraftChars(task) {
  let total = 0;
  for (const draft of task.drafts) for (const revision of draft.revisions) total += revision.chars;
  return total;
}

function revisionMeta(blob, revision, run, task, createdAt) {
  return {
    revision,
    sha256: blob.sha256,
    chars: blob.chars,
    createdAt,
    runId: run.id,
    roleKey: task.roleKey,
    model: run.model,
    provider: run.provider,
  };
}

// action create|append|replace. The model/client only supplies text/title/kind;
// run and model provenance come from the trusted task/run records.
export async function writeDraftRevision(task, input, { storage, runId, now = Date.now, newId = randomUUID } = {}) {
  const base = validateTask(task);
  ok(input && typeof input === 'object' && !Array.isArray(input), '草稿写入参数无效', 'INVALID');
  shape(input, ['action', 'draftId', 'expectedRevision', 'kind', 'title', 'text'], 'draftWrite');
  ok(['create', 'append', 'replace'].includes(input.action), '草稿动作仅支持 create/append/replace', 'INVALID');
  ok(typeof input.text === 'string', '草稿正文须为字符串', 'INVALID');
  ok(input.text.length <= X.draftWriteTextChars, `单次草稿写入最多 ${X.draftWriteTextChars} 字符`, 'LIMIT');
  ok(input.action !== 'append' || input.text.length > 0, '追加草稿的文本不能为空', 'INVALID');
  ok(base.autonomy === 'propose', '仅 propose 任务可写草稿', 'INVALID');
  ok(base.status === 'running', '只有运行中的任务可写草稿', 'INVALID');
  const run = base.runs.find(item => item.id === runId);
  ok(run, '当前 Run 不在任务中', 'REFERENCE');
  ok(run.status === 'running', '只有运行中的 Run 可写草稿', 'INVALID');
  if (own(input, 'kind')) checkKind(input.kind);
  if (own(input, 'title')) checkTitle(input.title);
  if (own(input, 'expectedRevision')) {
    ok(Number.isSafeInteger(input.expectedRevision) && input.expectedRevision >= 1, 'expectedRevision 须为正整数', 'INVALID');
  }

  const next = structuredClone(base);
  const at = stamp(now);
  let draft, revision, blob;

  if (input.action === 'create') {
    ok(!own(input, 'expectedRevision'), 'create 不接受 expectedRevision', 'INVALID');
    ok(next.drafts.length < X.draftsPerTask, `每任务最多 ${X.draftsPerTask} 个草稿`, 'CAPACITY');
    const draftId = own(input, 'draftId') ? input.draftId : newId();
    checkDraftId(draftId);
    ok(!next.drafts.some(item => item.draftId === draftId), '草稿 ID 已存在', 'DUPLICATE');
    ok(totalDraftChars(next) + input.text.length <= X.taskDraftTotalChars,
      `每任务草稿总量最多 ${X.taskDraftTotalChars} 字符`, 'LIMIT');
    const kind = input.kind ?? 'markdown';
    const title = input.title ?? '草稿';
    blob = makeDraftBlob(input.text, { kind, title, createdAt: at });
    await putBlob(storage, blob);
    revision = revisionMeta(blob, 1, run, next, at);
    draft = { draftId, title, kind, currentRevision: 1, revisions: [revision], label: DRAFT_LABEL };
    next.drafts.push(draft);
  } else {
    ok(own(input, 'draftId'), `${input.action} 需要 draftId`, 'INVALID');
    ok(own(input, 'expectedRevision'), `${input.action} 需要 expectedRevision`, 'INVALID');
    checkDraftId(input.draftId);
    const position = next.drafts.findIndex(item => item.draftId === input.draftId);
    ok(position >= 0, '草稿不存在', 'REFERENCE');
    draft = next.drafts[position];
    ok(input.expectedRevision === draft.currentRevision, '草稿修订已变化，请重新读取', 'STALE');
    ok(draft.revisions.length < X.draftRevisionsPerDraft, `每个草稿最多 ${X.draftRevisionsPerDraft} 个修订`, 'CAPACITY');
    const current = draft.revisions.at(-1);
    const existing = await readBlob(storage, current.sha256);
    ok(existing.chars === current.chars, '草稿 blob 与台账字符数不符', 'UNAVAILABLE');
    const content = input.action === 'append' ? existing.content + input.text : input.text;
    ok(content.length <= X.draftMaxChars, `单草稿最多 ${X.draftMaxChars} 字符`, 'LIMIT');
    ok(totalDraftChars(next) + content.length <= X.taskDraftTotalChars,
      `每任务草稿总量最多 ${X.taskDraftTotalChars} 字符`, 'LIMIT');
    const kind = input.kind ?? draft.kind;
    const title = input.title ?? draft.title;
    blob = makeDraftBlob(content, { kind, title, createdAt: at });
    await putBlob(storage, blob);
    revision = revisionMeta(blob, draft.currentRevision + 1, run, next, at);
    draft.kind = kind;
    draft.title = title;
    draft.currentRevision = revision.revision;
    draft.revisions.push(revision);
  }
  next.updatedAt = Math.max(next.updatedAt, at);
  const validated = validateTask(next);
  return {
    task: validated,
    draft: structuredClone(draft),
    revision: { ...revision },
    blob,
    result: { ok: true, draftId: draft.draftId, revision: revision.revision, sha256: revision.sha256, chars: revision.chars },
  };
}

export async function readDraftSlice(task, storage, { draftId, revision, offset = 0, limit = X.draftReadPageChars } = {}) {
  const base = validateTask(task);
  checkDraftId(draftId);
  const draft = base.drafts.find(item => item.draftId === draftId);
  ok(draft, '草稿不存在', 'REFERENCE');
  const wanted = revision ?? draft.currentRevision;
  ok(Number.isSafeInteger(wanted) && wanted >= 1, '草稿修订号无效', 'INVALID');
  const meta = draft.revisions.find(item => item.revision === wanted);
  ok(meta, '草稿修订不存在', 'REFERENCE');
  ok(Number.isSafeInteger(offset) && offset >= 0, 'offset 须为非负整数', 'INVALID');
  ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= X.draftReadPageChars,
    `limit 须为 1–${X.draftReadPageChars} 的整数`, 'INVALID');
  const blob = await readBlob(storage, meta.sha256);
  ok(blob.chars === meta.chars, '草稿 blob 与台账字符数不符', 'UNAVAILABLE');
  const end = Math.min(blob.content.length, offset + limit);
  return {
    ok: true,
    draftId,
    revision: wanted,
    sha256: meta.sha256,
    chars: meta.chars,
    offset,
    text: blob.content.slice(offset, end),
    ...(end < blob.content.length ? { nextOffset: end } : {}),
  };
}

export function referencedDraftShas(ledgers) {
  const all = Array.isArray(ledgers) ? ledgers : [ledgers];
  const referenced = new Set();
  for (const ledger of all) {
    for (const task of ledger?.tasks ?? []) {
      for (const draft of task.drafts ?? []) {
        for (const revision of draft.revisions ?? []) if (typeof revision.sha256 === 'string') referenced.add(revision.sha256);
      }
      for (const proposal of task.proposals ?? []) {
        if (!isProposalOpen(proposal.status)) continue;
        for (const ref of proposal.draftRefs ?? []) if (typeof ref.sha256 === 'string') referenced.add(ref.sha256);
      }
    }
  }
  return referenced;
}

export function orphanDraftShas({ referenced, candidates }) {
  ok(referenced && typeof referenced.has === 'function', 'referenced 须为 Set', 'INVALID');
  ok(Array.isArray(candidates), 'candidates 须为数组', 'INVALID');
  return [...new Set(candidates)].filter(sha => typeof sha === 'string' && !referenced.has(sha)).sort();
}

// candidates may be omitted when the injected storage can list its keys.
export async function garbageCollectDrafts({ storage, ledgers, candidates } = {}) {
  ok(storage && typeof storage.delete === 'function', '草稿存储不可删除', 'UNAVAILABLE');
  let keys = candidates;
  if (keys === undefined) {
    if (typeof storage.list === 'function') keys = await storage.list();
    else if (typeof storage.keys === 'function') keys = await storage.keys();
    else fail('INVALID', '需要候选键列表或可枚举的存储');
  }
  const orphans = orphanDraftShas({ referenced: referencedDraftShas(ledgers), candidates: keys });
  for (const sha of orphans) await storage.delete(sha);
  return orphans;
}
