// The per-call log file is the evidence every hammer price is recomputed from: rows land in order, failures are counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionLog } from '../src/sessionlog.ts';

const SID = 'CA' + 'e'.repeat(32);

test('rows reach the file in the order they were added, however fast they come', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-log-'));
  const log = new SessionLog(dir, SID);
  for (let i = 0; i < 300; i++) log.add('row', { i });
  await log.flushed();
  const got = fs.readFileSync(path.join(dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { i: number }).i);
  assert.deepEqual(got, [...Array(300).keys()]);
  assert.equal(log.writeErrors, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed append is counted, not swallowed, and later rows still try', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-log-'));
  const log = new SessionLog(dir, SID);
  fs.rmSync(dir, { recursive: true, force: true }); // the volume went away
  log.add('a'); log.add('b');
  await log.flushed();
  assert.equal(log.writeErrors, 2);
  assert.equal(log.rows.length, 2, 'the in-memory copy is intact');
});

test('a capped log keeps only the newest rows in memory and counts the rest', () => {
  const log = new SessionLog(null, 'house', 3);
  for (let i = 0; i < 5; i++) log.add('r', { i });
  assert.deepEqual(log.rows.map(r => r.i), [2, 3, 4]);
  assert.equal(log.dropped, 2);
});
