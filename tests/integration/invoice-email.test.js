// The invoice-email function against a stand-in for Resend. Needs, in
// supabase/functions/.env.test: INVOICE_EMAIL_SECRET=local_invoice_secret,
// RESEND_API_KEY=re_local, RESEND_API_URL=http://host.docker.internal:18098
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { execSync } = require('node:child_process');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

const root = path.resolve(__dirname, '..', '..');
const env = Object.fromEntries(execSync('npx supabase status -o env', { cwd: root, encoding: 'utf8' })
  .split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const psql = (sql) => execSync('docker exec -i supabase_db_whatsapp-chat-recorder psql -U postgres -At', { input: sql, encoding: 'utf8' }).trim();

let status = 200;
const mails = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    mails.push({ url: req.url, key: req.headers['idempotency-key'], auth: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end('{"id":"x"}');
  });
});
test.before(() => { psql('delete from private.invoice_emails;'); return new Promise((ok) => server.listen(18098, '0.0.0.0', ok)); });
test.after(() => server.close());

const run = (secret = 'local_invoice_secret') => fetch(env.API_URL + '/functions/v1/invoice-email',
  { method: 'POST', headers: { 'x-invoice-secret': secret }, body: '{}' });
async function issue(email){
  const { data, error } = await admin.rpc('issue_invoice', { p: { payment_id: 'pay_' + crypto.randomUUID(), buyer_email: email, buyer_country: 'IN',
    item: 'credit_pack', description: '100 credits (one-time)', currency: 'INR', treatment: 'domestic', place_of_supply: '27',
    taxable_minor: 8390, igst_minor: 1510, total_minor: 9900 } });
  assert.ifError(error);
  return data;
}

test('invoice email: refuses callers without the secret', async () => {
  assert.equal((await run('wrong')).status, 401);
  assert.equal((await run('')).status, 401);
});

test('invoice email: sent once with the PDF; a failure is retried with the same key', async () => {
  const inv = await issue('mail@example.com');
  status = 500;
  assert.deepEqual(await (await run()).json(), { sent: 0, failed: 1 });
  assert.deepEqual(await (await run()).json(), { sent: 0, failed: 0 }); // waiting
  psql('update private.invoice_emails set next_try_at = now();');
  status = 200;
  assert.deepEqual(await (await run()).json(), { sent: 1, failed: 0 });
  assert.deepEqual(await (await run()).json(), { sent: 0, failed: 0 });
  assert.equal(mails.length, 2);
  assert.deepEqual(mails[0], mails[1]);
  const { url, key, auth, body } = mails[1];
  assert.deepEqual([url, key, auth], ['/emails', inv.invoice_no + '/1', 'Bearer re_local']);
  assert.deepEqual(body.to, ['mail@example.com']);
  assert.equal(Buffer.from(body.attachments[0].content, 'base64').subarray(0, 5).toString(), '%PDF-');
  assert.ok(!(body.text + body.html).includes(inv.seller_address));
});

test('invoice email: runs at the same moment send each invoice once', async () => {
  mails.length = 0;
  for (let i = 0; i < 6; i++) await issue(`many${i}@example.com`);
  await Promise.all([run(), run(), run()]);
  assert.equal(mails.length, 6);
  assert.equal(new Set(mails.map((m) => m.key)).size, 6);
});

test('invoice email: the database job itself triggers the send', async () => {
  mails.length = 0;
  psql(`insert into private.app_settings (key, value) values ('invoice_email_url', 'http://supabase_kong_whatsapp-chat-recorder:8000/functions/v1/invoice-email'),
    ('invoice_email_secret', 'local_invoice_secret') on conflict (key) do update set value = excluded.value;`);
  try {
    await issue('cron@example.com');
    psql('select private.run_invoice_emails();');
    for (let i = 0; i < 80 && !mails.length; i++) await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(mails.map((m) => m.body.to), [['cron@example.com']]);
  } finally { psql("delete from private.app_settings where key like 'invoice_email_%';"); }
});
