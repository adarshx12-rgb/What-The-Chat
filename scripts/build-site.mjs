// Copies the public website into dist/ for Cloudflare Pages. There is no
// real build step: this is an allowlist, so local tooling (server/, tests/,
// supabase/, output/, docs) and the large source files in assets/ (raw demo
// videos, wallpaper source art) never get published. See DEPLOYMENT.md.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');

const FILES = [
  'index.html',
  'about.html',
  'contact.html',
  'privacy-policy.html',
  'terms-and-conditions.html',
  'refund-policy.html',
  'shipping-policy.html',
  'invoice.html', // noindex, not in the sitemap
  '404.html',
  '500.html',
  'robots.txt',
  'llms.txt',
  'favicon.svg',
  'sitemap.xml',
  '_headers',
  '.well-known/security.txt',
  'app/index.html',
  'assets/site.css',
  'assets/home.css', // compiled by npm run css
  'assets/chat-emoji.js',
  'assets/credits-config.js',
  'assets/credits-core.js',
  'assets/credits.js',
  'assets/gst-states.js',
  'assets/app-preview.jpg',
  // Font licences (the fonts are embedded in the pages).
  'assets/Inter-LICENSE.txt',
  'assets/Roboto-LICENSE.txt',
  'assets/NotoEmoji-LICENSE.txt',
];

const MAX_BYTES = 25 * 1024 * 1024; // Cloudflare Pages per-file limit

// Content-Security-Policy, added to the published pages only. Inline scripts
// are allowed by hash, so injected ones never run. Razorpay, Turnstile,
// Supabase and Cloudflare Web Analytics (added by Cloudflare) are the only
// outside services. Frames may be any https page,
// because a bank's payment check can open inside Razorpay's window.
// `frame-ancestors` can't be set here; it stays in _headers.
function withCsp(html, file){
  const hashes = [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .filter(([, attrs = '']) => !/\ssrc=|ld\+json/.test(attrs))
    // Browsers hash the text after turning CRLF into LF.
    .map((m) => `'sha256-${createHash('sha256').update(m[2].replace(/\r\n/g, '\n')).digest('base64')}'`);
  const supabase = 'qmlhbpwbhcdefwbixcrh.supabase.co';
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')} https://cdn.jsdelivr.net/npm/@supabase/ https://challenges.cloudflare.com https://static.cloudflareinsights.com https://*.razorpay.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.razorpay.com",
    "font-src 'self' data: https://fonts.gstatic.com https://*.razorpay.com",
    "img-src 'self' data: blob: https://*.razorpay.com",
    "media-src 'self' data: blob:",
    `connect-src 'self' data: blob: https://${supabase} wss://${supabase} https://challenges.cloudflare.com https://cloudflareinsights.com https://*.razorpay.com`,
    'frame-src https:',
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://*.razorpay.com",
  ].join('; ');
  const at = /<meta charset="?utf-8"?\s*\/?>/i.exec(html);
  if (!at) throw new Error(file + ' has no <meta charset> to put the security policy after');
  const end = at.index + at[0].length;
  return `${html.slice(0, end)}\n<meta http-equiv="Content-Security-Policy" content="${csp}">${html.slice(end)}`;
}

rmSync(out, { recursive: true, force: true });
let total = 0;
for (const f of FILES){
  const src = join(root, f);
  if (!existsSync(src)) throw new Error('missing public file: ' + f);
  const size = statSync(src).size;
  if (size > MAX_BYTES) throw new Error(f + ' is over the 25 MB Cloudflare Pages limit');
  mkdirSync(dirname(join(out, f)), { recursive: true });
  if (f.endsWith('.html')) writeFileSync(join(out, f), withCsp(readFileSync(src, 'utf8'), f));
  else cpSync(src, join(out, f));
  total += size;
}
console.log(`dist/: ${FILES.length} files, ${(total / 1024 / 1024).toFixed(1)} MB`);
