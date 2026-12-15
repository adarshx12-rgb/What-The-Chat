# Invoices by email (design, 2026-12-15)

Status: approved by the creator 2026-12-15, built. Builds on `2026-12-09-gst-invoices-design.md`.

## Why

The invoice carries the seller's address. The creator does not want it shown on
the website, and expects few people to open an emailed invoice. Customers should
not have to ask for one: it is sent automatically, as most websites do.

## Goals

- Every new invoice is emailed as a PDF automatically: packs, first Pro payment, each renewal, and credit notes.
- Invoices are no longer shown anywhere on the website.
- An email problem never delays or breaks credits, Pro or the invoice record.
- Each invoice is emailed once; failed sends are retried.

Non-goals: welcome emails, owner alerts, customer GSTIN, emailing the two
existing test invoices. Moving sign-in emails to Resend is a separate change.

## Constraints

- The PDF must keep the GST fields, including the address. The email text itself does not mention the address.
- Invoice rows stay permanent and unchanged.
- The Resend key lives only in Supabase secrets.
- Resend free tier: 100 emails a day, 3,000 a month (re-check at setup).

## Approaches

1. **Waiting list + separate sender (chosen by the builder; the creator left the how open).** A database
   trigger queues each new invoice; a small function, run every minute, sends what is queued.
   The payment code is untouched, retries are built in, credit notes are covered. Cost: the email arrives a minute or two after payment.
2. Send inside the Razorpay webhook. Immediate, but a slow or failing email service would sit in the
   payment path, and failed sends would still need a retry job.
3. Invoice as email text, no PDF. Simplest, but puts the address in plain view in the inbox and is a poor document to keep.

## Design

**Database** (new migration)
- `private.invoice_emails`: `invoice_id` (primary key), `status` (pending / sent / failed), `attempts`, `next_try_at`, `sent_at`, `last_error`. RLS on, no client access.
- Trigger after insert on `public.invoices` adds a pending row when there is a `buyer_email`. Existing invoices are not queued.
- Service-role functions to claim due rows (safe if two runs overlap) and to record the result. Retries back off; after about 24 hours the row becomes `failed`.
- A one-minute `pg_cron` job calls the sender through `pg_net`, only when something is due.
- Once the new site is live, `authenticated` loses SELECT on `public.invoices`, so the address cannot be read through the API either.

**Function `invoice-email`**
- Accepts only calls carrying a shared secret.
- Draws the A4 PDF with the same fields and rules as today's `invoice.html` (tax lines, place of supply, export/LUT note, credit notes, amount in words). Uses the PDF's built-in font with the ₹ sign drawn as a shape (an embedded font went over the function's 2 s processor limit).
- Sends through Resend with the invoice number as idempotency key, so a retry does not send a duplicate.
- From `Texting Studio <billing@send.textingstudio.com>`, replies to `support@textingstudio.com`.
- Subject: `Your Texting Studio invoice TS/2627/000003`. Body: thanks, what was bought, the amount, "Your invoice is attached."

**Website**
- After payment: "Payment done. 100 credits added. Your invoice will be emailed to you."
- Remove the Invoices list, the "View invoice" link, `listInvoices()` / `invoiceForPayment()`, and `invoice.html` (also from the build).
- Privacy policy: name Resend as the email provider. Check the refund policy and other pages for wording about invoices in the account.

**If a customer loses it:** they write to support; a SQL snippet queues that invoice again. Another snippet lists failed sends.

## Testing

- Unit: PDF contents for CGST+UTGST, IGST, export and credit note; ₹ renders; email text has no address.
- Database: one queue row per invoice, overlapping claims, retry and give-up, no client access.
- Integration: against a stand-in Resend, covering success, failure then retry, and no duplicates.
- Browser: no invoice list or link, new message after payment.
- Live: one email to the creator's own inbox before the website copy is removed.

## Order of release

1. Creator: Resend account, DNS records in Cloudflare, key in Supabase.
2. Migration and function, then the live email test.
3. Website, then remove client read access.

Each live step needs the creator's approval.
