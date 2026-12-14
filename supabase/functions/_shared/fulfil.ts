// Gives customers what they paid for. Used by the webhook (Razorpay tells us)
// and by the billing check (we ask Razorpay), so both follow the same rules.
// Every step is safe to repeat and safe to run in both at once.
// deno-lint-ignore-file no-explicit-any
import { invoiceInputForEvent } from './invoice.ts';
import { packGrantForEvent, profileUpdateForEvent } from './razorpay.ts';

export class FulfilError extends Error {}

function fail(code: string, detail?: string): never {
  console.error(code + ':', detail ?? '');
  throw new FulfilError(code);
}

/** Credits or Pro, then the GST invoice. `event` has the shape of a Razorpay webhook event. */
export async function fulfilEvent(admin: any, event: any, source: string): Promise<void> {
  const payId = event?.payload?.payment?.entity?.id;
  let revoked = false;
  if (typeof payId === 'string') {
    const { data, error } = await admin.rpc('payment_revoked', { p_payment_id: payId });
    if (error) fail('update failed', error.message);
    revoked = data === true;
    if (revoked) console.log(source + ': refunded payment, nothing given', payId);
  }

  const pack = revoked ? null : packGrantForEvent(event);
  if (pack) {
    const { data: added, error } = await admin.rpc('grant_credit_pack', {
      p_order_id: pack.orderId, p_user: pack.userId, p_credits: pack.credits,
    });
    // 23503: the buyer deleted their account meanwhile. Still invoice it.
    if (error && error.code !== '23503') fail('grant failed', error.message);
    console.log(source + ': credit pack', pack.orderId, 'user', pack.userId, error ? 'account deleted' : added ? 'added' : 'already added');
  }

  const change = profileUpdateForEvent(event, Date.now());
  const active = change?.update.plan === 'pro';
  if (change && !(active && revoked)) {
    const { data: applied, error } = await admin.rpc('apply_subscription_event', {
      p_user: change.userId,
      p_subscription: event.payload.subscription.entity.id,
      p_active: active,
      p_until: change.update.pro_until,
    });
    if (error) fail('update failed', error.message);
    console.log(source + ':', event.event, 'user', change.userId, 'plan', change.update.plan, applied ? 'applied' : 'ignored (not the current subscription)');
  }

  await invoiceEvent(admin, event, source);
}

/** GST invoice for a payment (credit packs, first charge and each renewal). One per payment id. */
export async function invoiceEvent(admin: any, event: any, source: string): Promise<void> {
  if (!invoiceInputForEvent(event, '00')) return; // no invoiceable payment in this event
  const { data: sellerState, error: stateErr } = await admin.rpc('seller_state_code');
  if (stateErr || !sellerState) fail('invoice failed', 'seller settings missing');
  const input = invoiceInputForEvent(event, sellerState)!;
  // The account's own email, not whatever was typed into Razorpay's window.
  const { data: buyer } = await admin.auth.admin.getUserById(String(input.user_id));
  if (buyer?.user?.email) input.buyer_email = buyer.user.email;
  const { data: inv, error } = await admin.rpc('issue_invoice', { p: input });
  if (error) fail('invoice failed', error.message);
  console.log(source + ': invoice', inv?.invoice_no);
}
