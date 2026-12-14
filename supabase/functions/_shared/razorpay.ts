// Pure Razorpay helpers, kept separate from the HTTP handlers so they can be unit-tested.
import { currencyFor, type Location, locationNotes } from './gst.ts';

const GRACE_SECONDS = 2 * 86400; // covers renewal webhooks arriving late
const FALLBACK_MS = 33 * 86400_000;

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifySignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  if (!signature || !secret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

const ACTIVE = new Set(['subscription.activated', 'subscription.charged', 'subscription.resumed']);
const ENDED = new Set(['subscription.cancelled', 'subscription.completed', 'subscription.halted']);

// deno-lint-ignore no-explicit-any
export function profileUpdateForEvent(event: any, nowMs: number): { userId: string; update: Record<string, unknown> } | null {
  const name = event?.event;
  const sub = event?.payload?.subscription?.entity;
  const userId = sub?.notes?.user_id;
  if (!sub || typeof userId !== 'string' || !userId) return null;
  if (ACTIVE.has(name)) {
    const until = typeof sub.current_end === 'number'
      ? new Date((sub.current_end + GRACE_SECONDS) * 1000)
      : new Date(nowMs + FALLBACK_MS);
    return { userId, update: { plan: 'pro', pro_until: until.toISOString(), razorpay_subscription_id: sub.id } };
  }
  if (ENDED.has(name)) return { userId, update: { plan: 'free', pro_until: null } };
  return null;
}

export type PlanEnv = { usd: string; inr: string; usdYear?: string; inrYear?: string };

// Yearly plan ids are optional; returns '' when that plan isn't configured.
export function planIdFor(currency: string, env: PlanEnv, interval = 'month'): string {
  if (interval === 'year') return (currency === 'INR' ? env.inrYear : env.usdYear) ?? '';
  return currency === 'INR' ? env.inr : env.usd;
}

// One-time credit pack. Amounts are in the smallest unit (paise / cents); INR
// includes 18% GST. They must match the prices shown in assets/credits-config.js.
// When a price changes, add the old amount to `past`: a buyer may still be
// paying an order that was opened at the old price.
export const CREDIT_PACK = {
  credits: 100,
  amounts: { INR: 9900, USD: 299 } as Record<string, number>,
  past: { INR: [], USD: [] } as Record<string, number[]>,
};

export function packOrderFor(loc: Location, userId: string) {
  const cur = currencyFor(loc);
  const notes: Record<string, string> = { user_id: userId, kind: 'credit_pack', item: 'credit_pack', credits: String(CREDIT_PACK.credits), ...locationNotes(loc) };
  return { amount: CREDIT_PACK.amounts[cur], currency: cur, notes };
}

// order.paid webhook -> credits to grant, only when the paid amount matches
// the pack price for that currency (the notes alone are not trusted).
// deno-lint-ignore no-explicit-any
export function packGrantForEvent(event: any, prices = CREDIT_PACK): { orderId: string; userId: string; credits: number } | null {
  if (event?.event !== 'order.paid') return null;
  const order = event?.payload?.order?.entity;
  const notes = order?.notes;
  if (!order || notes?.kind !== 'credit_pack' || typeof notes.user_id !== 'string' || !notes.user_id) return null;
  if (typeof order.id !== 'string' || order.status !== 'paid') return null;
  const accepted = [prices.amounts[order.currency], ...(prices.past[order.currency] ?? [])].filter(Boolean);
  if (!accepted.includes(order.amount_paid)) {
    console.error('credit pack paid at an unknown price, add it by hand:', order.id, order.amount_paid, order.currency);
    return null;
  }
  return { orderId: order.id, userId: notes.user_id, credits: CREDIT_PACK.credits };
}

// A subscription the user opened but never paid ('created') on the same plan
// and for the same location can be handed to Checkout again instead of
// creating another one.
// deno-lint-ignore no-explicit-any
export function reusableSubscriptionId(sub: any, planId: string, loc: Location): string | null {
  if (!sub || sub.status !== 'created' || sub.plan_id !== planId || typeof sub.id !== 'string') return null;
  return sub.notes?.country === loc.country && (sub.notes?.state ?? null) === loc.state ? sub.id : null;
}

// What to do with the customer's earlier subscription before starting a new
// one, so nobody is ever charged by two. 'sync': it is paid up and only our
// record is behind. 'wait': paid moments ago, the webhook is on its way.
const WAIT_SECONDS = 3600;
// deno-lint-ignore no-explicit-any
export function earlierSubscriptionAction(sub: any, nowMs: number): 'none' | 'sync' | 'wait' | 'cancel' {
  if (!sub || !cancellableStatus(sub.status)) return 'none';
  const now = nowMs / 1000;
  if (sub.status === 'active' && typeof sub.current_end === 'number' && sub.current_end > now) return 'sync';
  if (sub.status === 'authenticated' && typeof sub.created_at === 'number' && sub.created_at > now - WAIT_SECONDS) return 'wait';
  return 'cancel';
}

// A payment that was fully refunded, or lost in a dispute. Partial refunds
// change nothing.
// deno-lint-ignore no-explicit-any
export function revokedPayment(event: any): { paymentId: string; reason: string } | null {
  const pay = event?.payload?.payment?.entity;
  if (!pay || typeof pay.id !== 'string') return null;
  if (event.event === 'refund.processed') {
    return typeof pay.amount === 'number' && pay.amount > 0 && pay.amount_refunded >= pay.amount ? { paymentId: pay.id, reason: 'refund' } : null;
  }
  return event.event === 'payment.dispute.lost' ? { paymentId: pay.id, reason: 'dispute' } : null;
}

// Subscription states that can still charge the customer, so they must be
// cancelled before an account is deleted.
const CANCELLABLE = new Set(['created', 'authenticated', 'active', 'pending', 'halted', 'paused']);
export function cancellableStatus(status: unknown): boolean {
  return typeof status === 'string' && CANCELLABLE.has(status);
}
