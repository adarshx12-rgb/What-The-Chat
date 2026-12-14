const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execSync } = require('node:child_process');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

const root = path.resolve(__dirname, '..', '..');
const env = Object.fromEntries(execSync('npx supabase status -o env', { cwd: root, encoding: 'utf8' })
  .split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const URL_ = env.API_URL + '/functions/v1/razorpay-webhook';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_local_test';

function sign(body){ return crypto.createHmac('sha256', SECRET).update(body).digest('hex'); }
function post(body, signature){
  return fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature }, body });
}

test('webhook: signed activation makes the user pro; bad signature changes nothing; repeats are idempotent', async () => {
  const { data: created, error } = await admin.auth.admin.createUser({ email: `wh-${Date.now()}@example.com`, email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id;
  const subId = 'sub_it_' + Date.now();
  const body = JSON.stringify({ event: 'subscription.activated', payload: { subscription: { entity: {
    id: subId, status: 'active', current_end: Math.floor(Date.now() / 1000) + 30 * 86400, notes: { user_id: userId },
  } } } });

  const forged = await post(body, 'deadbeef');
  assert.equal(forged.status, 400);
  let { data: p } = await admin.from('profiles').select('plan').eq('user_id', userId).single();
  assert.equal(p.plan, 'free');

  for (let i = 0; i < 2; i++) assert.equal((await post(body, sign(body))).status, 200);
  ({ data: p } = await admin.from('profiles').select('plan, pro_until, razorpay_subscription_id').eq('user_id', userId).single());
  assert.equal(p.plan, 'pro');
  assert.equal(p.razorpay_subscription_id, subId);
  assert.ok(new Date(p.pro_until) > new Date(Date.now() + 29 * 86400_000));

  const cancel = body.replace('subscription.activated', 'subscription.cancelled');
  assert.equal((await post(cancel, sign(cancel))).status, 200);
  ({ data: p } = await admin.from('profiles').select('plan').eq('user_id', userId).single());
  assert.equal(p.plan, 'free');
});

test('billing: visitors must sign in first, and admins never reach checkout', async () => {
  const { createClient: cc } = require('@supabase/supabase-js');
  const billing = (token) => fetch(env.API_URL + '/functions/v1/billing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, apikey: env.ANON_KEY },
    body: JSON.stringify({ action: 'create', currency: 'USD' }),
  });

  const visitor = cc(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: anon, error: anonErr } = await visitor.auth.signInAnonymously();
  assert.ifError(anonErr);
  assert.equal((await billing(anon.session.access_token)).status, 403);

  const email = `admin-${Date.now()}@example.com`;
  const { error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  assert.ifError(error);
  execSync(`docker exec supabase_db_whatsapp-chat-recorder psql -U postgres -c "insert into private.admin_emails (email) values ('${email}')"`);
  const owner = cc(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: signed, error: signErr } = await owner.auth.signInWithPassword({ email, password: 'pw-123456!' });
  assert.ifError(signErr);
  const res = await billing(signed.session.access_token);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'already_pro' });
});

test('webhook: a paid credit pack adds 100 credits once; a wrong amount adds none', async () => {
  const { data: created, error } = await admin.auth.admin.createUser({ email: `pack-${Date.now()}@example.com`, email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id;
  const credits = async () => (await admin.from('profiles').select('credits').eq('user_id', userId).single()).data.credits;
  const order = (id, amountPaid) => JSON.stringify({ event: 'order.paid', payload: { order: { entity: {
    id, status: 'paid', currency: 'INR', amount_paid: amountPaid, notes: { user_id: userId, kind: 'credit_pack', credits: '100' },
  } } } });

  const before = await credits();
  const good = order('order_it_' + Date.now(), 9900);
  for (let i = 0; i < 2; i++) assert.equal((await post(good, sign(good))).status, 200);
  assert.equal(await credits(), before + 100);

  const cheap = order('order_it_cheap_' + Date.now(), 100);
  assert.equal((await post(cheap, sign(cheap))).status, 200);
  assert.equal(await credits(), before + 100);
});

// CORS is covered by the Deno unit tests (_shared/razorpay.test.ts): the local
// gateway rewrites Access-Control-Allow-Origin to '*' on every response, so
// the function's allowlist can't be observed here (hosted Supabase passes it).
test('billing: calls are rate-limited per user', async () => {

  const email = `rl-${Date.now()}@example.com`;
  const { error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  assert.ifError(error);
  const client = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: signed, error: signErr } = await client.auth.signInWithPassword({ email, password: 'pw-123456!' });
  assert.ifError(signErr);
  const call = () => fetch(env.API_URL + '/functions/v1/billing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + signed.session.access_token, apikey: env.ANON_KEY },
    body: JSON.stringify({ action: 'nothing' }),
  });
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await call()).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(400));
  assert.equal(statuses[10], 429);
});

test('billing: delete_account needs confirmation, then removes the user and their data', async () => {
  const email = `del-${Date.now()}@example.com`;
  const { data: created, error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id;
  const client = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: signed, error: signErr } = await client.auth.signInWithPassword({ email, password: 'pw-123456!' });
  assert.ifError(signErr);
  const call = (body) => fetch(env.API_URL + '/functions/v1/billing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + signed.session.access_token, apikey: env.ANON_KEY },
    body: JSON.stringify(body),
  });
  assert.equal((await call({ action: 'delete_account' })).status, 400);
  assert.equal((await admin.auth.admin.getUserById(userId)).data.user.id, userId);

  assert.equal((await call({ action: 'delete_account', confirm: 'DELETE' })).status, 200);
  const gone = await admin.auth.admin.getUserById(userId);
  assert.ok(gone.error || !gone.data.user);
  const { data: rows } = await admin.from('profiles').select('user_id').eq('user_id', userId);
  assert.equal(rows.length, 0);
});

test('webhook: every subscription payment gets one GST invoice; repeats make no duplicate', async () => {
  const { data: created, error } = await admin.auth.admin.createUser({ email: `inv-${Date.now()}@example.com`, email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id;
  const payId = 'pay_it_' + Date.now();
  const body = JSON.stringify({ event: 'subscription.charged', payload: {
    subscription: { entity: { id: 'sub_inv_' + Date.now(), status: 'active', current_end: Math.floor(Date.now() / 1000) + 30 * 86400,
      notes: { user_id: userId, item: 'pro_month', state: '35' } } },
    payment: { entity: { id: payId, amount: 58900, currency: 'INR', international: false, email: 'buyer@example.com' } },
  } });
  for (let i = 0; i < 2; i++) assert.equal((await post(body, sign(body))).status, 200);
  const { data: rows } = await admin.from('invoices').select('*').eq('razorpay_payment_id', payId);
  assert.equal(rows.length, 1);
  assert.match(rows[0].invoice_no, /^TS\/\d{4}\/\d{6}$/);
  assert.equal(rows[0].user_id, userId);
  assert.deepEqual([rows[0].place_of_supply, rows[0].taxable_minor, rows[0].cgst_minor, rows[0].utgst_minor, rows[0].igst_minor, rows[0].total_minor],
    ['35', 49915, 4493, 4492, 0, 58900]);
  const { data: p } = await admin.from('profiles').select('plan').eq('user_id', userId).single();
  assert.equal(p.plan, 'pro');
});

test('webhook: a credit pack paid in USD on a foreign card gets an export invoice', async () => {
  const { data: created, error } = await admin.auth.admin.createUser({ email: `exp-${Date.now()}@example.com`, email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id;
  const payId = 'pay_exp_' + Date.now();
  const body = JSON.stringify({ event: 'order.paid', payload: {
    order: { entity: { id: 'order_exp_' + Date.now(), status: 'paid', currency: 'USD', amount_paid: 299,
      notes: { user_id: userId, kind: 'credit_pack', item: 'credit_pack', credits: '100' } } },
    payment: { entity: { id: payId, amount: 299, currency: 'USD', international: true, base_amount: 26300, base_currency: 'INR' } },
  } });
  assert.equal((await post(body, sign(body))).status, 200);
  const { data: rows } = await admin.from('invoices').select('*').eq('razorpay_payment_id', payId);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].treatment, rows[0].place_of_supply, rows[0].igst_minor, rows[0].total_minor, rows[0].inr_value_minor, rows[0].lut_arn],
    ['export', '96', 0, 299, 26300, 'AD350000000000X']);
});

test('billing: checkout needs a valid location first', async () => {
  const email = `state-${Date.now()}@example.com`;
  const { data: created, error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  assert.ifError(error);
  const client = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: signed, error: signErr } = await client.auth.signInWithPassword({ email, password: 'pw-123456!' });
  assert.ifError(signErr);
  const call = (body) => fetch(env.API_URL + '/functions/v1/billing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + signed.session.access_token, apikey: env.ANON_KEY },
    body: JSON.stringify(body),
  });
  let res = await call({ action: 'pack' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'location_required' });
  for (const bad of [{ country: 'IN' }, { country: 'IN', state: '99' }, { country: 'XX' }]) {
    res = await call({ action: 'set_location', ...bad });
    assert.deepEqual([res.status, await res.json()], [400, { error: 'bad_location' }]);
  }
  res = await call({ action: 'set_location', country: 'IN', state: '27' });
  assert.equal(res.status, 200);
  const { data: p } = await admin.from('profiles').select('billing_country, billing_state').eq('user_id', created.user.id).single();
  assert.deepEqual(p, { billing_country: 'IN', billing_state: '27' });
  assert.equal((await call({ action: 'set_location', country: 'US', state: '27' })).status, 200);
  const { data: p2 } = await admin.from('profiles').select('billing_country, billing_state').eq('user_id', created.user.id).single();
  assert.deepEqual(p2, { billing_country: 'US', billing_state: null });
});

test('webhook: an old subscription cannot end Pro, and a refunded pack takes its credits back', async () => {
  const email = `safe-${Date.now()}@example.com`;
  const { data: created, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  const userId = created.user.id, n = Date.now();
  const me = async () => (await admin.from('profiles').select('plan, pro_until, credits').eq('user_id', userId).single()).data;
  const send = async (event) => { const b = JSON.stringify(event); assert.equal((await post(b, sign(b))).status, 200); };
  const sub = (event, id, end) => ({ event, payload: { subscription: { entity: { id, status: 'x', current_end: end, notes: { user_id: userId } } } } });
  const end = Math.floor(n / 1000) + 30 * 86400;
  await send(sub('subscription.activated', 'sub_new_' + n, end));
  const paid = await me();
  await send(sub('subscription.activated', 'sub_new_' + n, end - 20 * 86400));
  await send(sub('subscription.halted', 'sub_old_' + n, null));
  assert.deepEqual(await me(), paid);
  await send(sub('subscription.cancelled', 'sub_new_' + n, null));
  assert.equal((await me()).plan, 'free');

  const payment = (refunded) => ({ payment: { entity: { id: 'pay_safe_' + n, amount: 9900, amount_refunded: refunded, currency: 'INR', international: false, email: 'typed@example.com' } } });
  await send({ event: 'order.paid', payload: { ...payment(0), order: { entity: { id: 'order_safe_' + n, status: 'paid', currency: 'INR', amount_paid: 9900,
    notes: { user_id: userId, kind: 'credit_pack', credits: '100', country: 'IN', state: '27' } } } } });
  assert.equal((await me()).credits, paid.credits + 100);
  const { data: inv } = await admin.from('invoices').select('buyer_email').eq('razorpay_payment_id', 'pay_safe_' + n).single();
  assert.equal(inv.buyer_email, email); // the account's email, not the typed one
  for (let i = 0; i < 2; i++) await send({ event: 'refund.processed', payload: payment(9900) });
  assert.equal((await me()).credits, paid.credits);
});
