import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocuments, editorShortcut, folderResults, matchCount, officeSummary, pickMatch, previewLink, readFailure } from '../../../src/dshome/entry/documents.mjs';
import { documentMatches } from '../../../src/workbench/editor-tools.mjs';
import { reminderGroups, reminderStatus, switches } from '../../../src/dshome/entry/reminders.mjs';
import { turnResults } from '../../../src/dshome/entry/turns.mjs';
import { zh, en } from '../../../src/dshome/entry/locale.mjs';

test('shortcuts are exact; IME and modified save never export', () => {
  const save = { ctrlKey: true, key: 's' };
  assert.equal(editorShortcut(save, 'draft'), 'export');
  assert.equal(editorShortcut({ metaKey: true, key: 'S' }, 'draft'), 'export');
  assert.equal(editorShortcut(save, 'search'), null);
  assert.equal(editorShortcut(save), null);
  assert.equal(editorShortcut({ key: 'Escape' }, 'search'), 'return');
  assert.equal(editorShortcut({ key: 'Escape', isComposing: true }, 'search'), null);
  assert.equal(editorShortcut({ key: 'Escape' }, 'draft'), null);
  assert.equal(editorShortcut({ key: 'Enter' }, 'draft'), null);
  assert.equal(editorShortcut({ metaKey: true, key: 'F' }), 'find');
  for (const flag of ['shiftKey', 'metaKey', 'altKey', 'isComposing', 'repeat', 'defaultPrevented']) {
    assert.equal(editorShortcut({ ...save, [flag]: true }, 'draft'), null, flag);
  }
  assert.equal(editorShortcut({ ...save, nativeEvent: { isComposing: true } }, 'draft'), null);
  assert.equal(editorShortcut({ ...save, nativeEvent: { keyCode: 229 } }, 'draft'), null);
  assert.equal(editorShortcut({ key: 's' }), null);
  assert.equal(editorShortcut({ key: 'Enter', isComposing: true }, 'search'), null);
  assert.equal(editorShortcut({ key: 'Enter' }, 'search'), 'next');
  assert.equal(editorShortcut({ key: 'Enter', shiftKey: true }, 'search'), 'previous');
  assert.equal(editorShortcut({ key: 'Enter' }), 'next'); // turn search
});

test('preview link failure stays local; the next valid Blob can still be previewed', () => {
  assert.equal(previewLink(null), null);
  const url = previewLink(new Blob(['sample']));
  try { assert.match(url, /^blob:/); } finally { URL.revokeObjectURL(url); }
});

test('draft matches wrap in both directions without changing text', () => {
  assert.equal(matchCount(4, 0), '4');
  assert.equal(matchCount(4, 2), '2 / 4');
  assert.equal(matchCount(documentMatches('x'.repeat(10001), 'x').length, 2), '2 / 10000+');
  const list = [{ start: 1, end: 3 }, { start: 6, end: 8 }];
  assert.equal(pickMatch(list, 1, 3, 'next'), list[1]);
  assert.equal(pickMatch(list, 1, 3, 'previous'), list[1]);
  assert.equal(pickMatch(list, 6, 8, 'next'), list[0]);
  assert.equal(pickMatch(list, 6, 8, 'previous'), list[0]);
  assert.equal(pickMatch([], 0, 0, 'next'), undefined);
});

test('filter before limiting; disambiguate same-name snapshots without changing export name', async () => {
  const files = Array.from({ length: 203 }, (_, i) => Object.defineProperty(new File([], 'a.txt'), 'webkitRelativePath', { value: `Root/${i}/a.txt` }));
  const all = folderResults(files, '');
  assert.equal(all.count, 203); assert.equal(all.rows.length, 200);
  assert.deepEqual(folderResults(files, 'root/202/').rows, [files[202]]);
  assert.equal(folderResults(files, 'missing').count, 0);
  const docs = createDocuments(key => en[key]), signal = new AbortController().signal;
  const a = await docs.open('A', files[0], signal);
  a.doc.edit('edited');
  const b = await docs.open('A', files[202], signal);
  assert.equal(a.name, b.name); assert.notEqual(a.label, b.label);
  assert.equal(docs.hasUnsaved(), true); assert.equal(docs.shelf('A').selected, b);
  docs.dispose();
});

test('local read failures distinguish format, size and shared capacity without exposing error text', async () => {
  const docs = createDocuments(key => zh[key]), signal = new AbortController().signal;
  const reason = (file, expected) => assert.rejects(docs.open('A', file, signal), error => readFailure(error, file) === expected);
  await reason(new File(['\0'], 'data.txt'), 'textType');
  await reason(new File([], 'test.pdf'), 'unsupported');
  await reason(new File(['invalid'], 'test.docx'), 'officeError');
  await reason(new File([new Uint8Array(2097153)], 'test.txt'), 'textSize');
  await reason({ name: 'test.mp4', size: 32 * 1024 * 1024 + 1 }, 'fileSize');
  assert.equal(readFailure(Error('private'), { name: 'note.txt' }), 'readError');
  for (let i = 0; i < 24; i++) await docs.open('B', new File([], 'note'), signal);
  await reason(new File([], 'next.txt'), 'capacity');
  assert.equal(docs.shelf('A').tabs.length, 0);
  docs.dispose();
});

test('Office summary translates generated headings, keeps worksheet names and excludes synthetic limit pages', () => {
  for (const words of [zh, en]) {
    const t = key => words[key];
    const sheets = officeSummary({ file: { name: 'a.XLSX' }, sections: [{ title: '达到预览上限', rows: [] }, { text: 'limit' }] }, t);
    assert.equal(sheets.pages.length, 1);
    assert.equal(sheets.pages[0].title, '达到预览上限');
    assert.equal(sheets.truncated, true);
    const slides = officeSummary({ file: { name: 'a.pptx' }, sections: [{ title: '幻灯片 1', text: 'data', limit: 'limit' }] }, t);
    assert.equal(slides.pages[0].title, `${words.slide} 1`);
    assert.equal(slides.truncated, false);
  }
});

test('loaded turn counts include hidden pages; #number is exact, not excerpt text', () => {
  const items = [1, 11, 21].map(turn => ({ turn, prompt: '', response: '#1 HIT' }));
  assert.equal(turnResults(items, 'hit', 1).count, 3);
  assert.equal(turnResults(items, 'hit', 1).rows[0].row, items[2]);
  assert.equal(turnResults(items, '#1', 1).rows[0].row, items[0]);
  assert.equal(turnResults(items, ' #1 ', 1).count, 1);
  assert.equal(turnResults(items, '#99', 1).count, 0);
});

test('master pauses all groups without erasing their choices; mute is conditional', () => {
  assert.deepEqual(['enabled', ...Object.values(reminderGroups).flat()].sort(), [...switches].sort());
  const prefs = Object.freeze({ enabled: false, sound: true, notifyOnApproval: true });
  assert.equal(reminderStatus(prefs, true), 'paused');
  assert.equal(reminderStatus({ ...prefs, enabled: true }, true), 'muted');
  assert.equal(reminderStatus({ ...prefs, enabled: true, sound: false }, true), 'silent');
  assert.equal(reminderStatus({ enabled: true, sound: true }, false), 'noEvents');
});
