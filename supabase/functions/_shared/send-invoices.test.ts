import { assertEquals } from 'jsr:@std/assert@1';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { secretMatches, sendInvoices } from './send-invoices.ts';

const invoice = (id: number) => ({
  id, invoice_no: `TS/2627/00000${id}`, kind: 'invoice', buyer_email: `b${id}@example.com`, buyer_country: 'IN',
  issued_at: '2026-12-15T10:00:00Z', item: 'credit_pack', description: '100 credits (one-time)', currency: 'INR',
  treatment: 'domestic', place_of_supply: '35', taxable_minor: 8390, cgst_minor: 755, utgst_minor: 755, igst_minor: 0, total_minor: 9900,
  seller_legal_name: 'S', seller_trade_name: 'S', seller_address: 'A', seller_state_code: '35', seller_gstin: 'G', sac_code: '998439',
  lut_arn: null, credit_reason: null,
});
// deno-lint-ignore no-explicit-any
function fakeAdmin(claims: any[], finishError: string | null = null) {
  const finished: [number, string | null][] = [];
  return {
    finished,
    rpc(name: string, p: Record<string, unknown>) {
      if (name === 'claim_invoice_emails') return Promise.resolve({ data: claims, error: null });
      finished.push([p.p_invoice_id as number, p.p_error as string | null]);
      return Promise.resolve({ data: null, error: finishError && { message: finishError } });
    },
  };
}

Deno.test('sends each invoice with its PDF and records it', async () => {
  const admin = fakeAdmin([{ invoice: invoice(1), original_no: null, round: 1 }]);
  // deno-lint-ignore no-explicit-any
  const sent: [string, any][] = [];
  assertEquals(await sendInvoices(admin, (k, b) => { sent.push([k, b]); return Promise.resolve(); }), { sent: 1, failed: 0 });
  const [key, body] = sent[0];
  assertEquals(key, 'TS/2627/000001/1');
  assertEquals([body.from, body.to, body.reply_to], ['Texting Studio <billing@send.textingstudio.com>', ['b1@example.com'], 'support@textingstudio.com']);
  assertEquals(body.subject, 'Your Texting Studio invoice TS/2627/000001');
  assertEquals(body.attachments[0].filename, 'TS-2627-000001.pdf');
  assertEquals((await PDFDocument.load(body.attachments[0].content)).getPageCount(), 1);
  assertEquals(admin.finished, [[1, null]]);
});

Deno.test('one failed email does not stop the next', async () => {
  const admin = fakeAdmin([1, 2].map((n) => ({ invoice: invoice(n), original_no: null, round: 1 })));
  const r = await sendInvoices(admin, (k) => k.includes('000001') ? Promise.reject(new Error('resend 500')) : Promise.resolve());
  assertEquals(r, { sent: 1, failed: 1 });
  assertEquals(admin.finished, [[1, 'resend 500'], [2, null]]);
});

Deno.test('sent but not recorded: the retry is identical, so Resend sends no second copy', async () => {
  const claims = [{ invoice: invoice(1), original_no: null, round: 1 }];
  const calls: string[] = [];
  const send = (k: string, b: object) => { calls.push(k + JSON.stringify(b)); return Promise.resolve(); };
  await sendInvoices(fakeAdmin(claims, 'database away'), send);
  await sendInvoices(fakeAdmin(claims), send);
  assertEquals(calls.length, 2);
  assertEquals(calls[0], calls[1]);
});

Deno.test('sent again by hand: a new key, so it is really delivered', async () => {
  const keys: string[] = [];
  await sendInvoices(fakeAdmin([{ invoice: invoice(1), original_no: null, round: 2 }]), (k) => { keys.push(k); return Promise.resolve(); });
  assertEquals(keys, ['TS/2627/000001/2']);
});

Deno.test('the secret must be set and must match', async () => {
  assertEquals(await secretMatches('abc', 'abc'), true);
  assertEquals(await secretMatches('abd', 'abc'), false);
  assertEquals(await secretMatches('', ''), false);
});
