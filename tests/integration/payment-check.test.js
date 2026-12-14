// The billing "check" action against a stand-in for Razorpay's API. Needs
// RAZORPAY_API_URL=http://host.docker.internal:18099 in supabase/functions/.env.test.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { execSync } = require('node:child_process');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

const root = path.resolve(__dirname, '..', '..');
const env = Object.fromEntries(execSync('npx supabase status -o env', { cwd: root, encoding: 'utf8' })
  .split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_local_test';

const store = {}; // path -> JSON
let down = false;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (down) return send(500, {});
    const url = req.url.slice(1).split('&count')[0];
    if (req.method === 'POST' && url === 'orders') {
      const order = { ...JSON.parse(body), id: 'order_' + crypto.randomUUID().slice(0, 14), status: 'created', amount_paid: 0 };
      store['orders/' + order.id] = order;
      return send(200, order);
    }
    if (req.method === 'POST' && url === 'subscriptions') {
      const sub = { ...JSON.parse(body), id: 'sub_' + crypto.randomUUID().slice(0, 14), status: 'created', created_at: Math.floor(Date.now() / 1000) };
      store['subscriptions/' + sub.id] = sub;
      return send(200, sub);
    }
    if (req.method === 'POST' && url.endsWith('/cancel')) {
      store[url.replace('/cancel', '')].status = 'cancelled';
      return send(200, {});
    }
    return store[url] ? send(200, store[url]) : send(400, {});
  });
});
test.before(() => new Promise((ok) => server.listen(18099, '127.0.0.1', ok)));
test.after(() => server.close());

async function buyer(){
  const email = `check-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  assert.ifError(error);
  const id = data.user.id;
  await admin.from('profiles').update({ billing_country: 'IN', billing_state: '27' }).eq('user_id', id);
  const client = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: s, error: e2 } = await client.auth.signInWithPassword({ email, password: 'pw-123456!' });
  assert.ifError(e2);
  const call = async (body) => {
    const r = await fetch(env.API_URL + '/functions/v1/billing', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.session.access_token, apikey: env.ANON_KEY }, body: JSON.stringify(body) });
    return [r.status, await r.json()];
  };
  const me = async () => (await admin.from('profiles').select('credits, plan, pro_until, razorpay_subscription_id').eq('user_id', id).single()).data;
  const invoices = async () => (await admin.from('invoices').select('razorpay_payment_id, buyer_email').eq('user_id', id)).data;
  return { id, email, call, me, invoices };
}
const payment = (extra = {}) => ({ id: 'pay_' + crypto.randomUUID().slice(0, 14), amount: 9900, currency: 'INR', international: false,
  status: 'captured', amount_refunded: 0, created_at: Math.floor(Date.now() / 1000), ...extra });
async function payPack(b, extra){
  const [code, o] = await b.call({ action: 'pack' });
  assert.equal(code, 200, JSON.stringify(o));
  const pay = payment({ order_id: o.order_id, ...extra });
  Object.assign(store['orders/' + o.order_id], { status: 'paid', amount_paid: 9900 });
  store[`orders/${o.order_id}/payments`] = { items: [pay] };
  return { order: store['orders/' + o.order_id], pay };
}
const webhook = (event) => {
  const body = JSON.stringify(event);
  return fetch(env.API_URL + '/functions/v1/razorpay-webhook', { method: 'POST', body, headers: { 'content-type': 'application/json',
    'x-razorpay-signature': crypto.createHmac('sha256', SECRET).update(body).digest('hex') } });
};

test('check: a paid pack whose webhook never came is added once, with its invoice', async () => {
  const b = await buyer(), before = (await b.me()).credits;
  const { pay } = await payPack(b);
  assert.deepEqual(await b.call({ action: 'check' }), [200, { ok: true, pending: false }]);
  assert.equal((await b.me()).credits, before + 100);
  assert.deepEqual(await b.invoices(), [{ razorpay_payment_id: pay.id, buyer_email: b.email }]);
  await b.call({ action: 'check' });
  assert.equal((await b.me()).credits, before + 100);
});

test('check: webhook and checks at the same moment add credits once and make one invoice', async () => {
  for (let round = 0; round < 3; round++) {
    const b = await buyer(), before = (await b.me()).credits;
    const { order, pay } = await payPack(b);
    const event = { event: 'order.paid', payload: { order: { entity: order }, payment: { entity: pay } } };
    const res = await Promise.all([webhook(event), b.call({ action: 'check' }), webhook(event), b.call({ action: 'check' })]);
    assert.deepEqual([res[0].status, res[1][0], res[2].status, res[3][0]], [200, 200, 200, 200]);
    assert.equal((await b.me()).credits, before + 100);
    assert.equal((await b.invoices()).length, 1);
  }
});

test('check: a refund takes the pack back and no check or late webhook returns it', async () => {
  const b = await buyer(), before = (await b.me()).credits;
  const { order, pay } = await payPack(b);
  await b.call({ action: 'check' });
  Object.assign(pay, { status: 'refunded', amount_refunded: 9900 });
  assert.equal((await webhook({ event: 'refund.processed', payload: { payment: { entity: pay } } })).status, 200);
  assert.equal((await b.me()).credits, before);
  await b.call({ action: 'check' });
  await webhook({ event: 'order.paid', payload: { order: { entity: order }, payment: { entity: { ...pay, status: 'captured', amount_refunded: 0 } } } });
  assert.equal((await b.me()).credits, before);
});

test('check: an unpaid pack adds nothing, and a customer only ever sees their own', async () => {
  const a = await buyer(), b = await buyer();
  await a.call({ action: 'pack' });
  await payPack(b);
  const before = (await a.me()).credits;
  assert.deepEqual(await a.call({ action: 'check' }), [200, { ok: true, pending: false }]);
  assert.equal((await a.me()).credits, before);
});

test('check: Razorpay being down is reported and changes nothing', async () => {
  const b = await buyer(), before = (await b.me()).credits;
  await payPack(b);
  down = true;
  try { assert.deepEqual(await b.call({ action: 'check' }), [502, { error: 'check_failed' }]); } finally { down = false; }
  assert.equal((await b.me()).credits, before);
});

test('check: a paid plan turns Pro on; after a refund, Upgrade starts a new plan instead of giving Pro back', async () => {
  const b = await buyer();
  const [code, made] = await b.call({ action: 'create', interval: 'month' });
  assert.equal(code, 200, JSON.stringify(made));
  const sub = store['subscriptions/' + made.subscription_id], pay = payment({ amount: 19900 });
  Object.assign(sub, { status: 'active', current_end: Math.floor(Date.now() / 1000) + 30 * 86400 });
  store['invoices?subscription_id=' + sub.id] = { items: [{ status: 'paid', payment_id: pay.id, paid_at: 1 }] };
  store['payments/' + pay.id] = pay;
  const event = { event: 'subscription.charged', payload: { subscription: { entity: sub }, payment: { entity: pay } } };
  const res = await Promise.all([b.call({ action: 'check' }), webhook(event)]);
  assert.deepEqual([res[0][0], res[1].status], [200, 200]);
  assert.equal((await b.me()).plan, 'pro');
  assert.equal((await b.invoices()).length, 1);

  Object.assign(pay, { status: 'refunded', amount_refunded: 19900 });
  await webhook({ event: 'refund.processed', payload: { payment: { entity: pay } } });
  assert.equal((await b.me()).plan, 'free');
  await b.call({ action: 'check' });
  assert.equal((await webhook(event)).status, 200); // Razorpay repeating itself
  assert.equal((await b.me()).plan, 'free');
  const [again, next] = await b.call({ action: 'create', interval: 'month' });
  assert.equal(again, 200, JSON.stringify(next));
  assert.notEqual(next.subscription_id, sub.id);
  assert.equal(sub.status, 'cancelled');
  assert.equal((await b.me()).plan, 'free');
});
