// Called every minute by the database (private.run_invoice_emails) while an
// invoice is waiting to be emailed. Not for browsers: needs the shared secret.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { secretMatches, sendInvoices } from '../_shared/send-invoices.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

async function send(key: string, body: object): Promise<void> {
  // RESEND_API_URL is for local tests only.
  const res = await fetch((Deno.env.get('RESEND_API_URL') || 'https://api.resend.com') + '/emails', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + Deno.env.get('RESEND_API_KEY'),
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await res.body?.cancel();
}

Deno.serve(async (req) => {
  const ok = await secretMatches(req.headers.get('x-invoice-secret') ?? '', Deno.env.get('INVOICE_EMAIL_SECRET') ?? '');
  if (!ok) return Response.json({ error: 'unauthorized' }, { status: 401 });
  try {
    return Response.json(await sendInvoices(admin, send));
  } catch (e) {
    console.error('invoice emails failed', e);
    return Response.json({ error: 'server error' }, { status: 500 });
  }
});
