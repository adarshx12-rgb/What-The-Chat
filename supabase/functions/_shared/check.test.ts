// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { checkPacks, checkSubscription } from './check.ts';

const NOW = 1_800_000_000;
const calls: any[] = [];

function fakeAdmin(opts: { revoked?: string[]; orders?: string[]; invoiced?: string[] } = {}) {
  calls.length = 0;
  return {
    rpc: (name: string, args: any) => {
      if (name === 'payment_revoked') return { data: (opts.revoked ?? []).includes(args.p_payment_id), error: null };
      if (name === 'unfinished_pack_orders') return { data: opts.orders ?? [], error: null };
      if (name === 'seller_state_code') return { data: '35', error: null };
      calls.push(name === 'issue_invoice' ? ['invoice', args.p.payment_id] : name === 'grant_credit_pack' ? ['credits', args.p_order_id] : ['pro', args.p_subscription, args.p_active]);
      return { data: name === 'issue_invoice' ? { invoice_no: 'X' } : true, error: null };
    },
    from: () => ({ select: () => ({ in: () => ({ data: (opts.invoiced ?? []).map((id) => ({ razorpay_payment_id: id })), error: null }) }) }),
    auth: { admin: { getUserById: () => ({ data: { user: { email: 'a@example.com' } } }) } },
  };
}
const api = (map: Record<string, unknown>) => (path: string) => Promise.resolve(map[path] ?? null);
const pay = (id: string, extra = {}) => ({ id, amount: 19900, currency: 'INR', international: false, status: 'captured', amount_refunded: 0, created_at: NOW - 60, ...extra });
const sub = (extra = {}) => ({ id: 'sub_1', status: 'active', current_end: NOW + 86400, created_at: NOW - 60, notes: { user_id: 'u', item: 'pro_month', state: '27' }, ...extra });
const bills = (...ids: string[]) => ({ items: ids.map((payment_id, i) => ({ status: 'paid', payment_id, paid_at: NOW - i * 1000 })) });
const run = (map: Record<string, unknown>, opts = {}) =>
  checkSubscription(fakeAdmin(opts), api({ 'subscriptions/sub_1': sub(), 'invoices?subscription_id=sub_1&count=100': bills('pay_1'), 'payments/pay_1': pay('pay_1'), ...map }), 'sub_1', 'u', NOW * 1000);

Deno.test('a paid plan turns Pro on and gets its invoice', async () => {
  assertEquals(await run({}), 'applied');
  assertEquals(calls[0], ['pro', 'sub_1', true]);
  assertEquals(calls[1], ['invoice', 'pay_1']);
});

Deno.test('a refunded, disputed or unfinished payment never turns Pro on', async () => {
  assertEquals(await run({ 'payments/pay_1': pay('pay_1', { status: 'refunded', amount_refunded: 19900 }) }), 'revoked');
  assertEquals(calls, []);
  assertEquals(await run({}, { revoked: ['pay_1'], invoiced: ['pay_1'] }), 'revoked');
  assertEquals(calls, []);
  assertEquals(await run({ 'payments/pay_1': pay('pay_1', { status: 'authorized' }) }), 'pending');
  assertEquals(calls, []);
  assertEquals(await run({ 'invoices?subscription_id=sub_1&count=100': bills() }), 'pending');
  assertEquals(calls, []);
});

Deno.test('a partly refunded payment keeps Pro', async () => {
  assertEquals(await run({ 'payments/pay_1': pay('pay_1', { amount_refunded: 5000 }) }), 'applied');
});

Deno.test('ended, unpaid, unknown or someone else’s plans give nothing', async () => {
  const none = { 'invoices?subscription_id=sub_1&count=100': bills() };
  assertEquals(await run({ 'subscriptions/sub_1': sub({ status: 'created' }), ...none }), 'none');
  assertEquals(await run({ 'subscriptions/sub_1': sub({ current_end: NOW - 1 }) }, { invoiced: ['pay_1'] }), 'none');
  assertEquals(await run({ 'subscriptions/sub_1': sub({ notes: { user_id: 'other' } }) }), 'none');
  assertEquals(await run({ 'subscriptions/sub_1': null }), 'none');
  assertEquals(calls, []);
});

Deno.test('a missed renewal invoice is issued too, oldest first, existing ones are left alone', async () => {
  const map = { 'invoices?subscription_id=sub_1&count=100': bills('pay_3', 'pay_2', 'pay_1'), 'payments/pay_2': pay('pay_2'), 'payments/pay_3': pay('pay_3') };
  assertEquals(await run(map, { invoiced: ['pay_3'] }), 'applied');
  assertEquals(calls.slice(2), [['invoice', 'pay_1'], ['invoice', 'pay_2']]);
});

const order = (extra = {}) => ({ id: 'order_1', status: 'paid', currency: 'INR', amount_paid: 9900, notes: { user_id: 'u', kind: 'credit_pack', credits: '100', state: '27' }, ...extra });
const packs = (o: unknown, pays: unknown[]) =>
  checkPacks(fakeAdmin({ orders: ['order_1'] }), api({ 'orders/order_1': o, 'orders/order_1/payments': { items: pays } }), 'u', NOW * 1000);

Deno.test('a paid credit pack is added, with its invoice', async () => {
  assertEquals(await packs(order(), [pay('pay_f', { status: 'failed' }), pay('pay_9', { amount: 9900 })]), false);
  assertEquals(calls, [['credits', 'order_1'], ['invoice', 'pay_9']]);
});

Deno.test('a pack that is unpaid, refunded, or someone else’s adds nothing', async () => {
  assertEquals(await packs(order({ status: 'created' }), []), false);
  assertEquals(await packs(order({ status: 'attempted' }), [pay('pay_9', { status: 'failed' })]), false);
  assertEquals(await packs(order(), [pay('pay_9', { status: 'refunded', amount_refunded: 19900 })]), false);
  assertEquals(await packs(order({ notes: { user_id: 'other', kind: 'credit_pack' } }), [pay('pay_9')]), false);
  assertEquals(calls, []);
});

Deno.test('a payment the bank has not confirmed is pending for an hour', async () => {
  assertEquals(await packs(order({ status: 'attempted' }), [pay('pay_9', { status: 'authorized' })]), true);
  assertEquals(await packs(order({ status: 'attempted' }), [pay('pay_9', { status: 'created', created_at: NOW - 7200 })]), false);
  assertEquals(calls, []);
});

Deno.test('one unreadable order does not hold back the others', async () => {
  const get = (path: string) => path.startsWith('orders/bad') ? Promise.reject(new Error('razorpay 500'))
    : Promise.resolve(path.endsWith('payments') ? { items: [pay('pay_9', { amount: 9900 })] } : order());
  await assertRejects(() => checkPacks(fakeAdmin({ orders: ['bad', 'order_1'] }), get, 'u', NOW * 1000));
  assertEquals(calls[0], ['credits', 'order_1']);
});
