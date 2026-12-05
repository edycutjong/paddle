# Contributing

Paddle is a hackathon project, but fixes are welcome.

1. Node 22.18+ (the server runs TypeScript directly via type stripping, no build step).
2. `npm ci`, then `npm run typecheck && npm test` — both must pass; tests need no Twilio credentials.
3. Copy `.env.example` to `.env` only for a live run. Never commit credentials.
4. A change to the heard-price rule (`src/heard.ts`) must come with a regression test, ideally a replay of a real call (`test/replay.test.ts`).
5. Keep the price clock deterministic code: the language model never sets, reads back or rounds a price.

Open an issue before large changes. Small PRs with a clear description are easiest to review.
