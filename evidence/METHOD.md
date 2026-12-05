# How paddle's numbers are measured

Every latency, price-accuracy and false-SOLD figure in `evidence/p1b/` comes from a real Twilio call to the deployed
server. The agent evals (`evidence/p1b/evals-*.json`) are separate runs against the model APIs. The pipeline:

1. `scripts/measure/p1b_report.py` reads each call's session log, its dual-channel recording (fetched from Twilio,
   kept out of git) and Whisper's word timestamps. It writes `evidence/p1b/report.json` and three CSVs. Re-running it
   needs the recordings from Twilio. All 32 recording SIDs were still retrievable on 2026-12-05 (`scripts/measure/check_recordings.py` → `p1b/recordings-check.json`).
2. `python3 scripts/bench.py` recomputes the aggregates from the committed CSVs and writes `evidence/summary.json`
   (all calls) or, with `--min-release 9`, `evidence/summary-final-matcher.json` (only the build with the final bid
   matcher). It fails if a README number tagged `<!--bench:KEY-->` differs from its recomputation. The README carries
   no tagged numbers yet.
3. `python3 scripts/verify_offline.py` replays 17 fixtures derived from real-call session logs
   (`test/fixtures/sessions/`) through the session state machine, with the language model stubbed and timers faked.
   It needs Node but no network, and checks each hammer price, outcome and resolver rule.

## What a test call is

- **Caller:** the Twilio Voice JS SDK in headless Chrome (`scripts/bench/client.html`, driven by Puppeteer),
  registered as `client:paddle-bench`. It dials a TwiML App whose voice URL is the same `/voice` webhook the phone
  number uses. Each call is a real ConversationRelay call (CR's speech recognition: Deepgram nova-3; CR's
  text-to-speech, the CR default: ElevenLabs; our WebSocket server on Fly `iad`). **There is no PSTN hop**, and every latency is
  measured on Twilio's dual-channel recording, so neither the phone network nor the browser's WebRTC leg is included.
- **Voices:** synthetic clips made with macOS `say` (Samantha, Daniel, Karen) by `scripts/bench/make_clips.py`, plus a
  synthesised cough (band-passed noise bursts). **No human voice is in any P1b measurement.**
- **Driver:** `scripts/bench/scenario.ts` polls the server's own session log (`/admin/session`) and fires a clip or a
  keypad digit at a stated point (for example 1.1 s after the 3rd clock phrase of lot 2 was sent). Each scenario is a
  JSON file in `scripts/bench/scenarios/` and is copied next to its call as `scenario.json`, with the server row that
  triggered each step and the bench host's wall-clock time when it fired.
- **Lots:** every measured call used `catalogue=demo`: the fixed demo lots in `data/demo-seed.json`. Public callers
  get the daily catalogue instead.
- **Bench-only parameters** are accepted only from the bench client identity (`src/server.ts`): `catalogue=demo`,
  `teach`, `llm=bad` (an invalid model key, to test the fallback), `cap=<s>` (a shorter call cap, so the cap path costs
  60 s, not 3:45), `profile` and `script=probe`. Allow-listed callers (`DEMO_CALLERS`) also get the demo lots.

## What is recorded per call (`evidence/p1b/calls/<call>/`)

| File | Content |
|---|---|
| `session.json` | every WebSocket message in and out, state changes, the round plan and each outcome, with server clock and wall clock. Phone-number patterns are redacted before a row is written (`src/sessionlog.ts`). Every measured call came from a browser client identity, so no phone number was involved. Account, app and API-key SIDs are masked on export; call, recording and session SIDs are kept. |
| `call.json`, `recordings.json` | the Twilio call and recording resources (duration, price, status, recording SID). |
| `whisper-agent.json` | Groq `whisper-large-v3` word timestamps on the agent channel of the recording. |
| `scenario.json` | the scenario and when each step fired. |

Directory names are scenario names. `A`, `C-old` and `D-old-c6` are earlier runs of A-core, C-llm-down and
D-background-cap on older builds. The audio itself stays out of git: Twilio stores each recording under the SID in
`recordings.json`. One exception: an 11.1 s excerpt of call A-core, played on `/about` and `/pitch` (`public/site/lot1-e69d1e.mp3`).

## Definitions

- **Heard-price truth (Whisper's, not a human listener's).** For each caller sale: the last price sent in that lot that
  Whisper transcribed as a complete number (words, digits, or "$2.80" form) between the first clock phrase and 250 ms
  after the hammer line was sent. The server's hammer price is **exact** when it equals this. Error in clock steps =
  (hammer − truth) / step, where step is the lot's first ladder gap. **Overcharge** = error > 0.
- **Boundary prices and ties.** Whisper completes a word that an interrupt cut off. On call T04, ConversationRelay
  reported the interrupt 526 ms into "Now at two twenty" (`durationUntilInterruptMs`, with `tokensPlayed` "Now at two
  "), yet Whisper wrote `at $220,000.` (30.38–30.78 s in `T04/whisper-agent.json`). So a price whose Whisper word ends
  within 150 ms of the end of its agent audio segment counts as a *boundary* price. The plain truth above keeps it.
  A sale the server flagged `A2+tie` is a **genuine tie** only when:
  - its truth is a boundary price,
  - the last price the audio carried on after is one clock step above the hammer, and
  - the cut phrase began that next price.

  Such a sale is **correct** (`tie_ok`) when the hammer is that half-heard next price, and it is left out of the
  exact count. `A2+tie` on a sale at the plain truth is the false-tie label from an earlier resolver build, since fixed (right price,
  wrong flag), and it counts as exact. **Correct** = exact or `tie_ok`.
- **Clock alignment.** Server time maps onto the recording by one constant offset per call. The offset is fitted
  between every `agentSpeaking:on` event and the nearest agent-channel audio onset (energy VAD), over 4 iterations
  that drop pairs more than 400 ms from the running median.
- **Stop latency.** Caller-clip onset (energy VAD, caller channel) → end of the agent audio segment playing at that
  onset. The headline uses bid clips where the agent was speaking at the onset.
- **Mine capture.** Caller-clip onset → the first prompt message (partial or final) containing "mine" that reaches the
  server.
- **Bid → SOLD.** Caller-clip onset → onset of the first agent audio after the server sent the hammer line. It
  includes the bid matcher's confirmation: the sale is issued on the final transcript, or after at most 600 ms if
  none arrives.
- **Turn gap.** End of a caller question (VAD) → next agent audio onset.
- **False SOLD.** A non-bid clip followed by a caller sale before the next fired step (or within 8 s if it was the
  last step). Non-bid clips: cough, "uh-huh", "hmm", "mind", questions, questions containing "mine", and 24 s of
  background talk.
- **LLM TTFT.** Request sent → first streamed content token, logged by the server for each answer on a call.
- **Release.** The Fly release that served a call, from release creation times (`p1b/fly-releases.json`; matched by
  time, since the release list carries no commit). From commit a1f5dd7 on, the plan row also logs the commit
  (`version`). That applies to D2-background, T01–T04, D3-long-background, X01, X02 and D4-talk-from-start.

Percentiles interpolate linearly between closest ranks. Intervals are Wilson 95 %.

## Which numbers to quote

`summary.json` covers all 32 calls on eight releases, including the old bid matcher's 3 false SOLDs (all on release 8).
`summary-final-matcher.json` covers only releases ≥ 9, the builds that ship the final bid matcher. A claim about the
current build should quote the second, and name its n.

## Limits, stated plainly

- Synthetic voices over the browser path: no PSTN, no human voice, no accents, no room noise beyond the scripted clips.
- Truth is Whisper's transcript of the agent channel, not a human listener's.
- Demo lots only; one Fly region (`iad`) and one Fly machine (`p1b/fly-machines.json`); one bench laptop (macOS, headless Chrome). All calls
  were made on 2026-12-05 (UTC).
- Eight releases served these calls while defects found on them were fixed. The per-release columns show which.
