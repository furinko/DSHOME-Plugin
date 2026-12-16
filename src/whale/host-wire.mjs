// Pure shared metadata. The wire carries only a live Agent lookup and a command,
// never a project path, a model-supplied scope, or a persisted undo stack.
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';

const service = 'dshomeWhale', packageName = 'dshome-whale';
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/);
const title = z.string().min(1).max(80), label = z.string().min(1).max(64);
const revision = z.number().int().positive();
const fields = z.array(z.strictObject({
  key: id, label, type: z.enum(['text', 'number', 'formula']), expression: z.string().max(256).optional(),
})).min(1).max(32);
const metrics = z.array(z.strictObject({
  label, op: z.enum(['sum', 'avg', 'min', 'max', 'count']), key: id.optional(),
})).max(12);
// Reject unsafe keys before a dictionary parser could silently drop them.
const row = z.custom(value => !!value && typeof value === 'object' && !Array.isArray(value)
  && !Object.hasOwn(value, '__proto__')).pipe(z.record(id, z.union([z.string().max(2048), z.number(), z.null()])));
const rows = z.array(row).max(2000);
const update = { id, expectedRevision: revision };
export const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('get'), id }),
  z.strictObject({ action: z.literal('create'), id, title, fields, metrics: metrics.optional(), rows: rows.optional() }),
  z.strictObject({ action: z.literal('revise'), ...update, title: title.optional(), fields: fields.optional(), metrics: metrics.optional() }),
  z.strictObject({ action: z.literal('append'), ...update, rows }),
  z.strictObject({ action: z.literal('edit'), ...update, rowIndex: z.number().int().nonnegative(), row }),
  z.strictObject({ action: z.literal('undo'), ...update }),
]);
const summary = z.strictObject({ id, title, revision, rowCount: z.number().int().nonnegative() });
const scene = z.strictObject({ id, title, revision, fields, metrics, rows, canUndo: z.boolean() });
const result = z.union([
  z.strictObject({ ok: z.literal(false), error: z.string() }),
  z.strictObject({ ok: z.literal(true), scenes: z.array(summary), toolAvailable: z.boolean() }),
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
      result: codec(packageName + '#Result', result),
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
