import { validateApp } from '../apps/index.mjs';
import { validateCollection } from '../apps/collection.mjs';
import { check, fields, object } from './model.mjs';

// Compatibility must hold in both directions. Even adding a column or state
// can make future records unreadable when reverting to the previous version.
export function storageShape({ kind, config }) {
  if (kind === 'editor' || kind === 'chart') return config?.source ?? null;
  if (kind !== 'custom' && kind !== 'collection') return null;
  const columns = config.fields
    .filter(field => kind === 'collection' || field.type !== 'formula')
    .map(({ key, type, expression }) => [key, type, expression ?? null])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  // Collection formulas are also validity constraints on persisted records.
  const states = kind === 'collection' ? config.status.options.map(option => option.key).sort() : [];
  return JSON.stringify([columns, states]);
}

export function canReuse(previous, next) {
  return previous.key === next.key && previous.kind === next.kind && storageShape(previous) === storageShape(next);
}

export function previewRevision(board, input) {
  const app = validateApp(input);
  const resetKeys = [];
  for (const module of app.modules) {
    const old = board.app.modules.find(item => item.key === module.key);
    if (old && !canReuse(old, module)) resetKeys.push(module.key);
  }
  return { resetKeys };
}

export function checkPartitions(module, partitions) {
  if (module.config?.source) check(!partitions.length, '关联模块不能存储隐藏内容');
  if (module.kind === 'collection') {
    for (const { data } of partitions) {
      check(data !== null, '记录集分区不可为空');
      const clean = validateCollection(module.config, data);
      // Do not accept a snapshot which would need coercion or default filling.
      clean.records.forEach(({ values }, i) => {
        const actual = data.records[i].values;
        for (const key of Object.keys(values)) check(actual[key] === values[key], '记录字段不完整或类型不正确');
      });
    }
  } else if (module.kind === 'custom') {
    const editable = new Set(module.config.fields.filter(f => f.type !== 'formula').map(f => f.key));
    for (const { data } of partitions) {
      fields(data, ['values']);
      object(data.values);
      // Numeric inputs may still be incomplete text drafts, not ready to run.
      for (const [key, value] of Object.entries(data.values)) {
        check(editable.has(key) && (typeof value === 'string' || Number.isFinite(value)), '自定义草稿字段无效');
      }
    }
  }
}
