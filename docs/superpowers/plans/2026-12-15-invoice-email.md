# Invoice Email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email every new invoice as a PDF and remove invoices from the website.

**Architecture:** A trigger on `public.invoices` queues each invoice in `private.invoice_emails`. A one-minute cron job calls the `invoice-email` function, which claims due rows, draws the PDF and sends it through Resend. Payment code is untouched.

**Tech Stack:** Postgres (pg_cron, pg_net), Supabase Edge Functions (Deno 2), pdf-lib, Resend API.

**Spec:** `docs/superpowers/specs/2026-12-15-invoice-email-design.md`

## Global Constraints

- Never commit real seller details or keys. No commits, pushes or live changes without the creator's OK.
- From `Texting Studio <billing@send.textingstudio.com>`, reply-to `support@textingstudio.com`.
- Subject `Your Texting Studio invoice <no>`; the email text never contains the seller address.
- Site copy after payment: `Payment done. <message> Your invoice will be emailed to you.`
- Never use the word "fake" in published copy. Credits and Pro never depend on email.

## Review Focus

- Email sent but recording it fails: the next run must not deliver a second copy (same idempotency key).
- Invoice re-queued by hand within 24 hours: it must really be sent again (new key).
- Buyer deleted their account before the send: still emailed, from the copied `buyer_email`.
- Two runs at once: each invoice is claimed by only one.
- Text the font lacks (non-Latin email address): the PDF still renders.

### Task 1: Queue in the database

**Files:** Create `supabase/migrations/20261215130000_invoice_email.sql`, `supabase/tests/invoice_email.test.sql`, `supabase/snippets/invoice-email.sql`; modify `supabase/security/rls.sql`, `supabase/tests/invoices.test.sql` (truncate cascade).

**Interfaces, all service_role only:**
- `private.invoice_emails(invoice_id bigint pk, status text, attempts int, round int default 1, queued_at, next_try_at, sent_at, last_error)`
- `public.claim_invoice_emails(p_limit int) returns setof jsonb`: `{invoice: <row>, original_no: text|null, round: int}`; increments attempts, leases the row for 10 minutes, `for update skip locked`
- `public.finish_invoice_email(p_invoice_id bigint, p_error text) returns text`: null error gives `sent`; else `pending` with backoff (5 min doubling, capped at 4 h) or `failed` once queued over 24 hours ago
- `public.requeue_invoice_email(p_invoice_no text) returns text`: pending again, round + 1
- `private.run_invoice_emails()`: `net.http_post` only when a row is due and settings `invoice_email_url` and `invoice_email_secret` exist; cron job `wtc-invoice-emails`, every minute

- [ ] Write pgTAP tests: one queue row per invoice and credit note; none without `buyer_email`; a second claim returns nothing; finish sent; finish error backs off; failed after 24 h; requeue raises round; deleted account still claimable; authenticated gets 42501; cron job exists.
- [ ] `npx supabase test db` fails; write the migration; `npx supabase db reset`; tests pass.

### Task 2: PDF and email content

**Files:** Create `supabase/functions/_shared/invoice-doc.ts`, `invoice-pdf.ts`, `invoice-doc.test.ts`. (Changed while building: built-in Helvetica and a drawn ₹ instead of an embedded Roboto, because of the 2 s processor limit.)

**Interfaces:**
- `type InvoiceRow` (columns of `public.invoices`)
- `invoiceDoc(inv: InvoiceRow, originalNo: string | null): InvoiceDoc`: plain strings and rows, same rules as `invoice.html`
- `invoiceEmail(inv: InvoiceRow): { subject: string; text: string; html: string }`
- `invoicePdf(doc: InvoiceDoc, issuedAt: string): Promise<Uint8Array>`: deterministic, dates taken from `issuedAt`

- [ ] Tests: UTGST split, SGST for a seller state such as 27, IGST, export with LUT note, credit note with reason and original number; subject; no address in text or html; same bytes twice; non-Latin email does not throw; one page.
- [ ] Implement; `deno test supabase/functions/_shared/` passes; render a PDF and look at it.

### Task 3: Sender function

**Files:** Create `supabase/functions/invoice-email/index.ts`, `supabase/functions/_shared/send-invoices.ts`, `send-invoices.test.ts`; modify `supabase/config.toml` (`verify_jwt = false`), `.github/workflows/ci.yml`.

**Interfaces:** `sendInvoices(admin, send: (key: string, body: object) => Promise<void>): Promise<{sent: number; failed: number}>`. Env: `INVOICE_EMAIL_SECRET`, `RESEND_API_KEY`, optional `RESEND_API_URL` (tests only). Header `x-invoice-secret`. Idempotency key `<invoice_no>/<round>`.

- [ ] Tests with a stub admin and sender: success finishes with null; one failure does not stop the others; same key when recording fails and the row is claimed again; new key after requeue.
- [ ] Implement, constant-time secret check, 401 when wrong or unset; `deno check` passes.
- [ ] End to end locally: real database and function against a stand-in Resend (`tests/integration/invoice-email.test.js`).

### Task 4: Website

**Files:** Modify `app/index.html`, `assets/credits.js`, `scripts/build-site.mjs`, `privacy-policy.html`, e2e tests; delete `invoice.html`, `tests/e2e/invoice-page.spec.js`; create `supabase/migrations/20261215140000_invoices_private.sql` (drop the read policy, revoke SELECT from authenticated); update `rls.sql` and pgTAP to match.

- [ ] Change e2e first: no `#invoicesSection`; after payment `#billingStatus` is the exact copy above with no link. Then implement.
- [ ] Unit, database, e2e billing tests and `npm run build` pass.

### Task 5: Docs and release

- [ ] Update `DEPLOYMENT.md` (Resend, DNS, secrets, two settings, resend and failed snippets, release order) and `CLAUDE.md`.
- [ ] Release, each step with the creator's OK: Resend + DNS + key; function and first migration; one test email by requeuing a test invoice; site; second migration.
