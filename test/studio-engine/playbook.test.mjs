import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDefinition, ENGINE_GUIDE, CAPABILITIES } from '../../src/dshome/platform/studio/engine/index.mjs';
import { build } from '../../src/dshome/platform/studio/engine/schema.mjs';
import { exportPackage, importPackage, composeDefinitions, addInputViews } from '../../src/dshome/platform/studio/portable/index.mjs';
import { patch } from '../../src/dshome/platform/studio/maker/contract.mjs';

function baseDef() {
  return {
    version: 3, name: '通用阶段台',
    tables: [
      { key: 'items', label: '条目', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' }, { key: 'title', label: '标题', type: 'text' },
      ] },
      { key: 'refs', label: '参考', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' },
      ] },
      { key: 'outputs', label: '产物', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' }, { key: 'body', label: '正文', type: 'text' },
      ] },
    ],
    views: [
      { key: 'items_view', title: '条目列表', kind: 'table', table: 'items' },
      { key: 'outputs_view', title: '产物列表', kind: 'table', table: 'outputs' },
      { key: 'refs_view', title: '参考列表', kind: 'table', table: 'refs' },
    ],
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{
        key: 'maker_role', label: '执行角色', instructions: '按目标生成结构化提案。',
        grants: {
          read: [{ table: 'items', fields: ['code', 'title'] }, { table: 'refs', fields: ['code'] }],
          draftWrite: true,
          propose: { create: [{ table: 'outputs', fields: ['code', 'body'] }] },
        },
      }],
      tasks: [
        { key: 'plan_items', label: '规划条目', role: 'maker_role', goal: '参考参考资料规划条目。',
          inputs: [
            { key: 'refs_in', label: '参考输入', table: 'refs', multiple: true, required: true },
            { key: 'anchor', label: '目标条目', table: 'items', multiple: false, required: true },
            { key: 'extra', label: '可选输入', table: 'items', multiple: false, required: false },
          ] },
        { key: 'write_output', label: '产出正文', role: 'maker_role', goal: '依据条目产出正文。',
          inputs: [{ key: 'item_in', label: '条目', table: 'items', multiple: true }] },
      ],
    },
  };
}

function validPlaybook() {
  return {
    stages: [
      { key: 'plan', label: '规划', taskKey: 'plan_items', views: ['items_view', 'refs_view'], allowEmptyInputs: ['refs_in'], outputTable: 'items' },
      { key: 'produce', label: '产出', taskKey: 'write_output', views: ['outputs_view'], outputTable: 'outputs' },
    ],
  };
}

test('playbook@1: 合法声明通过校验、build 保留规范化计划、导出导入与 addInputViews 不丢失', () => {
  const def = baseDef();
  def.playbook = validPlaybook();
  const validated = validateDefinition(def);
  assert.deepEqual(validated.playbook, def.playbook);
  const plan = build(def);
  assert.equal(plan.playbook.stages.length, 2);
  assert.deepEqual(plan.playbook.stages[0].allowEmptyInputs, ['refs_in']);
  assert.equal(plan.playbook.stages[1].allowEmptyInputs, undefined);

  const roundTrip = importPackage(exportPackage(validated));
  assert.deepEqual(roundTrip.playbook, def.playbook);
  assert.ok(CAPABILITIES.extensions.some(ext => ext.key === 'playbook' && ext.version === 1));
  assert.match(ENGINE_GUIDE, /playbook@1/);
  assert.ok(addInputViews(validated).playbook);
});

test('playbook@1: 缺扩展声明、缺 execution、坏引用、自指 next、超范围阶段数(>16)一律拒绝', () => {
  const noExt = baseDef();
  noExt.playbook = validPlaybook();
  noExt.extensions = [{ key: 'execution', version: 1 }];
  assert.throws(() => validateDefinition(noExt), err => err.code === 'EXTENSION');

  const noExec = baseDef();
  noExec.playbook = validPlaybook();
  delete noExec.execution;
  noExec.extensions = [{ key: 'playbook', version: 1 }];
  assert.throws(() => validateDefinition(noExec), err => err.code === 'EXTENSION');

  for (const mutate of [
    pb => { pb.stages[0].taskKey = 'missing_task'; },
    pb => { pb.stages[0].views = ['missing_view']; },
    pb => { pb.stages[0].allowEmptyInputs = ['not_an_input']; },
    pb => { pb.stages[0].outputTable = 'missing_table'; },
    pb => { pb.stages[0].next = 'plan'; },
    pb => { pb.stages[0].next = 'unknown_stage'; },
    pb => { pb.stages.push(structuredClone(pb.stages[0])); },
    pb => { pb.stages = Array.from({ length: 17 }, (_, i) => ({ key: 's' + i, label: 'S' + i, taskKey: 'write_output' })); },
    pb => { pb.stages = []; },
  ]) {
    const def = baseDef();
    def.playbook = validPlaybook();
    mutate(def.playbook);
    assert.throws(() => validateDefinition(def));
  }

  const declaredExtOnly = baseDef();
  declaredExtOnly.extensions = [{ key: 'playbook', version: 1 }];
  assert.throws(() => validateDefinition(declaredExtOnly), err => err.code === 'EXTENSION');
});

test('playbook@1: next 指向其他阶段合法（质量循环由 Runner 步数上限收口），组合明确拒绝', () => {
  const def = baseDef();
  def.playbook = validPlaybook();
  def.playbook.stages[0].next = 'produce';
  def.playbook.stages[1].next = 'plan';
  assert.equal(validateDefinition(def).playbook.stages[1].next, 'plan');
  assert.throws(() => composeDefinitions('组合', [{ definition: def }]), /execution/);
  const extOnly = structuredClone(def);
  delete extOnly.execution;
  assert.throws(() => composeDefinitions('组合', [{ definition: extOnly }]), /playbook/);

  const patchBase = baseDef();
  patchBase.extensions = [{ key: 'execution', version: 1 }];
  const patched = patch(patchBase, [
    { op: 'add', path: '/extensions/-', value: { key: 'playbook', version: 1 } },
    { op: 'add', path: '/playbook', value: validPlaybook() },
  ]);
  assert.equal(validateDefinition(patched).playbook.stages.length, 2);
});

test('playbook@1: 16 阶段、branches(when/next/table) 与 loop.maxVisits 通过校验、编译与导出往返无损', () => {
  const def = baseDef();
  const stages = [{
    key: 's0', label: '首段', taskKey: 'write_output', outputTable: 'items', next: 's2',
    branches: [{ when: "title == 'ok'", next: 's1' }, { when: "title == 'retry'", table: 'items', next: 's2' }],
    loop: { maxVisits: 5 },
  }];
  for (let i = 1; i < 16; i++) stages.push({ key: 's' + i, label: '阶段' + i, taskKey: 'write_output' });
  stages[1].onNoChange = 'pause';
  def.playbook = { stages };
  const validated = validateDefinition(def);
  assert.equal(validated.playbook.stages.length, 16);
  assert.deepEqual(validated.playbook.stages[0].branches[0], { when: "title == 'ok'", next: 's1' });
  assert.deepEqual(validated.playbook.stages[0].loop, { maxVisits: 5 });
  assert.equal(validated.playbook.stages[1].onNoChange, 'pause');
  const plan = build(def);
  assert.equal(plan.playbook.stages.length, 16);
  assert.equal(plan.playbook.stages[0].branches[0].expr.kind.type, 'boolean');
  assert.equal(plan.playbook.stages[0].branches[0].table, 'items');
  assert.deepEqual(plan.playbook.stages[0].loop, { maxVisits: 5 });
  const roundTrip = importPackage(exportPackage(validated));
  assert.deepEqual(roundTrip.playbook, def.playbook);
});

test('playbook@1: branches 与 loop 非法声明 fail-closed（自指、坏引用、非布尔 when、缺表、越界 maxVisits）', () => {
  for (const mutate of [
    pb => { pb.stages[0].outputTable = 'outputs'; pb.stages[0].branches = [{ when: 'true', next: 'plan' }]; },
    pb => { pb.stages[0].branches = [{ when: 'true', next: 'missing_stage' }]; },
    pb => { pb.stages[0].branches = [{ when: '1 + 2', next: 'produce' }]; },
    pb => { pb.stages[0].branches = [{ when: 'nonexistent_field == 1', next: 'produce' }]; },
    pb => { pb.stages[0].branches = [{ when: 'true', table: 'missing_table', next: 'produce' }]; },
    pb => { delete pb.stages[0].outputTable; pb.stages[0].branches = [{ when: 'true', next: 'produce' }]; },
    pb => { pb.stages[0].branches = [{ when: 'true', next: 'produce', extra: 1 }]; },
    pb => { pb.stages[0].branches = Array.from({ length: 17 }, () => ({ when: 'true', next: 'produce' })); },
    pb => { pb.stages[0].loop = { maxVisits: 0 }; },
    pb => { pb.stages[0].loop = { maxVisits: 21 }; },
    pb => { pb.stages[0].loop = { maxVisits: 2.5 }; },
    pb => { pb.stages[0].loop = {}; },
    pb => { pb.stages[0].onNoChange = 'skip'; },
  ]) {
    const def = baseDef();
    def.playbook = validPlaybook();
    mutate(def.playbook);
    assert.throws(() => validateDefinition(def));
  }
});
