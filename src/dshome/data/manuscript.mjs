// Data only. Neither a scene definition nor a request can nominate code, a directory or an author.
import { z } from 'zod';

const text = n => z.string().max(n).refine(s => s.isWellFormed() && !s.includes('\0'));
const bookId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const book = z.union([bookId, z.literal('@sample')]);
const chapter = z.number().int().positive();
const version = z.string().regex(/^[a-f0-9]{32}$/);
const expectedRevision = z.string().regex(/^[a-f0-9]{64}$/);
const title = text(120);
const itemId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const item = z.strictObject({ id: itemId, kind: z.enum(['character', 'relation', 'setting', 'timeline', 'thread']),
  title, text: text(8192), from: itemId.optional(), to: itemId.optional(), chapter: chapter.optional(), status: text(64).optional() });
export const manuscriptRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('open'), book: book.optional(), chapter: chapter.optional(), version: version.optional() }),
  z.strictObject({ action: z.literal('create'), title, book: bookId.optional() }),
  z.strictObject({ action: z.literal('fork'), book: z.literal('@sample'), expectedRevision, title: title.optional(), chapter: chapter.optional() }),
  z.strictObject({ action: z.literal('draft'), book: bookId, chapter, title, body: text(524288), volume: text(80).optional(), expectedRevision }),
  z.strictObject({ action: z.literal('materials'), book: bookId, expectedRevision, items: z.array(item).max(1000), chapter: chapter.optional() }),
  z.strictObject({ action: z.literal('handoff'), mode: z.enum(['continue', 'review', 'revise']), book, chapter, version, expectedRevision }),
]);
export const manuscriptSource = z.string().regex(/^[a-f0-9]{64}$/);
export const manuscriptCommand = z.strictObject({ action: z.literal('manuscript'), request: manuscriptRequest, source: manuscriptSource });
export const manuscriptResult = z.strictObject({ ok: z.literal(true), source: manuscriptSource,
  // Preserve the Python envelope as bounded JSON; don't recursively coerce archival material through scene codecs.
  manuscript: z.string().min(1).max(4194304) });
export const changesManuscript = action => !['open', 'handoff'].includes(action);
