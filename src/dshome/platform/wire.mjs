import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';
import { MIB, isRecord } from '../../whale/data.mjs';
import { assertData, validateState } from './core/index.mjs';

export const service = 'dshomePlatform';
const packageName = 'dshome-whale-platform';

// Strict envelopes. Do not turn arbitrary API payloads into Zod records: doing
// so can drop keys before the shared, budgeted data guard sees them. Operation
// specific fields are checked by the domain that executes the command.
const data = z.custom(value => {
  if (!isRecord(value)) return false;
  try { assertData(value, MIB); return true; } catch { return false; }
});
export const stateSchema = z.custom(value => {
  try { validateState(value); return true; } catch { return false; }
});
export const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('load') }),
  z.strictObject({ action: z.literal('dispatch'), expectedRevision: z.int().nonnegative(), command: data }),
  z.strictObject({ action: z.literal('ai'), request: data }),
]);
export const resultSchema = z.union([
  z.strictObject({ ok: z.literal(true), state: stateSchema }),
  z.strictObject({ ok: z.literal(true), result: data }),
  z.strictObject({ ok: z.literal(false), error: z.string().min(1).max(512),
    code: z.enum(['invalid', 'capacity', 'conflict', 'denied', 'unavailable', 'uncertain', 'cancelled', 'ai']) }),
]);

const codec = (name, schema) => ({ mode: 'strict', typeSymbol: `${packageName}#${name}`, create: () => schema });
const request = codec('Request', requestSchema);
export const REMOTE_PLATFORM = createTypertRemoteInfo({
  package: packageName,
  methods: {
    [`${service}/run`]: {
      service, invocation: { kind: 'direct' }, cancellation: { parameter: 'signal' },
      parameters: [{ name: 'request', source: 'json', codec: request, strictCodec: request }],
      result: codec('Result', resultSchema),
    },
  },
}, z);
export const PLATFORM_TYPERT = {
  package: packageName, face: 'host', schemas: [], invocations: REMOTE_PLATFORM.descriptors,
  model: {
    services: [{ key: service, exportName: 'PlatformService', types: [], members: [
      { kind: 'method', name: 'run', signature: 'run(request: Request, signal: AbortSignal): Promise<Result>' },
    ] }], events: [], objects: [],
  },
};
