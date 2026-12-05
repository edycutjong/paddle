// X-Twilio-Signature validation for webhooks and the ConversationRelay WebSocket handshake.
// Fly's proxy terminates TLS and forwards plain http to the app, so the URL Twilio signed is rebuilt from the
// configured public origin plus the request path and query — never from the Host header or the internal scheme.
import twilio from 'twilio';

export function signedUrl(publicBaseUrl: string, pathAndQuery: string, scheme: 'https' | 'wss' = 'https'): string {
  const base = scheme === 'wss' ? publicBaseUrl.replace(/^https:/, 'wss:') : publicBaseUrl;
  return base + pathAndQuery;
}

export function validWebhook(authToken: string, signature: string | undefined, url: string,
  params: Record<string, string>): boolean {
  if (!signature) return false;
  return twilio.validateRequest(authToken, signature, url, params);
}

/** Twilio signs the handshake URL with no body parameters. Some deployments see the https form of the same URL
 *  signed instead of wss, so both are accepted — the secret is what is being checked, not the scheme. */
export function validHandshake(authToken: string, signature: string | undefined, publicBaseUrl: string,
  pathAndQuery: string): boolean {
  if (!signature) return false;
  for (const scheme of ['wss', 'https'] as const) {
    if (twilio.validateRequest(authToken, signature, signedUrl(publicBaseUrl, pathAndQuery, scheme), {})) return true;
  }
  return false;
}

/** Compute a signature the way Twilio does (used by tests and by the rejected-signature probe). */
export function sign(authToken: string, url: string, params: Record<string, string>): string {
  return twilio.getExpectedTwilioSignature(authToken, url, params);
}
