import { assertEquals } from 'jsr:@std/assert@1';
import { amountInWords, formatInvoiceNo, fySeries, GST_STATES, isStateCode, taxSplit } from './gst.ts';

const base = { international: false, inrValueMinor: null, sellerState: '35' } as const;

Deno.test('INR in another state → IGST on the round total', () => {
  const r = taxSplit({ ...base, totalMinor: 58900, currency: 'INR', buyerState: '27' });
  assertEquals([r.treatment, r.placeOfSupply, r.taxableMinor, r.igstMinor, r.cgstMinor, r.utgstMinor], ['domestic', '27', 49915, 8985, 0, 0]);
});

Deno.test('INR in Andaman → CGST + UTGST, odd paise go to UTGST', () => {
  const r = taxSplit({ ...base, totalMinor: 58900, currency: 'INR', buyerState: '35' });
  assertEquals([r.cgstMinor, r.utgstMinor, r.igstMinor, r.taxableMinor + r.cgstMinor + r.utgstMinor], [4493, 4492, 0, 58900]);
});

Deno.test('yearly and pack totals', () => {
  assertEquals(taxSplit({ ...base, totalMinor: 471900, currency: 'INR', buyerState: '27' }).taxableMinor, 399915);
  const pack = taxSplit({ ...base, totalMinor: 17600, currency: 'INR', buyerState: '27' });
  assertEquals([pack.taxableMinor, pack.igstMinor], [14915, 2685]);
});

Deno.test('INR paid with an international card is still domestic', () => {
  const r = taxSplit({ ...base, totalMinor: 58900, currency: 'INR', international: true, buyerState: '27' });
  assertEquals([r.treatment, r.igstMinor], ['domestic', 8985]);
});

Deno.test('INR without a buyer state falls back to the seller state', () => {
  const r = taxSplit({ ...base, totalMinor: 58900, currency: 'INR', buyerState: null });
  assertEquals([r.placeOfSupply, r.cgstMinor, r.utgstMinor], ['35', 4493, 4492]);
});

Deno.test('USD + international card → export, no tax, place 96', () => {
  const r = taxSplit({ ...base, totalMinor: 800, currency: 'USD', international: true, inrValueMinor: 70400, buyerState: null });
  assertEquals([r.treatment, r.currency, r.placeOfSupply, r.taxableMinor, r.igstMinor, r.totalMinor, r.inrValueMinor], ['export', 'USD', '96', 800, 0, 800, 70400]);
});

Deno.test('USD + domestic card → domestic in INR, CGST+UTGST in seller state', () => {
  const r = taxSplit({ ...base, totalMinor: 800, currency: 'USD', international: false, inrValueMinor: 70400, buyerState: null });
  assertEquals([r.treatment, r.currency, r.placeOfSupply, r.totalMinor, r.taxableMinor, r.cgstMinor + r.utgstMinor], ['domestic', 'INR', '35', 70400, 59661, 10739]);
});

Deno.test('USD with international unknown → domestic', () => {
  const r = taxSplit({ ...base, totalMinor: 800, currency: 'USD', international: null, inrValueMinor: 70400, buyerState: null });
  assertEquals(r.treatment, 'domestic');
});

Deno.test('USD domestic without an INR value stays in USD', () => {
  const r = taxSplit({ ...base, totalMinor: 800, currency: 'USD', international: false, inrValueMinor: null, buyerState: null });
  assertEquals([r.treatment, r.currency, r.totalMinor, r.taxableMinor + r.cgstMinor + r.utgstMinor], ['domestic', 'USD', 800, 800]);
});

Deno.test('fySeries switches at IST midnight on 1 April', () => {
  assertEquals(fySeries(new Date('2027-03-31T18:29:59Z')), '2627');
  assertEquals(fySeries(new Date('2027-03-31T18:30:00Z')), '2728');
  assertEquals(fySeries(new Date('2026-12-09T10:00:00Z')), '2627');
});

Deno.test('invoice number format', () => {
  assertEquals(formatInvoiceNo('TS', '2627', 1), 'TS/2627/000001');
  assertEquals(formatInvoiceNo('CN', '2627', 42), 'CN/2627/000042');
  assertEquals(formatInvoiceNo('TS', '2627', 999999).length <= 16, true);
});

Deno.test('amount in words', () => {
  assertEquals(amountInWords(58900, 'INR'), 'Rupees Five Hundred Eighty Nine Only');
  assertEquals(amountInWords(471900, 'INR'), 'Rupees Four Thousand Seven Hundred Nineteen Only');
  assertEquals(amountInWords(12345600, 'INR'), 'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only');
  assertEquals(amountInWords(17582, 'INR'), 'Rupees One Hundred Seventy Five and Eighty Two Paise Only');
  assertEquals(amountInWords(800, 'USD'), 'US Dollars Eight Only');
  assertEquals(amountInWords(299, 'USD'), 'US Dollars Two and Ninety Nine Cents Only');
});

Deno.test('state codes', () => {
  assertEquals(GST_STATES['35'], 'Andaman and Nicobar Islands');
  assertEquals(GST_STATES['27'], 'Maharashtra');
  assertEquals(isStateCode('35'), true);
  assertEquals(isStateCode('99'), false);
  assertEquals(isStateCode(35), false);
});
