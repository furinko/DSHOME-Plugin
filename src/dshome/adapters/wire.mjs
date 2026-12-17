import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';

// This namespace deliberately does not claim the legacy dshomeWorkspace RPCs.
export const service = 'dshomeProjectFiles';
const packageName = 'dshome-project-files';
export const maxBytes = 2 * 1024 * 1024;

// One spelling, relative to the live project's root. Reject home expansion,
// NT device/stream names, drive-relative paths and aliasing components too.
export function safeName(name) {
  return typeof name === 'string' && !!name && name.isWellFormed() && name !== '~' && !/[\\/:\x00-\x1f]|[. ]$/u.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}
const label = z.string().min(1).max(4096).refine(s => s.isWellFormed() && !s.includes('\0'));
export const relativePath = label.refine(s => s.split('/').every(safeName));
const path = relativePath;
const query = label.max(256).refine(s => !!s.trim());
const directory = z.union([z.literal(''), path]);
const version = z.string().regex(/^[0-9a-f]{64}$/);
const text = z.string().max(maxBytes);
const projectId = label;
export const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('project') }),
  z.strictObject({ action: z.literal('list'), projectId, path: directory }),
  z.strictObject({ action: z.literal('search'), projectId, query }),
  z.strictObject({ action: z.literal('read'), projectId, path }),
  z.strictObject({ action: z.literal('save'), projectId, path, version, text }),
]);

const identity = { ok: z.literal(true), sessionId: label, projectId, root: label };
const entry = z.strictObject({ name: label.refine(safeName), kind: z.enum(['directory', 'file']) });
export const resultSchema = z.union([
  z.strictObject({ ok: z.literal(false), code: z.enum(['CONFLICT', 'READ_ONLY', 'UNAVAILABLE', 'STALE',
    'DENIED', 'TOO_LARGE', 'NOT_TEXT', 'INVALID_PATH', 'UNCERTAIN', 'FAILED']) }),
  z.strictObject({ ...identity, action: z.literal('project') }),
  z.strictObject({ ...identity, action: z.literal('list'), path: directory, entries: z.array(entry).max(2000), truncated: z.boolean() }),
  z.strictObject({ ...identity, action: z.literal('search'), query, entries: z.array(entry.extend({ path })).max(2000), truncated: z.boolean() }),
  z.strictObject({ ...identity, action: z.literal('read'), path, version, text, readOnly: z.boolean() }),
  z.strictObject({ ...identity, action: z.literal('save'), path, version }),
]);

const codec = (typeSymbol, schema) => ({ mode: 'strict', typeSymbol, create: () => schema });
const session = codec('@deepseek-ai/dsh-session/types#SessionId', label);
const command = codec(packageName + '#Command', commandSchema);
export const remoteInfo = createTypertRemoteInfo({
  package: packageName,
  methods: {
    [service + '/run']: {
      service, invocation: { kind: 'direct' }, scope: { context: 'agent', wire: 'agentId' },
      cancellation: { parameter: 'signal' },
      parameters: [
        { name: 'agent', source: 'lookup', lookup: 'agent', wire: 'agentId', codec: session, strictCodec: session },
        { name: 'cmd', source: 'json', codec: command, strictCodec: command },
      ],
      result: codec(packageName + '#Result', resultSchema),
    },
  },
}, z);

export const contribution = {
  package: packageName, face: 'host', schemas: [], invocations: remoteInfo.descriptors,
  model: {
    services: [{ key: service, exportName: 'ProjectFiles', types: [], members: [
      { kind: 'method', name: 'run', signature: 'run(agent: Agent, cmd: Command, signal: AbortSignal): Promise<Result>' },
    ] }], events: [], objects: [],
  },
};
