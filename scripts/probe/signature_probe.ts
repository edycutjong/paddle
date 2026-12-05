// P1a item 7: does signature validation hold through Fly's TLS-terminating proxy?
// Sends unsigned, forged and correctly signed requests to the LIVE /voice webhook and /relay handshake.
// Usage: node scripts/probe/signature_probe.ts https://paddle-saleroom.fly.dev > evidence/p1a/signature-probe.json
import fs from 'node:fs';
import os from 'node:os';
import { WebSocket } from 'ws';
import { sign } from '../../src/signature.ts';

const base = (process.argv[2] || 'https://paddle-saleroom.fly.dev').replace(/\/+$/, '');
const env = Object.fromEntries(fs.readFileSync(process.env.TWILIO_ENV_FILE || os.homedir() + '/.config/twilio/twilio.env', 'utf8')
  .split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const token: string = env.TWILIO_AUTH_TOKEN;
// Not a real call: the server answers TwiML for any signed form. A fake CallSid keeps it out of real session logs.
const params = { CallSid: 'CA' + '0'.repeat(32), From: 'client:signature-probe', CallStatus: 'ringing', Direction: 'inbound' };

async function voice(sig: string | null) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (sig) headers['x-twilio-signature'] = sig;
  const r = await fetch(base + '/voice', { method: 'POST', headers, body: new URLSearchParams(params) });
  const body = await r.text();
  return { status: r.status, conversationRelay: body.includes('<ConversationRelay') };
}
function handshake(sig: string | null): Promise<number> {
  return new Promise(resolve => {
    const ws = new WebSocket(base.replace(/^https/, 'wss') + '/relay', { headers: sig ? { 'x-twilio-signature': sig } : {} });
    ws.on('unexpected-response', (_q, res) => { resolve(res.statusCode ?? 0); ws.terminate(); });
    ws.on('open', () => { resolve(101); ws.close(); });
    ws.on('error', () => resolve(-1));
  });
}

const cases = {
  voice_unsigned: await voice(null),
  voice_forged: await voice('Zm9yZ2Vk'),
  voice_signed_for_internal_http_url: await voice(sign(token, base.replace(/^https/, 'http') + '/voice', params)),
  voice_signed_for_public_url: await voice(sign(token, base + '/voice', params)),
  relay_unsigned: await handshake(null),
  relay_forged: await handshake('Zm9yZ2Vk'),
  relay_signed_wss: await handshake(sign(token, base.replace(/^https/, 'wss') + '/relay', {})),
};
const pass = cases.voice_unsigned.status === 403 && cases.voice_forged.status === 403 &&
  cases.voice_signed_for_internal_http_url.status === 403 && cases.voice_signed_for_public_url.status === 200 &&
  cases.voice_signed_for_public_url.conversationRelay && cases.relay_unsigned === 403 && cases.relay_forged === 403 &&
  cases.relay_signed_wss === 101;
console.log(JSON.stringify({ probe: 'signature', base, at: new Date().toISOString(), cases, pass }, null, 1));
process.exit(pass ? 0 : 1);
