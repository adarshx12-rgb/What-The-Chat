# GST Checkout and Invoices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Charge 18% GST on INR sales (split by the buyer's state), zero-rate foreign card sales under LUT, and have the site issue a numbered, immutable GST invoice for every Razorpay payment that customers can view and print.

**Architecture:** Pure TypeScript helpers (`_shared/gst.ts`, `_shared/invoice.ts`) decide tax and build invoice input from Razorpay webhook payloads. A Postgres security-definer function numbers and stores invoices in `public.invoices` (RLS owner-read, no client writes, immutable). The studio asks the buyer's state before INR checkout, lists invoices, and links to a static `invoice.html` page that renders one invoice through RLS.

**Tech Stack:** Supabase Postgres + pgTAP, Deno edge functions (`jsr:@std/assert`), Razorpay Checkout/webhooks, static HTML + `assets/credits.js`, Playwright e2e (system Edge), node:test.

**Spec:** `docs/superpowers/specs/2026-12-09-gst-invoices-design.md`

## Global Constraints

- INR charged = list price × 1.18 rounded to whole rupees: Pro monthly **58900** paise, yearly **471900**, credit pack **17600**. USD unchanged: 800 / 6400 / 299 cents.
- Invoice amounts work back from the total: `taxable = round2(total / 1.18)`, `gst = total − taxable`; intra-state `cgst = round2(gst / 2)`, `utgst = gst − cgst`. Lines always sum to the total exactly. Work in integer paise/cents.
- Seller state code is read from settings (`seller_state_code`, expected `35`, Andaman and Nicobar). Buyer in seller state → CGST + UTGST; other state → IGST.
- USD + international card → export, no tax, place of supply `96` ("outside India", GSTR-1 code). USD + domestic card or missing `international` → domestic, GST-inclusive on the INR value (`base_amount`), place of supply = seller state.
- Invoice numbers: `TS/<FY>/<6 digits>` (e.g. `TS/2627/000001`), credit notes `CN/<FY>/<6 digits>`; FY Apr–Mar by **IST** issue time; ≤16 characters; one gapless series each.
- Invoices are never updated or deleted; `user_id` becomes null on account deletion (no cascade). Seller details are copied into each row.
- Seller name, address, GSTIN, SAC, LUT ARN live only in `private.app_settings` rows filled by hand. **No real values in git** (migration, seed, tests use fakes).
- RLS on every table (existing pgTAP guard must keep passing). Customers SELECT only their own invoices; no client write policies.
- Never `scrollIntoView()` in the studio. Any new `display:` rule must keep the global `[hidden]{display:none !important}` behaviour.
- Commits only when the creator asks (CLAUDE.md). Commit steps below are prepared commands; run them only with the creator's go-ahead.
- pgTAP, integration and e2e suites need the local Supabase stack (Docker, shared 7.5 GB RAM). Tell the creator what `npx supabase start` uses before running it; `npx supabase stop` afterwards.

## Review Focus

1. **Webhook delivered twice, or `order.paid` and a retry racing** → exactly one invoice per Razorpay payment id. (Task 2 test `same payment id returns the existing invoice`; Task 4 integration repeat.)
2. **Payment at the financial-year boundary** (31 Mar 23:59 IST vs 1 Apr 00:00 IST) → old vs new series. (Task 1 `fySeries` tests.)
3. **Buyer changes state after subscribing** → renewals keep the state stored on the subscription's notes; a reused unpaid subscription with a different state is not reused. (Task 3 `reusableSubscriptionId` test, Task 4 renewal test.)
4. **Odd paise in the CGST/UTGST split** (₹89.85) → 44.93 + 44.92, totals exact. (Task 1 test.)
5. **Someone opens another user's invoice URL, or is signed out** → "Sign in to see this invoice" / "Invoice not found", never another buyer's data. (Task 6 e2e.)

---

### Task 1: GST tax helpers

**Files:**
- Create: `supabase/functions/_shared/gst.ts`
- Create: `supabase/functions/_shared/gst.test.ts`
- Create: `assets/gst-states.js` (browser copy of the state list)
- Modify: `supabase/functions/_shared/razorpay.ts` (`CREDIT_PACK.amounts.INR` → `17600`), `razorpay.test.ts` (expected amount)

**Interfaces:**
- Produces:
  - `GST_STATES: Record<string, string>`: 2-digit code → name, all 36 states/UTs plus `97` Other Territory (codes 01–38 per the GST portal; `35` Andaman and Nicobar Islands, `26` Dadra and Nagar Haveli and Daman and Diu, `38` Ladakh).
  - `isStateCode(code: unknown): code is string`
  - `type Treatment = 'domestic' | 'export'`
  - `taxSplit(input: { totalMinor: number; currency: 'INR' | 'USD'; international: boolean | null; inrValueMinor: number | null; buyerState: string | null; sellerState: string }): { treatment: Treatment; currency: 'INR' | 'USD'; placeOfSupply: string; taxableMinor: number; cgstMinor: number; utgstMinor: number; igstMinor: number; totalMinor: number; inrValueMinor: number | null }` (domestic USD comes back with `currency: 'INR'` and amounts in paise from `inrValueMinor`; if `inrValueMinor` is null it stays USD-denominated, domestic)
  - `fySeries(issuedAt: Date): string` → `'2627'`
  - `formatInvoiceNo(prefix: 'TS' | 'CN', fy: string, n: number): string`
  - `amountInWords(minor: number, currency: 'INR' | 'USD'): string` ("Rupees Five Hundred Eighty Nine Only", "Rupees Four Thousand Seven Hundred Nineteen Only", "US Dollars Eight Only", "US Dollars Two and Ninety Nine Cents Only"; Indian grouping: lakh, crore)
  - `window.WTC_GST_STATES` in `assets/gst-states.js`, same map.

- [ ] **Step 1: Write failing tests** in `gst.test.ts`:

```ts
Deno.test('INR in another state → IGST on the round total', () => {
  const r = taxSplit({ totalMinor: 58900, currency: 'INR', international: false, inrValueMinor: null, buyerState: '27', sellerState: '35' });
  assertEquals([r.treatment, r.placeOfSupply, r.taxableMinor, r.igstMinor, r.cgstMinor, r.utgstMinor], ['domestic', '27', 49915, 8985, 0, 0]);
});
Deno.test('INR in Andaman → CGST + UTGST, odd paise go to UTGST', () => {
  const r = taxSplit({ totalMinor: 58900, currency: 'INR', international: false, inrValueMinor: null, buyerState: '35', sellerState: '35' });
  assertEquals([r.cgstMinor, r.utgstMinor, r.igstMinor], [4493, 4492, 0]);
});
Deno.test('yearly and pack totals', () => {
  assertEquals(taxSplit({ totalMinor: 471900, currency: 'INR', international: false, inrValueMinor: null, buyerState: '27', sellerState: '35' }).taxableMinor, 399915);
  assertEquals(taxSplit({ totalMinor: 17600, currency: 'INR', international: false, inrValueMinor: null, buyerState: '27', sellerState: '35' }).taxableMinor, 14915);
});
Deno.test('INR paid with an international card is still domestic', () => { /* international:true, currency INR → treatment 'domestic' */ });
Deno.test('USD + international card → export, no tax, place 96', () => {
  const r = taxSplit({ totalMinor: 800, currency: 'USD', international: true, inrValueMinor: 70400, buyerState: null, sellerState: '35' });
  assertEquals([r.treatment, r.currency, r.placeOfSupply, r.taxableMinor, r.igstMinor, r.inrValueMinor], ['export', 'USD', '96', 800, 0, 70400]);
});
Deno.test('USD + domestic card → domestic in INR, CGST+UTGST in seller state', () => {
  const r = taxSplit({ totalMinor: 800, currency: 'USD', international: false, inrValueMinor: 70400, buyerState: null, sellerState: '35' });
  assertEquals([r.treatment, r.currency, r.placeOfSupply, r.totalMinor, r.taxableMinor, r.cgstMinor + r.utgstMinor], ['domestic', 'INR', '35', 70400, 59661, 10739]);
});
Deno.test('USD with international unknown → domestic', () => { /* international:null → 'domestic' */ });
Deno.test('fySeries switches at IST midnight on 1 April', () => {
  assertEquals(fySeries(new Date('2027-03-31T18:29:59Z')), '2627');
  assertEquals(fySeries(new Date('2027-03-31T18:30:00Z')), '2728');
  assertEquals(fySeries(new Date('2026-12-09T10:00:00Z')), '2627');
});
Deno.test('invoice number format', () => {
  assertEquals(formatInvoiceNo('TS', '2627', 1), 'TS/2627/000001');
  assertEquals(formatInvoiceNo('CN', '2627', 42).length <= 16, true);
});
Deno.test('amount in words', () => {
  assertEquals(amountInWords(58900, 'INR'), 'Rupees Five Hundred Eighty Nine Only');
  assertEquals(amountInWords(12345600, 'INR'), 'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only');
  assertEquals(amountInWords(299, 'USD'), 'US Dollars Two and Ninety Nine Cents Only');
});
Deno.test('browser state list matches the server list', async () => {
  const js = await Deno.readTextFile(new URL('../../../assets/gst-states.js', import.meta.url));
  const map = JSON.parse(js.match(/=\s*(\{[\s\S]*?\});/)![1]);
  assertEquals(map, GST_STATES);
});
```

Write `assets/gst-states.js` as `window.WTC_GST_STATES = { ...JSON object literal... };` so the regex + `JSON.parse` works (double-quoted keys and values).

- [ ] **Step 2:** `deno test supabase/functions/_shared/` → FAIL (module not found).
- [ ] **Step 3:** Implement `gst.ts` and `gst-states.js`; change `CREDIT_PACK.amounts.INR` to `17600` and its test.
- [ ] **Step 4:** `deno test supabase/functions/_shared/` → all PASS.
- [ ] **Step 5: Commit** (with creator's OK): `git add supabase/functions/_shared/gst* supabase/functions/_shared/razorpay* assets/gst-states.js && git commit -m "feat(billing): GST tax split, invoice numbering and words helpers"`

### Task 2: Invoices schema and numbering

**Files:**
- Create: `supabase/migrations/20261209120000_gst_invoices.sql`
- Create: `supabase/tests/invoices.test.sql`
- Modify: `supabase/seed.sql` (fake seller settings for local only: `seller_legal_name` 'Test Seller', `seller_trade_name` 'Texting Studio', `seller_address` 'Test address', `seller_state_code` '35', `seller_gstin` '35AAAAA0000A1Z5', `sac_code` '998314', `lut_arn` 'AD350000000000X')

**Interfaces:**
- Produces:
  - `public.profiles.billing_state text null check (billing_state ~ '^[0-9]{2}$')`
  - `private.invoice_counters (series text primary key, last_no integer not null)`
  - `public.invoices` columns: `id bigint identity pk`, `invoice_no text unique not null`, `kind text check in ('invoice','credit_note')`, `original_invoice_id bigint null references public.invoices`, `user_id uuid null references auth.users on delete set null`, `buyer_email text`, `issued_at timestamptz not null default now()`, `razorpay_payment_id text unique` (null for credit notes), `razorpay_order_id text`, `razorpay_subscription_id text`, `item text check in ('pro_month','pro_year','credit_pack')`, `description text not null`, `currency text check in ('INR','USD')`, `international boolean`, `treatment text check in ('domestic','export')`, `place_of_supply text not null`, `taxable_minor/cgst_minor/utgst_minor/igst_minor/total_minor bigint not null`, `inr_value_minor bigint null`, `seller_legal_name, seller_trade_name, seller_address, seller_state_code, seller_gstin, sac_code text not null`, `lut_arn text null`, `credit_reason text null`.
  - RLS policy `"read own invoices"`: `for select to authenticated using (user_id = auth.uid())`.
  - Trigger `invoices_immutable`: BEFORE UPDATE raises unless the only change is `user_id` → null; BEFORE DELETE always raises.
  - `public.issue_invoice(p jsonb) returns public.invoices` — security definer, `set search_path = ''`, EXECUTE revoked from public/anon/authenticated, granted to `service_role`. Keys: `payment_id, order_id, subscription_id, user_id, buyer_email, item, description, currency, international, treatment, place_of_supply, taxable_minor, cgst_minor, utgst_minor, igst_minor, total_minor, inr_value_minor, issued_at`. Behaviour: if a row with that `razorpay_payment_id` exists, return it unchanged. Else read seller settings (raise `'seller_settings_missing'` if any of name/address/state/gstin/sac is null; for `treatment='export'` also require `lut_arn`), compute series `'TS/' || fy` in IST from `issued_at`, `insert … on conflict do nothing` + `select … for update` on the counter, increment, insert invoice with `invoice_no = 'TS/' || fy || '/' || lpad(n,6,'0')`, return it.
  - `public.seller_state_code() returns text`: security definer, service_role only, reads `private.app_settings` (used by the webhook in Task 4).
  - **Deviation from the spec:** no `issue_pending_invoices()`. If seller settings are missing, `issue_invoice` raises, the webhook returns 500 and Razorpay retries. Filling the settings is a launch-checklist step before live keys (DEPLOYMENT.md, Task 7).
  - `public.issue_credit_note(p_invoice_no text, p_reason text) returns public.invoices` — same grants (run by the creator in the SQL editor as postgres). Copies the original with negated amounts, `kind='credit_note'`, own `CN/<fy>` series, `original_invoice_id`, `credit_reason`; raises if a credit note for that invoice already exists.

- [ ] **Step 1: Write failing pgTAP tests** (`select plan(N)` exact) covering: table has RLS and only policy `read own invoices`; `authenticated` can't call `issue_invoice`; first invoice is `TS/2627/000001`, second `…000002`; same payment id returns the existing invoice and count stays 1 (`same payment id returns the existing invoice`); `issued_at` `2027-03-31 18:30:00+00` gets `TS/2728/000001`; UPDATE of `total_minor` raises; DELETE raises; deleting the auth user leaves the invoice with `user_id` null; user A sees own invoice, user B sees zero rows (via `set local role authenticated` + `request.jwt.claims`); missing `seller_gstin` raises `seller_settings_missing`; export without `lut_arn` raises; `issue_credit_note` makes `CN/2627/000001` with negated totals, and a second call raises.
- [ ] **Step 2:** Explain Docker RAM to the creator, then `npx supabase start` and `npx supabase test db` → new tests FAIL.
- [ ] **Step 3:** Write the migration and seed values.
- [ ] **Step 4:** `npx supabase db reset && npx supabase test db` → both `credits.test.sql` (RLS guard) and `invoices.test.sql` PASS.
- [ ] **Step 5: Commit** (with OK): `feat(db): immutable GST invoices with gapless numbering`

### Task 3: Billing function — state and notes

**Files:**
- Modify: `supabase/functions/billing/index.ts`, `supabase/functions/_shared/razorpay.ts`, `razorpay.test.ts`

**Interfaces:**
- Consumes: `isStateCode` (Task 1), `profiles.billing_state` (Task 2).
- Produces:
  - Action `set_state` `{ action:'set_state', state:'27' }` → `{ ok:true }`; invalid → 400 `{ error:'bad_state' }`. Writes `profiles.billing_state` via the admin client.
  - `pack` and `create` with `currency:'INR'` require a saved `billing_state` → else 400 `{ error:'state_required' }`.
  - `packOrderFor(currency, userId, state: string | null)` adds `notes.state` (only for INR) and keeps `notes.kind='credit_pack'`, `notes.item='credit_pack'`.
  - Subscription create body `notes: { user_id, item: 'pro_month'|'pro_year', state? }`.
  - `reusableSubscriptionId(sub, planId, state: string | null)` also requires `(sub.notes?.state ?? null) === state`.
  - `assets/credits.js` error map gains `state_required: 'Choose your state first.'`, `bad_state: 'Choose a valid state.'` (wired in Task 5).

- [ ] **Step 1: Failing Deno tests:** `packOrderFor('INR','u-1','27').notes.state === '27'` and `.amount === 17600`; `packOrderFor('USD','u-1',null).notes.state === undefined`; `reusableSubscriptionId({status:'created',plan_id:'p',id:'s',notes:{state:'27'}}, 'p', '29') === null` and `…'27') === 's'`.
- [ ] **Step 2:** `deno test supabase/functions/_shared/` → FAIL.
- [ ] **Step 3:** Implement helpers and wire `set_state`, `state_required`, notes into `billing/index.ts` (read `profile.billing_state` before the `pack` branch — move the profile fetch above it).
- [ ] **Step 4:** `deno test supabase/functions/_shared/ && deno check --node-modules-dir=none supabase/functions/billing/index.ts supabase/functions/razorpay-webhook/index.ts` → PASS.
- [ ] **Step 5: Commit** (with OK): `feat(billing): ask the buyer's state for INR checkout`

### Task 4: Webhook issues invoices

**Files:**
- Create: `supabase/functions/_shared/invoice.ts`, `supabase/functions/_shared/invoice.test.ts`
- Modify: `supabase/functions/razorpay-webhook/index.ts`, `tests/integration/webhook.test.js`

**Interfaces:**
- Consumes: `taxSplit` (Task 1), `issue_invoice` (Task 2), notes shape (Task 3).
- Produces: `invoiceInputForEvent(event: any, sellerState: string): Record<string, unknown> | null` returning the `issue_invoice` jsonb (Task 2 keys) for:
  - `order.paid` with `order.notes.kind === 'credit_pack'` and a `payload.payment.entity`: item `credit_pack`, description `'100 credits (one-time)'`, state from `order.notes.state`.
  - `subscription.charged` with `payload.payment.entity`: item from `subscription.notes.item` (missing → `'pro_month'`), description `'Texting Studio Pro, monthly'` / `'…, yearly'`, state from `subscription.notes.state`.
  - Everything else (incl. `subscription.activated`) → `null`.
  - Uses `payment.amount`, `payment.currency`, `payment.international ?? payment.card?.international ?? null`, `payment.base_amount` when `payment.base_currency === 'INR'`, `payment.email`, `payment.created_at` (seconds) for `issued_at`.
- Webhook: reads `admin.rpc('seller_state_code')` once per request (Task 2), calls `admin.rpc('issue_invoice', { p })` after the existing pack/profile handling; any error → log + 500 (Razorpay retries). `seller_settings_missing` is logged as `console.error('invoice: seller settings missing')`.

- [ ] **Step 1: Failing Deno tests** in `invoice.test.ts`: pack paid in INR from state 27 → `{ item:'credit_pack', currency:'INR', treatment:'domestic', place_of_supply:'27', igst_minor:2685, total_minor:17600 }`; yearly renewal in USD international → `{ item:'pro_year', treatment:'export', place_of_supply:'96', igst_minor:0 }`; `subscription.activated` → `null`; `subscription.charged` without payment entity → `null`; renewal keeps `subscription.notes.state` even when the payment notes say otherwise.
- [ ] **Step 2:** `deno test supabase/functions/_shared/` → FAIL.
- [ ] **Step 3:** Implement `invoice.ts`, the `seller_state_code()` function, and the webhook call.
- [ ] **Step 4:** Deno tests PASS; then extend `tests/integration/webhook.test.js` with: signed `subscription.charged` (INR, state 35) creates one invoice with CGST+UTGST, posting it twice keeps one; signed `order.paid` USD international creates an export invoice. Run `npx supabase functions serve --env-file supabase/functions/.env.local` + `cd tests && npm run integration` → PASS.
- [ ] **Step 5: Commit** (with OK): `feat(billing): issue a GST invoice for every Razorpay payment`

### Task 5: Studio checkout UI, invoice list, "View invoice"

**Files:**
- Modify: `assets/credits.js`, `assets/credits-config.js`, `app/index.html`
- Test: `tests/e2e/billing.spec.js`, new `tests/e2e/invoices.spec.js`

**Interfaces:**
- Consumes: billing actions (Task 3), `public.invoices` RLS (Task 2), `window.WTC_GST_STATES` (Task 1).
- Produces:
  - `credits-config.js`: `prices.INR = { month:'₹499', year:'₹3,999', pack:'₹149', monthTotal:'₹589', yearTotal:'₹4,719', packTotal:'₹176' }`.
  - `WTCCredits.setBillingState(code: string): Promise<void>`, `WTCCredits.billingState(): string | null` (from the profile row, loaded in `refresh()`), `WTCCredits.listInvoices(): Promise<Array<{ invoice_no, issued_at, total_minor, currency, kind }>>` (newest first, limit 50), `WTCCredits.invoiceForPayment(paymentId: string): Promise<string | null>` (returns `invoice_no`).
  - `buyCreditPack` / `startCheckout` resolve `{ status: 'paid' | 'dismissed', paymentId: string | null }` (from the Razorpay handler's `razorpay_payment_id`); both call sites in `app/index.html` updated.
  - `app/index.html`: `<script src="../assets/gst-states.js">`; in `#planCard` a labelled `<select id="billingStateSelect">` ("Your state", placeholder "Choose your state") shown only for INR, change → `setBillingState`; `#upgradeBtn` and `#packBtn` disabled for INR until a state is saved. INR price lines read `₹499 + GST` with a muted line `₹589 incl. GST` (`#planTotal`, `#packTotal`; hidden for USD). New `<section id="invoicesSection">` in `#accountSection` ("Invoices", list of `invoice_no · date · amount · View` links to `../invoice.html?no=<encodeURIComponent(no)>`, `target="_blank" rel="noopener"`; "No invoices yet." when empty), loaded when the dialog opens. After `status:'paid'`, `#billingStatus` gets "Payment done · View invoice" once `invoiceForPayment` finds it (poll every 1.5 s, max 20 tries), else "Your invoice will appear under Invoices in a minute."

- [ ] **Step 1: Failing e2e tests:** INR selected → `#billingStateSelect` visible, `#upgradeBtn` disabled, `#planPrice` contains `₹499 + GST`, `#planTotal` contains `₹589 incl. GST`; choose `27` → button enabled and the profile row has `billing_state='27'`; USD → select and totals hidden, `$8`; invoice inserted for the user through `admin.rpc('issue_invoice', …)` appears in `#invoicesSection` with its number; Razorpay stub handler called with `razorpay_payment_id` of that invoice → `#billingStatus` contains a `View invoice` link to `invoice.html?no=TS%2F2627%2F…`. Update the existing upgrade test for the new return shape.
- [ ] **Step 2:** `cd tests && npx playwright test billing invoices` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS; full `npx playwright test` still PASS.
- [ ] **Step 5: Commit** (with OK): `feat(studio): GST prices, buyer state and invoices in the account dialog`

### Task 6: Printable invoice page

**Files:**
- Create: `invoice.html` (root)
- Modify: `scripts/build-site.mjs` (allowlist `invoice.html`; not in sitemap)
- Test: `tests/e2e/invoice-page.spec.js`

**Interfaces:**
- Consumes: `credits-config.js`, `credits.js` with `window.WTC_AUTH_ONLY = true` (no visitor session), `public.invoices` via `WTCCredits.client()`, `amountInWords` logic (port the same rules into the page script; the Task 1 words test values are reused in this task's e2e).
- Produces: `invoice.html?no=TS/2627/000001`, `<meta name="robots" content="noindex">`, A4 print CSS (`@page { size: A4; margin: 14mm }`, buttons hidden in print). Content: "Tax invoice" or "Credit note" (with "Against invoice <no>"); seller trade name, legal name, address, GSTIN; invoice no and date (IST, `DD Mon YYYY`); buyer email, buyer state name + code (domestic) or "Outside India" (export); place of supply; table row: description, SAC, taxable; tax rows only when non-zero (CGST 9%, UTGST 9%, IGST 18%); total; total in words; export line "Supply meant for export under LUT without payment of integrated tax (LUT ARN <lut_arn>)"; footer "This is a computer-generated invoice." and a Print button. States: signed out → "Sign in to see this invoice" with a link to `app/index.html?signin=1`; no row → "Invoice not found".

- [ ] **Step 1: Failing e2e tests:** owner opens an INR state-35 invoice → shows `CGST 9%`, `UTGST 9%`, `₹589.00`, "Rupees Five Hundred Eighty Nine Only", the seed GSTIN; export invoice shows the LUT line and no tax rows; credit note shows "Credit note" and "Against invoice"; second user opening the same URL sees "Invoice not found"; signed-out sees "Sign in to see this invoice"; `page.emulateMedia({ media: 'print' })` hides the Print button; zero console errors.
- [ ] **Step 2:** `cd tests && npx playwright test invoice-page` → FAIL.
- [ ] **Step 3:** Implement page + allowlist line.
- [ ] **Step 4:** Tests PASS; `npm run build` lists `dist/invoice.html`; `cd tests && npm run unit` (site links, no secrets) PASS.
- [ ] **Step 5: Commit** (with OK): `feat(site): printable GST invoice page`

### Task 7: Public copy, report query, docs

**Files:**
- Modify: `index.html` (pricing `data-inr` → `₹499 + GST`, `₹3,999 + GST`, `₹149 + GST`; JSON-LD `offers` INR prices unchanged, add `priceSpecification.valueAddedTaxIncluded: false` for INR offers), `refund-policy.html`, `terms-and-conditions.html` (one sentence each: Indian customers pay 18% GST on top; a GST invoice is in the account), `privacy-policy.html` + the account-deletion note in `app/index.html` ("Invoices are kept for as long as tax law requires."), `CLAUDE.md` (new "GST invoices" section), `DEPLOYMENT.md` (settings to fill in SQL editor, new INR plan amounts 58900/471900, `issue_credit_note` usage)
- Create: `supabase/snippets/gst-report.sql`
- Test: `tests/e2e/homepage-pricing.spec.js`

**Interfaces:**
- Consumes: `public.invoices` (Task 2).
- Produces: `gst-report.sql` with a `\set`-free header comment telling the creator to edit the two dates, and three queries for a month (IST): B2C by `place_of_supply` with taxable/cgst/utgst/igst sums (domestic, credit notes netted); exports with count, USD total and `inr_value_minor` total; invoice number range and count per series (for GSTR-1 Table 13, documents issued).

- [ ] **Step 1: Failing test:** homepage INR pricing shows `₹499 + GST` (update `homepage-pricing.spec.js`).
- [ ] **Step 2:** Run it → FAIL.
- [ ] **Step 3:** Make the copy, docs and snippet changes. Keep homepage/JSON-LD/FAQ in sync (CLAUDE.md SEO notes); `index.html` is CRLF.
- [ ] **Step 4:** `npx playwright test homepage-pricing` and `npm run unit` → PASS; run `gst-report.sql` against the local DB after Task 4's integration test data → returns rows without errors.
- [ ] **Step 5: Commit** (with OK): `docs: GST pricing copy, invoice retention, GST report query`
