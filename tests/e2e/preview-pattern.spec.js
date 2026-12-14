// The faint pattern over the live preview: on for everyone without Pro, never
// in an export. Supabase is mocked, so no Docker is needed.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { PNG } = require('pngjs');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

async function studio(page, pro, credits = 15){
  await page.addInitScript(() => localStorage.setItem('wtc-tour-done', '1'));
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'application/javascript',
    body: 'window.WTC_CONFIG = { supabaseUrl: "https://mock.supabase.test", supabaseAnonKey: "anon" };' }));
  await page.route('https://mock.supabase.test/**', (r) => {
    const reply = (body) => r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const user = { id: 'u', aud: 'authenticated', role: 'authenticated', is_anonymous: true, email: '', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    if (r.request().url().includes('/signup')) return reply({ access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u', exp, is_anonymous: true })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user });
    if (r.request().url().includes('spend_credits')) return reply({ allowed: true, credits: 14, pro });
    if (r.request().url().includes('/rpc/')) return reply({ credits, pro, pro_until: pro ? '2099-01-01T00:00:00Z' : null });
    return reply(user);
  });
  await page.goto('/app/index.html');
  await page.evaluate(() => WTCCredits.ready());
}

const overlap = (page) => page.evaluate(() => {
  const wm = document.getElementById('previewWm'), cs = getComputedStyle(wm), a = wm.getBoundingClientRect();
  const c = document.getElementById('previewCanvas').getBoundingClientRect(), p = parseFloat(cs.paddingLeft);
  return Math.max(Math.abs(a.left + p - c.left), Math.abs(a.right - p - c.right), Math.abs(a.top + p - c.top), Math.abs(a.bottom - p - c.bottom));
});

test('without Pro the preview has the pattern, and a saved screenshot does not', async ({ page }) => {
  await studio(page, false);
  await expect(page.locator('#previewWm')).toBeVisible();
  await expect(page.locator('#previewWmNote')).toBeVisible();
  expect(await overlap(page)).toBeLessThan(1);
  // It must not get in the way of the phone's own controls.
  expect(await page.locator('#previewWm').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  await page.click('#composerInput');
  await expect(page.locator('#composerInput')).toBeFocused();
  await page.locator('#composerInput').blur();

  const save = async () => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#screenshotBtn')]);
    return PNG.sync.read(fs.readFileSync(await d.path()));
  };
  const withPattern = await save();
  await page.evaluate(() => { document.getElementById('previewWm').hidden = true; });
  const without = await save();
  expect([withPattern.width, withPattern.height]).toEqual([1080, 1920]);
  expect(withPattern.data.equals(without.data)).toBe(true);
});

test('Pro never sees the pattern', async ({ page }) => {
  await studio(page, true);
  await expect(page.locator('#previewWm')).toBeHidden();
  await expect(page.locator('#previewWmNote')).toBeHidden();
});

test('the pattern stays over the small docked preview on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await studio(page, false);
  expect(await overlap(page)).toBeLessThan(1);
  await page.evaluate(() => { document.getElementById('workspace').scrollTop = 2000; });
  await expect(page.locator('#phoneStage')).toHaveClass(/docked/);
  await page.waitForTimeout(600);
  await expect(page.locator('#previewWm')).toBeVisible();
  expect(await overlap(page)).toBeLessThan(1);
});

// Biggest brightness difference inside an area that is one flat colour.
const spread = (png, x0, y0, x1, y1) => {
  let lo = 999, hi = -1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++){
    const i = (y * png.width + x) * 4, v = (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3;
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  return hi - lo;
};

async function solid(page, color){
  await page.evaluate((c) => {
    const sel = document.getElementById('wallpaperTypeSelect'), inp = document.getElementById('wallpaperSolidInput');
    sel.value = 'solid'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    inp.value = c; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, color);
  await page.waitForTimeout(250);
}
const onScreen = async (page) => {
  const png = PNG.sync.read(await page.locator('#previewCanvas').screenshot());
  return spread(png, 20, Math.round(png.height * 0.45), png.width - 20, Math.round(png.height * 0.75));
};

test('the pattern shows on every background colour, green screen included', async ({ page }) => {
  await studio(page, false);
  for (const color of ['#00ff00', '#00b140', '#0000ff', '#000000', '#808080', '#ffffff']){
    await solid(page, color);
    expect(await onScreen(page), color).toBeGreaterThan(20);
    if (process.env.SHOT_DIR) await page.locator('.phone-frame').screenshot({ path: `${process.env.SHOT_DIR}/wm-${color.slice(1)}.png` });
  }
});

test('on a green screen, the saved picture and video are clean and the preview keeps the pattern', async ({ page }) => {
  await studio(page, false);
  await solid(page, '#00ff00');
  const [shot] = await Promise.all([page.waitForEvent('download'), page.click('#screenshotBtn')]);
  const picture = PNG.sync.read(fs.readFileSync(await shot.path()));
  expect(spread(picture, 40, 1000, 1040, 1500)).toBe(0);
  expect(await onScreen(page)).toBeGreaterThan(20);

  await page.click('#fullStartBtn');
  await page.waitForTimeout(2500);
  expect(await onScreen(page)).toBeGreaterThan(20); // still there while recording
  const [video] = await Promise.all([page.waitForEvent('download'), page.click('#fullStopBtn')]);
  const data = fs.readFileSync(await video.path()).toString('base64');
  const frame = await page.evaluate(async (b64) => {
    const v = document.createElement('video');
    v.muted = true; v.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('video did not load')); });
    v.currentTime = 1; await new Promise((ok) => { v.onseeked = ok; });
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return c.toDataURL('image/png').split(',')[1];
  }, data);
  const png = PNG.sync.read(Buffer.from(frame, 'base64'));
  expect([png.width, png.height]).toEqual([1080, 1920]);
  expect(spread(png, 40, 1300, 1040, 1600)).toBeLessThan(6); // compression noise only
  expect(await onScreen(page)).toBeGreaterThan(20);
});

test('the pattern is on before the account loads, and stays if the account is blocked', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('wtc-tour-done', '1'));
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'application/javascript',
    body: 'window.WTC_CONFIG = { supabaseUrl: "https://mock.supabase.test", supabaseAnonKey: "anon" };' }));
  await page.route('https://mock.supabase.test/**', () => {}); // never answers
  await page.goto('/app/index.html');
  await page.waitForTimeout(1500);
  await expect(page.locator('#previewWm')).toBeVisible();
});

test('the note promises clean files only while there are credits, and backup comes last', async ({ page }) => {
  await studio(page, false);
  await expect(page.locator('#previewWmNote')).toContainText('won’t appear in your screenshots or recordings');
  expect(await page.locator('#exportPanel .panelTitle').allTextContents()).toEqual(['Screenshot', 'Playback', 'Export & recording', 'Project backup']);
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + '/panel.png' });
});
test('out of credits, the note says files will be watermarked', async ({ page }) => {
  await studio(page, false, 0);
  await expect(page.locator('#previewWmNote')).toContainText('will have a watermark');
});
