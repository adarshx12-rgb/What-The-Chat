import { assert, assertEquals, assertNotEquals } from 'jsr:@std/assert@1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { invoiceDoc, invoiceEmail, type InvoiceRow } from './invoice-doc.ts';
import { invoicePdf } from './invoice-pdf.ts';

const row = (over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id: 3, invoice_no: 'TS/2627/000003', kind: 'invoice', buyer_email: 'buyer@example.com', buyer_country: 'IN',
  issued_at: '2026-12-14T19:00:00+00:00', item: 'credit_pack', description: '100 credits (one-time)',
  currency: 'INR', treatment: 'domestic', place_of_supply: '35',
  taxable_minor: 8390, cgst_minor: 755, utgst_minor: 755, igst_minor: 0, total_minor: 9900,
  seller_legal_name: 'Test Seller', seller_trade_name: 'Test Trade', seller_address: '12 Test Street, Test City',
  seller_state_code: '35', seller_gstin: '35AAAAA0000A1Z5', sac_code: '998439', lut_arn: null, credit_reason: null, ...over,
});

Deno.test('own state: CGST + UTGST, place of supply is just India, date in India time', () => {
  const d = invoiceDoc(row(), null);
  assertEquals(d.title, 'Tax invoice');
  assertEquals(d.date, '15 Dec 2026');
  assertEquals(d.placeOfSupply, 'India');
  assertEquals(d.buyerLocation, 'Andaman and Nicobar Islands, India');
  assertEquals(d.rows, [
    { label: '100 credits (one-time)', sac: '998439', amount: '₹83.90' },
    { label: 'CGST 9%', sac: '', amount: '₹7.55' },
    { label: 'UTGST 9%', sac: '', amount: '₹7.55' },
  ]);
  assertEquals(d.total, '₹99.00');
  assertEquals(d.words, 'Rupees Ninety Nine Only');
  assertEquals(d.notes, []);
  assert(d.footer.includes('35AAAAA0000A1Z5'));
});

Deno.test('a seller in a normal state charges SGST, not UTGST', () => {
  const d = invoiceDoc(row({ seller_state_code: '27', place_of_supply: '27' }), null);
  assertEquals(d.rows[2].label, 'SGST 9%');
});

Deno.test('another state: IGST and the state with its code', () => {
  const d = invoiceDoc(row({ place_of_supply: '27', cgst_minor: 0, utgst_minor: 0, igst_minor: 1510 }), null);
  assertEquals(d.placeOfSupply, 'Maharashtra (27)');
  assertEquals(d.rows.map((r) => r.label), ['100 credits (one-time)', 'IGST 18%']);
});

Deno.test('export: dollars, outside India, LUT note', () => {
  const d = invoiceDoc(row({ currency: 'USD', treatment: 'export', place_of_supply: '96', buyer_country: 'GB',
    taxable_minor: 299, cgst_minor: 0, utgst_minor: 0, total_minor: 299, lut_arn: 'AD350000000000X' }), null);
  assertEquals([d.placeOfSupply, d.buyerLocation, d.total], ['Outside India', 'United Kingdom', '$2.99']);
  assertEquals(d.notes, ['Supply meant for export under LUT without payment of integrated tax (LUT ARN AD350000000000X).']);
});

Deno.test('credit note: names the invoice, the reason and negative amounts', () => {
  const cn = row({ kind: 'credit_note', invoice_no: 'CN/2627/000001', credit_reason: 'Charged twice',
    taxable_minor: -8390, cgst_minor: -755, utgst_minor: -755, total_minor: -9900 });
  const d = invoiceDoc(cn, 'TS/2627/000003');
  assertEquals([d.title, d.against, d.total], ['Credit note', 'Against invoice TS/2627/000003', '-₹99.00']);
  assertEquals(d.notes, ['Reason: Charged twice']);
  const mail = invoiceEmail(cn);
  assertEquals(mail.subject, 'Your Texting Studio credit note CN/2627/000001');
  assert(mail.text.includes('₹99.00') && !mail.text.includes('-₹'));
});

Deno.test('email: subject, purchase and amount, never the address', () => {
  const m = invoiceEmail(row());
  assertEquals(m.subject, 'Your Texting Studio invoice TS/2627/000003');
  for (const body of [m.text, m.html]) {
    assert(body.includes('100 credits (one-time)'));
    assert(body.includes('₹99.00'));
    assert(body.includes('Your invoice is attached.'));
    assert(!body.includes('Test Street'));
  }
});

Deno.test('pdf: one page, same bytes every time (retries must match), odd characters do not break it', async () => {
  const d = invoiceDoc(row(), null);
  const a = await invoicePdf(d, row().issued_at);
  assertEquals(a, await invoicePdf(d, row().issued_at));
  assertEquals((await PDFDocument.load(a)).getPageCount(), 1);
  const odd = await invoicePdf(invoiceDoc(row({ buyer_email: 'पाठक@例え.jp' }), null), row().issued_at);
  assertNotEquals(odd.length, 0);
});

Deno.test('pdf: long texts wrap and stay on one page', async () => {
  const long = row({ seller_address: 'Very long address line, '.repeat(12), buyer_email: 'x'.repeat(200) + '@example.com' });
  assertEquals((await PDFDocument.load(await invoicePdf(invoiceDoc(long, null), long.issued_at))).getPageCount(), 1);
});
