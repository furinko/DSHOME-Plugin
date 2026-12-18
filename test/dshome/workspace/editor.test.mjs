import test from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../../../src/dshome/workspace/editor.mjs';
import { documentMatches } from '../../../src/workbench/editor-tools.mjs';

test('only plain Ctrl/Cmd shortcuts in draft text; no comparison, modified key, repeat or IME saves', () => {
  const draft = Symbol(), disk = Symbol();
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const command = patch => editor.editorCommand({ target: draft, [modifier]: true, key: 's', ...patch }, draft);
    assert.equal(command({}), 'save');
    assert.equal(command({ key: 'F' }), 'find');
    for (const key of ['S', 'f']) {
      for (const patch of [{ target: disk }, { shiftKey: true }, { ctrlKey: true, metaKey: true }, { altKey: true },
        { nativeEvent: { isComposing: true } }, { keyCode: 229 }, { defaultPrevented: true }]) {
        assert.equal(command({ ...patch, key }), null);
      }
    }
    assert.equal(command({ repeat: true }), 'suppress');
  }
});

test('Escape leaves the active inner operation without resolving conflicts or interfering with composition', () => {
  const draft = Symbol(), disk = Symbol(), search = Symbol();
  const escape = (target, discard = false, extra = {}) => editor.editorCommand(
    { key: 'Escape', target, ...extra }, draft, search, discard, disk);
  assert.equal(escape(disk), 'cancelCompare');
  assert.equal(escape(draft), 'cancelCompare');
  assert.equal(escape(search), 'return');
  assert.equal(escape(disk, true), 'cancelClose');
  assert.equal(escape(disk, false, { nativeEvent: { keyCode: 229 } }), null);
  assert.equal(escape(search, false, { isComposing: true }), null);
  assert.equal(editor.editorCommand({ key: 'Escape', target: draft }, draft, search), null);
});

test('save shortcut feedback distinguishes clean, pending, blocked and export-only drafts', () => {
  const file = { path: 'a', text: 'same', base: 'same' };
  assert.equal(editor.saveNotice(file), 'unchanged');
  assert.equal(editor.saveNotice({ ...file, text: 'modified' }), '');
  assert.equal(editor.saveNotice({ ...file, saving: true }), 'saving');
  assert.equal(editor.saveNotice({ ...file, comparing: true }), 'comparing');
  assert.equal(editor.saveNotice({ ...file, blocked: 'CONFLICT' }), 'checkFirst');
  assert.equal(editor.saveNotice({ ...file, blocked: 'CONFLICT', disk: {} }), 'finishCompare');
  assert.equal(editor.saveNotice({ ...file, readOnly: true }), '');
  assert.equal(editor.saveNotice({ note: 1 }), '');
});

test('literal search starts at selection, wraps in either direction and handles no results', () => {
  const matches = documentMatches('a.\na.\nA.', 'a.');
  assert.equal(editor.matchIndex(matches, 0, 0, false), 0);
  assert.equal(editor.matchIndex(matches, 0, 2, false), 1);
  assert.equal(editor.matchIndex(matches, 3, 5, true), 0);
  assert.equal(editor.matchIndex(matches, 0, 2, true), 2);
  assert.equal(editor.matchIndex(matches, 6, 8, false), 0);
  assert.equal(editor.matchIndex([], 0, 0, false), -1);
});

test('tabs distinguish the shortest unique parent suffix, including root and nested duplicates', () => {
  const tabs = ['main.js', 'one/src/main.js', 'two/src/main.js', 'docs/readme.md'].map(path => ({ path }));
  assert.deepEqual(tabs.map(tab => editor.tabName(tab.path, tabs)), ['main.js', 'one/src/main.js', 'two/src/main.js', 'readme.md']);
});
