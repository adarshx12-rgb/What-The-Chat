// A sign-in link this browser didn't ask for needs a yes first (login CSRF).
const { test, expect } = require('@playwright/test');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const exp = Math.floor(Date.now() / 1000) + 3600;
const token = (email) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: email || 'anon', email, exp })}.c2ln`;
const user = (email) => ({ id: email || 'anon', aud: 'authenticated', role: 'authenticated', is_anonymous: !email, email, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });

async function open(page, { accept, asked }){
  const asks = [];
  page.on('dialog', (d) => { asks.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await page.addInitScript((a) => { localStorage.setItem('wtc-tour-done', '1'); if (a) localStorage.setItem('wtc-link-expected', String(Date.now())); }, asked);
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.WTC_CONFIG = { supabaseUrl: "https://mock.supabase.test", supabaseAnonKey: "anon" };' }));
  await page.route('https://mock.supabase.test/**', (r) => {
    const q = r.request(), reply = (body) => r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (q.url().includes('/signup')) return reply({ access_token: token(''), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: user('') });
    if (q.url().includes('/rpc/')) return reply({ credits: 5, pro: false });
    return reply(user('x@example.com'));
  });
  await page.goto(`/app/index.html#access_token=${token('x@example.com')}&refresh_token=r&expires_in=3600&expires_at=${exp}&token_type=bearer&type=magiclink`);
  return { asks, ent: await page.evaluate(() => WTCCredits.ready()) };
}

test('a link this browser asked for signs in without a question', async ({ page }) => {
  const { asks, ent } = await open(page, { accept: false, asked: true });
  expect(asks).toEqual([]);
  expect(ent).toMatchObject({ isAnonymous: false, email: 'x@example.com' });
});
test('a link from elsewhere names the account, and Cancel keeps the visitor', async ({ page }) => {
  const { asks, ent } = await open(page, { accept: false, asked: false });
  expect(asks).toHaveLength(1);
  expect(asks[0]).toContain('x@example.com');
  expect(ent).toMatchObject({ isAnonymous: true });
  expect(page.url()).not.toContain('access_token');
});
test('accepting signs in, so links opened on another device still work', async ({ page }) => {
  const { ent } = await open(page, { accept: true, asked: false });
  expect(ent).toMatchObject({ isAnonymous: false, email: 'x@example.com' });
});
