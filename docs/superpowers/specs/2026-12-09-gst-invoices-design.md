# GST checkout and invoices: design

Date: 2026-12-09. Status: approved by the creator 2026-12-09 (round totals).

## Why

OneBorne Creations (sole proprietorship, Texting Studio is its brand) is GST-registered since Nov 2026. Before live Razorpay keys go in, every sale must be taxed correctly and get a legally valid GST invoice, and the data must be good enough to file GSTR-1/3B. Today the billing code has no tax handling at all: the customer picks ₹ or $ and pays the plain price.

Success: an Indian customer sees "₹499 + GST", picks their state, pays ₹589, and can open a correct, numbered GST invoice in their account. A foreign customer pays $8 and gets an export invoice with the LUT line. Renewals and credit packs get invoices automatically. The creator can export one month's sales for their return.

## Goals

- 18% GST on every INR sale, on top of today's prices (creator confirmed prices are without GST, 2026-11-03).
- Correct tax split by the customer's state: Andaman and Nicobar buyer → CGST 9% + UTGST 9%; any other state → IGST 18%.
- Zero-rated export invoices for foreign customers (USD, international card), with the LUT wording.
- The site creates every invoice itself (creator's choice, 2026-12-09): numbered in one unbroken series per financial year, stored permanently, viewable and printable (browser "Save as PDF") by the customer.
- Invoices for subscription first charges, every renewal, and credit packs.
- Credit notes for the refunds the refund policy allows (duplicate charges etc.).
- Enough stored data per sale to fill GSTR-1 (B2C by state, exports with INR value).

## Non-goals (for now)

- Emailing invoices. GST law requires issuing the invoice, not emailing it; making it available in the account counts, and Razorpay emails its own payment receipt. Email comes later once Resend is set up (creator agreed 2026-12-09), on top of this, nothing here changes.
- Customer GSTIN / B2B invoices with input tax credit. The creator decided against the field (2026-12-09). Business buyers get a normal B2C invoice.
- E-invoicing (IRN): only above ₹5 crore turnover.
- Server-made PDF files.
- US sales tax / EU VAT (see payments-international notes; Merchant of Record later if needed).
- Automatic filing. The creator files returns themselves; this only produces the numbers.

## Anti-goals (would make this a failure even if it works)

- A gap, duplicate or reuse in invoice numbers.
- An invoice that changes after it's issued (seller details, amounts, tax).
- Invoices disappearing when a customer deletes their account (GST law: keep records 72 months).
- The registered address or GSTIN committed to the public GitHub repo, or shown anywhere on the public site other than inside a buyer's own invoice.
- Charging GST twice, or charging a foreign customer GST.

## Constraints

- Stack stays as is: Supabase (Postgres + edge functions), Razorpay Checkout, static pages, no build step, no new libraries.
- Credits/Pro logic, the 60 s free cap, watermarking and the recorder are untouched.
- Enforcement model unchanged: all writes go through the webhook or security-definer SQL functions; customers can only SELECT their own rows (RLS on every table, pgTAP guard).
- Razorpay account isn't active yet (re-registration in progress), so everything is built and tested against fake webhook payloads and later Razorpay test mode.

## Approaches considered

- **A. Invoices stored in Supabase, shown as a printable page (chosen).** The webhook creates the invoice when a payment is confirmed; the account dialog lists them; `invoice.html` renders one for printing. No new services.
- B. A plus a server-made PDF emailed via Resend. More parts, and blocked on the unfinished email setup. Can be added on top of A later.
- C. Razorpay's own invoices. No invoices for one-time orders, no control over the state split or export wording. Dropped.

## Decisions made with the creator

- Prices shown stay ₹499 / ₹3,999 / ₹149 and $8 / $64 / $2.99; INR gets "+ GST".
- The site makes the invoices (approach A).
- The **full registered address** is printed on invoices (option 1, 2026-12-09). Only paying customers see it, inside their own invoice.
- No customer GSTIN field. Email later, after Resend. "View invoice" shown right after payment.

## Design

### Tax rules (one pure function, unit-tested)

`taxTreatment({ currency, international, buyerState, sellerState })` in `_shared/gst.ts`:

| Currency | Card | Treatment |
|---|---|---|
| INR | any | Domestic. Taxable = list price; tax 18% on top. Split by `buyerState` vs seller state. |
| USD | international | Export, zero-rated under LUT. No tax. |
| USD | Indian (domestic) card | Domestic. The USD amount already paid is treated as GST-inclusive: taxable = INR value / 1.18. State unknown → place of supply = seller's state (CGST + UTGST). Invoice in INR. Rare: USD always costs more than INR + GST, so nobody uses it to dodge GST. |

`international` comes from the Razorpay payment entity (`payment.international`, falling back to `card.international`). Missing → treat as domestic (safer: GST paid rather than wrongly zero-rated).

### Amounts charged (creator chose round totals, 2026-12-09)

The amount charged is the list price + 18% rounded to whole rupees. The invoice works backwards from that total: taxable = round2(total / 1.18), GST = total − taxable. For CGST + UTGST, CGST = round2(GST / 2) and UTGST = GST − CGST, so the lines always add up to the total exactly.

| Item | Taxable | GST | Charged |
|---|---|---|---|
| Pro monthly | ₹499.15 | ₹89.85 | ₹589 |
| Pro yearly | ₹3,999.15 | ₹719.85 | ₹4,719 |
| Credit pack | ₹149.15 | ₹26.85 | ₹176 |

The creator creates the INR Razorpay plans at 58900 and 471900 paise in the new account. `CREDIT_PACK.amounts.INR` becomes 17600 and the webhook check accepts that amount. USD amounts unchanged. The site still shows "₹499 + GST", with the total ("₹589 incl. GST") shown next to the Upgrade/Buy button so nobody is surprised at checkout.

### Customer's state

- INR checkout needs the buyer's state. The plan card gets a "Your state" select (all 36 states/UTs with GST state codes) shown when ₹ INR is selected; Upgrade/Buy stays disabled until chosen.
- Saved on `profiles.billing_state` (2-digit GST state code) through a new billing action `set_state` (server validates against the list), pre-filled next time.
- It is also put in the Razorpay order/subscription `notes.state` at checkout. The invoice uses the state from the notes of that payment, so a later change doesn't rewrite history; renewals use the subscription's notes.

### Seller details (never in git)

Stored in `private.app_settings` and filled by hand in the Supabase SQL editor (like `admin_emails`): `seller_legal_name`, `seller_trade_name` (Texting Studio), `seller_address`, `seller_state_code` (35 = Andaman and Nicobar), `seller_gstin`, `sac_code`, `lut_arn`. The migration inserts no real values. If any required one is missing when a payment arrives, the webhook still records the payment, logs an error, and the invoice is created later by a retry function (`issue_pending_invoices()`) once settings exist. Each invoice **copies** the seller details into its own row at issue time, so later changes never alter old invoices.

### Data model (new migration)

- `private.invoice_counters (series text primary key, last_no int)`. Series = `TS/2627` (financial year Apr–Mar, by IST issue date) and `CN/2627` for credit notes.
- `public.invoices`: id, `invoice_no` (unique, e.g. `TS/2627/000001`, ≤16 chars), `kind` ('invoice' | 'credit_note'), `original_invoice_id` (credit notes), `user_id` (**nullable, `on delete set null`**, not cascade), `buyer_email` (copied at issue), `issued_at`, `razorpay_payment_id` (unique, makes webhooks idempotent), `razorpay_order_id` / `razorpay_subscription_id`, `item` ('pro_month' | 'pro_year' | 'credit_pack'), `description`, `currency`, `international` (bool), `treatment` ('domestic' | 'export'), `place_of_supply` (state code or 'outside India'), `taxable`, `cgst`, `sgst_utgst`, `igst`, `total` (numeric, in the invoice currency), `inr_value` (export: Razorpay `base_amount`), seller snapshot columns, `sac_code`, `lut_arn`.
- RLS: customers SELECT only `user_id = auth.uid()`. No client writes. Rows are never updated or deleted (a trigger rejects UPDATE/DELETE except the `user_id → null` cascade).
- `private.issue_invoice(...)` security definer: locks the counter row (`select … for update`), takes the next number, inserts. Called by the webhook through the service role.
- `issue_credit_note(invoice_no, reason)`: run by the creator in the SQL editor when refunding; creates a CN row with negative amounts mirroring the original.

### Webhook

`razorpay-webhook` already handles `order.paid` (packs) and `subscription.charged` (each subscription payment, first and renewals). For both it now also builds an invoice from `payload.payment.entity` (amount, currency, `international`, `base_amount`, id) plus the notes. Invoice creation is idempotent on the payment id. If it fails, return 500 so Razorpay retries (same pattern as today). `subscription.activated` creates no invoice (it has no payment of its own; the matching `subscription.charged` does).

### Customer-facing pages

- **After payment**: when Razorpay Checkout succeeds, the billing status line reads "Payment done · View invoice". The invoice is created by the webhook, so the studio polls the user's latest invoice for that payment id for up to ~30 s; until it appears the link reads "Your invoice will appear under Invoices in a minute".
- **Account dialog** (`app/index.html`): an "Invoices" list under the plan (number, date, amount, "View"). Loaded with the user's Supabase session.
- **`invoice.html?no=…`** (root, added to the build allowlist and `noindex`): loads the invoice through RLS, renders a standard GST tax invoice (or credit note), with a Print button and print CSS for A4. Labels: "Tax invoice", seller name/trade name/address/GSTIN, invoice no/date, buyer email + state, place of supply, SAC, taxable, tax lines, total in words, and for exports "Supply meant for export under LUT without payment of integrated tax" + LUT ARN. Not signed in or not their invoice → a plain "Sign in to see this invoice" message.
- **Price display**: INR prices read "₹499 + GST" in the studio plan card and on the homepage pricing cards; the refund and terms pages mention GST for Indian customers.

### Account deletion

Deletion keeps invoices (user_id becomes null, email copy stays). The account-deletion note and privacy policy say invoices are kept for the period tax law requires.

### Reports

`supabase/snippets/gst-report.sql`: one month's totals for GSTR-1 (B2C by place of supply and rate, exports with INR value, credit notes) and 3B, run in the SQL editor.

## Testing

- Deno unit tests for `taxTreatment`, amounts, totals and number formatting.
- pgTAP: RLS on `invoices`, no client writes, numbering under concurrent calls stays gapless, rows can't be updated, deletion of a user keeps invoices.
- Webhook tests with fake `order.paid` / `subscription.charged` payloads (INR any state, INR A&N, USD international, USD domestic card, duplicate delivery, missing seller settings).
- Playwright: state select gating INR checkout, invoices list, invoice page render + print layout, "+ GST" display.

## Left to the builder

- Exact invoice page layout (within the required fields above) and print CSS.
- Total-in-words helper.
- Where in the account dialog the state select and invoice list sit.

## Open items for the creator (not blocking the build)

- Confirm the **SAC code** with a CA (likely 998314 or 998431); it's a setting, not code.
- **LUT for FY 2026-27**: the acknowledgement was never saved. Exports zero-rated without a valid LUT means IGST is due. Check its status on the portal and note the ARN for `lut_arn`.
- Create the INR plans at the new amounts in the new Razorpay account.
