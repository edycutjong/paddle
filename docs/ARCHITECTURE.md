# Architecture

How Paddle works, for someone who wants to read the code. Every claim points at a file or a test. Measured figures and
what they do not cover are in the [README](../README.md#-engineering-rigor) and [`evidence/METHOD.md`](../evidence/METHOD.md).

## The one idea

The auctioneer's price falls on a clock. The caller wins by cutting in. They pay **the last price they fully heard**,
which is a number the server can compute and a recording can check. So the barge-in is not a feature of the demo, it is
the thing being tested on every call.

Two decisions follow from it:

1. **The clock is code.** The server owns the lot, the price, the increments and SOLD (`src/session.ts`). The language
   model writes patter and in-character answers only; it never sees the clock price and never sets one.
2. **Price comes from what played, not from when the server heard you.** ConversationRelay reports what had been
   spoken when the caller cut in; the resolver (`src/heard.ts`) maps that onto the tokens the server sent.

## Components

```mermaid
flowchart LR
    subgraph Caller
      P[Phone]
      B[Browser: Voice JS SDK<br/>/judge]
    end
    subgraph Twilio
      V[Voice + number]
      CR[ConversationRelay<br/>STT, TTS, interrupt]
      REC[Dual-channel<br/>recordings]
    end
    subgraph Fly["Fly.io iad: one always-on machine"]
      HTTP["/voice /token /admin<br/>signed webhook"]
      WS["/relay WebSocket<br/>session.ts state machine"]
      HEARD[heard.ts resolver]
      GUARD[guard/: numeral, sale, schema]
      ABUSE[abuse.ts limits and kill switch]
      DB[(SQLite: callers, calls, rounds, events)]
      PAGES["/ board, /evidence, /relay-log, /about, /pitch"]
    end
    LLM[Groq gpt-oss-20b<br/>Qwen fallback]

    P --> V --> HTTP
    B --> V
    HTTP -->|TwiML| CR
    CR <-->|text tokens, interrupt, tokensPlayed, dtmf| WS
    WS --> HEARD
    WS --> DB
    WS -->|ask, one deadline| LLM --> GUARD --> WS
    ABUSE --- HTTP
    ABUSE --- WS
    WS -->|start recording| REC
    DB --> PAGES
```

| Piece | Job | File |
|---|---|---|
| `/voice` webhook | validates Twilio's signature, answers with `<Connect><ConversationRelay>` and `<Failover>` | `src/twiml.ts`, `src/signature.ts` |
| `/relay` WebSocket | one session per call; the handshake is validated at upgrade; drives the state machine | `src/server.ts` (handshake), `src/relay.ts`, `src/session.ts` |
| State machine | lot intro → falling clock → bid → hammer → next lot, plus freeze for questions, no-bid recovery, room sale, reconnect | `src/session.ts` |
| Heard-price resolver | `utteranceUntilInterrupt` against the tokens sent; ties go to the caller | `src/heard.ts` |
| Bid matcher | "mine" from the speech prompt (`src/bid.ts`); a keypad key once the clock runs (`src/session.ts`) | `src/bid.ts`, `src/session.ts` |
| Model lane | one deadline per ask, a per-call budget, Groq then Qwen | `src/llm.ts` |
| Guards | reject digits, number words and sale phrases in model output; factual answers must cite a card slot | `src/guard/`, `src/llm.ts` (grounding) |
| Abuse controls | per-caller, concurrency and minute limits, balance floor, kill switch, capped `/token` | `src/abuse.ts` |
| Store | calls, callers (hashed), rounds (a hammer is a `rounds` row with outcome `sold_*`), events | `src/store.ts` |
| Recording | starts the dual-channel recording as soon as the socket is up | `src/recording.ts` |

## One lot, step by step

1. Twilio posts to `/voice`; the signature is checked; the response is `<ConversationRelay>` TwiML with the speech
   attributes in `relayAttributes` (`src/twiml.ts`).
2. Twilio opens `/relay`; ConversationRelay speaks the TwiML welcome greeting. On `setup` the server starts the recording. When the greeting has finished (an `agentSpeaking: off` event, or a 14 s fallback timer) it sends the lot card (`greetingDone` in `src/session.ts`).
3. For each price the server sends one `text` token marked `interruptible` (except the opening or step phrase after a 6 s no-bid ceiling; see the README). It sends the next price only after
   `tokensPlayed` says the previous one played (a logged timer covers a missing report).
4. The caller says "mine" or presses a key. ConversationRelay sends `interrupt` with `utteranceUntilInterrupt` and
   `durationUntilInterruptMs`. The resolver computes the last price fully heard from the utterance, matched against the tokens
   sent and `tokensPlayed`; the duration is stored with each sale, not used to price it. If the caller cut in inside the next
   price, that is a tie and it is billed at the lower price (the caller's favour).
5. The server sends the SOLD line as a token that is **not** interruptible and records the hammer in the same step.
6. Questions freeze the clock; the model answers from the catalogue card; the clock resumes at exactly the frozen price.

## Failure paths

| Failure | What happens | Test |
|---|---|---|
| Model slow, looping or off-script | one deadline per ask; a code template speaks instead | `test/guard.test.ts` |
| Model says a number | rejected before it is spoken | `test/guard.test.ts` |
| Caller coughs or says something that is not a bid | "No bid heard", the clock resumes | `test/session.test.ts`, `test/bid.test.ts` |
| Line drops mid-clock | nothing advances while the socket is down; on reconnect the clock re-anchors at the last price heard | `test/session.test.ts` |
| A late `tokensPlayed` | cannot charge more than the caller heard | `test/session.test.ts` |
| STT or TTS outage | `<Failover>` is configured in the TwiML | `test/twiml.test.ts` |
| Someone pumps the public number | limits, balance floor and kill switch | `test/abuse.test.ts` |

## What is not covered

No figure here comes from a real phone or a human voice. See [README honest limits](../README.md#honest-limits-9).
