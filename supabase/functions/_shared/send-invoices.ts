// Sends the invoices waiting in private.invoice_emails. Safe to run twice at
// once: the database hands each invoice to one run only.
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { invoiceDoc, invoiceEmail, type InvoiceRow } from './invoice-doc.ts';
import { invoicePdf } from './invoice-pdf.ts';

const FROM = 'Texting Studio <billing@send.textingstudio.com>';
const REPLY_TO = 'support@textingstudio.com';
const BATCH = 10;

type Claim = { invoice: InvoiceRow; original_no: string | null; round: number };
/** Throws when the email was not accepted. The same key must never send two copies. */
export type Send = (key: string, body: object) => Promise<void>;

// deno-lint-ignore no-explicit-any
export async function sendInvoices(admin: any, send: Send): Promise<{ sent: number; failed: number }> {
  const { data, error } = await admin.rpc('claim_invoice_emails', { p_limit: BATCH });
  if (error) throw new Error('claim failed: ' + error.message);
  const result = { sent: 0, failed: 0 };
  for (const { invoice, original_no, round } of (data ?? []) as Claim[]) {
    let problem: string | null = null;
    try {
      const pdf = await invoicePdf(invoiceDoc(invoice, original_no), invoice.issued_at);
      await send(`${invoice.invoice_no}/${round}`, {
        from: FROM, to: [invoice.buyer_email], reply_to: REPLY_TO, ...invoiceEmail(invoice),
        attachments: [{ filename: invoice.invoice_no.replaceAll('/', '-') + '.pdf', content: encodeBase64(pdf) }],
      });
      result.sent++;
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
      result.failed++;
      console.error('invoice email failed', invoice.invoice_no, problem);
    }
    const { error: e2 } = await admin.rpc('finish_invoice_email', { p_invoice_id: invoice.id, p_error: problem });
    if (e2) console.error('invoice email not recorded', invoice.invoice_no, e2.message);
  }
  return result;
}

/** Compares hashes, so the time taken says nothing about the secret. An unset secret never matches. */
export async function secretMatches(given: string, expected: string): Promise<boolean> {
  if (!given || !expected) return false;
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([hash(given), hash(expected)]);
  return a.reduce((diff, x, i) => diff | (x ^ b[i]), 0) === 0;
}
