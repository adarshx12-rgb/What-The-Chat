// After paying, the studio asks our server to check with Razorpay, so a late
// or lost webhook doesn't keep the buyer waiting. All mocked, no Docker.
const { test, expect } = require('@playwright/test');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

// `s` is the fake server: the test changes it, the page sees it.
async function studio(page, s){
  Object.assign(s, { credits: 15, pro: false, checks: 0, ...s });
  await page.addInitScript(() => localStorage.setItem('wtc-tour-done', '1'));
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'application/javascript',
    body: 'window.WTC_CONFIG = { supabaseUrl: "https://mock.supabase.test", supabaseAnonKey: "anon" };' }));
  await page.route('https://checkout.razorpay.com/v1/checkout.js', (r) => r.fulfill({ contentType: 'application/javascript',
    body: 'window.Razorpay = function (o) { window.__rzp = o; this.open = function () {}; this.on = function () {}; };' }));
  await page.route('https://mock.supabase.test/**', async (r) => {
    const q = r.request(), url = q.url();
    const reply = (body, status = 200) => r.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const user = { id: 'u', aud: 'authenticated', role: 'authenticated', is_anonymous: false, email: 'a@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    if (url.includes('/signup')) return reply({ access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u', exp })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user });
    if (url.includes('functions/v1/billing')){
      const { action } = JSON.parse(q.postData() || '{}');
      if (action === 'pack') return reply({ order_id: 'order_1', amount: 9900, currency: 'INR', key_id: 'rzp_test_x' });
      if (action === 'create') return reply({ subscription_id: 'sub_1', key_id: 'rzp_test_x' });
      if (action === 'check'){ s.checks++; const [body, status] = s.onCheck(); return reply(body, status); }
      return reply({ ok: true });
    }
    if (url.includes('/rpc/ensure_grants')){
      if (s.dropNext > 0){ s.dropNext--; return r.abort(); }
      return reply({ credits: s.credits, pro: s.pro, pro_until: s.pro ? '2099-01-01T00:00:00Z' : null });
    }
    if (url.includes('/rest/v1/profiles')) return reply({ billing_country: 'IN', billing_state: '27' });
    if (url.includes('/rest/v1/')) return reply([]);
    return reply(user);
  });
  await page.goto('/app/index.html');
  await page.evaluate(() => WTCCredits.ready());
  await page.click('#creditsChip');
  await expect(page.locator('#packBtn')).toBeEnabled();
}
const pay = async (page, btn) => {
  await page.click(btn);
  await expect.poll(() => page.evaluate(() => !!window.__rzp)).toBe(true);
  await page.evaluate(() => { window.__rzp.handler({ razorpay_payment_id: 'pay_1' }); });
};

test('credits arrive through the check when the webhook never comes', async ({ page }) => {
  const s = { onCheck: () => { s.credits = 115; return [{ ok: true, pending: false }]; } };
  await studio(page, s);
  await pay(page, '#packBtn');
  await expect(page.locator('#billingStatus')).toContainText('Payment done. Credits added.');
  await expect(page.locator('#accountBalance')).toContainText('115');
  await page.waitForTimeout(5000);
  expect(s.checks).toBe(1); // no more asking once it arrived
});

test('Pro arrives on a second check when the bank is slow', async ({ page }) => {
  const s = { onCheck: () => { if (s.checks < 2) return [{ ok: true, pending: true }]; s.pro = true; return [{ ok: true, pending: false }]; } };
  await studio(page, s);
  await pay(page, '#upgradeBtn');
  await expect(page.locator('#billingStatus')).toContainText('Welcome to Pro.', { timeout: 15000 });
});

test('a dropped connection after paying does not turn the studio offline', async ({ page }) => {
  const s = { onCheck: () => [{ error: 'check_failed' }, 502] };
  await studio(page, s);
  s.dropNext = 2;
  setTimeout(() => { s.credits = 115; }, 4000); // the webhook, a little late
  await pay(page, '#packBtn');
  await expect(page.locator('#billingStatus')).toContainText('Credits added.', { timeout: 20000 });
  await expect(page.locator('#creditsChipText')).toContainText('115');
});

test('"Paid but not showing?" finds credits, and says so when there is nothing', async ({ page }) => {
  const s = { onCheck: () => [{ ok: true, pending: false }] };
  await studio(page, s);
  const status = page.locator('#billingStatus'), btn = page.locator('#checkPaymentBtn');
  await btn.click();
  await expect(status).toContainText('No missing payment found.');
  s.onCheck = () => [{ ok: true, pending: true }];
  await btn.click();
  await expect(status).toContainText('isn’t confirmed yet');
  s.onCheck = () => { s.credits = 115; return [{ ok: true, pending: false }]; };
  await btn.click();
  await expect(status).toContainText('100 credits added');
  s.onCheck = () => { s.pro = true; return [{ ok: true, pending: false }]; };
  await btn.click();
  await expect(status).toContainText('Pro is on');
  s.onCheck = () => [{ error: 'check_failed' }, 502];
  await btn.click();
  await expect(status).toContainText('Could not reach Razorpay');
  s.onCheck = () => [{ error: 'rate_limited' }, 429];
  await btn.click();
  await expect(status).toContainText('Too many attempts');
  await expect(btn).toBeEnabled();
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + '/check.png' });
});

test('the renewal terms are shown above Upgrade and follow the chosen period', async ({ page }) => {
  await studio(page, { onCheck: () => [{ ok: true, pending: false }] });
  const terms = page.locator('#renewTerms');
  await page.click('[data-interval="month"]');
  await expect(terms).toHaveText('Renews automatically at ₹199 every month until you cancel.');
  await page.click('[data-interval="year"]');
  await expect(terms).toHaveText('Renews automatically at ₹1,599 every year until you cancel.');
  await expect(terms).toBeVisible();
  const [note, btn] = [await page.locator('#renewNote').boundingBox(), await page.locator('#upgradeBtn').boundingBox()];
  expect(note.y + note.height).toBeLessThanOrEqual(btn.y);
});
