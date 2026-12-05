# Paddle

A phone auction you win by interrupting. An AI auctioneer chants a falling price on a live call; shout **"mine!"**
(or press a keypad key once the clock is running) and you buy at the last price you fully heard (cut in inside a price and the tie goes to you, at that lower price).

Built on **Twilio ConversationRelay**: the server owns the price clock as deterministic code, sends each price as an
interruptible text token over the ConversationRelay WebSocket, and settles from the `interrupt` message.

> Status: live at https://paddle-saleroom.fly.dev. The server answers calls (the phone number and the browser button reach the same `/voice` webhook; every recorded test call so far came through the browser), runs three lots a day from The Met's
> Open Access collection, settles on the last price heard in full, and publishes the SOLD board, a quick judge page (`/judge`),
> the evidence tables (`/evidence`) and the ConversationRelay message log (`/relay-log`). Method and every number: [evidence/METHOD.md](evidence/METHOD.md).

## Run the tests
```sh
npm ci
npm test          # node --test, no network
npm run typecheck # tsc --noEmit (Node runs the TypeScript directly via type stripping)
```

## License
MIT — see [LICENSE](LICENSE).
