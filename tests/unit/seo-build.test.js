// Checks the published copy (dist/): every address we give to visitors and
// search engines must exist, and must not go through a redirect.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const dist = path.join(root, 'dist');
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-site.mjs')]);
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');

// The file Cloudflare Pages serves with a 200 for this path, or null.
function servedFile(pathname){
  if (pathname.endsWith('.html')) return null; // Pages redirects these
  const f = pathname.endsWith('/') ? pathname + 'index.html' : pathname;
  return [f, f + '.html'].find((c) => fs.existsSync(path.join(dist, c)) && fs.statSync(path.join(dist, c)).isFile()) || null;
}
const pages = fs.readdirSync(dist, { recursive: true }).map((f) => f.replace(/\\/g, '/')).filter((f) => f.endsWith('.html'));

test('every sitemap address is served directly, canonical and has one h1', () => {
  const locs = [...read('sitemap.xml').matchAll(/<loc>https:\/\/textingstudio\.com([^<]*)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, 8);
  for (const loc of locs){
    const file = servedFile(loc);
    assert.ok(file, loc);
    const html = read(file);
    assert.ok(html.includes(`<link rel="canonical" href="https://textingstudio.com${loc}"`), loc + ' canonical');
    assert.doesNotMatch(html, /<meta name="robots" content="noindex/, loc);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, loc + ' h1');
  }
});

test('no internal link is broken or redirected', () => {
  for (const page of pages){
    for (const [, href] of read(page).matchAll(/<a\s[^>]*?href="([^"]+)"/g)){
      const url = new URL(href, 'https://textingstudio.com/' + page.replace(/index\.html$/, ''));
      if (url.origin !== 'https://textingstudio.com') continue;
      const file = servedFile(url.pathname) || (url.pathname === '/' + page && href.startsWith('#') && page);
      assert.ok(file, `${page} links to ${href}`);
      if (url.hash) assert.ok(read(file).includes(`id="${url.hash.slice(1)}"`), `${page} links to missing ${href}`);
    }
  }
});

test('files that browsers and crawlers ask for by name exist', () => {
  for (const f of ['404.html', 'favicon.ico', 'apple-touch-icon.png', 'robots.txt']) assert.ok(fs.existsSync(path.join(dist, f)), f);
  assert.match(read('robots.txt'), /^Disallow: \/cdn-cgi\/$/m);
});

test('short addresses lead to real pages', () => {
  for (const line of read('_redirects').split(/\r?\n/).filter((l) => l && !l.startsWith('#'))){
    const [from, to, status] = line.split(/\s+/);
    assert.equal(servedFile(from), null, from + ' hides a real page');
    assert.ok(servedFile(to), to);
    assert.equal(status, '301');
  }
});

test('no page asks Google for fonts, and our own font files are published', () => {
  for (const page of pages) assert.doesNotMatch(read(page), /fonts\.(googleapis|gstatic)\.com/, page);
  const files = [...read('assets/fonts.css').matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(files.length, 6);
  for (const f of files) assert.ok(fs.existsSync(path.join(dist, 'assets', f)), f);
});

test('every page has icons Google can read and the current share banner', () => {
  const size = (f) => { // PNG header, or the JPEG frame header
    const b = fs.readFileSync(path.join(dist, f));
    if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    let i = 2;
    while (b[i + 1] < 0xc0 || b[i + 1] > 0xc2) i += 2 + b.readUInt16BE(i + 2);
    return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
  };
  assert.deepEqual(size('favicon-192.png'), [192, 192]);
  assert.deepEqual(size('assets/share-banner.jpg'), [1200, 630]);
  assert.deepEqual(size('assets/search-thumb.jpg'), [1200, 1200]);
  for (const page of pages){
    const html = read(page);
    const icons = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(icons.length, 3, page);
    for (const href of icons){
      assert.match(href, /\.(ico|png)$/, page); // Google does not read SVG icons
      const { pathname } = new URL(href, 'https://textingstudio.com/' + page);
      assert.ok(fs.existsSync(path.join(dist, pathname)), page + ' ' + href);
    }
    if (/name="robots" content="noindex/.test(html)) continue;
    for (const tag of ['property="og:image"', 'name="twitter:image"'])
      assert.ok(html.includes(`<meta ${tag} content="https://textingstudio.com/assets/share-banner.jpg">`), page + ' ' + tag);
  }
});
