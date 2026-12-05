# Paddle

A phone auction you win by interrupting. An AI auctioneer chants a falling price on a live call; shout **"mine!"**
(or press any key) and you buy at the last price you fully heard.

Built on **Twilio ConversationRelay**: the server owns the price clock as deterministic code, sends each price as an
interruptible text token over the ConversationRelay WebSocket, and settles from the `interrupt` message.

> Status: early build. The server answers calls, speaks the greeting and a test lot's clock, and logs every
> ConversationRelay message with timestamps. The full saleroom (heard-price settlement, lots, the SOLD board) is next.

## Run the tests
```sh
npm ci
npm test          # node --test, no network
npm run typecheck # tsc --noEmit (Node runs the TypeScript directly via type stripping)
```

## License
MIT — see [LICENSE](LICENSE).
