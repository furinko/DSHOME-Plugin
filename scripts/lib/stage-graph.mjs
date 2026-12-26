import { nextStageKey } from '../../src/dshome/platform/studio/host/playbook-graph.mjs';

export function stageGraphHasCycle(stages) {
  const adj = new Map(stages.map(s => [
    s.key, [nextStageKey(stages, s), ...(s.branches ?? []).map(b => b.next)].filter(Boolean),
  ]));
  const mark = new Map();
  const visit = key => {
    mark.set(key, 1);
    for (const next of adj.get(key) ?? []) {
      const m = mark.get(next) ?? 0;
      if (m === 1) return true;
      if (m === 0 && visit(next)) return true;
    }
    mark.set(key, 2);
    return false;
  };
  for (const key of adj.keys()) {
    if ((mark.get(key) ?? 0) === 0 && visit(key)) return true;
  }
  return false;
}
