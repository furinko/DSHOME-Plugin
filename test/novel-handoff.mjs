import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeHandoff } from '../src/whale/novel-handoff.mjs';

const body = '正文与标题不应变成助理指令';
const sha256 = createHash('sha256').update(body).digest('hex');
const version = 'a'.repeat(32), revision = 'b'.repeat(64);
const request = { action:'handoff', mode:'review', book:'fixture', chapter:1, version, expectedRevision:revision };
function snapshot() {
  const row = { chapter:1, title:body, version, editable:true };
  return { ok:true, book:{ id:'fixture', title:body, kind:'book', revision, readOnly:false, chapters:[row] },
    chapter:{ ...row, body, sha256, reviews:[], versions:[{ version, by:body, sha256 }] } };
}

test('only the saved reference enters the composer, never the manuscript or a ready-made dispatch', () => {
  for (const mode of ['review','continue','revise']) {
    const response = makeHandoff({ ...request, mode }, snapshot());
    assert.equal(response.ok, true);
    assert.equal(response.seatId, mode === 'review' ? 'editor' : 'writer');
    assert.ok(!response.prompt.includes(body));
    assert.match(response.prompt, /本机已核验.*Mind 真派单.*真实回执/);
    assert.equal(response.prompt.split('\n').length, 3);
    assert.deepEqual(JSON.parse(response.prompt.split('\n').at(-1)),
      { mode, book:'fixture', chapter:1, kind:'book', revision, version, sha256 });
  }
});

test('invalid request cannot inject an instruction, path, role or an alternate target', () => {
  for (const change of [{ mode:'__proto__' }, { book:'../escape' }, { chapter:'1' }, { chapter:0 },
    { expectedRevision:'x' }, { version:version+'\n' }, { seatId:'other' }, { action:'review' }]) {
    assert.equal(makeHandoff({ ...request, ...change }, snapshot()).ok, false);
  }
});

test('changed revision, historical chapter, closed, already reviewed, tampered and read-only sources fail closed', () => {
  for (const mutate of [s => s.book.revision='c'.repeat(64), s => s.book.chapters[0].version='d'.repeat(32),
    s => s.book.chapters[0].editable=false, s => s.chapter.version='e'.repeat(32), s => s.chapter.body+='!',
    s => s.chapter.reviews.push({version}), s => s.book.readOnly=true, s => s.book.kind='sample', s => s.ok=false,
    s => s.chapter.stage='前章已改定']) {
    const s = snapshot(); mutate(s);
    assert.equal(makeHandoff(request, s).ok, false);
  }
  const s = snapshot(); s.chapter.reviews.push({version:'d'.repeat(32)});
  assert.equal(makeHandoff(request, s).ok, true);
});
