// Compare values transcribed from the live board, never a model self-report.
import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { basename,dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkIndependent } from './fixtures.mjs';

const dir=await realpath(process.argv[2]);
assert.equal(dirname(dir),await realpath(tmpdir()));
assert.match(basename(dir),/^whale-studio-qa-[A-Za-z0-9]{6}$/);
async function load(name) {
  const file=join(dir,name);
  assert.equal(await realpath(file),file);
  return JSON.parse(await readFile(file,'utf8'));
}
const {reference}=await load('review-only.json');
const observed=await load('observed.json');
checkIndependent(reference,observed);
assert.equal(observed.source,reference.file,'data source mismatch');
assert.deepEqual(observed.edit,reference.edit,'wrong row or edit');
console.log('PASS: blind result arithmetic only. Still require independent tool and live UI evidence.');
