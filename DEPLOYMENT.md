# Static site publishing

There is no build step. Publish the root HTML pages (including `refund-policy.html`), `app/index.html`, referenced
public assets, `robots.txt`, `sitemap.xml` and `.well-known/security.txt`.
Security headers live in `.htaccess` (Apache, needs `mod_headers`) and `_headers`
(Cloudflare Pages / Netlify); keep the two in sync. Renew the `Expires` date in
`security.txt` before 2027-10-10.
Do not publish the repository metadata, local tooling, `output/`, `growing-giant/`,
or `server/`. The server directory is an optional local MP4 converter, not the
website server. Robots exclusions are crawl hints, not access controls.

The canonical production origin is `https://textingstudio.com`. The homepage uses
`/`, the studio uses `/app/`, and the information pages use extensionless URLs (`/about`, `/privacy-policy` and so on) in canonicals, social tags and the sitemap, because Cloudflare Pages 308-redirects `*.html` to them. Relative links between pages keep `.html` so `file://` still works.
Keep those URLs consistent across canonicals, social tags, JSON-LD, and the
sitemap when changing domains. Keep directory-index serving enabled. Project
query strings are intentionally absent from the studio canonical and sitemap.
Normal navigation uses relative paths so it also works when opening local files.

## Contact details

`contact.html` lists `support@textingstudio.com`, received through Cloudflare Email
Routing (receive-only; sign-in emails are sent through Supabase custom SMTP).
Privacy, terms and refund pages link to this contact page so the address has a
single place to update.
Confirm the operator's details and actual hosting/log retention practices when
the host is selected, and update the privacy notice accordingly.

## Error responses

`404.html` and `500.html` are self-contained, use `noindex, follow`, and are
excluded from the sitemap. Inline styles avoid dependencies during an outage.
Their recovery links are root-relative so they work for deeply nested missing
URLs. A subdirectory deployment needs those links and error paths adjusted.

On Apache, the included `.htaccess` maps HTTP 404 and 500 to the two documents.
The host must permit `AllowOverride FileInfo`. See the official
[Apache error-document documentation](https://httpd.apache.org/docs/2.4/custom-error.html).
Other hosts need their equivalent error-document configuration; `.htaccess`
does not configure Netlify, Vercel, Cloudflare Pages, or a CDN's own error pages.
Hosting is **Cloudflare Pages** (classic Pages project `textingstudio`, production branch `master`, https://textingstudio.pages.dev). Deploy with `npm run deploy` from the repo root (or `npm run deploy:preview`). `scripts/build-site.mjs` copies an allowlist of public files into `dist/` (gitignored) and refuses any file over the 25 MB Pages limit; add new public files to that list. Pages serves `404.html` for missing URLs automatically and applies `_headers`. Pages also 308-redirects `*.html` to extensionless URLs (`/about.html` to `/about`). Wrangler 4.156+ tries to move Pages commands to Workers; the project was created once with `--force` and later commands go straight to Pages, so never pass `--force` again.

Supabase Auth limits are configured locally in `supabase/config.toml`.
Hosted Auth needs the separate settings and verification described in
[the rate-limit deployment notes](supabase/security/rate-limits.md).

Do not redirect missing URLs to the homepage or rewrite them with status 200.
An actual missing request must remain 404, and a server failure must remain 500.
Loading `/500.html` directly on a static host only previews the document; HTML
cannot itself set an HTTP response status. A host/CDN outage may use the
provider's own error response. See
[Google's HTTP status guidance](https://developers.google.com/crawling/docs/troubleshooting/http-status-codes).

After publishing, check a missing nested URL for the custom body and HTTP 404.
Verify the 500 mapping using a controlled server-side failure in staging.
Verify `/robots.txt` and `/sitemap.xml` return HTTP 200, and that every sitemap URL
resolves to its intended canonical page. The sitemap contains only canonical
indexable pages, following
[Google's sitemap guidance](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).

## Accounts, credits and billing (Supabase + Razorpay)

Publish `assets/credits-config.js`, `assets/credits-core.js` and `assets/credits.js`
with the site. Do not publish `supabase/` or `tests/`. The anon key in
`credits-config.js` is public by design; RLS in `supabase/migrations` protects
the data. The service_role key and Razorpay secrets live only in Supabase
secrets (`npx supabase secrets set`).

Database changes: add a migration in `supabase/migrations/`, test locally with
`npx supabase db reset && npx supabase test db`, then `npx supabase db push`.
Functions: `npx supabase functions deploy billing` and
`npx supabase functions deploy razorpay-webhook --no-verify-jwt`.

Razorpay setup for billing:
- Plans: monthly `RAZORPAY_PLAN_USD` / `RAZORPAY_PLAN_INR` ($8 / **₹199**) and yearly
  `RAZORPAY_PLAN_USD_YEARLY` / `RAZORPAY_PLAN_INR_YEARLY` ($64 / **₹1,599**). INR plans
  include 18% GST in the price: create them at **19900** and
  **159900** paise. Without the yearly secrets, Yearly checkout shows "not available yet".
- Credit pack: 100 credits for ₹99 (GST included) / $2.99, set in
  `supabase/functions/_shared/razorpay.ts` (`CREDIT_PACK`, 9900 paise) and shown from
  `assets/credits-config.js`. Keep both in sync.

### GST invoices

Every Razorpay payment (credit pack, first Pro charge, each renewal) gets a GST
invoice from the webhook (`public.issue_invoice`, numbered `TS/2627/000001`,
one gapless series per financial year). Customers get them by
email as a PDF; the website never shows them (see Invoice emails below).

**Before live keys**, type the seller details into the live database in the
Supabase SQL editor (never commit them; the webhook refuses to invoice, and
Razorpay keeps retrying, until they exist):

```sql
insert into private.app_settings (key, value) values
  ('seller_legal_name', 'OneBorne Creations'),
  ('seller_trade_name', 'Texting Studio'),
  ('seller_address', '<full registered address from the GST certificate>'),
  ('seller_state_code', '35'),
  ('seller_gstin', '<GSTIN>'),
  ('sac_code', '998439'),
  ('lut_arn', '<LUT ARN for this financial year>')
on conflict (key) do update set value = excluded.value;
```

SAC **998439** (Other on-line content n.e.c.) was chosen 2026-12-12 from the GST Council's
explanatory notes: it covers "software that is intended to be executed on-line", paid by
subscription. 998315 (hosted leased software) is the nearest alternative; 998314 is custom
development and doesn't fit. All are 18%. Not yet confirmed by a CA.

Update `lut_arn` each April when the new LUT is filed (export invoices need it).
Changing a setting never alters invoices already issued.

- Refund: issue a credit note in the SQL editor, then refund in Razorpay:
  `select invoice_no from public.issue_credit_note('TS/2627/000012', 'Charged twice');`
- Monthly GST figures: run `supabase/snippets/gst-report.sql` (edit the dates).
- Invoices are never edited or deleted, and survive account deletion (GST
  records are kept six years).
- Webhook events: `subscription.activated`, `subscription.charged`,
  `subscription.resumed`, `subscription.cancelled`, `subscription.completed`,
  `subscription.halted`, and **`order.paid`** (credit packs).
  Also `refund.processed` and `payment.dispute.lost`: a full refund or a lost dispute
  takes the credits back or ends Pro. It does not cancel a subscription or issue the
  credit note; do those by hand.
- Optional secret `ALLOWED_ORIGINS` adds extra CORS origins for the billing function.

### Invoice emails

A trigger queues every new invoice and credit note in `private.invoice_emails`.
Each minute the cron job `wtc-invoice-emails` calls the `invoice-email` function
if something is waiting; it sends the PDF through Resend. Failures are retried
for about 24 hours and never affect payments. To send one again or list
failures: `supabase/snippets/invoice-email.sql`.

Setup, in this order:

1. Resend: add the domain `send.textingstudio.com`, copy its DNS records into
   Cloudflare (DNS only, not proxied) and wait for "Verified". Create an API key
   with sending access only.
2. Supabase > Edge Functions > Secrets: `RESEND_API_KEY`, and
   `INVOICE_EMAIL_SECRET` (a long random text). Never set `RESEND_API_URL` live.
3. `npx supabase functions deploy invoice-email`.
4. Push the migration `20261215130000_invoice_email.sql` only (keep
   `20261215140000_invoices_private.sql` out of the folder during this push).
5. SQL editor, with the same secret as in step 2:

```sql
insert into private.app_settings (key, value) values
  ('invoice_email_url', 'https://<project-ref>.supabase.co/functions/v1/invoice-email'),
  ('invoice_email_secret', '<INVOICE_EMAIL_SECRET>')
on conflict (key) do update set value = excluded.value;
```

6. Test: `select public.requeue_invoice_email('<number of your own test invoice>');`
   and check the inbox.
7. Deploy the site, then push `20261215140000_invoices_private.sql`, which stops
   customers reading invoices through the API.

### Sign-in emails

Sent by Supabase Auth through Resend (Authentication > Emails > SMTP Settings):
sender `no-reply@send.textingstudio.com`, name `Texting Studio`, host
`smtp.resend.com`, port `465`, user `resend`, password = a Resend key of its own
(sending access only). Paste `supabase/templates/sign-in.html` into three
templates: Confirm signup, Magic Link and Change Email Address. A visitor
signing in for the first time gets the Change Email one.

Tests: `cd tests && npm install`, then `npm run unit`, `npx playwright test`
(needs `npx supabase start`), and `npm run integration` (needs
`npx supabase functions serve --env-file supabase/functions/.env.test`, with
`RAZORPAY_API_URL=http://host.docker.internal:18099`, `RESEND_API_URL=http://host.docker.internal:18098`,
`RESEND_API_KEY=re_local` and `INVOICE_EMAIL_SECRET=local_invoice_secret` in that file; never set the two
URLs on the live project). Edge Function unit tests: `deno test --node-modules-dir=none supabase/functions/_shared/`.

The admin list (`private.admin_emails`) is filled by hand in the Supabase SQL
editor and never committed. Local tests serve the site on port 8090 (8080 is
often taken by other Docker projects).
