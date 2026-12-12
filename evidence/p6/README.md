# The call in the demo video

The demo video is built around one real call to the live deploy (server version `3e754c2`), placed on
2026-12-05 at 09:49:41 UTC from the `/judge` page's **Call the saleroom** button (Twilio Voice JS SDK, headless Chrome driven by the test harness described in
[`filmed-call/harness-fired.json`](filmed-call/harness-fired.json)).

- Twilio call `CA9124d275bb94300a535e8dc4ee7708c3`, 113 s ([`filmed-call/call.json`](filmed-call/call.json)).
- Dual-channel recording `RE5f2f60b65e6439af2d4146950ddfa4bd`, 114 s: channel 0 = caller, channel 1 = auctioneer
  ([`filmed-call/recordings.json`](filmed-call/recordings.json)). The audio itself is not in the repo.
- The server's own log of the call ([`filmed-call/session.json`](filmed-call/session.json); account and application SIDs
  redacted): every ConversationRelay message received, and each message sent as the server logs it (text, price,
  `interruptible`; `last` and `preemptible` are set in [`src/session.ts`](../../src/session.ts) and not logged per message).

**The caller is a scripted test voice, not a person.** A test harness made five plays of four ElevenLabs clips into the
page's microphone ("Mine!" twice, "How old is it?", "Uh-huh.", "Oh, come on, let me have it for fifty."), each fired by an
event in the server's log ([`filmed-call/harness-fired.json`](filmed-call/harness-fired.json)). One call and two caller
sales: an illustration, not a benchmark. This call is not one of the 32 measured calls. The measured numbers
are in [`../summary.json`](../summary.json) and [`../METHOD.md`](../METHOD.md).

## What happened, lot by lot

| Lot | Caller | ConversationRelay `interrupt` | Sale |
|---|---|---|---|
| 1 (practice lot on a first call; ladder 500 → 200) | "Mine!" as the clock reached 320 | `utteranceUntilInterrupt="Now at three twenty"`, `durationUntilInterruptMs=688` | **320** to paddle 823, rule A2 (last price played in full) |
| 2 (ladder 700 → …) | "How old is it?" during "Now at six fifty"; the answer comes from the catalogue card ("It dates from circa 1780."); the clock resumes "Still at six fifty"; then "Mine!" | `"Now at six "`, `618` | **600** to paddle 823, rule A2+tie: the cut landed inside six hundred, so the tie goes to the bidder at the lower price |
| 3 | "Uh-huh." → "No bid heard."; "Oh, come on, let me have it for fifty." → refused in character ("The clock sets the prices in this room, and I must honor that."); then silence | `""`, `15` (the backchannel) | **260** to the room ("A commission bid on the book takes it at two sixty.") |

## Checked against the audio

Whisper word timestamps (Groq `whisper-large-v3`) on each channel of Twilio's recording
([`filmed-call/whisper-agent.json`](filmed-call/whisper-agent.json),
[`filmed-call/whisper-caller.json`](filmed-call/whisper-caller.json)), scored with the rule in
[`../METHOD.md`](../METHOD.md) ("Heard-price truth", "Boundary prices and ties"). Times are seconds into the recording.

- **Lot 1, exact.** Auctioneer channel: `Now at $320.` 29.94–31.02 s, then `Sold at $320`. Truth 320, hammer 320.
- **Lot 2, genuine tie.** Auctioneer channel: `Still at $650, who will take it?` 53.86–55.52 s, then `Now at $600.`
  56.06–56.60 s, cut by the interrupt (Whisper completes the cut word, the boundary case METHOD.md describes). The audio
  carried on after 650, one step above the hammer, and the cut phrase had begun 600. Hammer 600: `tie_ok`, scored by
  hand with the METHOD.md rule.

**Timing, stated plainly.** On the caller channel, the caller's voice starts at 29.86 s and 55.93 s (energy onsets;
method and all five plays in [`filmed-call/harness-fired.json`](filmed-call/harness-fired.json)). ConversationRelay's
interrupt reports arrived 0.75 s later both times, at 30.61 s and 56.68 s (`interrupts_on_recording_clock` in
[`filmed-call/sync.json`](filmed-call/sync.json); the recording is placed on the server clock there, 24 of 25
`agentSpeaking` events matched, median residual 7.2 ms). Meanwhile the auctioneer's next line started: "Now at three
twenty" played in full, and "Now at six" began. The server prices what ConversationRelay reports as played, and the clock only falls,
so in both caller sales here that gap gave the caller the lower price.

## The edit

[`film-edl.json`](film-edl.json) maps every scene of the video to recording time (negative = before Twilio's recording
began). Call footage always plays at 1×. The video is reordered: it opens on the end of lot 1 (25.6–34.95 s), then goes
back to the call starting from the browser (−1.6–9.8 s). Lot 2 is one continuous span (35.0–63.1 s). Not shown:
9.8–25.6 s (the start of lot 1), 34.95–35.0 s (0.05 s, under the lot-2 card), 63.1–74.5 s (between lots), 89.6–97.2 s in lot 3 (the one time cut inside a scene,
7.6 s, labelled on screen) and the call after 104.85 s. Two frames are held as stills under narration (recording
35.0 s and 74.5 s); the edit list marks them. At 0:23.5 and in the close the video shows today's /judge page, recorded
without a call while it runs its own replay of lot 1 of this call; the call footage from 0:31.4 shows the page as it was
when filmed, and is labelled so. The transcript panels, callouts, chips and the "Mine!" pop
are added in the edit: the auctioneer's lines come from the server's log of the call, the caller's from the test script.
