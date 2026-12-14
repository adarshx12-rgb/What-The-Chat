import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { cancellableStatus, earlierSubscriptionAction, packOrderFor, planIdFor, reusableSubscriptionId } from '../_shared/razorpay.ts';
import { checkPacks, checkSubscription } from '../_shared/check.ts';
import { corsHeaders } from '../_shared/cors.ts';
import { cleanLocation, currencyFor, type Location, locationNotes } from '../_shared/gst.ts';

// Per-user limit on billing calls (each one can hit the Razorpay API).
const RATE_LIMIT = 10;
const RATE_WINDOW_SECONDS = 600;

// Only the tests point this somewhere else.
const RAZORPAY_API = Deno.env.get('RAZORPAY_API_URL') || 'https://api.razorpay.com/v1';

function razorpayAuth() {
  return 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`);
}

// Null for an id Razorpay doesn't know; throws when Razorpay can't answer.
async function razorpayGet(path: string) {
  const res = await fetch(`${RAZORPAY_API}/${path}`, { headers: { authorization: razorpayAuth() }, signal: AbortSignal.timeout(8000) });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`razorpay ${path.split('?')[0]} ${res.status}`);
  return await res.json();
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

function cancelNow(subId: string) {
  return fetch(`${RAZORPAY_API}/subscriptions/${subId}/cancel`, {
    method: 'POST',
    headers: { authorization: razorpayAuth(), 'content-type': 'application/json' },
    body: JSON.stringify({ cancel_at_cycle_end: 0 }),
  });
}

function subscriptionNotes(userId: string, interval: string, loc: Location) {
  return { user_id: userId, item: interval === 'year' ? 'pro_year' : 'pro_month', ...locationNotes(loc) };
}

Deno.serve(async (req) => {
  const CORS = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS') ?? '');
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const userClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'not_signed_in' }, 401);
  if (user.is_anonymous) return json({ error: 'sign_in_required' }, 403);

  const { data: rateOk, error: rateErr } = await admin.rpc('billing_rate_ok', {
    p_user: user.id, p_limit: RATE_LIMIT, p_window_seconds: RATE_WINDOW_SECONDS,
  });
  if (rateErr) { console.error('rate check failed', rateErr.message); return json({ error: 'server_error' }, 500); }
  if (!rateOk) return json({ error: 'rate_limited' }, 429);

  const body = await req.json().catch(() => ({}));
  const { data: profile } = await admin.from('profiles').select('*').eq('user_id', user.id).single();
  const loc = cleanLocation(profile?.billing_country, profile?.billing_state);

  // The saved location decides the currency (India = INR, else USD), the GST
  // split on INR sales, and what the invoice says. The currency is never
  // taken from the request.
  if (body.action === 'set_location') {
    const next = cleanLocation(body.country, body.state);
    if (!next) return json({ error: 'bad_location' }, 400);
    const { error } = await admin.from('profiles').update({ billing_country: next.country, billing_state: next.state }).eq('user_id', user.id);
    if (error) { console.error('set_location failed', error.message); return json({ error: 'server_error' }, 500); }
    return json({ ok: true });
  }

  if (body.action === 'pack') {
    if (!loc) return json({ error: 'location_required' }, 400);
    const order = packOrderFor(loc, user.id);
    const res = await fetch(RAZORPAY_API + '/orders', {
      method: 'POST',
      headers: { authorization: razorpayAuth(), 'content-type': 'application/json' },
      body: JSON.stringify(order),
    });
    const created = await res.json();
    if (!res.ok) { console.error('razorpay order failed', created); return json({ error: 'razorpay_error' }, 502); }
    // Remembered before the buyer can pay, so the payment can always be found.
    const { error: saveErr } = await admin.rpc('record_pack_checkout', { p_order_id: created.id, p_user: user.id });
    if (saveErr) { console.error('pack: order not saved', saveErr.message); return json({ error: 'server_error' }, 500); }
    return json({ order_id: created.id, amount: created.amount, currency: created.currency, key_id: Deno.env.get('RAZORPAY_KEY_ID') });
  }

  // Right after checkout, and from "Paid but not showing?": asks Razorpay what
  // this customer paid for and gives them anything the webhook hasn't yet.
  if (body.action === 'check') {
    const subId = profile?.razorpay_subscription_id;
    const [sub, packs] = await Promise.allSettled([
      subId ? checkSubscription(admin, razorpayGet, subId, user.id, Date.now()) : 'none',
      checkPacks(admin, razorpayGet, user.id, Date.now()),
    ]);
    const failed = [sub, packs].filter((r) => r.status === 'rejected');
    if (failed.length) {
      console.error('check failed', ...failed.map((r) => String((r as PromiseRejectedResult).reason)));
      return json({ error: 'check_failed' }, 502);
    }
    return json({ ok: true, pending: (sub as PromiseFulfilledResult<string>).value === 'pending' || (packs as PromiseFulfilledResult<boolean>).value });
  }

  // Self-serve account deletion. A live subscription is cancelled first (no
  // more charges), then the auth user is deleted; that cascades to profiles
  // and credit_ledger. Refuses to delete if the cancel fails.
  if (body.action === 'delete_account') {
    if (body.confirm !== 'DELETE') return json({ error: 'confirm_required' }, 400);
    const subId = profile?.razorpay_subscription_id;
    if (subId) {
      const res = await fetch(`${RAZORPAY_API}/subscriptions/${subId}`, { headers: { authorization: razorpayAuth() } });
      const sub = res.ok ? await res.json() : null;
      if (sub && cancellableStatus(sub.status)) {
        const cancel = await cancelNow(subId);
        if (!cancel.ok) { console.error('delete: razorpay cancel failed', await cancel.text()); return json({ error: 'razorpay_error' }, 502); }
      } else if (!res.ok && res.status !== 404) {
        console.error('delete: razorpay lookup failed', res.status);
        return json({ error: 'razorpay_error' }, 502);
      }
    }
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) { console.error('delete: deleteUser failed', error.message); return json({ error: 'server_error' }, 500); }
    console.log('account deleted', user.id);
    return json({ ok: true });
  }

  const { data: ent } = await userClient.rpc('ensure_grants');
  const isPro = !!ent?.pro; // admins are pro too, so they never reach checkout

  if (body.action === 'create') {
    if (isPro) return json({ error: 'already_pro' }, 409);
    if (!loc) return json({ error: 'location_required' }, 400);
    const interval = body.interval === 'year' ? 'year' : 'month';
    const planId = planIdFor(currencyFor(loc), {
      usd: Deno.env.get('RAZORPAY_PLAN_USD')!, inr: Deno.env.get('RAZORPAY_PLAN_INR')!,
      usdYear: Deno.env.get('RAZORPAY_PLAN_USD_YEARLY'), inrYear: Deno.env.get('RAZORPAY_PLAN_INR_YEARLY'),
    }, interval);
    if (!planId) return json({ error: 'plan_unavailable' }, 400);
    const existing = profile?.razorpay_subscription_id;
    if (existing) {
      const prev = await fetch(`${RAZORPAY_API}/subscriptions/${existing}`, { headers: { authorization: razorpayAuth() } });
      // Can't tell what it is doing: don't risk charging the customer twice.
      if (!prev.ok && prev.status !== 404 && prev.status !== 400) {
        console.error('create: razorpay lookup failed', prev.status);
        return json({ error: 'razorpay_error' }, 502);
      }
      const old = prev.ok ? await prev.json() : null;
      const reuse = reusableSubscriptionId(old, planId, loc);
      if (reuse) return json({ subscription_id: reuse, key_id: Deno.env.get('RAZORPAY_KEY_ID') });
      let action = earlierSubscriptionAction(old, Date.now());
      if (action === 'wait') return json({ error: 'payment_processing' }, 409);
      if (action === 'sync') {
        let state;
        try { state = await checkSubscription(admin, razorpayGet, existing, user.id, Date.now()); }
        catch (e) { console.error('create: check failed', String(e)); return json({ error: 'razorpay_error' }, 502); }
        if (state === 'applied') return json({ error: 'already_pro' }, 409);
        if (state === 'pending') return json({ error: 'payment_processing' }, 409);
        action = 'cancel'; // refunded: that plan is over
      }
      if (action === 'cancel') {
        const cancel = await cancelNow(existing);
        if (!cancel.ok) { console.error('create: could not cancel the earlier subscription', await cancel.text()); return json({ error: 'razorpay_error' }, 502); }
      }
    }
    const res = await fetch(RAZORPAY_API + '/subscriptions', {
      method: 'POST',
      headers: { authorization: razorpayAuth(), 'content-type': 'application/json' },
      body: JSON.stringify({ plan_id: planId, total_count: interval === 'year' ? 10 : 120, customer_notify: 1, notes: subscriptionNotes(user.id, interval, loc) }),
    });
    const sub = await res.json();
    if (!res.ok) { console.error('razorpay create failed', sub); return json({ error: 'razorpay_error' }, 502); }
    // Only if nothing changed meanwhile (two tabs): the loser is cancelled.
    const mine = admin.from('profiles').update({ razorpay_subscription_id: sub.id }).eq('user_id', user.id);
    const { data: saved, error: saveErr } = await (existing ? mine.eq('razorpay_subscription_id', existing) : mine.is('razorpay_subscription_id', null)).select('user_id');
    if (saveErr || !saved?.length) {
      console.error('create: subscription not saved', saveErr?.message ?? 'changed meanwhile');
      await cancelNow(sub.id);
      return json({ error: 'try_again' }, 409);
    }
    return json({ subscription_id: sub.id, key_id: Deno.env.get('RAZORPAY_KEY_ID') });
  }

  if (body.action === 'cancel') {
    const subId = profile?.razorpay_subscription_id;
    if (!subId) return json({ error: 'no_subscription' }, 404);
    if (profile.cancelled_subscription_id === subId) return json({ ok: true });
    const res = await fetch(`${RAZORPAY_API}/subscriptions/${subId}/cancel`, {
      method: 'POST',
      headers: { authorization: razorpayAuth(), 'content-type': 'application/json' },
      body: JSON.stringify({ cancel_at_cycle_end: 1 }),
    });
    if (!res.ok) { console.error('razorpay cancel failed', await res.text()); return json({ error: 'razorpay_error' }, 502); }
    // The cancel already worked, so a failed save is only logged.
    const { error: saveErr } = await admin.from('profiles').update({ cancelled_subscription_id: subId }).eq('user_id', user.id);
    if (saveErr) console.error('cancel: could not save', saveErr.message);
    return json({ ok: true }); // pro stays until the webhook ends it at cycle end
  }

  return json({ error: 'unknown_action' }, 400);
});
