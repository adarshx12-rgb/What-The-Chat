// Google sign-in that returns to our own page. Supabase and Google are mocked.
const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');

const PAGE = 'http://127.0.0.1:8090/app/index.html';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

function session(anonymous){
  const user = { id: anonymous ? 'anon-1' : 'user-1', aud: 'authenticated', role: 'authenticated', is_anonymous: anonymous, email: anonymous ? '' : 'a@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, is_anonymous: anonymous })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user };
}

async function studio(page, linkFails){
  const calls = [];
  await page.addInitScript(() => localStorage.setItem('wtc-tour-done', '1'));
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.WTC_CONFIG = ' + JSON.stringify({
    supabaseUrl: 'https://mock.supabase.test', supabaseAnonKey: 'anon', googleClientId: 'client-1', googleRedirects: [PAGE] }) }));
  await page.route('https://mock.supabase.test/**', (r) => {
    const req = r.request();
    const reply = (status, body) => r.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (req.url().includes('/signup')) return reply(200, session(true));
    if (req.url().includes('grant_type=id_token')){
      const body = req.postDataJSON();
      calls.push(body);
      if (body.link_identity && linkFails) return reply(422, { error_code: 'identity_already_exists', code: 422, msg: 'Identity is already linked to another user' });
      return reply(200, session(false));
    }
    if (req.url().includes('/rpc/')) return reply(200, { credits: 15, pro: false, admin: false });
    return reply(200, session(false).user);
  });
  let google = null;
  await page.route('https://accounts.google.com/**', (r) => { google = new URL(r.request().url()); return r.fulfill({ contentType: 'text/html', body: 'google' }); });
  await page.goto(PAGE);
  await page.evaluate(() => WTCCredits.ready());
  await page.evaluate(() => { WTCCredits.signInWithGoogle(); });
  await expect.poll(() => google && google.searchParams.get('response_type')).toBe('id_token');
  await page.waitForURL('https://accounts.google.com/**');
  return { calls, google: google.searchParams };
}

for (const linkFails of [false, true]){
  test(linkFails ? 'a returning Google user signs in to their own account' : 'a visitor keeps their account when signing in with Google', async ({ page }) => {
    const { calls, google } = await studio(page, linkFails);
    expect(google.get('redirect_uri')).toBe(PAGE);
    await page.goto(`${PAGE}#state=${google.get('state')}&id_token=tok`);
    const ent = await page.evaluate(() => WTCCredits.ready());
    expect(ent).toMatchObject({ isAnonymous: false, email: 'a@example.com', credits: 15 });
    expect(page.url()).toBe(PAGE);
    expect(calls.map((c) => !!c.link_identity)).toEqual(linkFails ? [true, false] : [true]);
    expect(calls[0].id_token).toBe('tok');
    expect(crypto.createHash('sha256').update(calls[0].nonce).digest('hex')).toBe(google.get('nonce'));
  });
}

test('an answer with the wrong state, or a cancelled sign-in, is ignored', async ({ page }) => {
  const { calls, google } = await studio(page, false);
  await page.goto(`${PAGE}#state=forged&id_token=tok`);
  expect(await page.evaluate(() => WTCCredits.ready())).toMatchObject({ isAnonymous: true, offline: false });
  await page.goto('about:blank');
  await page.goto(`${PAGE}#state=${google.get('state')}&error=access_denied`);
  expect(await page.evaluate(() => WTCCredits.ready())).toMatchObject({ isAnonymous: true, offline: false });
  expect(calls).toEqual([]);
  expect(page.url()).toBe(PAGE);
});
