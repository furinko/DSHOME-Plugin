import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDocuments, exportName } from '../../../src/dshome/entry/documents.mjs';
import { zh, en } from '../../../src/dshome/entry/locale.mjs';

const newNote = (docs, id, signal) => docs.open(id, docs.noteFile(id), signal);

test('new notes are numbered per shelf independent of previews, in Chinese and English', async () => {
  for (const [words, prefix] of [[zh, '笔记'], [en, 'Note']]) {
    const docs = createDocuments(key => words[key]), signal = new AbortController().signal;
    const image = await docs.open('A', new File(['bytes'], 'photo.png'), signal);
    const audio = await docs.open('A', new File(['sound'], 'clip.mp3'), signal);
    assert.equal(image.preview.kind, 'image');
    assert.equal(audio.preview.kind, 'audio');
    assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name), ['photo.png', 'clip.mp3']);
    assert.equal(docs.shelf('A').selected, audio);

    const first = await newNote(docs, 'A', signal);
    assert.equal(first.name, `${prefix} 1`);
    assert.equal(first.label, `${prefix} 1`);
    assert.ok(first.doc);
    assert.equal(docs.shelf('A').tabs.length, 3);
    assert.equal(docs.shelf('A').selected, first);

    // A preview opened after a note still neither consumes nor shifts the sequence.
    const later = await docs.open('A', new File(['bytes'], 'second.png'), signal);
    assert.equal(later.preview.kind, 'image');
    assert.equal(docs.shelf('A').selected, later);
    const second = await newNote(docs, 'A', signal);
    assert.equal(second.name, `${prefix} 2`);
    assert.equal(docs.shelf('A').selected, second);
    assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name),
      ['photo.png', 'clip.mp3', `${prefix} 1`, 'second.png', `${prefix} 2`]);
    docs.dispose();
  }
});

test('removing notes never recycles numbers; display names and export suggestions stay unique', async () => {
  for (const [words, prefix] of [[zh, '笔记'], [en, 'Note']]) {
    const docs = createDocuments(key => words[key]), signal = new AbortController().signal;
    const first = await newNote(docs, 'A', signal), second = await newNote(docs, 'A', signal);
    assert.deepEqual([first.name, second.name], [`${prefix} 1`, `${prefix} 2`]);
    assert.equal(await docs.remove('A', first, () => true), true);
    assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name), [`${prefix} 2`]);

    const third = await newNote(docs, 'A', signal);
    assert.equal(third.name, `${prefix} 3`);
    assert.equal(docs.shelf('A').selected, third);
    assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name), [`${prefix} 2`, `${prefix} 3`]);

    // Removing the selected note falls back to the previous one; emptying the
    // shelf still does not reset the session's sequence.
    assert.equal(await docs.remove('A', third, () => true), true);
    assert.equal(docs.shelf('A').selected, second);
    assert.equal(await docs.remove('A', second, () => true), true);
    assert.equal(docs.shelf('A').tabs.length, 0);
    const fourth = await newNote(docs, 'A', signal);
    assert.equal(fourth.name, `${prefix} 4`);
    assert.equal(docs.shelf('A').selected, fourth);

    const names = [first, second, third, fourth].map(tab => tab.name);
    assert.deepEqual(names, [`${prefix} 1`, `${prefix} 2`, `${prefix} 3`, `${prefix} 4`]);
    assert.equal(new Set(names).size, names.length);
    const suggestions = [first, second, third, fourth].map(tab => exportName(tab.name));
    assert.deepEqual(suggestions, [`${prefix} 1.txt`, `${prefix} 2.txt`, `${prefix} 3.txt`, `${prefix} 4.txt`]);
    assert.equal(new Set(suggestions).size, suggestions.length);
    docs.dispose();
  }
});

test('note sequences are isolated per shelf while the shared 24-document capacity still counts previews', async () => {
  const docs = createDocuments(key => en[key]), signal = new AbortController().signal;
  const a1 = await newNote(docs, 'A', signal), a2 = await newNote(docs, 'A', signal);
  const b1 = await newNote(docs, 'B', signal);
  assert.deepEqual([a1.name, a2.name, b1.name], ['Note 1', 'Note 2', 'Note 1']);
  for (let i = 0; i < 10; i++) await newNote(docs, 'A', signal);
  for (let i = 0; i < 11; i++) await newNote(docs, 'B', signal);
  const expected = Array.from({ length: 12 }, (_, i) => `Note ${i + 1}`);
  assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name), expected);
  assert.deepEqual(docs.shelf('B').tabs.map(tab => tab.name), expected);

  // 24 tabs exist in total; a 25th note is rejected without appending or moving selection.
  const selected = docs.shelf('A').selected, rejected = docs.noteFile('A');
  assert.equal(rejected.name, 'Note 13');
  await assert.rejects(docs.open('A', rejected, signal), error => error.localReason === 'capacity');
  assert.equal(docs.shelf('A').tabs.length, 12);
  assert.equal(docs.shelf('A').selected, selected);
  assert.equal(docs.shelf('B').tabs.length, 12);

  // A preview counts against the same cap and cannot bypass it.
  await assert.rejects(docs.open('B', new File(['bytes'], 'photo.png'), signal), error => error.localReason === 'capacity');
  assert.equal(docs.shelf('B').tabs.length, 12);

  // Freeing one slot lets a preview in, but still not a 25th note.
  assert.equal(await docs.remove('B', docs.shelf('B').tabs[0], () => true), true);
  const preview = await docs.open('B', new File(['bytes'], 'photo.png'), signal);
  assert.equal(preview.preview.kind, 'image');
  assert.equal(docs.shelf('B').tabs.length, 12);
  const rejectedB = docs.noteFile('B');
  assert.equal(rejectedB.name, 'Note 13');
  await assert.rejects(docs.open('B', rejectedB, signal), error => error.localReason === 'capacity');
  assert.equal(docs.shelf('B').tabs.length, 12);

  // Freeing the preview slot lets a note in. The rejected request's serial is
  // not reused, so the next created note has a strictly later number.
  assert.equal(await docs.remove('B', preview, () => true), true);
  const nextB = await newNote(docs, 'B', signal);
  assert.equal(nextB.name, 'Note 14');
  assert.equal(docs.shelf('B').selected, nextB);
  assert.equal(docs.shelf('B').tabs.length, 12);
  assert.equal(docs.shelf('A').tabs.length, 12);
  await assert.rejects(docs.open('A', docs.noteFile('A'), signal), error => error.localReason === 'capacity');
  docs.dispose();
});

test('opened local files keep their names and generated notes avoid their occupied names', async () => {
  for (const [words, prefix] of [[zh, '笔记'], [en, 'Note']]) {
    const docs = createDocuments(key => words[key]), signal = new AbortController().signal;
    const opened = await docs.open('A', new File(['original'], 'report.txt'), signal);
    const reserved = await docs.open('A', new File(['reserved'], `${prefix} 2.TXT`), signal);
    assert.equal(opened.name, 'report.txt');
    assert.equal(opened.label, 'report.txt');
    assert.equal(reserved.name, `${prefix} 2.TXT`);
    assert.equal(reserved.label, `${prefix} 2.TXT`);

    // Opened files neither consume note numbers nor get renamed.
    const first = await newNote(docs, 'A', signal);
    assert.equal(first.name, `${prefix} 1`);
    // Number 2 is already reserved for display/export by the opened file, so
    // the generated note skips it rather than producing the same suggestion
    // (comparison ignores case, as on the Windows file system).
    const second = await newNote(docs, 'A', signal);
    assert.equal(second.name, `${prefix} 3`);
    assert.equal(docs.shelf('A').selected, second);
    assert.deepEqual(docs.shelf('A').tabs.map(tab => tab.name),
      ['report.txt', `${prefix} 2.TXT`, `${prefix} 1`, `${prefix} 3`]);
    const suggestions = docs.shelf('A').tabs.map(tab => exportName(tab.name));
    assert.deepEqual(suggestions, ['report.txt', `${prefix} 2.TXT`, `${prefix} 1.txt`, `${prefix} 3.txt`]);
    assert.equal(new Set(suggestions.map(name => name.toLowerCase())).size, suggestions.length);

    // Removing the file that reserved number 2 does not recycle the skipped number.
    assert.equal(await docs.remove('A', reserved, () => true), true);
    const third = await newNote(docs, 'A', signal);
    assert.equal(third.name, `${prefix} 4`);
    docs.dispose();

    // A bare local file using the generated display name is kept as-is too.
    const exact = createDocuments(key => words[key]);
    const bare = await exact.open('A', new File(['local'], `${prefix} 1`), signal);
    assert.equal(bare.name, `${prefix} 1`);
    const shifted = await newNote(exact, 'A', signal);
    assert.equal(shifted.name, `${prefix} 2`);
    assert.equal(exact.shelf('A').selected, shifted);
    exact.dispose();
  }
});

test('the toolkit New note button delegates naming to the shelf allocator', async () => {
  const companion = await readFile(new URL('../../../src/dshome/entry/companion.mjs', import.meta.url), 'utf8');
  assert.ok(/onClick: \(\) => open\(documents\.noteFile\(sessionId\)\)/.test(companion),
    'New note must open the File allocated by documents.noteFile(sessionId)');
  assert.ok(!/shelf\.tabs\.length \+ 1/.test(companion), 'New note must not derive its name from the tab count');
  assert.ok(!/new File\(\[\], `\$\{t\('note'\)\}/.test(companion), 'New note must not build its own name');
});
