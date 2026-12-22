// Shared by the lazy Client factory and the Host. Keep the deployed RPC name,
// Agent lookup and contribution id; only the scene / command codecs evolve.
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';
import { manuscriptCommand, manuscriptResult, manuscriptSource } from './manuscript.mjs';
import { isKey, isRecord, MAX_ROWS } from '../../whale/data.mjs';

const service = 'dshomeWhale', packageName = 'dshome-whale';
const id = z.string().refine(isKey), revision = z.number().int().positive();
const title = z.string().min(1).max(80), label = z.string().min(1).max(64);
const fields = z.array(z.strictObject({
  key: id, label, type: z.enum(['text', 'number', 'formula']), expression: z.string().max(256).optional(),
})).min(1).max(32);
const metrics = z.array(z.strictObject({
  label, op: z.enum(['sum', 'avg', 'min', 'max', 'count']), key: id.optional(),
})).max(12);
// Reject unsafe keys before a dictionary codec can silently drop them.
const row = z.custom(value => isRecord(value) && Object.keys(value).every(isKey))
  .pipe(z.record(id, z.union([z.string().max(2048), z.number(), z.null()])));
const rows = z.array(row).max(MAX_ROWS);

// Bound the nested payload before interpreting it. Its only semantic parser
// is scene/index.mjs on the Host; no script, object method or ambient state.
const node = z.custom(value => {
  let budget = 4096;
  function plain(item, depth) {
    if (depth > 32 || --budget < 0) return false;
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) return true;
    if (typeof item === 'string') return item.length <= 2048;
    if (Array.isArray(item)) return item.length <= budget && item.every(child => plain(child, depth + 1));
    return isRecord(item) && Object.keys(item).every(key => isKey(key) && plain(item[key], depth + 1));
  }
  return isRecord(value) && plain(value, 0);
});
const interactions = z.array(node).max(48), custom = z.array(node).max(8);
const definition = { metrics: metrics.optional(), layout: node.optional(), interactions: interactions.optional(), custom: custom.optional() };
const update = { id, expectedRevision: revision };
export const commandSchema = z.discriminatedUnion('action', [
  manuscriptCommand,
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('get'), id }),
  z.strictObject({ action: z.literal('create'), id, title, fields, ...definition, rows: rows.optional() }),
  z.strictObject({ action: z.literal('revise'), ...update, title: title.optional(), fields: fields.optional(),
    ...definition, patches: z.array(node).min(1).max(16).optional() }),
  z.strictObject({ action: z.literal('append'), ...update, rows }),
  z.strictObject({ action: z.literal('edit'), ...update, rowIndex: z.number().int().nonnegative().optional(), rowId: id.optional(), row }),
  z.strictObject({ action: z.literal('undo'), ...update }),
]);

const summary = z.strictObject({ id, title, revision, rowCount: z.number().int().min(0).max(MAX_ROWS), canUndo: z.boolean() });
const scene = summary.extend({ schemaVersion: z.literal(2), fields, metrics, rows, rowIds: z.array(id).max(MAX_ROWS),
  layout: node, interactions, custom });
export const resultSchema = z.union([
  manuscriptResult,
  z.strictObject({ ok: z.literal(false), error: z.string() }),
  z.strictObject({ ok: z.literal(true), scenes: z.array(summary), toolAvailable: z.boolean(), novelSource: manuscriptSource.optional() }),
  z.strictObject({ ok: z.literal(true), scene }),
]);

const codec = (typeSymbol, schema) => ({ mode: 'strict', typeSymbol, create: () => schema });
const sessionCodec = codec('@deepseek-ai/dsh-session/types#SessionId', z.string().min(1).max(4096));
const cmdCodec = codec(packageName + '#Command', commandSchema);
export const REMOTE_WHALE = createTypertRemoteInfo({
  package: packageName,
  methods: {
    'dshomeWhale/run': {
      service, invocation: { kind: 'direct' }, scope: { context: 'agent', wire: 'agentId' },
      cancellation: { parameter: 'signal' },
      parameters: [
        { name: 'agent', source: 'lookup', lookup: 'agent', wire: 'agentId', codec: sessionCodec, strictCodec: sessionCodec },
        { name: 'cmd', source: 'json', codec: cmdCodec, strictCodec: cmdCodec },
      ],
      result: codec(packageName + '#Result', resultSchema),
    },
  },
}, z);

export const WHALE_TYPERT = {
  package: packageName, face: 'host', schemas: [], invocations: REMOTE_WHALE.descriptors,
  model: {
    services: [{ key: service, exportName: 'WhaleService', types: [], members: [
      { kind: 'method', name: 'run', signature: 'run(agent: Agent, cmd: Command, signal: AbortSignal): Promise<Result>' },
    ] }], events: [], objects: [],
  },
};
