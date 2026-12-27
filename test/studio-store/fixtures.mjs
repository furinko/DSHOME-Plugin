export const initial = () => ({
  definition: { version: 3, name: '报价', tables: [
    { key: 'prices', label: '价格', primary: 'ore', fields: [
      { key: 'ore', label: '种类', type: 'text' },
      { key: 'value', label: '单价', type: 'number' },
      { key: 'result', label: '净收益', type: 'number', formula: 'value * 3 - 4' },
    ] },
    { key: 'notes', label: '备忘', fields: [{ key: 'memo', label: '内容', type: 'longtext' }] },
  ], views: [{ key: 'list', title: '价格', table: 'prices', kind: 'table' }] },
  data: { prices: [{ _id: 'one', ore: 'x', value: 5 }, { _id: 'two', ore: 'y', value: 10 }], notes: [{ _id: 'a', memo: '记录' }] },
  bindings: { prices: { path: 'config/prices.xlsx', sheet: 'Sheet1', fields: { ore: '名称', value: '价格' },
    columns: ['名称','价格'], firstRow: 2, count: 2, version: 'v1', receipt: 'private-ticket' } },
  evidence: [{ path: 'calc.cfg', version: 'calc-v1', line: 42, kind: 'text', receipt: 'private-ticket' }],
  checks: ['原始净收益 11'], warnings: [], assumptions: ['数量为 3'],
});
export const create = (draft = initial(), requestId = 'create-1') => ({ action: 'create', requestId, project: 'pA', draft });
export const edit = ({ id, revision }, value = 6, requestId = 'edit-1') => ({ action: 'edit', id, expectedRevision: revision,
  requestId, actions: [{ type: 'edit', table: 'prices', id: 'one', field: 'value', value }] });
export const latest = id => ({ action: 'get', id });
export const receipt = requestId => ({ action: 'receipt', requestId });
export const preview = ({ id, revision }, prices) => {
  const draft = initial();
  draft.data.prices = prices;
  draft.bindings.prices.count = prices.length;
  draft.bindings.prices.version = 'v2';
  return { action: 'previewRefresh', id, expectedRevision: revision, draft };
};

// Simulates acknowledgement loss on either side of a table.put, and an
// independently editable medium for negative tests. Real SDK tests are separate.
export function memory() {
  const maps = { manifests: new Map(), chunks: new Map(), experiments: new Map(), projects: new Map() };
  const opened = new Set();
  return {
    ...maps, opened,
    async open(spec) {
      if (opened.has(spec.name)) throw Error('already-open');
      if (!['dshome_studio', 'dshome_studio_pages', 'dshome_studio_scenarios', 'dshome_studio_projects'].includes(spec.name)) throw Error('legacy domain');
      opened.add(spec.name);
      const facility = this;
      return { table(name) {
        const map = maps[name];
        return {
          get: key => map.get(key), entries: () => map.entries(), keys: () => map.keys(),
          async put(key, value) {
            spec.tables[name].valueSchema.parse(value);
            facility.before?.(name, key, value);
            map.set(key, structuredClone(value));
            facility.after?.(name, key, value);
          },
          async deleteMany(keys) { for (const key of keys) map.delete(key); },
        };
      }, async close() { opened.delete(spec.name); } };
    },
  };
}
