import type { Timers } from '../src/relay.ts';

/** Deterministic timers: advance(ms) runs everything due, in order. */
export function fakeTimers() {
  let now = 0; let id = 0; const q = new Map<number, { at: number; fn: () => void }>();
  const t: Timers & { advance(ms: number): void } = {
    now: () => now,
    set: (fn, ms) => { q.set(++id, { at: now + ms, fn }); return id; },
    clear: h => { q.delete(h as number); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        q.delete(due[0]); now = due[1].at; due[1].fn();
      }
      now = end;
    },
  };
  return t;
}

/** Let pending promise callbacks run. */
export const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
