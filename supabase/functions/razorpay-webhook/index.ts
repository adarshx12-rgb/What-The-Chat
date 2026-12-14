import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { packGrantForEvent, profileUpdateForEvent, revokedPayment, verifySignature } from '../_shared/razorpay.ts';
import { invoiceInputForEvent } from '../_shared/invoice.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const raw = await req.text();
  const ok = await verifySignature(raw, req.headers.get('x-razorpay-signature') ?? '', Deno.env.get('RAZORPAY_WEBHOOK_SECRET') ?? '');
  if (!ok) {
    // Forged or misconfigured: shows up in the function logs for monitoring.
    console.warn('webhook: bad signature rejected');
    return new Response(JSON.stringify({ error: 'bad signature' }), { status: 400 });
  }

  let event: unknown;
  try { event = JSON.parse(raw); } catch { return new Response(JSON.stringify({ error: 'bad json' }), { status: 400 }); }

  const pack = packGrantForEvent(event);
  if (pack) {
    const { error } = await admin.rpc('grant_credit_pack', {
      p_order_id: pack.orderId, p_user: pack.userId, p_credits: pack.credits,
    });
    if (error) {
      console.error('credit pack grant failed', error.message);
      return new Response(JSON.stringify({ error: 'grant failed' }), { status: 500 }); // Razorpay retries
    }
    console.log('webhook: credit pack', pack.orderId, 'user', pack.userId);
  }

  const change = profileUpdateForEvent(event, Date.now());
  if (change) {
    const { data: applied, error } = await admin.rpc('apply_subscription_event', {
      p_user: change.userId,
      // deno-lint-ignore no-explicit-any
      p_subscription: (event as any).payload.subscription.entity.id,
      p_active: change.update.plan === 'pro',
      p_until: change.update.pro_until,
    });
    if (error) {
      console.error('profile update failed', error.message);
      return new Response(JSON.stringify({ error: 'update failed' }), { status: 500 }); // Razorpay retries
    }
    console.log('webhook:', (event as { event?: string }).event, 'user', change.userId, 'plan', change.update.plan, applied ? 'applied' : 'ignored (not the current subscription)');
  }

  // GST invoice for every payment (credit packs, first subscription charge and
  // each renewal). Idempotent per payment id; on failure Razorpay retries.
  if (invoiceInputForEvent(event, '00')) { // probe: does this event carry an invoiceable payment?
    const { data: sellerState, error: stateErr } = await admin.rpc('seller_state_code');
    if (stateErr || !sellerState) {
      console.error('invoice: seller settings missing');
      return new Response(JSON.stringify({ error: 'invoice failed' }), { status: 500 });
    }
    const input = invoiceInputForEvent(event, sellerState)!;
    // The account's own email, not whatever was typed into Razorpay's window.
    const { data: buyer } = await admin.auth.admin.getUserById(String(input.user_id));
    if (buyer?.user?.email) input.buyer_email = buyer.user.email;
    const { data: inv, error } = await admin.rpc('issue_invoice', { p: input });
    if (error) {
      console.error(error.message.includes('seller_settings_missing') ? 'invoice: seller settings missing' : 'invoice failed', error.message);
      return new Response(JSON.stringify({ error: 'invoice failed' }), { status: 500 });
    }
    console.log('webhook: invoice', inv?.invoice_no);
  }

  const revoked = revokedPayment(event);
  if (revoked) {
    const { data: outcome, error } = await admin.rpc('revoke_payment', { p_payment_id: revoked.paymentId, p_reason: revoked.reason });
    if (error) {
      console.error('revoke failed', error.message);
      return new Response(JSON.stringify({ error: 'revoke failed' }), { status: 500 });
    }
    console.log('webhook:', revoked.reason, revoked.paymentId, outcome);
  }
  return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
});
