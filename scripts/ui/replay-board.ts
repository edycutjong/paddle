// Dev tool: boots the real server on a local port and replays a REAL recorded call's session log (evidence/p1b/calls/<name>/
// session.json) through the live board bus at its original pace, so the board, tape and hammer list can be seen and
// screenshotted without placing a call. Nothing here is invented: every row is a row the production server wrote.
// usage: node scripts/ui/replay-board.ts <port> <call-name> [speed=1] [loop=0]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../../src/server.ts';
import { callerHash } from '../../src/store.ts';
import type { Config } from '../../src/config.ts';
import type { LogRow } from '../../src/sessionlog.ts';

const [port = '8099', name = 'T04', speedArg = '1', loop = '0'] = process.argv.slice(2);
const speed = Number(speedArg) || 1;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-replay-'));
const cfg: Config = { port: Number(port), publicBaseUrl: 'http://localhost:' + port, accountSid: 'AC' + '1'.repeat(32), authToken: 'tok', apiKeySid: 'SK' + '1'.repeat(32),
  apiKeySecret: 'secret', adminToken: '', benchIdentity: 'paddle-bench', dataDir, houseClosed: false, insecureSkipSignature: false, paddleSecret: 'replay',
  demoCallers: [], appDataDir: new URL('../../data', import.meta.url).pathname, publicPhone: '+14055550100', twimlAppSid: 'AP' + '2'.repeat(32), guard: {} };
const { server, bus, store } = createServer(cfg, { startRecording: async () => ({ ok: true, attempts: [] }), balance: async () => 20 });
await new Promise<void>(r => server.listen(Number(port), '127.0.0.1', () => r()));
console.log(`board on http://127.0.0.1:${port}/  (replaying ${name} at ${speed}x)`);

const file = new URL(`../../evidence/p1b/calls/${name}/session.json`, import.meta.url).pathname;
const { rows } = JSON.parse(fs.readFileSync(file, 'utf8')) as { callSid: string; rows: LogRow[] };
const paddle = (rows.find(r => r.k === 'caller')?.paddle as number | undefined) ?? 214;

function play() {
  const sid = 'CA' + Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32);
  const hash = callerHash(cfg.paddleSecret, 'replay-' + sid);
  const caller = store.touchCaller(hash, 'pstn');
  store.startCall(sid, caller.id, 'baseline');
  bus.open(sid, { paddle: caller.paddleNo, identity: null, bench: false, channel: 'pstn' });
  let at = 0, prev = rows[0]!.t;
  for (const r of rows) {
    at += Math.min((r.t - prev) / speed, 2500 / speed); prev = r.t;
    setTimeout(() => {
      bus.row(sid, r);
      if (r.k === 'round-outcome' && r.outcome !== 'abandoned') {
        const o = r as unknown as Record<string, unknown>;
        store.writeRound({ callSid: sid, day: String(o.day), lotNo: Number(o.lotNo), objectId: Number(o.objectId), outcome: o.outcome as 'sold_caller',
          hammerPrice: o.hammerPrice as number, roomPrice: Number(o.roomPrice), heardText: (o.heardText as string | null) ?? null,
          durationUntilInterruptMs: (o.durationUntilInterruptMs as number | null) ?? null, rule: (o.rule as string | null) ?? null, ambiguous: Boolean(o.ambiguous),
          bidChannel: (o.bidChannel as string | null) ?? null, bidText: (o.bidText as string | null) ?? null, sentPrice: (o.sentPrice as number | null) ?? null,
          sentLog: [], tRoundStart: null, tInterrupt: null, tBid: null, tSold: null, teaching: false });
      }
    }, at);
  }
  setTimeout(() => { bus.close(sid); if (loop === '1') setTimeout(play, 3000); else console.log('replay done'); }, at + 4000);
}
play();
void paddle;
