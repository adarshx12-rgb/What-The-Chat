import { assertEquals } from 'jsr:@std/assert@1';
import { invoiceInputForEvent } from './invoice.ts';

const payment = (extra: Record<string, unknown> = {}) => ({
  id: 'pay_1', amount: 17600, currency: 'INR', international: false, email: 'buyer@example.com',
  created_at: 1_800_000_000, notes: {}, ...extra,
});

const packPaid = (pay: Record<string, unknown> = {}, notes: Record<string, unknown> = {}) => ({
  event: 'order.paid',
  payload: {
    order: { entity: { id: 'order_1', status: 'paid', currency: 'INR', amount_paid: 17600,
      notes: { user_id: 'u-1', kind: 'credit_pack', item: 'credit_pack', credits: '100', state: '27', ...notes } } },
    payment: { entity: payment(pay) },
  },
});

const charged = (pay: Record<string, unknown>, notes: Record<string, unknown> = {}) => ({
  event: 'subscription.charged',
  payload: {
    subscription: { entity: { id: 'sub_1', status: 'active', notes: { user_id: 'u-1', item: 'pro_year', ...notes } } },
    payment: { entity: payment(pay) },
  },
});

Deno.test('a credit pack paid in INR from Maharashtra → IGST invoice', () => {
  const p = invoiceInputForEvent(packPaid(), '35')!;
  assertEquals(p, {
    payment_id: 'pay_1', order_id: 'order_1', subscription_id: null, user_id: 'u-1', buyer_email: 'buyer@example.com',
    item: 'credit_pack', description: '100 credits (one-time)', currency: 'INR', international: false,
    treatment: 'domestic', place_of_supply: '27', taxable_minor: 14915, cgst_minor: 0, utgst_minor: 0, igst_minor: 2685,
    total_minor: 17600, inr_value_minor: 17600,
  });
});

Deno.test('a yearly renewal paid in USD on a foreign card → export invoice', () => {
  const p = invoiceInputForEvent(charged({ amount: 6400, currency: 'USD', international: true, base_amount: 563200, base_currency: 'INR' }), '35')!;
  assertEquals([p.item, p.description, p.subscription_id, p.treatment, p.place_of_supply, p.igst_minor, p.total_minor, p.inr_value_minor],
    ['pro_year', 'Texting Studio Pro, yearly', 'sub_1', 'export', '96', 0, 6400, 563200]);
});

Deno.test('card.international is used when payment.international is missing', () => {
  const p = invoiceInputForEvent(charged({ amount: 800, currency: 'USD', international: undefined, card: { international: true } }), '35')!;
  assertEquals(p.treatment, 'export');
});

Deno.test('a renewal keeps the state stored on the subscription', () => {
  const p = invoiceInputForEvent(charged({ amount: 58900, notes: { state: '29' } }, { item: 'pro_month', state: '35' }), '35')!;
  assertEquals([p.item, p.description, p.place_of_supply, p.cgst_minor, p.utgst_minor], ['pro_month', 'Texting Studio Pro, monthly', '35', 4493, 4492]);
});

Deno.test('subscriptions made before GST notes default to monthly', () => {
  const p = invoiceInputForEvent(charged({ amount: 58900 }, { item: undefined, state: '27' }), '35')!;
  assertEquals(p.item, 'pro_month');
});

Deno.test('events without a payment, or other events, make no invoice', () => {
  assertEquals(invoiceInputForEvent({ event: 'subscription.activated', payload: charged({}).payload }, '35'), null);
  assertEquals(invoiceInputForEvent({ event: 'subscription.charged', payload: { subscription: charged({}).payload.subscription } }, '35'), null);
  assertEquals(invoiceInputForEvent({ ...packPaid(), payload: { ...packPaid().payload, payment: undefined } }, '35'), null);
  assertEquals(invoiceInputForEvent(packPaid({}, { kind: 'something_else' }), '35'), null);
  assertEquals(invoiceInputForEvent(packPaid({}, { user_id: undefined }), '35'), null);
  assertEquals(invoiceInputForEvent(null, '35'), null);
});
