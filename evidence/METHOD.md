# How paddle's numbers are measured

Every number paddle states comes from a real Twilio call to the deployed server, recomputed by a script from the raw
rows in this folder. Nothing is typed in by hand. `python3 scripts/bench.py` recomputes the headline numbers from the
CSVs and fails if a README number differs; `python3 scripts/verify_offline.py` replays the committed session logs
through the state machine with no network.

## What a test call is

- **Caller:** the Twilio Voice JS SDK in headless Chrome (`scripts/bench/client.html`), registered as
  `client:paddle-bench`, dialling the same TwiML app a phone caller reaches. It is a real ConversationRelay call
  (Twilio's speech recognition, Twilio's text-to-speech, our WebSocket server on Fly `iad`), but **there is no PSTN
  hop**, so phone-network latency is not in these numbers.
- **Voices:** synthetic clips made with macOS `say` (Samantha, Daniel, Karen) by `scripts/bench/make_clips.py`, plus a
  synthesised cough. **No human voice is in any P1b measurement.**
- **Driver:** `scripts/bench/scenario.ts` watches the server's own session log and fires a clip or a keypad digit when
  the call reaches a stated point (for example the 3rd clock phrase of lot 2). Each scenario is a JSON file in
  `scripts/bench/scenarios/` and is copied next to its call as `scenario.json`.
- **Bench-only parameters** (accepted only from the bench client identity): `catalogue=demo` (the fixed demo lots in
  `data/demo-seed.json`), `llm=bad` (an invalid model key, to test the fallback), `cap=<s>` (a shorter call cap so
  the cap path costs 60 s, not 3:45).

## What is recorded per call (`evidence/p1b/<scenario>/`)

| File | Content |
|---|---|
| `session.json` | every WebSocket message in and out, every state change, the round plan, each outcome (server clock + wall clock). Phone numbers are never logged; account SIDs are masked. |
| `call.json`, `recordings.json` | the Twilio call and recording resources (duration, price, status). |
| `whisper-agent.json` | Groq `whisper-large-v3` word timestamps on the agent channel of the dual-channel recording. |
| `scenario.json` | the scenario and the server-clock time each step fired. |

The audio itself stays out of git; Twilio keeps the recording and its SID is in `recordings.json`.

## Definitions

- **Heard-price truth.** For each caller sale, the last price sent in that lot that Whisper transcribed as a *complete*
  number (words, digits or "$2.80" form) before the hammer line. The server's hammer price is **exact** when it equals
  this. Error in clock steps = (hammer − truth) / step; **overcharge** = error > 0.
- **Clock alignment.** Server time maps onto the recording by one constant offset per call, fitted between every
  `agentSpeaking:on` event and the nearest agent-channel audio onset (energy VAD), with pairs more than 400 ms off excluded.
- **Stop latency.** Caller-clip onset (energy VAD, caller channel) → end of the agent audio segment playing at that onset.
- **Mine capture.** Caller-clip onset → the first partial transcript containing "mine" reaching the server.
- **Bid → SOLD.** Caller-clip onset → onset of the first agent audio after the server sent the hammer line. Includes
  the bid matcher's 600 ms confirmation wait.
- **Turn gap.** End of a caller question (VAD) → next agent audio onset.
- **False SOLD.** A non-bid clip (cough, "uh-huh", "hmm", "mind", a question, a question containing "mine", chatter,
  20 s of background talk) followed by a caller sale before the next fired step (or 8 s).
- **LLM TTFT.** Request sent → first streamed token, logged by the server for each answer on a call.
- **Release.** The Fly release serving a call, from release creation times (`p1b/fly-releases.json`). Builds from
  `GIT_SHA` onwards also log the commit in the plan row.

Percentiles interpolate linearly between closest ranks; intervals are Wilson 95 %.

## Limits, stated plainly

- Synthetic voices over the browser path: no PSTN, no accents, no real room noise beyond the scripted clips.
- One region (Fly `iad`), one test machine, calls on one day.
- Several builds served these calls while defects found on them were fixed; the per-release columns show which.
