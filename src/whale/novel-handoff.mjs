import { createHash } from 'node:crypto';

// Host only. The snapshot must come from a fresh, unversioned open, not the client.
// Role slots are resolved by the project's own adapter; a draft has no intent id.
const actions = new Map([
  ['continue', ['writer', '请主笔承接本章末尾续写，保留原文，另存新稿']],
  ['revise', ['writer', '请主笔结合本版审读意见修订本章，另存新稿']],
  ['review', ['editor', '请独立审稿人审读本章，给出通过或退修的结论和具体依据']],
]);
const invalid = () => ({ ok:false, code:'INVALID', error:'只能委托已保存的可编辑章节。' });
const conflict = () => ({ ok:false, code:'CONFLICT', error:'章节或创作资料已变化，请刷新核对后重新委托。' });
const hex = (s, size) => typeof s === 'string' && s.length === size && /^[a-f0-9]+$/.test(s);

export function makeHandoff(request, snapshot) {
  if (request?.action !== 'handoff' || Object.keys(request).some(key =>
    !['action','mode','book','chapter','version','expectedRevision'].includes(key))) return invalid();
  const { mode, book, chapter, version, expectedRevision:revision } = request;
  if (!actions.has(mode) || typeof book !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(book) ||
      !Number.isInteger(chapter) || chapter < 1 || chapter > 99999 || !hex(version,32) || !hex(revision,64)) return invalid();
  const info = snapshot?.book, draft = snapshot?.chapter;
  if (snapshot?.ok !== true || info?.readOnly !== false || !['book','practice'].includes(info.kind)) return invalid();
  const latest = Array.isArray(info.chapters) && info.chapters.find(row => row?.chapter === chapter);
  if (info.id !== book || info.revision !== revision || latest?.version !== version ||
      draft?.chapter !== chapter || draft.version !== version || draft.editable !== true || latest.editable !== true ||
      draft.stage === '前章已改定' || latest.stage === '前章已改定' ||
      !hex(draft.sha256,64) || typeof draft.body !== 'string' || !draft.body.trim() ||
      createHash('sha256').update(draft.body).digest('hex') !== draft.sha256) return conflict();
  if (mode === 'review' && (!Array.isArray(draft.reviews) || draft.reviews.some(r => r?.version === version))) {
    return { ok:false, code:'CONFLICT', error:'本版已有审读或无法核实，请核对后另存新稿再审。' };
  }
  const [seatId, task] = actions.get(mode);
  const target = { mode, book, chapter, kind:info.kind, revision, version, sha256:draft.sha256 };
  const prompt = [
    `${task}。对象：${info.kind === 'practice' ? '演练副本' : '书稿'} ${book} 第 ${chapter} 章，仅限下方版本。不要定稿。`,
    '仅用本机已核验的可信项目适配（协作/handoff.mjs），核对版本和席位后由 Mind 真派单，凭真实回执收稿；不运行其他工作区的同名脚本，不将稿件写入组织记忆。',
    JSON.stringify(target),
  ].join('\n');
  return { ok:true, prompt, seatId };
}
