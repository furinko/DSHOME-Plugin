import { randomUUID } from 'node:crypto';

// DSH 0.3 SessionData (session format 4). Do not use sessionData.create():
// the desktop provider writes JSONL, which could later be resumed without our
// setup. The Store owns validation and deep freezing of appended events; the
// host's SessionData service still owns all projection/state registrations.
export function transientData(service) {
  const header = Object.freeze({ version: 4, id: `session-${randomUUID()}`, createdAt: Date.now(), isSeeded: false });
  const log = [];
  let closed = false;
  const view = Object.freeze({
    header, inheritedEventCount: 0,
    get seq() { return log.length; },
    get isEmpty() { return log.length === 0; },
    eventAt: seq => log[seq],
    snapshotEvents: (from, to) => Object.freeze(log.slice(from, to)),
    readEvents: async (from, to) => view.snapshotEvents(from, to),
    getState: key => service.getState(view, key),
    getStates: keys => service.getStates(view, keys),
    readonlyView: () => view,
    async fork() { throw new Error('Studio session cannot be forked'); },
  });
  return Object.freeze(Object.assign(Object.create(view), {
    append(events) {
      if (closed) throw new Error('Studio session closed');
      for (const event of events) {
        if (event.seq !== log.length) throw new Error('Studio session out of sequence');
        log.push(event);
      }
    },
    async flush() {},
    async close() { closed = true; },
  }));
}
