// Turns a Razorpay webhook event into the input for public.issue_invoice().
// Pure, unit-tested in invoice.test.ts.
import { COUNTRY_CODES, taxSplit } from './gst.ts';

const DESCRIPTIONS: Record<string, string> = {
  pro_month: 'Texting Studio Pro, monthly',
  pro_year: 'Texting Studio Pro, yearly',
  credit_pack: '100 credits (one-time)',
};

// order.paid (credit packs) and subscription.charged (every subscription
// payment, the first one and each renewal) carry a payment entity. The
// buyer's state comes from the order / subscription notes written at
// checkout, so later profile changes never rewrite an invoice.
// deno-lint-ignore no-explicit-any
export function invoiceInputForEvent(event: any, sellerState: string): Record<string, unknown> | null {
  const pay = event?.payload?.payment?.entity;
  if (!pay || typeof pay.id !== 'string') return null;

  let notes: Record<string, unknown>;
  let item: string;
  let orderId: string | null = null;
  let subscriptionId: string | null = null;
  if (event.event === 'order.paid') {
    const order = event.payload.order?.entity;
    notes = order?.notes ?? {};
    if (notes.kind !== 'credit_pack') return null;
    item = 'credit_pack';
    orderId = typeof order.id === 'string' ? order.id : null;
  } else if (event.event === 'subscription.charged') {
    const sub = event.payload.subscription?.entity;
    if (!sub) return null;
    notes = sub.notes ?? {};
    item = notes.item === 'pro_year' ? 'pro_year' : 'pro_month';
    subscriptionId = typeof sub.id === 'string' ? sub.id : null;
    orderId = typeof pay.order_id === 'string' ? pay.order_id : null;
  } else {
    return null;
  }
  if (typeof notes.user_id !== 'string' || !notes.user_id) return null;

  const currency = pay.currency === 'INR' ? 'INR' : 'USD';
  const international = typeof pay.international === 'boolean' ? pay.international
    : typeof pay.card?.international === 'boolean' ? pay.card.international : null;
  const inrValue = currency === 'INR' ? pay.amount
    : pay.base_currency === 'INR' && typeof pay.base_amount === 'number' ? pay.base_amount : null;
  const tax = taxSplit({
    totalMinor: pay.amount, currency, international, inrValueMinor: inrValue,
    buyerState: typeof notes.state === 'string' ? notes.state : null, sellerState,
  });
  return {
    payment_id: pay.id, order_id: orderId, subscription_id: subscriptionId, user_id: notes.user_id,
    buyer_email: typeof pay.email === 'string' ? pay.email : null,
    // Orders made before the country box carry only an Indian state.
    buyer_country: typeof notes.country === 'string' && COUNTRY_CODES.has(notes.country) ? notes.country : notes.state ? 'IN' : null,
    item, description: DESCRIPTIONS[item], currency: tax.currency, international,
    treatment: tax.treatment, place_of_supply: tax.placeOfSupply,
    taxable_minor: tax.taxableMinor, cgst_minor: tax.cgstMinor, utgst_minor: tax.utgstMinor, igst_minor: tax.igstMinor,
    total_minor: tax.totalMinor, inr_value_minor: tax.inrValueMinor,
    // No issued_at: the database stamps the moment of issue, so invoice
    // numbers and dates always rise together even if webhooks arrive late.
  };
}
