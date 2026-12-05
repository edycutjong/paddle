// One ConversationRelay WebSocket session — the P1a scaffold of the state machine.
// GREETING (Twilio speaks welcomeGreeting) → CLOCK (code-spelled prices at a fixed cadence, one phrase per send)
// → FROZEN on interrupt or keypad → line → next round or CLOSING → END.
// The clock is deterministic code: no language model ever sets or speaks a price. The heard-price resolver arrives in
// P1b; until then a bid freezes the clock, the raw evidence is logged, and the auctioneer says the clock stopped.
import { clockPhrase, priceWords } from './words.ts';
import type { SessionLog } from './sessionlog.ts';

export interface Outbound { send(msg: Record<string, unknown>): void }

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
}
export const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: h => clearTimeout(h as NodeJS.Timeout) };

export interface RoundSpec { start: number; step: number; phrases: number }

export interface SessionPlan {
  mode: 'public' | 'probe';
  rounds: RoundSpec[];
  cadenceMs: number;
  /** public: start the first round this long after setup if no speaker event says the greeting ended. */
  greetingFallbackMs: number;
  /** probe: rounds start at syncAnchor + leadMs + k * periodMs (the bench caller's DTMF is the anchor). */
  leadMs: number;
  periodMs: number;
  /** probe: start anyway if the sync DTMF never arrives. */
  syncFallbackMs: number;
}

export const PUBLIC_PLAN: SessionPlan = {
  mode: 'public', rounds: [{ start: 300, step: 40, phrases: 7 }], cadenceMs: 1500,
  greetingFallbackMs: 11000, leadMs: 0, periodMs: 0, syncFallbackMs: 0,
};

export function probePlan(rounds = 8): SessionPlan {
  const r: RoundSpec[] = [];
  for (let k = 0; k < rounds; k++) r.push({ start: 500 - 20 * k, step: [20, 40, 25, 50][k % 4], phrases: 8 });
  return { mode: 'probe', rounds: r, cadenceMs: 1500, greetingFallbackMs: 0, leadMs: 1500, periodMs: 17000,
    syncFallbackMs: 14000 };
}

export const LINES = {
  testLot: 'Lot one is a test lot from the house. The clock starts at three hundred. ',
  probeLot: (k: number) => `Lot ${priceWords(k + 1)}. `,
  stopped: 'Bid heard. The clock has stopped. ',
  passed: 'No bid on this one. ',
  close: "That's the test sale. The full saleroom opens soon. Goodbye. ",
} as const;

type State = 'greeting' | 'clock' | 'frozen' | 'between' | 'closing' | 'ended';

export class RelaySession {
  state: State = 'greeting';
  round = -1;
  private phraseIdx = 0;
  private timers = new Set<unknown>();
  private anchor: number | null = null;
  readonly sent: { round: number; seq: number; price: number | null; text: string; t: number }[] = [];
  private seq = 0;

  readonly plan: SessionPlan;
  private out: Outbound;
  private log: SessionLog;
  private timers_: Timers;

  constructor(plan: SessionPlan, out: Outbound, log: SessionLog, timers: Timers = realTimers) {
    this.plan = plan; this.out = out; this.log = log; this.timers_ = timers;
  }

  private later(fn: () => void, ms: number) {
    const h = this.timers_.set(() => { this.timers.delete(h); fn(); }, Math.max(0, ms));
    this.timers.add(h);
  }

  private say(text: string, opts: { price?: number | null; interruptible: boolean; last?: boolean; kind: string }) {
    const msg = { type: 'text', token: text, last: opts.last ?? true, interruptible: opts.interruptible, preemptible: false };
    this.out.send(msg);
    const row = this.log.add('out-text', { round: this.round, seq: this.seq, price: opts.price ?? null, text, kind: opts.kind,
      interruptible: opts.interruptible });
    this.sent.push({ round: this.round, seq: this.seq++, price: opts.price ?? null, text, t: row.t });
  }

  /** Called after the `setup` message has been logged. */
  begin() {
    if (this.plan.mode === 'public') this.later(() => this.greetingDone('fallback-timer'), this.plan.greetingFallbackMs);
    else this.later(() => this.sync('fallback-no-dtmf'), this.plan.syncFallbackMs);
  }

  private greetingDone(src: string) {
    if (this.state !== 'greeting') return;
    this.log.add('greeting-done', { src });
    this.startRound(0);
  }

  private sync(src: string) {
    if (this.anchor !== null) return;
    this.anchor = performance.now();
    this.log.add('sync-anchor', { src });
    this.plan.rounds.forEach((_, k) => this.later(() => this.startRound(k), this.plan.leadMs + k * this.plan.periodMs));
    this.later(() => this.close(), this.plan.leadMs + this.plan.rounds.length * this.plan.periodMs);
  }

  private startRound(k: number) {
    if (this.state === 'closing' || this.state === 'ended') return;
    const spec = this.plan.rounds[k];
    if (!spec) return this.close();
    this.round = k; this.phraseIdx = 0; this.state = 'clock';
    this.log.add('round-start', { round: k, spec });
    this.say(this.plan.mode === 'public' ? LINES.testLot : LINES.probeLot(k), { interruptible: true, kind: 'intro' });
    this.later(() => this.tick(k), this.plan.cadenceMs);
  }

  private tick(k: number) {
    if (this.state !== 'clock' || this.round !== k) return;
    const spec = this.plan.rounds[k];
    if (this.phraseIdx >= spec.phrases) return this.endRound(k, 'floor');
    const price = spec.start - spec.step * this.phraseIdx++;
    this.say(clockPhrase(price), { price, interruptible: true, kind: 'clock' });
    this.later(() => this.tick(k), this.plan.cadenceMs);
  }

  private endRound(k: number, why: 'floor' | 'bid') {
    if (this.round !== k) return;
    this.state = 'between';
    this.log.add('round-end', { round: k, why });
    this.say(why === 'bid' ? LINES.stopped : LINES.passed, { interruptible: false, kind: 'outcome' });
    if (this.plan.mode === 'public') this.later(() => this.close(), 2500);
  }

  private close() {
    if (this.state === 'closing' || this.state === 'ended') return;
    this.state = 'closing';
    this.say(LINES.close, { interruptible: false, kind: 'close' });
    // Give the TTS time to play the closing line, then hand the call back to Twilio with a JSON-encoded string.
    this.later(() => {
      this.out.send({ type: 'end', handoffData: JSON.stringify({ reason: 'test-sale-complete', rounds: this.round + 1 }) });
      this.log.add('out-end');
      this.state = 'ended';
    }, 5000);
  }

  /** Every inbound message after setup. */
  onMessage(m: Record<string, unknown>) {
    this.log.add('in-' + String(m.type), { msg: m });
    switch (m.type) {
      case 'dtmf':
        if (this.plan.mode === 'probe' && this.anchor === null) return this.sync('dtmf');
        if (this.state === 'clock') this.freeze('dtmf', m);
        return;
      case 'interrupt':
        if (this.state === 'clock') this.freeze('interrupt', m);
        else this.log.add('interrupt-outside-clock', { state: this.state });
        return;
      case 'agentSpeaking':
      case 'speakerEvent': {
        // Shape is logged raw (P1a item 3). If it reads as "agent stopped" during the greeting, start the clock.
        const s = JSON.stringify(m).toLowerCase();
        if (this.state === 'greeting' && this.plan.mode === 'public' && /"(off|stop|stopped|end|ended|false)"/.test(s)) {
          this.greetingDone('speaker-event');
        }
        return;
      }
      default:
        return;
    }
  }

  private freeze(src: 'dtmf' | 'interrupt', m: Record<string, unknown>) {
    const k = this.round;
    this.state = 'frozen';
    const lastSent = [...this.sent].reverse().find(s => s.round === k && s.price !== null);
    this.log.add('freeze', { round: k, src, lastSentPrice: lastSent?.price ?? null,
      utteranceUntilInterrupt: m.utteranceUntilInterrupt ?? null, durationUntilInterruptMs: m.durationUntilInterruptMs ?? null });
    this.later(() => this.endRound(k, 'bid'), src === 'dtmf' ? 300 : 0);
  }

  dispose() {
    for (const h of this.timers) this.timers_.clear(h);
    this.timers.clear();
    this.state = 'ended';
  }
}
