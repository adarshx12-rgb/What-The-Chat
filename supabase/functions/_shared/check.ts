// Asks Razorpay what a customer really paid for, and gives them anything that
// is missing. Nothing from the browser is trusted: the subscription and the
// orders come from our own records, and each one's notes (which only our
// server can write) must name this customer.
// deno-lint-ignore-file no-explicit-any
import { fulfilEvent, invoiceEvent } from './fulfil.ts';

/** GET on the Razorpay API. Null when it doesn't exist; throws when Razorpay can't answer. */
export type RazorpayGet = (path: string) => Promise<any | null>;

/**
 * 'applied': paid, and the account has Pro. 'pending': no confirmed payment
 * yet. 'revoked': the latest payment was refunded or lost in a dispute.
 * 'none': nothing live to apply.
 */
export type SubscriptionCheck = 'applied' | 'pending' | 'revoked' | 'none';

const MAX_OLD_INVOICES = 12;
const FRESH_SECONDS = 3600; // an unfinished payment older than this is abandoned

const refunded = (pay: any) => pay.status === 'refunded' || (pay.amount > 0 && pay.amount_refunded >= pay.amount);

export async function checkSubscription(admin: any, get: RazorpayGet, subId: string, userId: string, nowMs: number): Promise<SubscriptionCheck> {
  const sub = await get(`subscriptions/${subId}`);
  if (!sub || sub.notes?.user_id !== userId) return 'none';
  const now = nowMs / 1000;
  const live = sub.status === 'active' && typeof sub.current_end === 'number' && sub.current_end > now;
  const fresh = sub.status === 'authenticated' && sub.created_at > now - FRESH_SECONDS;

  // One Razorpay invoice per charge; newest first.
  const list = await get(`invoices?subscription_id=${subId}&count=100`);
  const paid = ((list?.items ?? []) as any[])
    .filter((i) => i.status === 'paid' && typeof i.payment_id === 'string')
    .sort((a, b) => (b.paid_at ?? 0) - (a.paid_at ?? 0));
  if (!paid.length) return live || fresh ? 'pending' : 'none';

  const event = (pay: any) => ({ event: 'subscription.charged', payload: { subscription: { entity: sub }, payment: { entity: pay } } });

  let result: SubscriptionCheck = 'none';
  const latest = await get(`payments/${paid[0].payment_id}`);
  if (live) {
    if (!latest) result = 'pending';
    else if (refunded(latest) || (await isRevoked(admin, latest.id))) result = 'revoked';
    else if (latest.status !== 'captured') result = 'pending';
    else {
      await fulfilEvent(admin, event(latest), 'check');
      result = 'applied';
    }
  }

  // Invoices for charges that never reached us (renewals too).
  const ids = paid.slice(0, MAX_OLD_INVOICES).map((i) => i.payment_id);
  const { data: have, error } = await admin.from('invoices').select('razorpay_payment_id').in('razorpay_payment_id', ids);
  if (error) throw new Error('invoice lookup failed: ' + error.message);
  const known = new Set(((have ?? []) as any[]).map((r) => r.razorpay_payment_id));
  for (const id of ids.reverse()) { // oldest first, so numbers follow the dates
    if (known.has(id)) continue;
    const pay = id === latest?.id ? latest : await get(`payments/${id}`);
    if (pay?.status === 'captured' && !refunded(pay)) await invoiceEvent(admin, event(pay), 'check');
  }
  return result;
}

async function isRevoked(admin: any, paymentId: string): Promise<boolean> {
  const { data, error } = await admin.rpc('payment_revoked', { p_payment_id: paymentId });
  if (error) throw new Error('revoked lookup failed: ' + error.message);
  return data === true;
}

/** Credit packs opened by this customer that still miss credits or invoice. True while one is being processed. */
export async function checkPacks(admin: any, get: RazorpayGet, userId: string, nowMs: number): Promise<boolean> {
  const { data, error } = await admin.rpc('unfinished_pack_orders', { p_user: userId });
  if (error) throw new Error('order lookup failed: ' + error.message);
  // One order that can't be read must not hold back the others.
  const results = await Promise.allSettled(((data ?? []) as string[]).map(async (id) => {
    const order = await get(`orders/${id}`);
    if (!order || order.status === 'created' || order.notes?.user_id !== userId) return false;
    const pays = ((await get(`orders/${id}/payments`))?.items ?? []) as any[];
    const good = pays.find((p) => p.status === 'captured' && !refunded(p));
    if (order.status === 'paid' && good) {
      await fulfilEvent(admin, { event: 'order.paid', payload: { order: { entity: order }, payment: { entity: good } } }, 'check');
      return false;
    }
    return pays.some((p) => (p.status === 'authorized' || p.status === 'captured' || p.status === 'created')
      && !refunded(p) && p.created_at > nowMs / 1000 - FRESH_SECONDS);
  }));
  const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  if (failed) throw failed.reason;
  return results.some((r) => r.status === 'fulfilled' && r.value);
}
