// Per-insert wall time of a synchronous node:sqlite INSERT (WAL) on this machine's disk, synchronous FULL vs NORMAL.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const dir = process.argv[2] || '/data';
const out = {};
for (const mode of ['FULL', 'NORMAL']) {
  const f = `${dir}/sqlite-bench-${process.pid}-${mode}.db`;
  const db = new DatabaseSync(f);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = ${mode}; CREATE TABLE e (id INTEGER PRIMARY KEY, ts INTEGER, kind TEXT, detail TEXT)`);
  const st = db.prepare('INSERT INTO e (ts, kind, detail) VALUES (?,?,?)');
  const ms = [];
  for (let i = 0; i < 300; i++) { const t = performance.now(); st.run(Date.now(), 'interrupt', JSON.stringify({ round: 1, heardPrice: 220, rule: 'A2', utterance: 'Now at two twenty, who will' })); ms.push(performance.now() - t); }
  db.close(); for (const x of ['', '-wal', '-shm']) fs.rmSync(f + x, { force: true });
  ms.sort((a, b) => a - b);
  const q = p => Math.round(ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] * 1000) / 1000;
  out[mode] = { n: ms.length, p50_ms: q(0.5), p95_ms: q(0.95), p99_ms: q(0.99), max_ms: Math.round(ms.at(-1) * 1000) / 1000 };
}
console.log(JSON.stringify({ host: process.env.FLY_MACHINE_ID ? 'fly:' + process.env.FLY_REGION : 'local', dir, node: process.version, ...out }));
