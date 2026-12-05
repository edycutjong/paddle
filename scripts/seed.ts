// Builds data/pool.json: 30 small, story-rich objects from The Met Open Access (CC0), so a call never depends on the
// Met API being up. One search per category word (isPublicDomain, hasImages), keeping only records whose title names
// the category and that carry a date, a medium and an image. Deterministic for a given API state; the result is
// committed. Usage: node scripts/seed.ts [--per 3] [--out data/pool.json]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { per: { type: 'string', default: '3' }, out: { type: 'string', default: 'data/pool.json' } } });
const API = 'https://collectionapi.metmuseum.org/public/collection';
// The two demo-seed watches are pinned first (specs: lot 1 = 199408, lot 2 = 187197).
const PINNED = [199408, 187197];
const CATEGORIES = ['pocket watch', 'snuff box', 'key', 'compass', 'chess piece', 'music box', 'scent bottle', 'spoon',
  'button', 'seal', 'thimble', 'pomander', 'sundial', 'inkstand', 'fan'];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function get(url: string, must = false): Promise<any> {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { 'user-agent': 'paddle-seed/0.1' } });
    if (r.ok) return r.json();
    if (r.status === 404) return null; // a search hit whose object record is gone
    await sleep(2000 * (i + 1));
  }
  if (!must) { console.log('skip (unreachable)', url); return null; }
  throw new Error(`GET failed: ${url}`);
}

export interface PoolObject {
  id: number; category: string; title: string; maker: string; date: string; place: string; medium: string;
  credit: string; image: string; url: string;
}

function toObj(d: any, category: string): PoolObject | null {
  if (!d?.isPublicDomain || !d.primaryImageSmall || !d.objectDate || !d.title || !d.medium) return null;
  const place = [d.city, d.state, d.country].filter(Boolean).join(', ') || d.culture || '';
  return { id: d.objectID, category, title: d.title, maker: d.artistDisplayName && d.artistDisplayName !== 'Unknown' ? d.artistDisplayName : '', date: d.objectDate, place,
    medium: d.medium, credit: d.creditLine || '', image: d.primaryImageSmall, url: d.objectURL };
}

const out: PoolObject[] = [];
const seen = new Set<number>();
for (const id of PINNED) {
  const o = toObj(await get(`${API}/v1/objects/${id}`, true), 'pocket watch');
  if (!o) throw new Error(`pinned object ${id} not usable`);
  out.push(o); seen.add(id);
}
for (const cat of CATEGORIES) {
  const s = await get(`${API}/v1.1/search?hasImages=true&isPublicDomain=true&q=${encodeURIComponent(cat)}&limit=40`);
  let kept = out.filter(o => o.category === cat).length;
  for (const id of (s?.objectIDs || []) as number[]) {
    if (kept >= Number(a.per) || out.length >= 30) break;
    if (seen.has(id)) continue;
    const o = toObj(await get(`${API}/v1/objects/${id}`), cat);
    await sleep(400);
    if (!o || !o.title.toLowerCase().includes(cat.split(' ').pop()!)) continue;
    if (o.title.length > 60 || o.medium.length > 160) continue;
    if (/^(design|study|print)\b|^\[/i.test(o.title)) continue; // drawings of objects, not objects // keeps the spoken lot card short
    out.push(o); seen.add(id); kept++;
  }
  console.log(cat, kept);
  if (out.length >= 30) break;
}
fs.mkdirSync(path.dirname(a.out!), { recursive: true });
fs.writeFileSync(a.out!, JSON.stringify({ source: 'The Met Collection API, Open Access (CC0)', fetched: new Date().toISOString().slice(0, 10),
  objects: out }, null, 1) + '\n');
console.log('pool', out.length, '->', a.out);
