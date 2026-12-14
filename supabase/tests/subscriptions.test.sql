begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

delete from private.app_settings where key like 'seller%' or key in ('sac_code', 'lut_arn');
insert into private.app_settings (key, value) values
  ('seller_legal_name', 'Test Seller'), ('seller_address', 'Test address'), ('seller_state_code', '35'),
  ('seller_gstin', '35AAAAA0000A1Z5'), ('sac_code', '998439');
insert into auth.users (id, email) values ('bbbbbbbb-0000-0000-0000-000000000001', 'sub@example.com');
insert into public.profiles (user_id, razorpay_subscription_id) values ('bbbbbbbb-0000-0000-0000-000000000001', 'sub_old')
  on conflict (user_id) do update set razorpay_subscription_id = 'sub_old', credits = 0, plan = 'free', pro_until = null;

create function pg_temp.ev(sub text, active boolean, until timestamptz default null) returns boolean language sql as
  $$ select public.apply_subscription_event('bbbbbbbb-0000-0000-0000-000000000001', sub, active, until) $$;
create function pg_temp.me() returns public.profiles language sql as
  $$ select * from public.profiles where user_id = 'bbbbbbbb-0000-0000-0000-000000000001' $$;
create function pg_temp.bill(pay text, what text, ord text, sub text) returns public.invoices language sql as $$
  select public.issue_invoice(jsonb_build_object('payment_id', pay, 'order_id', ord, 'subscription_id', sub,
    'user_id', 'bbbbbbbb-0000-0000-0000-000000000001', 'item', what, 'description', 'x', 'currency', 'INR',
    'treatment', 'domestic', 'place_of_supply', '27', 'taxable_minor', 100, 'total_minor', 100)) $$;

select ok(pg_temp.ev('sub_new', true, now() + interval '30 days'), 'a payment turns Pro on');
select is((pg_temp.me()).razorpay_subscription_id, 'sub_new', 'the paid subscription becomes the current one');
select ok(pg_temp.ev('sub_new', true, now() + interval '5 days'), 'a late older event is accepted');
select is((pg_temp.me()).pro_until, now() + interval '30 days', 'but never shortens paid time');
select ok(not pg_temp.ev('sub_old', false), 'an old subscription ending changes nothing');
select is((pg_temp.me()).plan, 'pro', 'the customer keeps Pro');
select ok(pg_temp.ev('sub_old', true, now() + interval '10 days'), 'a charge on another subscription is accepted');
select is((pg_temp.me()).razorpay_subscription_id, 'sub_new', 'but does not replace the live one');
select ok(pg_temp.ev('sub_new', true, now() + interval '60 days'), 'a renewal is accepted');
select is((pg_temp.me()).pro_until, now() + interval '60 days', 'and extends Pro');
select ok(pg_temp.ev('sub_new', false), 'the current subscription ending');
select is((pg_temp.me()).plan, 'free', 'ends Pro');

-- Refunds and lost disputes.
select is(public.revoke_payment('pay_nope', 'refund'), 'unknown_payment', 'unknown payments are ignored');
select public.grant_credit_pack('order_r', 'bbbbbbbb-0000-0000-0000-000000000001', 100);
update public.profiles set credits = 130 where user_id = 'bbbbbbbb-0000-0000-0000-000000000001';
select pg_temp.bill('pay_r', 'credit_pack', 'order_r', null);
select is(public.revoke_payment('pay_r', 'refund'), 'credits_removed', 'a refunded pack');
select is((pg_temp.me()).credits, 30, 'takes its 100 credits back');
select is(public.revoke_payment('pay_r', 'refund'), 'already_revoked', 'only once');
select public.grant_credit_pack('order_s', 'bbbbbbbb-0000-0000-0000-000000000001', 100);
update public.profiles set credits = 40 where user_id = 'bbbbbbbb-0000-0000-0000-000000000001';
select pg_temp.bill('pay_s', 'credit_pack', 'order_s', null);
select public.revoke_payment('pay_s', 'dispute');
select is((pg_temp.me()).credits, 0, 'spent credits never go below zero');
select pg_temp.ev('sub_new', true, now() + interval '30 days');
select pg_temp.bill('pay_p', 'pro_month', null, 'sub_new');
select is(public.revoke_payment('pay_p', 'refund'), 'pro_ended', 'a refunded Pro payment');
select is((pg_temp.me()).plan, 'free', 'ends Pro');

set local role authenticated;
select throws_ok($$ select public.apply_subscription_event('bbbbbbbb-0000-0000-0000-000000000001', 'x', true, now()) $$, '42501', null, 'clients cannot give themselves Pro');
select throws_ok($$ select public.revoke_payment('pay_p', 'x') $$, '42501', null, 'clients cannot revoke payments');
reset role;
select * from finish();
rollback;
