// One caller's auction on one ConversationRelay socket: the P1b state machine.
//
//   GREETING → INTRO → CLOCK ⇄ { FROZEN → HAMMER | ANSWER → CLOCK | no bid → CLOCK } | ROOM SALE → next lot … → CLOSING → END
//
// Code owns every price: the clock spells them (words.ts), the resolver decides which one the caller fully heard
// (heard.ts), the bid matcher decides whether they bid (bid.ts). The language model only writes colour and one-sentence
// answers, and the clock never waits for it. Every token sent is logged with its price (or null), so every hammer
// price can be recomputed from the log and checked against the dual-channel recording.
import { clockPhrase, priceWords, paddleWords, norm } from './words.ts';
import { resolve, noInterruptPrice, type Heard } from './heard.ts';
import { checkBid, isFiller, isYes, isRulesQuestion, CONFIRM_MS, RULES_LINE } from './bid.ts';
import type { RoundPlan } from './catalogue.ts';
import type { Auctioneer, AskInput } from './llm.ts';
import type { Intent, Slot } from './guard/schema.ts';
import type { SessionLog } from './sessionlog.ts';
import { realTimers, type Outbound, type Timers } from './relay.ts';

export const TIMING = {
  /** Send the next clock phrase anyway if CR never confirms the previous one played (P1a: p90 2.26 s per step). */
  playedFallbackMs: 4500,
  /** Longer lines (intro, hammer, close) wait longer for their tokensPlayed. */
  lineFallbackMs: 9000,
  /** Start the first lot this long after setup if no agentSpeaking:off ends the greeting. */
  greetingFallbackMs: 14000,
  /** FROZEN: "No bid heard" after this long with no caller speech in progress. */
  noBidMs: 1200,
  /** FROZEN never lasts longer than this from the interrupt, whatever the speech state says (speech that never stops must not stall a lot). */
  frozenCeilingMs: 6000,
  /** A keypad press or a gap prompt waits this long for CR's `interrupt` before the no-interrupt rule prices it. */
  waitInterruptMs: 300,
  /** After the last phrase above the room's reserve has played, the caller gets this long before the room buys. */
  roomGraceMs: 1000,
  /** The intro waits this long for the model's colour before the estimate line goes out. */
  introColourMs: 2500,
  /** Gavel sample length (assets/gavel: two knocks). */
  gavelMs: 1400,
  /** The call cap: closing line at 3:45. */
  capMs: 225000,
};
export type Timing = typeof TIMING;

type State = 'greeting' | 'intro' | 'clock' | 'frozen' | 'answer' | 'hammer' | 'closing' | 'ended';

export interface SentRow {
  seq: number; price: number | null; text: string; t: number; kind: string; played?: boolean; playedAt?: number;
  /** Sent interruptible: an interrupt can cut it. An uncuttable phrase keeps playing through one. */
  cuttable?: boolean;
  /** Cut by an interrupt before it played (CR drops queued audio), or never transmitted (no open socket): never part
   *  of what the caller heard. */
  dropped?: boolean;
  /** Estimated end of this phrase's audio, queue included (generous: 0.33 s/word against a measured 0.21). */
  estEnd?: number;
  /** false = the socket was not open, nothing left the process. */
  delivered?: boolean;
}

export interface RoundOutcome {
  lotNo: number; objectId: number; day: string; teaching: boolean;
  outcome: 'sold_caller' | 'sold_room' | 'abandoned';
  hammerPrice: number | null; roomPrice: number; heardText: string | null; durationUntilInterruptMs: number | null;
  rule: string | null; ambiguous: boolean; bidChannel: string | null; bidText: string | null; sentPrice: number | null;
  sentLog: SentRow[]; tRoundStart: number; tInterrupt: number | null; tBid: number | null; tSold: number | null;
}

export interface SessionDeps {
  out: Outbound;
  log: SessionLog;
  llm: Auctioneer;
  rounds: RoundPlan[];
  paddleNo: number;
  /** Lots this caller had won before this call. */
  lotsWonBefore: number;
  gavelUrl: string | null;
  timers?: Timers;
  timing?: Partial<Timing>;
  onRound?: (r: RoundOutcome) => void;
  onEvent?: (kind: string, detail: Record<string, unknown>) => void;
  onEnd?: (reason: string, summary: { lots: number; won: number }) => void;
}

/** A resolver result, or the no-interrupt / frozen-price rules that stand in for it. */
type HeardAt = Omit<Heard, 'rule'> & { rule: Heard['rule'] | 'frozen' | 'no-interrupt' };

interface Round {
  k: number; plan: RoundPlan; idx: number; sent: SentRow[]; tStart: number;
  frozenPrice: number | null; heard: HeardAt | null;
  interrupt: { t: number; text: string; durMs: number | null } | null; sentPrice: number | null;
  /** What CR says the CLOCK had spoken when it froze (never an answer line cut later); '' for a keypad/gap freeze. */
  clockText: string;
  done: boolean; graceTimer: unknown;
}

const pw = priceWords;
const lowerFirst = (x: string) => (/^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x);
/** Rough spoken length of a line (P1a: a 7-word clock phrase plays p50 1.47 s ≈ 0.21 s/word; 0.33 s/word is generous). */
export const estSpeechMs = (text: string) => 250 + 330 * text.trim().split(/\s+/).filter(Boolean).length;
const spokenDate = (d: string) => d.replace(/\bca\.\s*/g, 'circa ').replace(/[–—-]/g, ' to ').replace(/\s+/g, ' ').trim();

export const LINES = {
  card: (k: number, p: RoundPlan) => {
    const o = p.lot.obj;
    return `Lot ${pw(k + 1)}. ${o.title}${o.maker ? `, by ${o.maker}` : ''}${o.place ? `, ${o.place}` : ''}, ${spokenDate(o.date)}. `;
  },
  teaching: 'This first lot is a practice lot: the room only bids at the very last price. ',
  estimate: (p: RoundPlan) => `Game value, ${pw(p.lot.estLow)} to ${pw(p.lot.estHigh)}. `,
  still: (x: number) => `Still at ${pw(x)}, who will take it? `,
  /** After the 6 s ceiling (speech that never stops: a TV, a talker, an echo) the clock steps DOWN, so a noisy lot still
   *  ends (P1b real call D: repeating "Still at X" was cut every time and the clock never moved). */
  noBidStep: (x: number, first: boolean) => `No bid heard. ${first ? 'Shout the word, or press any key. ' : ''}Now at ${pw(x)}, who will take it? `,
  noBid: (x: number, first: boolean) => `No bid heard. ${first ? 'Shout the word, or press any key. ' : ''}Still at ${pw(x)}, who will take it? `,
  clean: (x: number, paddle: number) => `Sold, at ${pw(x)}, to paddle ${paddleWords(paddle)}. `,
  tie: (x: number, paddle: number) => `You came in on ${pw(x)}. Ties go to the bidder. Sold at ${pw(x)}, paddle ${paddleWords(paddle)}. `,
  room: (x: number, who: string) => `Nothing from the telephone? ${who} takes it at ${pw(x)}. `,
  notStarted: "The clock hasn't started yet. Wait for a price you like. ",
  leaveAsk: 'Leaving the saleroom? Say yes to go, or stay for the clock. ',
  stay: (x: number) => `Then we carry on. Still at ${pw(x)}, who will take it? `,
  failover: "The line's a little crackly: press any key to bid. ",
  rules: RULES_LINE + ' ',
  lineBack: (x: number) => `Sorry, the line dropped. Still at ${pw(x)}, who will take it? `,
  close: (paddle: number, won: number, time: boolean) =>
    `${time ? "We're out of time. " : ''}That's the saleroom for today, paddle ${paddleWords(paddle)}. ` +
    `${won ? `You bought ${won === 1 ? 'one lot' : `${pw(won)} lots`} today. ` : ''}Tomorrow's lots open at nine, Eastern. Goodbye. `,
};

export class Session {
  state: State = 'greeting';
  private d: SessionDeps;
  private t: Timing;
  private tm: Timers;
  private timers = new Set<unknown>();
  private seq = 0;
  private r: Round | null = null;
  private pending: { seq: number; text: string; kind: string; t: number; round: number } | null = null;
  private clientSpeaking = false;
  private partialOpen = false;
  private quietTimer: unknown = null;
  private ceilingTimer: unknown = null;
  private candidateTimer: unknown = null;
  private waitTimer: unknown = null;
  private buffered: { kind: 'dtmf' | 'prompt'; m: Record<string, unknown>; t: number } | null = null;
  private askId = 0;
  private askCtl: AbortController | null = null;
  /** When the audio already queued at ConversationRelay should have finished (estimate; reset on interrupt). */
  private audioFreeAt = 0;
  private noBidSaid = false;
  /** Hold the no-bid window while a question to the caller is still playing. */
  private quietHold = false;
  private leaveAsked = false;
  private capHit = false;
  private wonThisCall = 0;
  private lastSale: { price: number; heardText: string } | null = null;
  private providerProfile: string | null = null;
  private failoverSaid = false;
  private capTimer: unknown = null;
  /** Set while the WebSocket is down (applicationReconnect): nothing can reach the caller, so nothing may advance. */
  private suspended: { at: number; state: State } | null = null;
  /** Estimated end of the last UNCUTTABLE line: an interrupt cannot shorten it, so pacing must not forget it. */
  private uncutFreeAt = 0;
  readonly outcomes: RoundOutcome[] = [];

  constructor(deps: SessionDeps) {
    this.d = deps;
    this.t = { ...TIMING, ...(deps.timing || {}) };
    this.tm = deps.timers || realTimers;
  }

  // ---------------------------------------------------------------- plumbing
  private now() { return this.tm.now(); }
  private later(fn: () => void, ms: number): unknown {
    const h = this.tm.set(() => {
      this.timers.delete(h);
      // A throw inside a timer would be an uncaught exception: the process, and every live call, would go with it.
      try { fn(); } catch (e) { this.d.log.add('session-error', { where: 'timer', error: String((e as Error)?.stack || e).slice(0, 400) }); }
    }, Math.max(0, ms));
    this.timers.add(h);
    return h;
  }
  private cancel(h: unknown) { if (h) { this.tm.clear(h); this.timers.delete(h); } }
  /** A new model ask supersedes (and aborts) any still in flight. */
  private newAsk(): { id: number; signal: AbortSignal } {
    this.askCtl?.abort(); this.askCtl = new AbortController();
    return { id: ++this.askId, signal: this.askCtl.signal };
  }
  /** Nobody will hear the ask in flight any more: drop its delivery and stop its network stream. */
  private dropAsk() { this.askId++; this.askCtl?.abort(); this.askCtl = null; }
  private ev(kind: string, detail: Record<string, unknown>) { this.d.log.add('ev-' + kind, detail); this.d.onEvent?.(kind, detail); }

  /** Send one text token. `gate` = wait for its tokensPlayed before `onPlayed(kind)` runs. */
  private say(text: string, o: { price?: number | null; interruptible?: boolean; kind: string; gate?: boolean }): SentRow {
    const interruptible = o.interruptible ?? true;
    const delivered = this.d.out.send({ type: 'text', token: text, last: true, interruptible, preemptible: false }) !== false;
    this.d.log.add('out-text', { round: this.r?.k ?? null, seq: this.seq, price: o.price ?? null, text, kind: o.kind, interruptible,
      ...(delivered ? {} : { delivered: false }) });
    const s: SentRow = { seq: this.seq++, price: o.price ?? null, text, t: this.now(), kind: o.kind, cuttable: interruptible };
    if (!delivered) { s.delivered = false; s.dropped = true; } // a phrase that never left the process was never heard
    this.audioFreeAt = Math.max(this.now(), this.audioFreeAt) + estSpeechMs(text);
    s.estEnd = this.audioFreeAt;
    if (!interruptible) this.uncutFreeAt = this.audioFreeAt;
    this.r?.sent.push(s);
    if (o.gate) {
      const p = { seq: s.seq, text, kind: o.kind, t: s.t, round: this.r?.k ?? -1 };
      this.pending = p;
      // Fall back only once the queued audio should have finished, plus a margin: a long intro ahead of a clock phrase
      // must not make the clock queue behind the caller's ear (real call A, P1b).
      const margin = o.kind === 'clock' ? this.t.playedFallbackMs : this.t.lineFallbackMs;
      const ms = Math.max(0, this.audioFreeAt - this.now()) + margin - (o.kind === 'clock' ? estSpeechMs(text) : 0);
      this.later(() => {
        if (this.pending === p) { this.d.log.add('pace-fallback', { seq: p.seq, kind: p.kind }); this.pending = null; this.played(p.kind, p.round); }
      }, ms);
    }
    return s;
  }

  // ---------------------------------------------------------------- lifecycle
  begin() {
    this.later(() => this.greetingDone('fallback-timer'), this.t.greetingFallbackMs);
    this.capTimer = this.later(() => this.timeUp(), this.t.capMs);
  }

  private greetingDone(src: string) {
    if (this.state !== 'greeting') return;
    this.d.log.add('greeting-done', { src });
    this.startLot(0);
  }

  private startLot(k: number) {
    if (this.state === 'closing' || this.state === 'ended') return;
    if (this.capHit) return this.close('time');
    const plan = this.d.rounds[k];
    if (!plan) return this.close('complete');
    this.r = { k, plan, idx: 0, sent: [], tStart: this.now(), frozenPrice: null, heard: null, interrupt: null, sentPrice: null,
      clockText: '', done: false, graceTimer: null };
    this.state = 'intro';
    this.leaveAsked = false;
    this.d.log.add('round-start', { round: k, lotNo: plan.lot.lotNo, objectId: plan.lot.obj.id, ladder: plan.ladder,
      roomPrice: plan.roomPrice, teaching: plan.teaching });
    this.say(LINES.card(k, plan) + (plan.teaching ? LINES.teaching : ''), { kind: 'card' });
    const { id, signal } = this.newAsk();
    let open = true;
    const finish = () => {
      if (!open) return;
      open = false;
      if (this.state === 'intro' && this.r?.k === k && this.askId === id) this.say(LINES.estimate(plan), { kind: 'estimate', gate: true });
    };
    this.later(finish, this.t.introColourMs);
    void this.d.llm.ask(this.askInput('intro', plan), () => true, s => {
      if (open && this.state === 'intro' && this.r?.k === k && this.askId === id) this.say(s + ' ', { kind: 'colour' });
    }, signal).then(res => { this.llmEvents(res.events, 'intro'); finish(); }, () => finish());
  }

  private askInput(mode: 'intro' | 'frozen', plan: RoundPlan, callerText?: string): AskInput {
    const o = plan.lot.obj;
    const medium = lowerFirst(o.medium.split(';')[0].replace(/^[A-Za-z ]+:\s*/, ''));
    // "Various materials" (the Met's medium for the music boxes) is no fact at all: real call G03-r03's intro said "a
    // delicate various materials music box". No slot, so the model cannot cite it and the template says so.
    const slots: Partial<Record<Slot, string>> = { title: o.title, maker: o.maker, date: spokenDate(o.date), place: o.place,
      medium: /^various\b/i.test(medium) ? '' : medium, credit: o.credit,
      estimate: `${pw(plan.lot.estLow)} to ${pw(plan.lot.estHigh)}` };
    return { mode, title: o.title, category: o.category, slots, callerText };
  }

  private llmEvents(events: { kind: string; detail: Record<string, unknown> }[], where: string) {
    for (const e of events) this.ev(e.kind, { where, ...e.detail });
  }

  private played(kind: string, round: number) {
    if (round !== (this.r?.k ?? -1) && kind !== 'close') return;
    switch (kind) {
      case 'estimate': if (this.state === 'intro') this.startClock(); return;
      case 'clock': if (this.state === 'clock') this.tick(); return;
      case 'hammer': return this.gavel();
      case 'room': return this.later(() => this.startLot((this.r?.k ?? 0) + 1), 600);
      case 'close': return this.end();
      case 'leave-ask':
        this.quietHold = false;
        if (this.state !== 'frozen') return;
        this.armCeiling();
        return this.armQuiet();
    }
  }

  private onTokensPlayed(value: string) {
    const p = this.pending;
    // Mark the matching row played (feeds the no-interrupt rule), whether or not it gates anything.
    const v = norm(value);
    if (!v) return;
    const row = [...(this.r?.sent || [])].reverse().find(s => !s.played && norm(s.text).endsWith(v));
    if (row) { row.played = true; row.playedAt = this.now(); }
    if (!p || !norm(p.text).endsWith(v)) return;
    this.pending = null;
    this.d.log.add('phrase-played', { seq: p.seq, kind: p.kind, sinceSendMs: Math.round((this.now() - p.t) * 10) / 10 });
    this.played(p.kind, p.round);
  }

  // ---------------------------------------------------------------- the clock
  private startClock(uncuttable = false) {
    const r = this.r!;
    this.state = 'clock';
    r.idx = 0;
    this.d.log.add('clock-start', { round: r.k, start: r.plan.ladder[0], uncuttable });
    this.tick(uncuttable);
  }

  private tick(uncuttable = false) {
    const r = this.r!;
    if (this.state !== 'clock' || r.done) return;
    const next = r.plan.ladder[r.idx];
    if (next === undefined || next < r.plan.roomPrice) {
      // The last price above the room's reserve has played: the caller gets a short grace, then the room buys.
      if (!r.graceTimer) r.graceTimer = this.later(() => this.roomSale(), this.t.roomGraceMs);
      return;
    }
    r.idx++;
    this.say(clockPhrase(next), { price: next, kind: 'clock', gate: true, interruptible: !uncuttable });
  }

  private resumeAt(x: number | null, line: (x: number) => string, interruptible = true) {
    const r = this.r!;
    this.clearWait();
    if (x === null) return this.startClock();
    this.state = 'clock';
    r.frozenPrice = null; r.heard = null; r.interrupt = null;
    const i = r.plan.ladder.indexOf(x);
    r.idx = i >= 0 ? i + 1 : r.idx;
    this.say(line(x), { price: x, kind: 'clock', gate: true, interruptible });
  }

  /** The lowest price this round's caller has heard IN FULL (a clock phrase CR confirmed played, never one cut).
   *  At a sale (`by` = the bid's time) a phrase whose generous, queue-aware estimated end is already past also counts:
   *  its tokensPlayed can arrive a few ms after the bid, and the late confirmation must not charge the higher price. */
  private lowestPlayed(by = Infinity): number | null {
    const heard = (x: SentRow) => (x.played && (x.playedAt ?? 0) <= by) || (by !== Infinity && !x.played && (x.estEnd ?? Infinity) <= by);
    const ps = (this.r?.sent || []).filter(x => heard(x) && !x.dropped && x.price !== null && x.kind === 'clock')
      .map(x => x.price!);
    return ps.length ? Math.min(...ps) : null;
  }

  // ---------------------------------------------------------------- inbound
  onMessage(m: Record<string, unknown>) {
    this.d.log.add('in-' + String(m.type), { msg: m });
    switch (m.type) {
      case 'info': return this.onInfo(m);
      case 'interrupt': return this.onInterrupt(m);
      case 'prompt': return this.onPrompt(m);
      case 'dtmf': return this.onDtmf(m);
      case 'error': return this.ev('error', { description: String(m.description ?? '').slice(0, 200) });
    }
  }

  private onInfo(m: Record<string, unknown>) {
    if (m.name === 'agentSpeaking' && m.value === 'off' && this.state === 'greeting') return this.greetingDone('agent-speaking-off');
    if (m.name === 'tokensPlayed' && typeof m.value === 'string') return this.onTokensPlayed(m.value);
    if (m.name === 'clientSpeaking') {
      this.clientSpeaking = m.value === 'on';
      if (this.state === 'frozen') this.armQuiet();
      return;
    }
    if (m.name === 'configUpdated' && m.value && typeof m.value === 'object') {
      const lang = (m.value as Record<string, unknown>).language as Record<string, unknown> | undefined;
      if (!lang) return;
      const prof = `${lang.ttsProvider ?? '?'}/${lang.transcriptionProvider ?? '?'}`;
      if (this.providerProfile === null) { this.providerProfile = prof; return; }
      if (prof !== this.providerProfile) {
        this.ev('failover', { from: this.providerProfile, to: prof });
        this.providerProfile = prof;
        if (!this.failoverSaid) { this.failoverSaid = true; this.say(LINES.failover, { kind: 'failover' }); }
      }
    }
  }

  private onInterrupt(m: Record<string, unknown>) {
    // CR stops playback and drops queued tokens on an interrupt, except an uncuttable line, which plays on.
    this.audioFreeAt = Math.max(this.now(), this.uncutFreeAt);
    const text = String(m.utteranceUntilInterrupt ?? '');
    const durMs = typeof m.durationUntilInterruptMs === 'number' ? m.durationUntilInterruptMs : null;
    if (this.state === 'clock' || this.state === 'answer' || this.state === 'intro') return this.freeze({ text, durMs });
    // The caller cut "Leaving the saleroom?" short: its tokensPlayed will never come, so open the reply window now
    // instead of waiting out the 9 s line fallback in silence.
    if (this.state === 'frozen' && this.pending?.kind === 'leave-ask') {
      const p = this.pending; this.pending = null;
      this.d.log.add('leave-ask-cut', { seq: p.seq });
      return this.played(p.kind, p.round);
    }
    this.d.log.add('interrupt-ignored', { state: this.state });
  }

  /** The clock stops: resolve the heard price from what the server sent and what CR says was spoken. */
  /** The FROZEN ceiling. A bid-shaped partial still in its confirmation window is never cut off by it: the ceiling waits
   *  for the candidate to sell or turn out to be a question (else a "mine" at 5.6 s lost the lot to the room). */
  private armCeiling(ms = this.t.frozenCeilingMs) {
    this.cancel(this.ceilingTimer);
    this.ceilingTimer = this.later(() => {
      this.ceilingTimer = null;
      if (this.candidateTimer) { this.d.log.add('ceiling-waits-for-bid'); return this.armCeiling(CONFIRM_MS + 50); }
      this.d.log.add('frozen-ceiling'); this.noBid('ceiling');
    }, ms);
  }

  /** `cap`: a price the caller is already owed (the ceiling's base at the floor); the no-interrupt rule may lower it,
   *  never raise it. */
  private freeze(src: { text: string; durMs: number | null } | { onset: number; why: string }, cap?: number) {
    const r = this.r;
    if (!r) return;
    const wasIntro = this.state === 'intro';
    const wasAnswer = this.state === 'answer';
    this.pending = null;
    this.cancel(this.waitTimer); this.waitTimer = null;
    this.cancel(r.graceTimer); r.graceTimer = null;
    this.dropAsk(); // drop any answer still streaming
    const lastSent = [...r.sent].reverse().find(s => s.price !== null);
    let heard: HeardAt;
    if ('text' in src) {
      heard = resolve(r.sent.filter(x => !x.dropped), src.text);
      // An interrupt during an answer or recovery line never moves the price: it stays where the clock froze.
      if (wasAnswer && r.frozenPrice !== null) heard = { ...heard, price: r.frozenPrice, rule: 'frozen', ambiguous: false };
      r.interrupt = { t: this.now(), text: src.text, durMs: src.durMs };
      if (!wasAnswer || r.frozenPrice === null) {
        // Evidence for a dispute: CR's words if they were the clock's; if the utterance aligned from an answer or recovery
        // line (the answer and "Still at X" are queued together), the clock phrase the price was taken from.
        const from = r.sent.find(x => x.seq === heard.alignedFrom);
        const matched = r.sent.find(x => x.seq === heard.matchedSeq);
        r.clockText = from && from.price !== null ? src.text : (matched?.text.trim() ?? '');
      }
    } else {
      const ni = noInterruptPrice(r.sent.filter(x => !x.dropped), src.onset);
      const capped = cap !== undefined && (ni.price === null || ni.price > cap);
      heard = { price: capped ? cap! : ni.price, rule: 'no-interrupt', ambiguous: true, matchedSeq: ni.seq, alignedFrom: null, alignedWords: 0, partialLast: false };
      if (capped) this.d.log.add('no-interrupt-capped', { ni: ni.price, cap });
      r.interrupt = { t: this.now(), text: '', durMs: null };
      if (!wasAnswer || r.frozenPrice === null) r.clockText = '';
      this.d.log.add('no-interrupt', { why: src.why, by: ni.by, price: ni.price });
    }
    // Everything sent after the phrase being heard, and not confirmed played, was dropped by the interrupt (P1b real
    // call D: a phrase sent in the same instant the interrupt arrived later counted as "heard").
    // Only a CR interrupt cuts audio: a freeze on a prompt or keypad with no interrupt drops nothing (the phrase in
    // flight keeps playing and counts once CR confirms it played).
    const cutFrom = heard.matchedSeq ?? -1;
    if ('text' in src) for (const x of r.sent) if (x.seq > cutFrom && !x.played && x.price !== null && x.cuttable !== false) x.dropped = true;
    if (!wasAnswer || r.frozenPrice === null) r.sentPrice = lastSent?.price ?? null;
    r.frozenPrice = wasIntro ? null : heard.price;
    r.heard = heard;
    this.state = 'frozen';
    this.ev('interrupt', { round: r.k, utterance: r.interrupt.text, durMs: r.interrupt.durMs, heardPrice: heard.price, rule: heard.rule,
      ambiguous: heard.ambiguous, sentPrice: r.sentPrice, from: wasIntro ? 'intro' : wasAnswer ? 'answer' : 'clock' });
    this.armCeiling();
    this.armQuiet();
    const b = this.buffered; this.buffered = null;
    if (b?.kind === 'dtmf') this.sell('dtmf', String(b.m.digit ?? ''), b.t);
    else if (b?.kind === 'prompt') this.onPrompt(b.m, true);
  }

  private speechInProgress() { return this.clientSpeaking || this.partialOpen; }

  private armQuiet() {
    this.cancel(this.quietTimer); this.quietTimer = null;
    if (this.quietHold || this.state !== 'frozen' || this.speechInProgress() || this.candidateTimer) return;
    this.quietTimer = this.later(() => { this.quietTimer = null; this.noBid('quiet'); }, this.t.noBidMs);
  }

  private clearWait() {
    this.quietHold = false;
    for (const h of [this.quietTimer, this.ceilingTimer, this.candidateTimer, this.waitTimer]) this.cancel(h);
    this.quietTimer = this.ceilingTimer = this.candidateTimer = this.waitTimer = null;
  }

  private onPrompt(m: Record<string, unknown>, replay = false) {
    const text = String(m.voicePrompt ?? '');
    const last = m.last === true || m.turnState === 'end';
    const t = this.now();
    if (!replay) this.partialOpen = !last;
    switch (this.state) {
      case 'clock': {
        // Caller speech with no interrupt yet (a gap between phrases, or the prompt beat the interrupt).
        if (!this.buffered) {
          this.buffered = { kind: 'prompt', m, t };
          this.waitTimer = this.later(() => { this.waitTimer = null; if (this.state === 'clock') this.freeze({ onset: t, why: 'prompt' }); }, this.t.waitInterruptMs);
        } else if (this.buffered.kind === 'prompt') this.buffered = { kind: 'prompt', m, t: this.buffered.t };
        return;
      }
      case 'intro':
        if (last && checkBid(text) === 'bid') this.say(LINES.notStarted, { kind: 'not-started' });
        return;
      case 'frozen': case 'answer': {
        const chk = checkBid(text);
        this.cancel(this.candidateTimer); this.candidateTimer = null;
        if (chk === 'bid') {
          if (last) return this.sell('voice', text, t);
          // Confirm it stays short: no longer partial within CONFIRM_MS (the price is already fixed). The no-bid timer
          // must not fire on a bid it is waiting to confirm.
          this.cancel(this.quietTimer); this.quietTimer = null;
          this.candidateTimer = this.later(() => { this.candidateTimer = null; this.sell('voice', text, t); }, CONFIRM_MS);
          return;
        }
        if (this.state === 'answer' || !last) { this.armQuiet(); return; }
        // A final, non-bid prompt while frozen.
        if (this.leaveAsked) {
          if (isYes(text)) return this.close('leave');
          this.leaveAsked = false;
          return this.resumeAt(this.r!.frozenPrice, LINES.stay);
        }
        if (isFiller(text)) return this.noBid('filler');
        return this.answer(text);
      }
      default:
        this.d.log.add('prompt-ignored', { state: this.state });
    }
  }

  private onDtmf(m: Record<string, unknown>) {
    const t = this.now();
    const digit = String(m.digit ?? '');
    switch (this.state) {
      case 'clock':
        // P1a: a keypad press raises `interrupt` 2–3 ms later; wait up to 300 ms for it, else the no-interrupt rule.
        this.buffered = { kind: 'dtmf', m, t };
        this.cancel(this.waitTimer);
        this.waitTimer = this.later(() => { this.waitTimer = null; if (this.state === 'clock') this.freeze({ onset: t, why: 'dtmf' }); }, this.t.waitInterruptMs);
        return;
      case 'frozen': case 'answer': return this.sell('dtmf', digit, t);
      case 'intro': this.say(LINES.notStarted, { kind: 'not-started' }); return;
      default: this.d.log.add('dtmf-ignored', { state: this.state });
    }
  }

  // ---------------------------------------------------------------- outcomes
  private noBid(why: string) {
    if (this.state !== 'frozen' && this.state !== 'answer') return;
    const r = this.r!;
    this.d.log.add('no-bid', { why, price: r.frozenPrice });
    // No price heard yet (speech from the round's start). After a ceiling the opening price is uncuttable too, or
    // speech that never stops cuts it at 0 ms every 6 s (P1b real call D3 lot 2: 58 s with no price heard).
    // If a price did play in full before the freeze (an uncuttable opening price), the ceiling steps from it instead
    // (real call D4: the clock restarted at the same 300 once, a wasted 6.5 s).
    if (r.frozenPrice === null && why === 'ceiling' && this.lowestPlayed() !== null) r.frozenPrice = this.lowestPlayed();
    if (r.frozenPrice === null) { this.clearWait(); return this.startClock(why === 'ceiling'); }
    const first = !this.noBidSaid; this.noBidSaid = true;
    if (why === 'ceiling') {
      // Step from the lowest price heard in full: an uncuttable step phrase may have played after the freeze.
      const base = Math.min(r.frozenPrice, this.lowestPlayed() ?? r.frozenPrice);
      const i = r.plan.ladder.indexOf(base);
      const next = r.plan.ladder[i + 1];
      if (next === undefined || next < r.plan.roomPrice) {
        // Nothing lower to offer the caller: the room buys at the frozen price.
        this.clearWait(); this.state = 'clock';
        return this.roomSale(base);
      }
      // Speech that never stops cuts every phrase at 0 ms (P1b real call D2: four ceilings, the price re-froze each
      // time). So the step phrase is NOT interruptible: the caller hears the new price in full and the ladder moves.
      // A bid during it still arrives as a prompt and is priced by the no-interrupt rule.
      return this.resumeAt(next, x => LINES.noBidStep(x, first), false);
    }
    // Never back UP: an uncuttable step phrase can finish playing after a no-interrupt freeze, and the caller heard it.
    this.resumeAt(Math.min(r.frozenPrice, this.lowestPlayed() ?? r.frozenPrice), x => LINES.noBid(x, first));
  }

  private sell(channel: 'voice' | 'dtmf', bidText: string, tBid: number) {
    const r = this.r!;
    if (r.done) return this.d.log.add('bid-after-terminal', { channel });
    if (r.frozenPrice === null) {
      // Bid before any price in this round (during the intro).
      this.clearWait();
      this.say(LINES.notStarted, { kind: 'not-started' });
      return this.startClock();
    }
    this.clearWait();
    this.dropAsk();
    r.done = true;
    this.state = 'hammer';
    // A2: the last price heard in full at the moment of the bid. An uncuttable step phrase can finish playing after a
    // freeze, so the caller may have heard a lower price than the one frozen: they pay the lower.
    const lp = this.lowestPlayed(tBid);
    const price = lp !== null && lp < r.frozenPrice! ? lp : r.frozenPrice!;
    if (price !== r.frozenPrice) this.d.log.add('price-lowered-to-played', { frozen: r.frozenPrice, played: price });
    const tie = r.heard?.rule === 'A2+tie' && price === r.frozenPrice;
    this.say(tie ? LINES.tie(price, this.d.paddleNo) : LINES.clean(price, this.d.paddleNo), { interruptible: false, kind: 'hammer', gate: true });
    this.wonThisCall++;
    this.lastSale = { price, heardText: price === r.frozenPrice ? r.clockText : '' };
    this.finishRound('sold_caller', price, { channel, bidText, tBid });
  }

  private roomSale(at?: number) {
    const r = this.r!;
    r.graceTimer = null;
    if (this.state !== 'clock' || r.done) return;
    if (this.buffered) {
      // A keypad press or speech is still waiting for its interrupt (real call X01: the room bought 200 ms after the
      // caller's keypad press in the grace gap). The caller's input is settled first; the room only buys if it was no bid.
      const b = this.buffered;
      this.d.log.add('grace-bid-first', { kind: b.kind });
      return this.freeze({ onset: b.t, why: b.kind }, at);
    }
    const last = [...r.sent].reverse().find(s => s.price !== null && !s.dropped);
    const price = at ?? last?.price ?? r.plan.ladder[0];
    r.done = true;
    this.state = 'hammer';
    this.say(LINES.room(price, r.plan.roomBidder), { interruptible: false, kind: 'room', gate: true });
    this.finishRound('sold_room', price, null);
  }

  private finishRound(outcome: RoundOutcome['outcome'], price: number | null, bid: { channel: string; bidText: string; tBid: number } | null) {
    const r = this.r!;
    const o: RoundOutcome = {
      lotNo: r.plan.lot.lotNo, objectId: r.plan.lot.obj.id, day: r.plan.lot.day, teaching: r.plan.teaching, outcome,
      hammerPrice: price, roomPrice: r.plan.roomPrice, heardText: r.interrupt?.text ?? null,
      durationUntilInterruptMs: r.interrupt?.durMs ?? null, rule: outcome === 'sold_caller' ? r.heard?.rule ?? null : null,
      ambiguous: outcome === 'sold_caller' ? Boolean(r.heard?.ambiguous) : false, bidChannel: bid?.channel ?? null,
      bidText: bid?.bidText ?? null, sentPrice: outcome === 'sold_caller' ? r.sentPrice : null,
      sentLog: r.sent.map(s => ({ ...s })), tRoundStart: r.tStart, tInterrupt: r.interrupt?.t ?? null, tBid: bid?.tBid ?? null,
      tSold: outcome === 'abandoned' ? null : this.now(),
    };
    this.outcomes.push(o);
    this.d.log.add('round-outcome', { ...o, sentLog: undefined });
    try { this.d.onRound?.(o); } catch (e) { this.ev('error', { where: 'onRound', error: String(e).slice(0, 200) }); }
  }

  private gavel() {
    if (this.d.gavelUrl) {
      this.d.out.send({ type: 'play', source: this.d.gavelUrl, loop: 1, preemptible: false, interruptible: false });
      this.d.log.add('out-play', { source: this.d.gavelUrl });
    }
    this.later(() => this.startLot((this.r?.k ?? 0) + 1), this.d.gavelUrl ? this.t.gavelMs : 300);
  }

  /** A question, haggle, dispute or chatter while frozen: one guarded sentence, then "Still at <frozen price>". */
  private answer(text: string) {
    const r = this.r!;
    this.cancel(this.quietTimer); this.quietTimer = null;
    if (isRulesQuestion(text)) {
      // The rules are code: the one line a caller must get exactly right is never paraphrased by a model.
      this.d.log.add('answer', { intent: 'question', provider: 'code-rules', ttftMs: 0, firstSentenceMs: 0, sentences: 1 });
      this.say(LINES.rules, { kind: 'answer' });
      return this.resumeAt(r.frozenPrice, LINES.still);
    }
    this.state = 'answer';
    const { id, signal } = this.newAsk();
    const live = () => this.state === 'answer' && this.askId === id;
    let spoke = false;
    void this.d.llm.ask({ ...this.askInput('frozen', r.plan, text), saleContext: this.wonThisCall > 0 },
      intent => intent !== 'leave' && intent !== 'unclear',
      s => { if (live()) { spoke = true; this.say(s + ' ', { kind: 'answer' }); } },
      signal,
    ).then(res => {
      this.llmEvents(res.events, 'answer');
      this.d.log.add('answer', { intent: res.intent, provider: res.provider, ttftMs: res.ttftMs, firstSentenceMs: res.firstSentenceMs, sentences: res.sentences.length });
      if (!live()) return;
      if (res.intent === 'leave') {
        this.leaveAsked = true;
        this.state = 'frozen';
        // The reply window opens when the question has PLAYED (real call E: the 1.2 s timer ran from the send and
        // "No bid heard" cut in before the caller could answer).
        this.quietHold = true;
        this.say(LINES.leaveAsk, { kind: 'leave-ask', gate: true });
        this.cancel(this.ceilingTimer); this.ceilingTimer = null;
        return;
      }
      if (res.intent === 'dispute' && this.lastSale) {
        // Code-owned evidence: CR's record of what the CLOCK had spoken when it froze, else the price the log settled at.
        this.say(this.lastSale.heardText ? `The house log shows the clock had said: ${this.lastSale.heardText.replace(/[\s.,;:?!]+$/, '')}. `
          : `The house log has your last sale at ${pw(this.lastSale.price)}. `, { kind: 'evidence' });
      }
      if (!spoke) { this.state = 'frozen'; return this.noBid('unclear'); }
      this.resumeAt(r.frozenPrice, LINES.still);
    }, () => { if (live()) { this.state = 'frozen'; this.noBid('llm-error'); } });
  }

  // ---------------------------------------------------------------- endings
  private timeUp() {
    this.capHit = true;
    this.d.log.add('cap');
    if (this.state === 'hammer' || this.state === 'closing' || this.state === 'ended') return;
    this.abandon('cap');
    this.close('time');
  }

  private abandon(why: string) {
    const r = this.r;
    if (!r || r.done || this.state === 'greeting') return;
    r.done = true;
    this.d.log.add('abandon', { why });
    this.finishRound('abandoned', null, null);
  }

  close(reason: 'complete' | 'time' | 'leave') {
    if (this.state === 'closing' || this.state === 'ended') return;
    if (reason !== 'complete') this.abandon(reason);
    this.clearWait();
    this.state = 'closing';
    this.endReason = reason;
    this.say(LINES.close(this.d.paddleNo, this.wonThisCall, reason === 'time'), { interruptible: false, kind: 'close', gate: true });
  }
  private endReason = 'complete';

  private end() {
    if (this.state === 'ended') return;
    const summary = { lots: this.outcomes.filter(o => o.outcome !== 'abandoned').length, won: this.wonThisCall };
    this.later(() => {
      this.d.out.send({ type: 'end', handoffData: JSON.stringify({ ...summary, reason: this.endReason }) });
      this.d.log.add('out-end', { reason: this.endReason, ...summary });
      this.state = 'ended';
      this.d.onEnd?.(this.endReason, summary);
    }, 400);
  }

  // ---------------------------------------------------------------- the line drops (applicationReconnect)
  /** The WebSocket dropped and ConversationRelay may reconnect. Nothing sent now reaches the caller, so the clock, the
   *  room's grace, the ceiling and every pacing timer stop: the room never buys a lot while the caller is off the line.
   *  Only the call cap keeps running (the call is still billed). */
  suspend() {
    if (this.suspended || this.state === 'ended') return;
    this.suspended = { at: this.now(), state: this.state };
    this.d.log.add('suspend', { state: this.state });
    for (const h of [...this.timers]) if (h !== this.capTimer) this.cancel(h);
    this.quietTimer = this.ceilingTimer = this.candidateTimer = this.waitTimer = null;
    if (this.r) this.r.graceTimer = null;
    this.pending = null;
    this.buffered = null;
    this.dropAsk(); // a model sentence still streaming would land in a dead socket
  }

  /** The same call reconnected. The caller is re-anchored on a price they heard before the drop, never a lower phrase
   *  sent into the dead socket and never a higher one than they heard. */
  resume() {
    const s = this.suspended;
    if (!s) return;
    this.suspended = null;
    this.d.log.add('resume', { state: this.state, downMs: Math.round(this.now() - s.at) });
    this.audioFreeAt = this.uncutFreeAt = this.now();
    this.clientSpeaking = this.partialOpen = false;
    this.leaveAsked = false;
    const r = this.r;
    switch (this.state) {
      // The call ended while the line was down (the cap): its `end` went nowhere, so say it again or the caller is
      // left on a silent, billed line.
      case 'ended': this.d.out.send({ type: 'end', handoffData: JSON.stringify({ reason: this.endReason }) }); return;
      case 'greeting': return this.greetingDone('reconnect');
      case 'closing': return this.end();
      case 'hammer': return this.startLot((r?.k ?? 0) + 1);
      case 'intro': return this.startLot(r?.k ?? 0);
    }
    if (!r || r.done) return this.startLot((r?.k ?? -1) + 1);
    // clock / frozen / answer: the last price confirmed played, or timed as heard, before the drop.
    const live = r.sent.filter(x => !x.dropped);
    const heard = noInterruptPrice(live, s.at);
    const price = this.state === 'clock' ? heard.price : (r.frozenPrice ?? heard.price);
    for (const x of r.sent) if (x.price !== null && !x.played && x.seq > (heard.seq ?? -1) && x.price !== price) x.dropped = true;
    this.clearWait();
    if (price === null) return this.startClock();
    this.resumeAt(price, LINES.lineBack);
  }

  /** The socket closed for good: an open round is abandoned, timers stop. */
  dispose(reason = 'socket-closed') {
    if (this.state !== 'ended' && this.state !== 'closing') this.abandon(reason);
    this.dropAsk();
    for (const h of this.timers) this.tm.clear(h);
    this.timers.clear();
    if (this.state !== 'ended') { this.state = 'ended'; this.d.onEnd?.(reason, { lots: this.outcomes.filter(o => o.outcome !== 'abandoned').length, won: this.wonThisCall }); }
  }
}
