import { assertEquals } from 'jsr:@std/assert@1';
import { cleanLocation, currencyFor, amountInWords, formatInvoiceNo, fySeries, GST_STATES, isStateCode, taxSplit } from './gst.ts';

const base = { international: false, inrValueMinor: null, sellerState: '35' } as const;

Deno.test('INR in another state → IGST on the round total', () => {
  const r = taxSplit({ ...base, totalMinor: 29900, currency: 'INR', buyerState: '27' });
  assertEquals([r.treatment, r.placeOfSupply, r.taxableMinor, r.igstMinor, r.cgstMinor, r.utgstMinor], ['domestic', '27', 25339, 4561, 0, 0]);
});

Deno.test('INR in Andaman → CGST + UTGST, odd paise go to UTGST', () => {
  const r = taxSplit({ ...base, totalMinor: 29900, currency: 'INR', buyerState: '35' });
  assertEquals([r.cgstMinor, r.utgstMinor, r.igstMinor, r.taxableMinor + r.cgstMinor + r.utgstMinor], [2281, 2280, 0, 29900]);
});

Deno.test('monthly, yearly and pack totals', () => {
  assertEquals(taxSplit({ ...base, totalMinor: 19900, currency: 'INR', buyerState: '27' }).taxableMinor, 16864);
  assertEquals(taxSplit({ ...base, totalMinor: 159900, currency: 'INR', buyerState: '27' }).taxableMinor, 135508);
  const pack = taxSplit({ ...base, totalMinor: 9900, currency: 'INR', buyerState: '27' });
  assertEquals([pack.taxableMinor, pack.igstMinor], [8390, 1510]);
});

Deno.test('INR paid with an international card is still domestic', () => {
  const r = taxSplit({ ...base, totalMinor: 29900, currency: 'INR', international: true, buyerState: '27' });
  assertEquals([r.treatment, r.igstMinor], ['domestic', 4561]);
});

Deno.test('INR without a buyer state falls back to the seller state', () => {
  const r = taxSplit({ ...base, totalMinor: 29900, currency: 'INR', buyerState: null });
  assertEquals([r.placeOfSupply, r.cgstMinor, r.utgstMinor], ['35', 2281, 2280]);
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

Deno.test('a location is India with a state, or another country without one', () => {
  assertEquals(cleanLocation('IN', '27'), { country: 'IN', state: '27' });
  assertEquals(cleanLocation('US', '27'), { country: 'US', state: null });
  for (const [c, st] of [['IN', null], ['IN', '99'], ['XX', null], ['us', null], [undefined, '27'], ['', '']]) {
    assertEquals(cleanLocation(c, st), null);
  }
});

Deno.test('the location decides the currency', () => {
  assertEquals(currencyFor({ country: 'IN', state: '27' }), 'INR');
  assertEquals(currencyFor({ country: 'GB', state: null }), 'USD');
});
