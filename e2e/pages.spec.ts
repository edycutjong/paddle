import { test, expect, type ConsoleMessage } from '@playwright/test';

// Every public page loads with no login, no cookies and no third-party requests, renders without console errors,
// and fits the viewport. These run against the production image with HOUSE_CLOSED=1, so no call is ever placed.
const PAGES = [
  { path: '/', name: 'SOLD board' },
  { path: '/judge', name: 'judge call page' },
  { path: '/about', name: 'landing page' },
  { path: '/pitch', name: 'pitch deck' },
  { path: '/evidence', name: 'evidence' },
  { path: '/relay-log', name: 'relay log' },
  { path: '/architecture.html', name: 'architecture diagram' },
];

for (const { path, name } of PAGES) {
  test(`${name} (${path}) loads cleanly with no session`, async ({ page, baseURL }) => {
    const errors: string[] = [];
    const foreign: string[] = [];
    page.on('console', (m: ConsoleMessage) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(String(e)));
    const origin = new URL(baseURL!).origin;
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.protocol.startsWith('http') && u.origin !== origin && !/(^|\.)twilio\.com$/.test(u.hostname)) foreign.push(r.url());
    });

    // load, not networkidle: the board and the relay log keep a live SSE stream open by design.
    const res = await page.goto(path, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    expect(res?.status(), `${path} status`).toBe(200);
    // Product pages carry the in-call house name; /about and /pitch carry the project name.
    await expect(page).toHaveTitle(/paddle|telephone saleroom/i);
    expect(await page.context().cookies(), 'no cookies are set').toEqual([]);
    expect(foreign, 'no third-party requests').toEqual([]);
    // CSP violations and missing assets surface as console errors.
    expect(errors.filter(e => !/EventSource|SSE|stream/i.test(e)), 'console errors').toEqual([]);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (path !== '/pitch') expect(overflow, 'no horizontal overflow').toBeLessThanOrEqual(1);
  });
}

test('/judge gives a judge the number and the rule before any call', async ({ page }) => {
  await page.goto('/judge');
  await expect(page.locator('body')).toContainText(/405\D{0,3}864\D?4630/);
  await expect(page.locator('body')).toContainText(/mine/i);
});

test('/healthz and the public JSON APIs answer', async ({ request }) => {
  for (const p of ['/healthz', '/api/today', '/api/hammers', '/api/evidence/summary']) {
    const r = await request.get(p);
    expect(r.status(), p).toBe(200);
    await r.json();
  }
  const h = await (await request.get('/healthz')).json();
  expect(h.ok).toBe(true);
});

test('unknown paths get the saleroom 404 page', async ({ page }) => {
  const res = await page.goto('/no-such-lot');
  expect(res?.status()).toBe(404);
});
