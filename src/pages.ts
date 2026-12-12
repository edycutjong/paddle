// Static pages and assets for the public site (board, /judge, /call, /evidence, /relay-log, plus the /about landing, the
// /pitch deck and the /architecture diagram). One server-side substitution (the phone number on /judge) and no build step: the pages are plain files in
// public/ and read live data from the JSON/SSE endpoints. A strict CSP means no script, style, font or image can load from a
// third party (fonts, the Voice SDK and the Met images are served from here); the one third-party connection allowed is
// Twilio's own, for the Voice SDK. /about and /pitch are single files with inline <style>/<script>: those blocks are allowed
// by their sha256 hashes, computed from the served file, so the policy never needs 'unsafe-inline'.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';

const PUBLIC = new URL('../public/', import.meta.url).pathname;

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self' https://*.twilio.com wss://*.twilio.com; media-src 'self' blob: data:; worker-src 'self' blob:; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
} as const;

const PAGES: Record<string, string> = {
  '/': 'board.html', '/judge': 'judge.html', '/call': 'call.html', '/evidence': 'evidence.html', '/relay-log': 'relay-log.html',
  '/about': 'about.html', '/pitch': 'pitch.html', '/architecture': 'architecture.html', '/architecture.html': 'architecture.html',
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg',
};
const csps = new Map<string, { body: Buffer; csp: string }>();   // per file; recomputed when the body changes

/** The CSP for one HTML body: the strict policy, plus a sha256 source for each inline <script> and <style> block it carries. */
export function cspFor(body: Buffer | string): string {
  const base = SECURITY_HEADERS['content-security-policy'];
  const text = typeof body === 'string' ? body : body.toString('utf8');
  const hash = (src: string) => `'sha256-${crypto.createHash('sha256').update(src, 'utf8').digest('base64')}'`;
  const scripts = [...text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => hash(m[1]!));
  const styles = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => hash(m[1]!));
  if (!scripts.length && !styles.length) return base;
  let csp = base;
  if (scripts.length) csp = csp.replace("script-src 'self'", `script-src 'self' ${[...new Set(scripts)].join(' ')}`);
  if (styles.length) csp = csp.replace("style-src 'self'", `style-src 'self' ${[...new Set(styles)].join(' ')}`);
  return csp;
}
const cache = new Map<string, Buffer>();

/** Serve a page or a static asset; returns false when the path is not one of ours. */
export function servePublic(res: http.ServerResponse, pathname: string, phone = ''): boolean {
  let rel: string | null = PAGES[pathname] ?? null;
  if (!rel) {
    const m = /^\/(static|fonts|vendor|site)\/([A-Za-z0-9._-]+)$/.exec(pathname);
    if (m) rel = `${m[1] === 'static' ? '' : m[1] + '/'}${m[2]}`;
  }
  if (!rel) return false;
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return false;
  const ext = path.extname(file);
  const type = TYPES[ext];
  if (!type) return false;
  let body = cache.get(file);
  if (!body || process.env.NODE_ENV !== 'production') { body = fs.readFileSync(file); cache.set(file, body); }
  const long = ext === '.woff2' || ext === '.woff';
  let csp = SECURITY_HEADERS['content-security-policy'] as string;
  if (ext === '.html') {
    const hit = csps.get(file);
    if (hit && hit.body === body) csp = hit.csp; else { csp = cspFor(body); csps.set(file, { body, csp }); }
  }
  res.writeHead(200, { 'content-type': type, 'cache-control': long ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
    ...SECURITY_HEADERS, 'content-security-policy': csp });
  res.end(rel === 'judge.html' ? withPhone(body, phone) : body);
  return true;
}

/** A browser that asks for a page we do not have gets the saleroom's 404 page (same CSP rules); API clients keep JSON. */
export function serveNotFound(res: http.ServerResponse): boolean {
  const file = path.join(PUBLIC, '404.html');
  if (!fs.existsSync(file)) return false;
  let body = cache.get(file);
  if (!body || process.env.NODE_ENV !== 'production') { body = fs.readFileSync(file); cache.set(file, body); }
  res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, 'content-security-policy': cspFor(body) });
  res.end(body);
  return true;
}

/** The one server-side substitution: /judge carries the number in its HTML, so a reader with scripts off still sees digits. */
export function withPhone(body: Buffer, phone: string): Buffer | string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone);
  if (!m) return body;
  return body.toString('utf8').replace('<a class="tap" id="phone" href="#callui">Dial the saleroom</a>',
    `<a class="tap" id="phone" href="tel:${phone}">+1 (${m[1]}) ${m[2]}-${m[3]}</a>`);
}
