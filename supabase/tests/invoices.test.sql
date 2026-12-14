begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

select policies_are('public', 'invoices', array['read own invoices'], 'invoices has only the owner-read policy');
select has_column('public', 'profiles', 'billing_state', 'profiles stores the buyer state');
select has_column('public', 'profiles', 'billing_country', 'profiles stores the buyer country');

-- Fake seller settings for this test only (real ones are typed in by hand).
delete from private.app_settings where key in
  ('seller_legal_name', 'seller_trade_name', 'seller_address', 'seller_state_code', 'seller_gstin', 'sac_code', 'lut_arn');
insert into private.app_settings (key, value) values
  ('seller_legal_name', 'Test Seller'), ('seller_trade_name', 'Texting Studio'), ('seller_address', 'Test address'),
  ('seller_state_code', '35'), ('seller_gstin', '35AAAAA0000A1Z5'), ('sac_code', '998314'), ('lut_arn', 'AD350000000000X');
-- Start from an empty table even if earlier local runs left invoices (rolled back below).
truncate public.invoices;
delete from private.invoice_counters;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'buyer-a@example.com'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'buyer-b@example.com');

create function pg_temp.inv(pay text, at timestamptz, treatment text default 'domestic', usr uuid default 'aaaaaaaa-0000-0000-0000-000000000001')
returns public.invoices language sql as $$
  select public.issue_invoice(jsonb_build_object(
    'payment_id', pay, 'order_id', 'order_' || pay, 'subscription_id', null, 'user_id', usr,
    'buyer_email', 'buyer-a@example.com', 'item', 'pro_month', 'description', 'Texting Studio Pro, monthly',
    'currency', case when treatment = 'export' then 'USD' else 'INR' end, 'international', treatment = 'export',
    'treatment', treatment, 'place_of_supply', case when treatment = 'export' then '96' else '27' end,
    'taxable_minor', case when treatment = 'export' then 800 else 49915 end, 'cgst_minor', 0, 'utgst_minor', 0,
    'igst_minor', case when treatment = 'export' then 0 else 8985 end,
    'total_minor', case when treatment = 'export' then 800 else 58900 end,
    'inr_value_minor', case when treatment = 'export' then 70400 else 58900 end, 'issued_at', at));
$$;

select is((pg_temp.inv('pay_1', '2026-12-09 10:00+00')).invoice_no, 'TS/2627/000001', 'first invoice of FY 2026-27');
select is((pg_temp.inv('pay_2', '2026-12-10 10:00+00')).invoice_no, 'TS/2627/000002', 'numbers follow on');
select is((pg_temp.inv('pay_1', '2026-12-11 10:00+00')).invoice_no, 'TS/2627/000001', 'same payment id returns the existing invoice');
select is((select count(*)::int from public.invoices where razorpay_payment_id = 'pay_1'), 1, 'no duplicate for a repeated payment');
select is((pg_temp.inv('pay_3', '2027-03-31 18:30+00')).invoice_no, 'TS/2728/000001', '1 April IST starts a new series');
select is((pg_temp.inv('pay_4', '2027-03-31 18:29:59+00')).invoice_no, 'TS/2627/000003', '31 March IST stays in the old series');
select is((select seller_gstin from public.invoices where razorpay_payment_id = 'pay_1'), '35AAAAA0000A1Z5', 'seller details copied in');
select is((pg_temp.inv('pay_5', '2026-12-12 10:00+00', 'export')).lut_arn, 'AD350000000000X', 'export invoice carries the LUT ARN');

-- Seller settings changed later don't touch issued invoices.
update private.app_settings set value = 'New address' where key = 'seller_address';
select is((select seller_address from public.invoices where razorpay_payment_id = 'pay_1'), 'Test address', 'old invoices keep the old address');

-- Immutable.
select throws_ok($$ update public.invoices set total_minor = 1 where razorpay_payment_id = 'pay_1' $$, 'P0001', null, 'invoices cannot be edited');
select throws_ok($$ delete from public.invoices where razorpay_payment_id = 'pay_1' $$, 'P0001', null, 'invoices cannot be deleted');

-- Credit notes.
select is((public.issue_credit_note('TS/2627/000002', 'Charged twice')).invoice_no, 'CN/2627/000001', 'credit note numbering');
select is((select total_minor from public.invoices where invoice_no = 'CN/2627/000001'), -58900::bigint, 'credit note negates the total');
select throws_ok($$ select public.issue_credit_note('TS/2627/000002', 'again') $$, 'P0001', null, 'only one credit note per invoice');

-- Missing settings refuse to number an invoice.
select is((public.issue_invoice(jsonb_build_object('payment_id', 'pay_country', 'item', 'credit_pack', 'description', 'x', 'currency', 'USD',
  'treatment', 'export', 'place_of_supply', '96', 'taxable_minor', 299, 'total_minor', 299, 'buyer_country', 'GB'))).buyer_country, 'GB', 'the invoice keeps the buyer country');
select is((public.issue_credit_note((select invoice_no from public.invoices where razorpay_payment_id = 'pay_country'), 'x')).buyer_country, 'GB', 'so does its credit note');
delete from private.app_settings where key = 'seller_gstin';
select throws_ok($$ select pg_temp.inv('pay_6', now()) $$, 'P0001', 'seller_settings_missing', 'no GSTIN, no invoice');
insert into private.app_settings (key, value) values ('seller_gstin', '35AAAAA0000A1Z5');
delete from private.app_settings where key = 'lut_arn';
select throws_ok($$ select pg_temp.inv('pay_7', now(), 'export') $$, 'P0001', 'seller_settings_missing', 'no LUT, no export invoice');
select lives_ok($$ select pg_temp.inv('pay_8', now()) $$, 'domestic invoices do not need the LUT');

-- Customers read only their own invoices and can't call the numbering function.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001","role":"authenticated","is_anonymous":false}', true);
select ok((select count(*) from public.invoices) >= 4, 'buyer A sees their invoices');
select throws_ok($$ select pg_temp.inv('pay_9', now()) $$, '42501', null, 'clients cannot issue invoices');
select throws_ok($$ select public.issue_credit_note('TS/2627/000001', 'x') $$, '42501', null, 'clients cannot issue credit notes');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000002","role":"authenticated","is_anonymous":false}', true);
select is((select count(*)::int from public.invoices), 0, 'buyer B sees none of A''s invoices');
reset role;

-- Account deletion keeps the invoices.
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select is((select count(*)::int from public.invoices where razorpay_payment_id = 'pay_1' and user_id is null), 1, 'invoice kept, owner cleared, after account deletion');

select * from finish();
rollback;
