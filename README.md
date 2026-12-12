<div align="center">
  <img src="docs/assets/icon-animated.svg" width="144" height="144" alt="Paddle mark: a bidder's paddle whose face is the saleroom clock, stopped on a red sold dot">
  <h1>Paddle 🔨</h1>
  <p><em>A phone auction you win by interrupting. The price falls, you shout "mine!", and you pay the last price you fully heard.</em></p>

  <img src="docs/assets/readme-hero-animated.svg" alt="Paddle — a phone auction you win by interrupting: the price clock counts down and you pay the last price you fully heard. You shout Mine! and the bulb jumps back to 180, the last price you heard. Every lower price goes dark." width="100%">

  <br/>

  [![Call the saleroom](https://img.shields.io/badge/📞_Call-+1_(405)_864--4630-F4A93C?style=for-the-badge)](tel:+14058644630)
  [![Live Saleroom](https://img.shields.io/badge/🚀_Live-Saleroom-12291F?style=for-the-badge)](https://paddle.edycu.dev/)
  [![Judge page: call from your browser](https://img.shields.io/badge/🎙️_Judge-Call_from_the_browser-2C4639?style=for-the-badge)](https://paddle.edycu.dev/judge)
  [![Landing page](https://img.shields.io/badge/🏛️_Landing-Page-B8462E?style=for-the-badge)](https://paddle.edycu.dev/about)
  [![Pitch deck](https://img.shields.io/badge/📊_Pitch-Deck-f59e0b?style=for-the-badge)](https://paddle.edycu.dev/pitch)
  [![Architecture](https://img.shields.io/badge/🗺️_Architecture-Diagram-5B7F6B?style=for-the-badge)](https://paddle.edycu.dev/architecture.html)
  [![Demo video](https://img.shields.io/badge/▶_Demo-Video_(2:50)-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://youtu.be/dfzGd-xPqw8)
  [![Write-up on dev.to](https://img.shields.io/badge/✍️_Write--up-dev.to-0A0A0A?style=for-the-badge&logo=devdotto&logoColor=white)](https://dev.to/edycutjong/what-did-the-caller-actually-hear-pricing-a-phone-auction-on-conversationrelay-interrupts-1p4i)
  [![Launch post on X](https://img.shields.io/badge/Launch_post-on_X-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/edycutjong/status/2131714486910509485)
  [![Devpost submission](https://img.shields.io/badge/Devpost-Submission-003E54?style=for-the-badge&logo=devpost&logoColor=white)](https://devpost.com/software/paddle-zifj7t)
  [![Built for Twilio](https://img.shields.io/badge/Twilio-Voice_AI_Hackathon-f22f46?style=for-the-badge)](https://twilio.devpost.com/)

  <br/>

  ![Twilio ConversationRelay](https://img.shields.io/badge/Twilio-ConversationRelay-f22f46?style=flat&logo=twilio&logoColor=white)
  ![Node.js](https://img.shields.io/badge/Node.js_22-339933?style=flat&logo=node.js&logoColor=white)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
  ![SQLite](https://img.shields.io/badge/SQLite-003B57?style=flat&logo=sqlite&logoColor=white)
  ![Fly.io](https://img.shields.io/badge/Fly.io-iad-8b5cf6?style=flat)
  [![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)
  [![CI](https://github.com/edycutjong/paddle/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/paddle/actions/workflows/ci.yml)
  [![Release](https://img.shields.io/github/v/release/edycutjong/paddle?sort=semver)](https://github.com/edycutjong/paddle/releases/latest)

</div>

---

**Call it:** dial **+1 (405) 864-4630**, (the PSTN path has not yet been verified from a handset, see limit 1), or open [the browser call page](https://paddle.edycu.dev/judge) (no phone and no US number needed). Judges: step-by-step in [TESTING.md](TESTING.md).
An AI auctioneer chants a falling price. Say **"mine!"** (or press any keypad key once the clock is running) and the lot is yours at the last price you fully heard.
Cut in inside a price and the tie goes to you, at that lower price.

> **Status:** live at https://paddle.edycu.dev (the same app is also served at `paddle-saleroom.fly.dev`, the origin Twilio's webhooks are signed against). Three Met Open Access lots a day. Every figure in the *Measured on real calls* table comes from real recorded calls; how each was measured and what it does not cover is in [evidence/METHOD.md](evidence/METHOD.md).

## 📸 See it in Action

<div align="center">
  <img src="docs/assets/readme-broll.gif" alt="Replay of a recorded test call: the price falls 300, 260, 220, 180; the caller says Mine; 140 had already been sent but none of it played, so the dial walks back and the lot is sold at 180, the last price heard." width="100%">
  <p><sub>Replay of lot 1 of recorded test call …e69d1e (synthetic caller). The server had sent 140, but none of it had played, so the hammer fell at 180. Dial from the server session log, waves from Twilio's 2-channel recording.</sub></p>
</div>

| Page | What it shows |
|---|---|
| [`/`](https://paddle.edycu.dev/) | The SOLD board: today's hammers, the paddle record, and the evidence strip |
| [`/judge`](https://paddle.edycu.dev/judge) | The number, plus a browser call button with a live clock and a keypad |
| [`/relay-log`](https://paddle.edycu.dev/relay-log) | The ConversationRelay messages of a live call, as they cross the WebSocket |
| [`/evidence`](https://paddle.edycu.dev/evidence) | The measured tables below, rendered from `evidence/` |
| [`/about`](https://paddle.edycu.dev/about) | The project page: one recorded sale (lot 1 of call …e69d1e) replayed with its audio, dial and wire log in sync |
| [`/pitch`](https://paddle.edycu.dev/pitch) | The 10-slide pitch deck (arrow keys or swipe; `N` for speaker notes) |

Live screenshots of a two-caller run on the deployed build are in [`evidence/p1d/`](evidence/p1d/) (`judge-A-clock.png`, `judge-A-sold.png`, `live-board-two-lines.png`).

## 💡 The Problem & Solution

### The Problem
Voice AI that only takes turns feels like a form read aloud. The hard part of a real conversation is the part where someone cuts in: the agent must stop mid-word, know exactly what the caller heard, and act on it. Most demos hide that moment.

### The Solution
An auction turns the interruption into the whole product. The price falls on a clock, the caller wins by cutting in, and **the price they pay depends on exactly which words they heard before they did.** That makes the barge-in checkable: the price is a number, the audio is recorded, and the two either agree or they don't.

Two rules keep it honest:

- **The price clock is deterministic code.** The server owns the lot, the price, the increments and SOLD. The language model writes the auctioneer's patter and in-character answers only, and its output is checked in code before it is spoken (no digits or number words, no sale announcements, factual answers must cite a card slot).
- **You pay the last price you fully heard.** It is computed from ConversationRelay's `utteranceUntilInterrupt` against the tokens the server sent. Ties and ambiguity resolve in the caller's favour and are logged.

## 🏗️ Architecture & Tech Stack

<a href="https://paddle.edycu.dev/architecture.html" title="Open the full-size architecture page"><img src="docs/assets/architecture.png" alt="Paddle architecture: the caller (browser via Voice JS SDK, or phone, not yet verified) reaches Twilio ConversationRelay; the Node server on Fly.io resolves the heard price in code from the interrupt report and tokensPlayed, sells, and records the hammer in SQLite; the language model only writes patter behind a guard; recordings are checked offline with Whisper: 0 overcharges, 68/68 exact plus 1 tie, 69 sales, 32 calls." width="100%"></a>

<sub>Click the diagram for the full-size, zoomable version at <a href="https://paddle.edycu.dev/architecture.html">paddle.edycu.dev/architecture.html</a>.</sub>

The server boxes name their source files; the full write-up is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

<details>
<summary><b>Call sequence (Mermaid)</b>: one lot, from the call to the hammer</summary>

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller (phone or browser)
    participant T as Twilio (ConversationRelay)
    participant S as Paddle server (Node + ws, Fly iad)
    participant L as LLM (Groq, Qwen fallback)
    participant D as SQLite (paddle record)

    C->>T: call the number / Voice SDK call
    T->>S: POST /voice (signed webhook)
    S-->>T: TwiML &lt;Connect&gt;&lt;ConversationRelay&gt; (+ &lt;Failover&gt;)
    T->>S: WebSocket /relay: setup
    S->>T: Recordings API: start dual-channel recording
    loop each price on the clock
        S->>T: text token "Now at two twenty" (interruptible)
        T-->>C: speech (TTS)
        T->>S: tokensPlayed (what actually played)
    end
    C->>T: "mine!" (speech) or a keypad key
    T->>S: interrupt {utteranceUntilInterrupt, durationUntilInterruptMs} + prompt "mine"
    S->>S: heard-price resolver: last price fully heard (ties to the caller)
    S->>D: record the hammer under the caller's hash
    S->>T: text token "Sold at two twenty." (not interruptible)
    opt questions, haggling, silence
        S->>L: ask (one 4 s deadline, 20 asks per call)
        L-->>S: patter, checked in code before it is spoken
    end
```

</details>

| Layer | Choice |
|---|---|
| Voice | Twilio ConversationRelay over WebSocket: Deepgram `nova-3-general` speech recognition, ConversationRelay's default text-to-speech, explicit `<Failover>` (Google TTS + STT) |
| Server | Node 22 + `ws` + `twilio`, TypeScript run directly by Node (type stripping), no build step; one always-on Fly.io machine in `iad`, `min_machines_running = 1` |
| State | SQLite (`node:sqlite`, WAL) on a Fly volume: calls, callers, rounds, hammers |
| Language model | `openai/gpt-oss-20b` on Groq, `qwen3.8-flash` as fallback; patter and answers only |
| Catalogue | 30 CC0 objects from The Met's Open Access collection, three a day, same three for everyone on a given day |
| Pages | Plain HTML + JS, strict CSP, no third-party request (fonts, Voice SDK and Met images are served from the app) |

## 🏆 Twilio Integration

Track 2, the Voice-First NPC. The auctioneer is the NPC; the room, the paddle and the clock are the game.

| ConversationRelay feature | How Paddle uses it | Code |
|---|---|---|
| `<ConversationRelay>` TwiML + WebSocket | `/voice` answers with signed-webhook validation; `/relay` validates the handshake too | `src/twiml.ts`, `src/signature.ts`, `src/relay.ts` |
| Text tokens with `interruptible` / `preemptible` | each price is one `text` token, interruptible except the phrase that restarts the clock after a freeze reaches the 6 s ceiling, i.e. speech that never stops (the next step down, or the opening price if none had played); the outcome and close lines are not interruptible | `src/session.ts` (`say`) |
| `interrupt` → `utteranceUntilInterrupt` (`durationUntilInterruptMs` stored with each sale) | the heard-price resolver | `src/heard.ts`, `src/session.ts` |
| `tokensPlayed` / `speaker-events` | the clock sends the next price once `tokensPlayed` reports the previous one played (a logged `pace-fallback` timer covers a missing report), and a bid is charged the price that actually played (a bid with no interrupt, such as a key press before `tokensPlayed` reports, uses a timing estimate) | `src/session.ts` |
| `interruptSensitivity`, `hints`, `partialPrompts`, `reportInputDuringAgentSpeech` | "mine" is caught while the agent is speaking | `src/twiml.ts` (`relayAttributes`) |
| `dtmfDetection` | any keypad key is a bid once the clock is running | `src/session.ts`, `src/bid.ts` |
| `turnDetection`, `speechTimeout`, `includeInPrompt: turn-state` | turn handling for questions to the auctioneer | `src/twiml.ts` |
| `applicationReconnect` | a dropped line suspends the clock; on reconnect it re-anchors at the last price heard | `src/session.ts` |
| Recordings REST API (dual channel) | started once the socket is up; the recordings are the ground truth for the numbers | `src/recording.ts` |
| Voice JS SDK + access token | the browser call button, via a capped `/token` endpoint | `src/server.ts`, `public/call.js` |

## 📊 Engineering Rigor

**170 tests** (`npm test`, no network) and a clean `tsc --noEmit`; 17 of those tests replay recorded real-call fixtures offline through the session state machine (also `npm run replay`).

### Measured on real calls

32 recorded calls on the deployed server, 2026-12-05. **Caller: synthetic voices (macOS `say`) through the Twilio Voice JS SDK. No phone network, no human voice.** Ground truth is Whisper's transcript of the agent channel of Twilio's dual-channel recording, not a human listener. Full definitions: [evidence/METHOD.md](evidence/METHOD.md). Raw data: [`evidence/summary.json`](evidence/summary.json), [`evidence/summary-final-matcher.json`](evidence/summary-final-matcher.json), `evidence/p1b/`.

| What | Result | n | Scope |
|---|---|---|---|
| Hammer price equals the last price fully heard | 68 / 68 exact, plus 1 genuine tie billed to the caller; 0 overcharges; Wilson 95 % lower bound 94.7 % | 69 sales | all 32 calls |
| False SOLD on non-bid sounds (cough, "uh-huh", "hmm", questions, background talk) | 0 / 33; Wilson 95 % upper bound 10.4 % | 33 trials | final bid matcher only (14 calls). The earlier matcher had 3 / 40 and was fixed |
| Caller starts speaking → agent audio stops | p50 **530 ms**, p95 852 ms | 57 bids | all 32 calls (final matcher: p50 530 ms, n = 27) |
| Caller starts speaking → SOLD line starts | p50 1.5 s, p95 1.81 s | 29 sales | final matcher only |
| End of a caller question → agent answer starts | p50 1.26 s, p95 2.23 s | 15 questions | all 32 calls |
| LLM request → first streamed token | p50 289.5 ms, p95 461 ms | 56 asks | all 32 calls |

Read the stop latency as it is: half a second between the caller's first sound and the agent going quiet. The product is built around it, because a spoken bid is charged from what played, not from when the caller spoke.

### Attacks defeated

| Control | Why it is load-bearing | Test |
|---|---|---|
| Webhook and WebSocket signature validation | nobody else can start a session or feed the clock | `test/signature.test.ts:8`, `:19` |
| Numeral guard on every model line | rejects digits, currency signs, English number words and ordinals before a line is spoken, so prices reach the caller only through code-spelled slots | `test/guard.test.ts:6`, `:34` |
| Sale guard | a model line that matches the sale-phrase list is rejected and a code template speaks instead; only code issues SOLD | `test/guard.test.ts:42` |
| Per-call model budget and one deadline per ask | a slow or looping model cannot stall the clock | `test/guard.test.ts:51`, `:87` |
| Factual answers must come from the card | no invented provenance; rules questions get the fixed rules line from code | `test/guard.test.ts:112`, `test/session.test.ts:474` |
| Haggling and prompt injection | refused, no sale, the clock resumes at the frozen price | `test/session.test.ts:159` |
| Line drop mid-clock | nothing advances while the socket is down; the room never buys from an absent caller | `test/session.test.ts:412`, `:429`, `:449` |
| A late `tokensPlayed` | cannot charge a higher price than the one the caller heard | `test/session.test.ts:497`, `:565` |
| Per-caller, concurrency, minute and `/token` limits; balance floor; kill switch | a public number can be pumped for cost | `test/abuse.test.ts:27`–`:125` |

### Honest limits (9)

1. Every accuracy and latency figure uses synthetic voices over the Voice SDK path: **no PSTN hop and no human voice**. A REST call from the account's number to itself was rejected with error 21216 (captured in `evidence/p4/self-dial-21216.json`), so the number itself has not been exercised end to end by this project; the same `/voice` webhook was exercised through browser calls.
2. Heard-price truth is Whisper's transcript, not a human listener's.
3. The false-SOLD bound is 0 / 33 with an upper 95 % bound of 10.4 %, on the final matcher only. It is not a claim of zero.
4. 32 calls on eight releases while defects found on them were fixed; the per-release split is in `evidence/p1b/report.json`.
5. One Fly machine, one region (`iad`); one bench laptop; all calls on one day.
6. The numeral guard covers digits and English number words on an en-US session. It is not a general defence against a model saying a price.
7. The spoken greeting and rules lines say "press any key"; the code accepts a key only once the clock is running (a key during the greeting is ignored and during the intro it is refused). Those lines are part of the measured product and have not been changed.
8. Guard state held in memory (the `/token` counters, judge-bucket marks, kill switch) resets when the server is redeployed. Calls, concurrency and minute budgets are in SQLite and survive.
9. No external playtesters yet.

## 🚀 Getting Started

### Prerequisites
Node ≥ 22.18, a Twilio account with a Voice number and a TwiML App, and a public `https` URL for the webhook (the deployed app uses Fly.io; `ngrok` works for a trial).

### Installation
```sh
npm ci
cp /dev/null .env   # then set the variables below; never commit this file
node --env-file=.env src/server.ts
```

| Variable | Purpose |
|---|---|
| `PUBLIC_BASE_URL` (required) | the `https` URL Twilio reaches; used to validate signatures |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (required) | webhook validation, recordings, balance watch |
| `PADDLE_SECRET` (required) | hashes callers; the server stores no phone number |
| `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWIML_APP_SID` | the browser call button |
| `PUBLIC_PHONE` | the number shown on `/judge` and `/api/config` |
| `GROQ_API_KEY`, `QWEN_API_KEY` | the language model lanes (without them, code-written templates speak) |
| `DATA_DIR` | where SQLite lives (default `./var`) |
| `GUARD_*`, `HOUSE_CLOSED`, `ADMIN_TOKEN` | abuse limits, kill switch, admin routes |

Point the number's voice webhook at `POST <PUBLIC_BASE_URL>/voice`. [`scripts/setup_twilio.py`](scripts/setup_twilio.py) shows the Twilio-side setup used for the deployed app.

## 🧪 Testing & CI

```sh
npm test            # 170 tests, node --test, no network
npm run typecheck   # tsc --noEmit
npm run replay      # 17 real-call fixtures through the state machine, language model stubbed
python3 scripts/bench.py   # recompute evidence/summary.json from the committed CSVs
```

```sh
npm run ci          # npm audit (prod deps, high) + typecheck + tests
npm run e2e         # Playwright, desktop + mobile, against a running server (E2E_BASE_URL, default http://localhost:8080)
npm run lighthouse  # Lighthouse CI on /, /judge, /about, /evidence (lighthouserc.json)
```

**CI/CD: six stages** ([`ci.yml`](.github/workflows/ci.yml)), on every push and pull request:

| Stage | What runs | Gate |
|---|---|---|
| 1 · Quality | `tsc --noEmit` + the full test suite, Node 22 and 24 | must pass |
| 2 · Security | `npm audit` (production deps, high+), license check (no GPL/AGPL in production), TruffleHog verified-secret scan over full history | must pass |
| 3 · Build | the production image (the Dockerfile Fly builds) boots, and `/healthz` reports this commit | must pass |
| 4 · E2E | Playwright on that image, desktop and mobile: every page 200, no console errors, no cookies, no third-party requests, no horizontal overflow, 404 page | must pass |
| 5 · Performance | Lighthouse CI on the image | accessibility ≥ 0.9 must pass; performance, SEO, best practices advisory |
| 6 · Deploy gate | `main` only: every live page answers 200 on both hosts, and the live version is compared with the commit | must pass |

Stage 6 verifies; it does not deploy. Production deploys are manual (`fly deploy --build-arg GIT_SHA=$(git rev-parse --short HEAD)`) so that no push can restart the server during a judge's call. Alongside: [`codeql.yml`](.github/workflows/codeql.yml) (JavaScript/TypeScript SAST), [`gitleaks.yml`](.github/workflows/gitleaks.yml) (secret scan, full history), Dependabot ([`dependabot.yml`](.github/dependabot.yml)), and [`release.yml`](.github/workflows/release.yml): **automatic semantic versioning** from Conventional Commits (`fix:` → patch, `feat:` → minor, `!`/`BREAKING CHANGE` → major) that tags `vX.Y.Z` and publishes a [GitHub Release](https://github.com/edycutjong/paddle/releases). Repository settings: Dependabot alerts and security updates, secret scanning with push protection, private vulnerability reporting.

## 📁 Project Structure

```
src/
  server.ts      HTTP + WebSocket entry, routes, guard wiring
  twiml.ts       the <ConversationRelay> TwiML and its attributes
  relay.ts       ConversationRelay socket handling
  session.ts     the state machine: lot, clock, bid, hammer, recovery lines
  heard.ts       the heard-price resolver
  bid.ts         the bid matcher ("mine", keypad)
  llm.ts         model lanes, deadline, budget
  guard/         numeral, sale and schema guards on model output
  abuse.ts       rate limits, minute budgets, balance floor, kill switch
  store.ts       SQLite: calls, callers, rounds, hammers
  recording.ts   starts the dual-channel recording
  signature.ts   webhook and WebSocket signature validation
  (plus config, catalogue, pages, sessionlog, words: see src/)
public/          the board, /judge, /call, /evidence, /relay-log
evidence/        measured data and METHOD.md
e2e/             Playwright page checks (CI stage 4)
scripts/         bench harness, measurement and offline replay
test/            170 tests and recorded-call fixtures
```

## 📽️ Demo Materials

- **Devpost submission:** https://devpost.com/software/paddle-zifj7t
- **Demo video (2:50):** https://youtu.be/dfzGd-xPqw8: one real ConversationRelay call from 0:00, scripted test caller, labelled on screen
- **Live:** https://paddle.edycu.dev · call from the browser: https://paddle.edycu.dev/judge · or dial +1 (405) 864-4630 (handset path not yet verified, see limit 1)
- **Landing page:** https://paddle.edycu.dev/about · **pitch deck:** https://paddle.edycu.dev/pitch
- **Write-up (dev.to):** [What did the caller actually hear? Pricing a phone auction on ConversationRelay interrupts](https://dev.to/edycutjong/what-did-the-caller-actually-hear-pricing-a-phone-auction-on-conversationrelay-interrupts-1p4i)
- **Launch post on X (22 s clip):** https://x.com/edycutjong/status/2131714486910509485
- **Evidence:** https://paddle.edycu.dev/evidence · [evidence/METHOD.md](evidence/METHOD.md) · the film's own call: [evidence/p6/](evidence/p6/)

## 📄 License

MIT — see [LICENSE](LICENSE).

## 🙏 Acknowledgments

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/) on Twilio ConversationRelay and the Voice JS SDK. Lot images and catalogue text: [The Metropolitan Museum of Art Open Access](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access) (CC0). Speech recognition by Deepgram and speech synthesis through ConversationRelay; patter by `gpt-oss-20b` on Groq with Qwen as fallback.
