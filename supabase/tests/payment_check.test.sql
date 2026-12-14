begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

delete from private.app_settings where key like 'seller%' or key in ('sac_code', 'lut_arn');
insert into private.app_settings (key, value) values
  ('seller_legal_name', 'Test Seller'), ('seller_address', 'Test address'), ('seller_state_code', '35'),
  ('seller_gstin', '35AAAAA0000A1Z5'), ('sac_code', '998439');
insert into auth.users (id, email) values ('cccccccc-0000-0000-0000-000000000001', 'check@example.com');
create function pg_temp.todo() returns setof text language sql as
  $$ select public.unfinished_pack_orders('cccccccc-0000-0000-0000-000000000001') $$;

select public.record_pack_checkout('order_c', 'cccccccc-0000-0000-0000-000000000001');
select lives_ok($$ select public.record_pack_checkout('order_c', 'cccccccc-0000-0000-0000-000000000001') $$, 'saving an order twice is fine');
select is((select count(*)::int from pg_temp.todo()), 1, 'a new checkout is unfinished');
select public.grant_credit_pack('order_c', 'cccccccc-0000-0000-0000-000000000001', 100);
select is((select count(*)::int from pg_temp.todo()), 1, 'still unfinished while the invoice is missing');
select public.issue_invoice(jsonb_build_object('payment_id', 'pay_c', 'order_id', 'order_c', 'user_id', 'cccccccc-0000-0000-0000-000000000001',
  'item', 'credit_pack', 'description', 'x', 'currency', 'INR', 'treatment', 'domestic', 'place_of_supply', '27',
  'taxable_minor', 100, 'total_minor', 100, 'buyer_country', 'IN'));
select is((select buyer_country from public.invoices where razorpay_payment_id = 'pay_c'), 'IN', 'invoices still carry the buyer country');
select is_empty('select * from pg_temp.todo()', 'credits and invoice: finished');
insert into private.pack_checkouts (order_id, user_id, created_at) values ('order_old', 'cccccccc-0000-0000-0000-000000000001', now() - interval '91 days');
select is_empty('select * from pg_temp.todo()', 'old checkouts are not asked about');
select lives_ok('select private.cleanup_rate_limits()', 'the daily cleanup runs');
select is((select count(*)::int from private.pack_checkouts where order_id = 'order_old'), 0, 'and drops old checkouts');
select ok(not public.payment_revoked('pay_c'), 'a normal payment is not revoked');
select public.revoke_payment('pay_c', 'refund');
select ok(public.payment_revoked('pay_c'), 'a refunded one is');

set local role authenticated;
select throws_ok($$ select public.record_pack_checkout('x', 'cccccccc-0000-0000-0000-000000000001') $$, '42501', null, 'clients cannot save orders');
select throws_ok($$ select public.unfinished_pack_orders('cccccccc-0000-0000-0000-000000000001') $$, '42501', null, 'clients cannot list orders');
reset role;
select * from finish();
rollback;
