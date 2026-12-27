import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSelection } from '../../src/dshome/platform/studio/client/selection.mjs';
import { createEngine, selectedRow, validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

function referenceProjectSelection({ board, data, ui }, table) {
  const normalize = selected => {
    const out = {};
    if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return out;
    for (const [k, value] of Object.entries(selected)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(k) || ['__proto__', 'constructor', 'prototype'].includes(k)) continue;
      const ids = Array.isArray(value) ? value : (typeof value === 'string' && value ? [value] : []);
      const clean = ids.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 256).slice(0, 16);
      if (clean.length) out[k] = clean;
    }
    return out;
  };
  const selected = normalize(ui?.selected);
  if (!table) return { selected, scope: null };
  const definition = board.definition;
  const source = definition.tables.find(item => item.key === table);
  if (!source || source.scan) return null;
  try {
    const result = createEngine(definition).evaluate(data ?? board.data, ui ?? {});
    const row = selectedRow(result, { table });
    if (!row) return null;
    for (const key of Object.keys(selected)) {
      const current = result.rows[key] && selectedRow(result, { table: key });
      if (current) selected[key] = [current._id];
      else delete selected[key];
    }
    selected[table] = [row._id];
    return { selected, scope: { table, rowId: row._id }, label: (source.label || table) + ' · ' + (row[source.primary] ?? row._id) };
  } catch { return null; }
}

function makeFixture() {
  const definition = validateDefinition({
    version: 3, name: '选择缓存夹具',
    tables: [
      { key: 'teams', label: '团队', primary: 'code', fields: [
        { key: 'code', label: '编码', type: 'text' },
        { key: 'size', label: '规模', type: 'number' },
        { key: 'tier', label: '档位', type: 'number', formula: 'size * 10' },
      ] },
      { key: 'members', label: '成员', primary: 'name', fields: [
        { key: 'name', label: '姓名', type: 'text' },
        { key: 'team', label: '团队编码', type: 'text' },
        { key: 'score', label: '分数', type: 'number' },
      ] },
      { key: 'sweep', label: '扫描', primary: 'x', scan: { field: 'x', min: 0, max: 2, step: 1 }, fields: [
        { key: 'x', label: 'X', type: 'number' },
      ] },
    ],
    views: [
      { key: 'v_teams', title: '团队表', kind: 'table', table: 'teams', sort: { field: 'size', desc: true } },
      { key: 'v_members', title: '成员表', kind: 'table', table: 'members', link: { table: 'teams', field: 'team', target: 'code' } },
      { key: 'v_sweep', title: '扫描表', kind: 'table', table: 'sweep' },
    ],
  });
  const data = {
    teams: [
      { _id: 't1', code: 'A', size: 3 },
      { _id: 't2', code: 'B', size: 8 },
      { _id: 't3', code: 'C', size: 5 },
    ],
    members: [
      { _id: 'm1', name: '甲', team: 'A', score: 10 },
      { _id: 'm2', name: '乙', team: 'B', score: 20 },
      { _id: 'm3', name: '丙', team: 'B', score: 30 },
    ],
  };
  return { definition, data };
}

test('projectSelection reuses cached engine across varying data/ui/table calls and matches fresh engine results exactly', () => {
  const { definition, data } = makeFixture();
  const board = { id: 'sel-b1', definition, data };
  const inputs = [
    [{ board }, 'teams'],
    [{ board, ui: { selected: { teams: 't1' } } }, 'teams'],
    [{ board, ui: { selected: { teams: 't3', members: 'm2' } } }, 'teams'],
    [{ board, ui: { selected: { teams: 't1' }, filters: { teams: 'C' } } }, 'teams'],
    [{ board, data: { ...data, teams: data.teams.map(r => r._id === 't1' ? { ...r, size: 99 } : r) } }, 'teams'],
    [{ board, ui: { selected: { teams: 't2' } } }, 'members'],
    [{ board, ui: { selected: { teams: 't3' } } }, 'members'],
    [{ board, data: { ...data, teams: [], members: [] } }, 'teams'],
    [{ board, data: { ...data, teams: [] } }, 'members'],
    [{ board, ui: { selected: { teams: 'does-not-exist' } } }, 'teams'],
    [{ board }, 'sweep'],
    [{ board }, 'unknown-table'],
    [{ board }, null],
    [{ board }, 'teams'],
  ];
  for (let round = 0; round < 3; round++) {
    for (const [args, table] of inputs) {
      const got = projectSelection(args, table);
      const expected = referenceProjectSelection(args, table);
      assert.deepEqual(got, expected, `round=${round} table=${table} input=${JSON.stringify(args.ui ?? {})}`);
    }
  }
});

test('projectSelection results are independent objects across calls and cached engine survives bad inputs', () => {
  const { definition, data } = makeFixture();
  const board = { id: 'sel-b2', definition, data };

  const a1 = projectSelection({ board, ui: { selected: { teams: 't1', members: 'm1' } } }, 'teams');
  const a2 = projectSelection({ board, ui: { selected: { teams: 't1', members: 'm1' } } }, 'teams');
  assert.notEqual(a1, a2);
  assert.notEqual(a1.selected, a2.selected);
  assert.notEqual(a1.scope, a2.scope);
  a1.selected.teams.push('mutated');
  a1.scope.rowId = 'mutated';
  assert.deepEqual(a2, projectSelection({ board, ui: { selected: { teams: 't1', members: 'm1' } } }, 'teams'));

  // Invalid data/ui inputs fail closed to null without corrupting cached engine state.
  assert.equal(projectSelection({ board, data: { teams: [{ _id: 'x', code: 'A', size: 'bad-type' }] } }, 'teams'), null);
  assert.equal(projectSelection({ board, ui: { filters: { teams: 123 } } }, 'teams'), null);
  assert.equal(projectSelection({ board, ui: { selected: { teams: 42 } } }, 'teams'), referenceProjectSelection({ board, ui: { selected: { teams: 42 } } }, 'teams'));
  assert.deepEqual(projectSelection({ board, ui: { selected: { teams: 't3' } } }, 'teams'),
    referenceProjectSelection({ board, ui: { selected: { teams: 't3' } } }, 'teams'));

  // A distinct definition object with the same content compiles independently and also matches fresh results.
  const defClone = structuredClone(definition);
  const board2 = { id: 'sel-b3', definition: defClone, data };
  assert.deepEqual(projectSelection({ board: board2 }, 'teams'), referenceProjectSelection({ board: board2 }, 'teams'));
});
