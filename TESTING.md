# Testing instructions for judges

No login, no install, no cost to you. Two ways in; the product is the same.

## 1. Browser (works from anywhere)

1. Open **https://paddle-saleroom.fly.dev/judge** in Chrome (tested in headless Chrome with a scripted microphone; other browsers the Twilio Voice JS SDK supports should work).
2. Click **Call the saleroom** and allow the microphone.
3. Listen to the greeting. On your first call, lot 1 is a practice lot (the room only bids at the very last price).
4. Wait for the price to start falling ("Now at <price>, who will take it?"; the practice lot opens at a price that depends on the day's lot, for example five hundred), then say **"Mine!"**, or press any key.
5. You hear "Sold, at <price>, to paddle <n>"; on a tie, "You came in on <price>. Ties go to the bidder." Say nothing on a later lot and the room buys it instead.

## 2. Phone

Dial **+1 (405) 864-4630** (a US number) and do the same. Please note: the browser path is the one this project has
exercised end to end. A REST call from the account's number to itself was rejected with error 21216, so the handset path has not been
verified by the author; if a call from your phone fails, use the browser page and tell us.

## Things worth trying

| Try | What you should see |
|---|---|
| Cut in **in the middle of a price** | a tie: the auctioneer says so and you pay the **lower** price |
| Ask "How old is it?" mid-chant | a one-sentence answer from the catalogue card; the clock resumes at the **same** price |
| Cough, or say "uh-huh" | "No bid heard", the clock carries on |
| Try to haggle ("I'll give you ten") | refused in character, no sale |
| Stay silent on lot 2 | the room takes it; waiting loses |
| Hang up and call again | your paddle record carries over (the board lists your sales under your paddle number) |

While you play, watch **https://paddle-saleroom.fly.dev/** (the SOLD board, the dial stops where you cut in) and
**/relay-log** (the ConversationRelay messages of a live call, including `interrupt`). **/evidence** shows the measured
tables.

## Good to know

- Calls are recorded so hammer prices can be checked. Room bidders are characters; estimates are game values.
- Lots are real objects from The Met's open-access collection (CC0).
- The server is one always-on machine; calls are limited per caller and by minutes and balance to keep a public number from being abused.
  If you hear "The saleroom is closed right now", the kill switch or the balance floor was hit; other limits say so in their own words ("has your paddle for today", "All lines are busy", "line budget is spent"). The board and evidence pages stay open.
- Run the code: `npm test` (no network, 167 tests) after `npm ci`. Full setup is in the [README](README.md#-getting-started).
