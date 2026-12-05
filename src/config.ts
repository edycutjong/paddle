// Runtime configuration. Every secret comes from the environment (Fly secrets in production), never from the repo.

export interface Config {
  port: number;
  /** Public https origin Twilio calls, e.g. https://paddle.fly.dev. Signatures are validated against this, not the
   *  Host header: Fly's proxy terminates TLS, so the request the app sees is plain http on an internal port. */
  publicBaseUrl: string;
  accountSid: string;
  /** Signs webhooks and the WebSocket handshake (Twilio signs with the Auth Token, not an API key). */
  authToken: string;
  apiKeySid: string;
  apiKeySecret: string;
  /** Bearer token for /admin/* (session logs for the measurement scripts). Empty = admin routes disabled. */
  adminToken: string;
  /** Voice SDK identity of the automated bench caller; only this caller may select a probe profile. */
  benchIdentity: string;
  /** Directory for per-call JSONL session logs (a Fly volume in production). */
  dataDir: string;
  /** Kill switch: every call gets the closed line. */
  houseClosed: boolean;
  /** HMAC key for caller hashes (paddle identity). Raw phone numbers are never stored. */
  paddleSecret: string;
  /** Caller hashes that get the demo seed (builder/bench allow-list), comma-separated. */
  demoCallers: string[];
  /** Directory of committed data (pool.json, demo-seed.json). */
  appDataDir: string;
  /** The number judges dial, shown on the pages (E.164). Not a secret, but kept out of the repo like every environment value. */
  publicPhone: string;
  /** TwiML App the browser Voice SDK dials (its voice URL is /voice). Empty = /token answers 503. */
  twimlAppSid: string;
  /** Optional overrides for the abuse guard (minutes / dollars); unset keeps the defaults in abuse.ts. */
  guard: { publicMinutes?: number; judgeMinutes?: number; judgingTotalMinutes?: number; balanceFloorUsd?: number };
  /** Skip signature validation. Refused unless NODE_ENV=test, so it can never be switched on in production. */
  insecureSkipSignature: boolean;
}

function req(env: NodeJS.ProcessEnv, k: string): string {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const skip = env.INSECURE_SKIP_SIGNATURE === '1';
  if (skip && env.NODE_ENV !== 'test') throw new Error('INSECURE_SKIP_SIGNATURE is only allowed with NODE_ENV=test');
  const base = req(env, 'PUBLIC_BASE_URL').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) && env.NODE_ENV !== 'test') throw new Error('PUBLIC_BASE_URL must be https');
  return {
    port: Number(env.PORT || 8080),
    publicBaseUrl: base,
    accountSid: req(env, 'TWILIO_ACCOUNT_SID'),
    authToken: req(env, 'TWILIO_AUTH_TOKEN'),
    apiKeySid: env.TWILIO_API_KEY_SID || '',
    apiKeySecret: env.TWILIO_API_KEY_SECRET || '',
    adminToken: env.ADMIN_TOKEN || '',
    benchIdentity: env.BENCH_IDENTITY || 'paddle-bench',
    dataDir: env.DATA_DIR || './var',
    houseClosed: env.HOUSE_CLOSED === '1',
    paddleSecret: env.PADDLE_SECRET || (env.NODE_ENV === 'test' ? 'test-secret' : req(env, 'PADDLE_SECRET')),
    demoCallers: (env.DEMO_CALLERS || '').split(',').map(x => x.trim()).filter(Boolean),
    appDataDir: env.APP_DATA_DIR || new URL('../data', import.meta.url).pathname,
    publicPhone: env.PUBLIC_PHONE || '',
    twimlAppSid: env.TWIML_APP_SID || '',
    guard: {
      ...(env.GUARD_PUBLIC_MIN ? { publicMinutes: Number(env.GUARD_PUBLIC_MIN) } : {}),
      ...(env.GUARD_JUDGE_MIN ? { judgeMinutes: Number(env.GUARD_JUDGE_MIN) } : {}),
      ...(env.GUARD_JUDGING_TOTAL_MIN ? { judgingTotalMinutes: Number(env.GUARD_JUDGING_TOTAL_MIN) } : {}),
      ...(env.GUARD_BALANCE_FLOOR ? { balanceFloorUsd: Number(env.GUARD_BALANCE_FLOOR) } : {}),
    },
    insecureSkipSignature: skip,
  };
}

/** The wss:// URL ConversationRelay connects to, derived from the public origin. */
export function relayUrl(cfg: Pick<Config, 'publicBaseUrl'>): string {
  return cfg.publicBaseUrl.replace(/^http/, 'ws') + '/relay';
}
