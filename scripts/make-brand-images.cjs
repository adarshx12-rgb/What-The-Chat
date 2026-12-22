// Makes the site icons, the share banner and the studio screenshot:
//   node scripts/make-brand-images.cjs
// favicon.svg is the source of the icons. The phone in the banner and the
// studio screenshot are captured from the real studio (Supabase is mocked, so
// nothing online is touched). Needs `npm install` in tests/ and Edge.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const root = path.join(__dirname, '..');
const { chromium } = require(path.join(root, 'tests/node_modules/@playwright/test'));
const at = (f) => path.join(root, f);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

// An .ico holding PNG images.
function ico(images){
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size, e);
    head.writeUInt8(size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

async function makeIcons(browser){
  const svg = fs.readFileSync(at('favicon.svg'), 'utf8');
  const page = await browser.newPage();
  const render = async (size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    return page.screenshot();
  };
  const small = [];
  for (const size of [16, 32, 48]) small.push({ size, png: await render(size) });
  fs.writeFileSync(at('favicon.ico'), ico(small));
  fs.writeFileSync(at('favicon-192.png'), await render(192));
  fs.writeFileSync(at('apple-touch-icon.png'), await render(180));
  await page.close();
}

const CHAT = [
  ['contact', 'are you still up', '02:13'],
  ['me', 'yeah why', '02:13'],
  ['contact', 'dont turn on your light', '02:14'],
  ['contact', 'deleted', '02:14', true],
  ['me', 'maya what', '02:14'],
  ['contact', 'theres someone at your window', '02:15'],
];

async function openStudio(browser, base, options){
  const page = await browser.newPage(options);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await page.addInitScript(() => {
    localStorage.setItem('wtc-tour-done', '1');
    MediaRecorder.isTypeSupported = () => true; // headless Edge has no MP4 recorder
  });
  await page.route('**/assets/credits-config.js', (r) => r.fulfill({ contentType: 'text/javascript',
    body: 'window.WTC_CONFIG = { supabaseUrl: "https://mock.supabase.test", supabaseAnonKey: "anon" };' }));
  await page.route('https://mock.supabase.test/**', (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
    const reply = (body) => r.fulfill({ headers, contentType: 'application/json', body: JSON.stringify(body) });
    const user = { id: 'u', aud: 'authenticated', role: 'authenticated', is_anonymous: true, email: '', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    if (r.request().url().includes('/signup')) return reply({ access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'u', exp, is_anonymous: true })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user });
    if (r.request().url().includes('/rpc/')) return reply({ credits: 15, pro: true, pro_until: '2099-01-01T00:00:00Z' });
    return reply(user);
  });
  await page.goto(base + '/app/index.html');
  await page.evaluate(() => WTCCredits.ready());
  await page.evaluate((chat) => projectBooted.then(() => {
    state.contact.name = 'Maya';
    state.theme.chromeMode = 'dark';
    Object.assign(state.theme, { bubbleColorMe: BUBBLE_DEFAULTS.dark.me, bubbleColorContact: BUBBLE_DEFAULTS.dark.contact });
    state.messages = chat.map(([sender, text, time, deleted], i) => ({ id: 'm' + i, sender, text, time, date: today(), status: 'read', deleted: !!deleted, replyTo: null, media: null }));
    state.timeline = {};
    syncUIFromState();
    revealUpTo('m' + (chat.length - 1));
  }), CHAT);
  return page;
}

async function makePictures(browser, base){
  // Studio screenshot: 1200x750, the same shape as a 1440x900 window.
  const studio = await openStudio(browser, base, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await studio.evaluate(() => {
    const panel = document.getElementById('leftPanel');
    const list = document.querySelector('.msgCard').closest('.editorSection');
    panel.scrollTop += list.getBoundingClientRect().top - panel.getBoundingClientRect().top - 12;
  });
  await studio.waitForTimeout(1200);
  const shot = (await studio.screenshot()).toString('base64');
  // Banner phone: larger display size, so the chat stays readable in a small card.
  const phone = await studio.evaluate(async () => {
    state.displayDp = 360;
    state.chatFontSize = 'large';
    await new Promise((r) => setTimeout(r, 900));
    return previewCanvas.toDataURL('image/png');
  });
  await studio.close();

  const page = await browser.newPage();
  const save = async (width, height, html, file) => {
    await page.setViewportSize({ width, height });
    await page.goto(base + '/favicon.svg'); // same origin, so the fonts load
    await page.goto(base + '/404.html');
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: at(file), type: 'jpeg', quality: 88 });
  };
  await save(1200, 750, `<style>body{margin:0}img{display:block;width:1200px;height:750px}</style><img src="data:image/png;base64,${shot}">`, 'assets/app-preview.jpg');
  await save(1200, 630, `<!doctype html><link rel="stylesheet" href="${base}/assets/fonts.css"><style>
    *{box-sizing:border-box;margin:0}
    body{width:1200px;height:630px;overflow:hidden;position:relative;background:#cbe0f8;color:#09172e;font-family:"Inter Tight",sans-serif}
    .dots{position:absolute;right:-60px;top:-60px;width:680px;height:760px;background:radial-gradient(#09172e 30%,transparent 32%) 0 0/14px 14px;
      -webkit-mask:radial-gradient(closest-side,#000 35%,transparent);opacity:.32}
    .copy{position:absolute;left:60px;top:58px;width:610px}
    .brand{display:flex;align-items:center;gap:18px;font-size:44px;font-weight:700;letter-spacing:-.025em}
    .brand svg{width:68px;height:68px;display:block}
    h1{margin-top:64px;font-size:88px;line-height:.95;font-weight:700;letter-spacing:-.045em}
    p{position:absolute;left:60px;bottom:58px;background:#20bc59;border:2px solid #09172e;box-shadow:5px 5px 0 #09172e;padding:13px 20px;font-size:27px;font-weight:600;letter-spacing:-.01em}
    .phone{position:absolute;left:706px;top:44px;width:424px;height:760px;padding:9px;background:#05080c;border-radius:46px;box-shadow:0 0 0 2px #09172e,12px 12px 0 #09172e}
    .phone img{display:block;width:100%;border-radius:37px}
  </style><div class="dots"></div>
  <div class="copy"><div class="brand">${fs.readFileSync(at('favicon.svg'), 'utf8')}Texting Studio</div>
  <h1>Turn scripted chats into videos.</h1></div>
  <p>WhatsApp chat generator</p>
  <div class="phone"><img src="${phone}"></div>`, 'assets/share-banner.jpg');
  // Search results show a small square: only the phone, close up.
  await save(1200, 1200, `<style>*{box-sizing:border-box;margin:0}body{width:1200px;height:1200px;overflow:hidden;background:#cbe0f8}
    div{margin:90px auto 0;width:980px;padding:20px;background:#05080c;border-radius:104px;box-shadow:0 0 0 5px #09172e,28px 28px 0 #20bc59}
    img{display:block;width:100%;border-radius:86px}</style><div><img src="${phone}"></div>`, 'assets/search-thumb.jpg');
  await page.close();
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // A made-up host name, so the studio shows what it shows on the live site.
  const browser = await chromium.launch({ channel: 'msedge', args: ['--host-resolver-rules=MAP studio.test 127.0.0.1'] });
  try {
    await makeIcons(browser);
    await makePictures(browser, `http://studio.test:${server.address().port}`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
