import { z } from 'zod';
import { scenarioActions } from '../scenarios/model.mjs';
import { check, guardJson, MIB, text } from './model.mjs';

// Separate authority and capacity from published boards. No scenario value or
// identifier is part of a version, a draft, a source locator or a portable spec.
const uuid = z.string().uuid();
const coordinate = z.string().min(1).max(48);
const delta = z.strictObject({ table: coordinate, id: z.string().min(1).max(256), field: coordinate, value: z.number() });
const scene = z.strictObject({
  id: uuid, name: z.string().min(1).max(64), version: z.int().nonnegative(),
  baselineRevision: z.int().positive(), deltas: z.array(delta).min(1).max(100),
});
const document = z.strictObject({
  scenarios: z.array(scene.extend({ version: z.int().positive() })).max(20),
  // Reject replay of a delayed version-0 create after the user deleted it.
  retired: z.array(uuid).max(10000),
});
export const scenarioSpec = { name: 'dshome_studio_scenarios', version: 1, layout: 'single', tables: {
  experiments: { valueSchema: document },
} };
const stale = '工作台或试算情景已发生变化，请重新读取后再处理。';
const keyOf = name => name.normalize('NFKC').trim().toLowerCase();

export async function scenarios(request, entry, load, session) {
  const { action, id, expectedRevision } = request;
  const table = await session.open(scenarioSpec, 'experiments');
  const state = table.get(id) ?? { scenarios: [], retired: [] };
  const rows = structuredClone(state.scenarios);
  if (action === 'scenarios') return { scenarios: rows };
  check(expectedRevision === entry.revision, stale, 'STALE');
  const retired = [...state.retired];
  if (action === 'deleteScenario') {
    check(uuid.safeParse(request.scenarioId).success, '情景 ID 无效。');
    const i = rows.findIndex(row => row.id.toLowerCase() === request.scenarioId.toLowerCase());
    check(i >= 0 && rows[i].version === request.version, stale, 'STALE');
    retired.push(rows[i].id.toLowerCase());
    rows.splice(i, 1);
  } else {
    const parsed = scene.safeParse(request.scenario);
    check(parsed.success, '情景需要有效的名称、版本和 1–100 个数值差量。');
    const item = parsed.data;
    // UUID hex is case-insensitive, including in already persisted tombstones.
    item.id = item.id.toLowerCase();
    const i = rows.findIndex(row => row.id.toLowerCase() === item.id);
    check(item.baselineRevision === expectedRevision && !retired.some(id => id.toLowerCase() === item.id) &&
      (i < 0 ? item.version === 0 : item.version === rows[i].version && rows[i].baselineRevision === item.baselineRevision), stale, 'STALE');
    check(i >= 0 || rows.length < 20, '每张工作台最多保存 20 个情景。', 'CAPACITY');
    item.name = item.name.trim();
    check(text(item.name, 64) && keyOf(item.name), '情景名称不能为空。');
    check(!rows.some((row, n) => n !== i && keyOf(row.name) === keyOf(item.name)), '情景名称已存在。');
    // Uses the same validator as local trials but always on the authoritative
    // snapshot, never on a client-supplied board or on the previous experiment.
    scenarioActions(load(entry), item);
    item.version++;
    rows[i < 0 ? rows.length : i] = item;
  }
  const next = { scenarios: rows, retired };
  check(document.safeParse(next).success, '情景存储达到容量限制。', 'CAPACITY');
  const all = [...table.entries()].filter(([key]) => key !== id);
  guardJson([...all, [id, next]], 8 * MIB);
  await session.commit(table, id, next);
  return { scenarios: structuredClone(rows) };
}
