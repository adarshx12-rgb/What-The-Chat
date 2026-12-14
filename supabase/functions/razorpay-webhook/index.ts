import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { FulfilError, fulfilEvent } from '../_shared/fulfil.ts';
import { revokedPayment, verifySignature } from '../_shared/razorpay.ts';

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

  try { await fulfilEvent(admin, event, 'webhook'); }
  catch (e) {
    if (!(e instanceof FulfilError)) console.error('webhook failed', e);
    // Razorpay sends the event again later.
    return new Response(JSON.stringify({ error: e instanceof FulfilError ? e.message : 'server error' }), { status: 500 });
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
