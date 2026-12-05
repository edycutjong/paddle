// TwiML for the ConversationRelay leg. Pure functions: easy to test, and the exact attributes we ship are reviewable
// in one place. The baseline is the profile measured in the P0c kill test (Deepgram nova-3, sensitivity high,
// hints, interruptible any, report input during agent speech, partial prompts, DTMF) plus the session features the
// spec adopts: Turn Detection, turn-state in prompts, event subscriptions, application reconnect.

export const GREETING =
  'Telephone saleroom. Shout MINE, or press any key, to buy at the price you hear. ' +
  "I'm the auctioneer, an AI, and this call is recorded so every hammer price can be checked.";

/** A returning caller hears the same teaching + disclosure first, then their paddle and record. */
export function returningGreeting(paddleWords: string, lotsWon: number, lotWords: (n: number) => string): string {
  const record = lotsWon === 0 ? '' : lotsWon === 1 ? ': you own one lot' : `: you own ${lotWords(lotsWon)} lots`;
  return `${GREETING} Welcome back, paddle ${paddleWords}${record}.`;
}

export const CLOSED_LINE = 'The saleroom is closed right now. The board and the evidence stay open online. Goodbye.';

/** Probe profiles the automated bench caller may select (P1a measurements). Anything else gets the baseline. */
export type Profile = 'baseline' | 'no-failover' | 'failover-empty' | 'no-turn-detection';
export const PROFILES: readonly Profile[] = ['baseline', 'no-failover', 'failover-empty', 'no-turn-detection'];

export function isProfile(s: unknown): s is Profile {
  return typeof s === 'string' && (PROFILES as readonly string[]).includes(s);
}

export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export interface RelayTwimlOptions {
  relayUrl: string;
  actionUrl: string;
  profile: Profile;
  /** welcomeGreeting override (returning callers). */
  greeting?: string;
  /** Opaque values echoed back in the WebSocket `setup` message as customParameters. */
  params: Record<string, string>;
}

export function relayAttributes(profile: Profile, greeting: string = GREETING): Record<string, string> {
  const a: Record<string, string> = {
    language: 'en-US',
    transcriptionProvider: 'deepgram',
    speechModel: 'nova-3-general',
    interruptSensitivity: 'high',
    hints: 'mine,bid,sold,yes',
    interruptible: 'any',
    reportInputDuringAgentSpeech: 'any',
    partialPrompts: 'true',
    dtmfDetection: 'true',
    turnDetection: 'true',
    includeInPrompt: 'turn-state',
    speechTimeout: '1000',
    events: 'tokens-played speaker-events config-updated',
    applicationReconnect: 'true',
    welcomeGreeting: greeting,
    welcomeGreetingInterruptible: 'none',
  };
  if (profile === 'no-turn-detection') {
    delete a.turnDetection;
    delete a.speechTimeout;
  }
  return a;
}

/** Explicit en-US backups (Twilio recommends naming them): Google TTS + Google telephony STT. P1a item 10: a call
 *  with this element connected and ran on the primary providers (evidence/p1a/), so it is in the baseline. */
export const FAILOVER_XML = '<Failover><Language code="en-US" ttsProvider="google" voice="en-US-Neural2-J" ' +
  'transcriptionProvider="google" speechModel="telephony"/></Failover>';

function failoverXml(profile: Profile): string {
  if (profile === 'failover-empty') return '<Failover/>';
  if (profile === 'no-failover') return '';
  return FAILOVER_XML;
}

export function relayTwiml(o: RelayTwimlOptions): string {
  const attrs = { url: o.relayUrl, ...relayAttributes(o.profile, o.greeting) };
  const attrXml = Object.entries(attrs).map(([k, v]) => `${k}="${xmlEscape(v)}"`).join(' ');
  const params = Object.entries(o.params)
    .map(([k, v]) => `<Parameter name="${xmlEscape(k)}" value="${xmlEscape(v)}"/>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?><Response>' +
    `<Connect action="${xmlEscape(o.actionUrl)}"><ConversationRelay ${attrXml}>${failoverXml(o.profile)}${params}` +
    '</ConversationRelay></Connect></Response>';
}

export function sayHangupTwiml(line: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${xmlEscape(line)}</Say><Hangup/></Response>`;
}
