// Persistent task ledger and content-addressed draft blobs. Two dedicated
// DSH storage-domain units keep task governance isolated from board storage
// (dshome_studio / dshome_studio_pages) and from every board document format.
import { sameData } from '../../core/data.mjs';
import { validateBoardLedger, openBoardLedger } from './ledger.mjs';
import { validateDraftBlob } from './drafts.mjs';

function storageProblem(code, message) {
  return Object.assign(new Error(message ?? code), { code });
}
function plainSchema(validator) {
  return Object.freeze({
    parse(value) { return validator(value); },
    safeParse(value) {
      try { return { success: true, data: validator(value) }; }
      catch (error) { return { success: false, error }; }
    },
  });
}
const ledgerSchema = plainSchema(validateBoardLedger);
const blobSchema = plainSchema(validateDraftBlob);

export const TASKS_DOMAIN = Object.freeze({
  name: 'dshome_tasks', version: 1, layout: 'single',
  tables: Object.freeze({ ledgers: Object.freeze({ valueSchema: ledgerSchema }) }),
});
export const DRAFTS_DOMAIN = Object.freeze({
  name: 'dshome_task_drafts', version: 1, layout: 'per-record',
  tables: Object.freeze({ blobs: Object.freeze({ valueSchema: blobSchema }) }),
});

const HEX64 = /^[a-f0-9]{64}$/;

// Every operation opens and closes its unit inside one serialized queue. The
// kernel additionally serializes multi-step ledger work; this queue only makes
// the single domain handle lifecycle safe (the facility forbids a second open
// of the same domain name before the previous handle closes).
export function createTaskStorage(facility) {
  let tail = Promise.resolve();
  let closed = false;
  function exclusive(fn) {
    const task = tail.then(async () => {
      if (closed) throw storageProblem('UNAVAILABLE', '任务存储已关闭。');
      return fn();
    });
    tail = task.then(() => {}, () => {});
    return task;
  }
  async function withDomain(spec, fn) {
    if (!facility || typeof facility.open !== 'function') {
      throw storageProblem('UNAVAILABLE', '当前环境缺少任务存储服务。');
    }
    let domain;
    try { domain = await facility.open(spec); }
    catch { throw storageProblem('UNAVAILABLE', '任务存储不可用、版本未知或记录无效，已保留原数据。'); }
    try { return await fn(domain); }
    finally {
      try { await domain.close(); } catch { /* facility quarantine closes on error */ }
    }
  }
  function readError() {
    return storageProblem('UNAVAILABLE', '任务台账不可用、版本未知或记录无效，已保留原数据。');
  }
  function writeError(error, draft = false) {
    if (error?.code === 'unknown-state' || error?.code === 'UNCERTAIN') {
      return storageProblem('UNCERTAIN', '写入结果未知，请勿重复提交。');
    }
    if (error?.code === 'CAPACITY' || error?.code === 'LIMIT') return error;
    return storageProblem('UNAVAILABLE', draft ? '草稿存储写入失败。' : '任务台账写入失败。');
  }

  async function readLedger(boardId) {
    return exclusive(() => withDomain(TASKS_DOMAIN, async domain => {
      let raw;
      try { raw = domain.table('ledgers').get(boardId); }
      catch { throw readError(); }
      if (raw === undefined) return null;
      let ledger;
      try {
        ledger = openBoardLedger(raw, { boardId });
      } catch { throw readError(); }
      return ledger;
    }));
  }

  async function putChecked(table, id, value) {
    await table.put(id, value);
    if (!sameData(table.get(id), value)) throw storageProblem('UNCERTAIN');
  }

  async function writeLedger(ledger) {
    let valid;
    try { valid = validateBoardLedger(ledger); }
    catch (error) {
      if (error?.code === 'CAPACITY' || error?.code === 'LIMIT') throw error;
      throw storageProblem('UNAVAILABLE', '任务台账记录无效，已拒绝写入。');
    }
    return exclusive(() => withDomain(TASKS_DOMAIN, async domain => {
      try {
        await putChecked(domain.table('ledgers'), valid.boardId, valid);
      } catch (error) { throw writeError(error); }
      return valid;
    }));
  }

  async function listLedgers() {
    return exclusive(() => withDomain(TASKS_DOMAIN, async domain => {
      const table = domain.table('ledgers');
      const rows = [];
      try {
        const iterator = typeof table.entries === 'function'
          ? table.entries()
          : [...table.keys()].map(key => [key, table.get(key)]);
        for (const [key, value] of iterator) {
          if (typeof key !== 'string') throw readError();
          let ledger;
          try { ledger = openBoardLedger(value, { boardId: key }); } catch { throw readError(); }
          rows.push(ledger);
        }
      } catch (error) {
        if (error?.code === 'UNAVAILABLE') throw error;
        throw readError();
      }
      return rows;
    }));
  }

  async function deleteLedger(boardId) {
    return exclusive(() => withDomain(TASKS_DOMAIN, async domain => {
      const table = domain.table('ledgers');
      try {
        if (typeof table.delete === 'function') return await table.delete(boardId);
        if (typeof table.deleteMany === 'function') { await table.deleteMany([boardId]); return true; }
        throw new Error('missing delete');
      } catch (error) { throw writeError(error); }
    }));
  }

  async function getBlob(sha) {
    if (typeof sha !== 'string' || !HEX64.test(sha)) return null;
    return exclusive(() => withDomain(DRAFTS_DOMAIN, async domain => {
      let value;
      try { value = domain.table('blobs').get(sha); }
      catch { throw readError(); }
      if (value === undefined) return null;
      return value;
    }));
  }

  async function putBlob(sha, blob) {
    let valid;
    try {
      valid = validateDraftBlob(blob);
      if (valid.sha256 !== sha) throw storageProblem('UNAVAILABLE', '草稿摘要键与内容不符。');
    } catch (error) {
      if (error?.code === 'UNAVAILABLE') throw error;
      throw storageProblem('UNAVAILABLE', '草稿 blob 无效，已拒绝写入。');
    }
    return exclusive(() => withDomain(DRAFTS_DOMAIN, async domain => {
      const table = domain.table('blobs');
      try {
        const existing = table.get(sha);
        if (existing !== undefined) {
          let checked;
          try { checked = validateDraftBlob(existing); } catch { throw storageProblem('UNAVAILABLE', '草稿 blob 损坏。'); }
          if (checked.sha256 !== valid.sha256 || checked.content !== valid.content) {
            throw storageProblem('UNAVAILABLE', '内容寻址草稿 blob 不可变。');
          }
          return checked;
        }
        await putChecked(table, sha, valid);
      } catch (error) {
        if (error?.code === 'UNAVAILABLE') throw error;
        throw writeError(error, true);
      }
      return valid;
    }));
  }

  async function deleteBlobs(shas) {
    const keys = [...new Set((shas ?? []).filter(sha => typeof sha === 'string' && HEX64.test(sha)))];
    if (!keys.length) return;
    return exclusive(() => withDomain(DRAFTS_DOMAIN, async domain => {
      const table = domain.table('blobs');
      try {
        if (typeof table.deleteMany === 'function') await table.deleteMany(keys);
        else for (const key of keys) await table.delete(key);
      } catch (error) { throw writeError(error, true); }
    }));
  }

  async function listBlobKeys() {
    return exclusive(() => withDomain(DRAFTS_DOMAIN, async domain => {
      const table = domain.table('blobs');
      try { return [...table.keys()]; }
      catch { throw readError(); }
    }));
  }

  async function close() {
    closed = true;
    await tail.catch(() => {});
  }

  return {
    readLedger, writeLedger, listLedgers, deleteLedger,
    getBlob, putBlob, deleteBlobs, listBlobKeys, close,
  };
}
