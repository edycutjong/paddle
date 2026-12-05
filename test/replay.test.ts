// Replays real ConversationRelay sessions (bench calls on the live number, scrubbed) through the state machine and
// asserts it reaches the same outcomes production wrote: same lots, same hammer prices, same rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Session, type RoundOutcome } from '../src/session.ts';
import { SessionLog } from '../src/sessionlog.ts';
import { loadPool, gameValues, ROOM_BIDDERS, type RoundPlan } from '../src/catalogue.ts';
import type { Auctioneer, AskResult } from '../src/llm.ts';
import { fakeTimers, flush } from './helpers.ts';

const dir = new URL('./fixtures/sessions/', import.meta.url).pathname;
const pool = loadPool(new URL('../data/pool.json', import.meta.url).pathname);
interface Fx { name: string; paddle: number; capMs?: number; rounds: { lotNo: number; id: number; ladder: number[]; room: number; teaching: boolean; est: [number, number] }[];
  colour: string[]; answers: { intent: string; sentences: string[]; for?: string }[]; inbound: { dt: number; msg: Record<string, unknown> }[];
  expected: Partial<RoundOutcome>[] }

for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.endsWith('.json')).sort() : []) {
  const fx = JSON.parse(fs.readFileSync(dir + f, 'utf8')) as Fx;
  test(`replay of a real call: ${fx.name}`, async () => {
    const timers = fakeTimers();
    const colour = [...fx.colour]; const answers = [...fx.answers];
    const llm: Auctioneer = { async ask(i, onIntent, onSentence): Promise<AskResult> {
      const res: AskResult = { intent: 'intro', sentences: [], provider: 'replay', firstSentenceMs: 0, ttftMs: 0, events: [] };
      if (i.mode === 'intro') { const c = colour.shift(); if (c && onIntent('intro')) { onSentence(c); res.sentences.push(c); } return res; }
      // Answers recorded with the caller text they were for are matched by it, so an answer to a prompt the code no longer
      // sends to the model (a dismissal now treated as filler) is never handed to a later question by position.
      const at = answers.findIndex(x => x.for === undefined || x.for === (i.callerText ?? '').trim());
      const a = at >= 0 ? answers.splice(at, 1)[0] : { intent: 'unclear', sentences: [] };
      res.intent = a.intent as AskResult['intent'];
      if (onIntent(res.intent)) for (const s of a.sentences) { onSentence(s); res.sentences.push(s); }
      return res;
    } };
    const rounds: RoundPlan[] = fx.rounds.map((r, i) => {
      const obj = pool.find(o => o.id === r.id)!;
      const gv = gameValues(r.id);
      const step = r.ladder.length > 1 ? r.ladder[0] - r.ladder[1] : gv.step;
      return { lot: { day: '2026-12-05', lotNo: r.lotNo, obj, estLow: r.est?.[0] ?? gv.estLow, estHigh: r.est?.[1] ?? gv.estHigh, start: r.ladder[0], step, floor: r.ladder.at(-1)! },
        ladder: r.ladder, roomPrice: r.room, teaching: r.teaching, roomBidder: ROOM_BIDDERS[i % 3] };
    });
    const got: RoundOutcome[] = [];
    const s = new Session({ out: { send: () => {} }, log: new SessionLog(null, 'replay'), llm, rounds, paddleNo: fx.paddle, lotsWonBefore: 0,
      gavelUrl: 'https://x/gavel.mp3', timers, timing: fx.capMs ? { capMs: fx.capMs } : undefined, onRound: o => got.push(o) });
    s.begin();
    for (const m of fx.inbound) {
      timers.advance(Math.max(0, m.dt - timers.now()));
      s.onMessage(m.msg); await flush();
    }
    timers.advance(20000); await flush();
    const pick = (o: Partial<RoundOutcome>) => ({ lotNo: o.lotNo, outcome: o.outcome, hammerPrice: o.hammerPrice, rule: o.rule });
    assert.deepEqual(got.map(pick), fx.expected.map(pick));
  });
}
