begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

truncate public.invoices cascade;
insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'buyer-a@example.com');
create function pg_temp.inv(pay text, mail text default 'buyer-a@example.com') returns public.invoices language sql as $$
  select public.issue_invoice(jsonb_build_object('payment_id', pay, 'user_id', 'aaaaaaaa-0000-0000-0000-000000000001',
    'buyer_email', mail, 'item', 'credit_pack', 'description', '100 credits (one-time)', 'currency', 'INR',
    'treatment', 'domestic', 'place_of_supply', '27', 'taxable_minor', 8390, 'igst_minor', 1510, 'total_minor', 9900));
$$;
create function pg_temp.mail(pay text) returns private.invoice_emails language sql as $$
  select e from private.invoice_emails e join public.invoices i on i.id = e.invoice_id where i.razorpay_payment_id = pay;
$$;

select ok((select relrowsecurity from pg_class where oid = 'private.invoice_emails'::regclass), 'RLS is on');
select is((select count(*)::int from cron.job where jobname = 'wtc-invoice-emails' and schedule = '* * * * *'), 1, 'the sender runs every minute');
select lives_ok('select private.run_invoice_emails()', 'the job is quiet while the settings are missing');

select pg_temp.inv('pay_1');
select pg_temp.inv('pay_1');
select is((select count(*)::int from private.invoice_emails), 1, 'one email per invoice, also when the payment is reported twice');
select pg_temp.inv('pay_none', null);
select is((select count(*)::int from private.invoice_emails), 1, 'no address, no email');

create temp table claimed as select public.claim_invoice_emails(10) as c;
select is((select c #>> '{invoice,razorpay_payment_id}' from claimed), 'pay_1', 'the due invoice is handed out');
select is((select c ->> 'round' from claimed), '1', 'first round');
select is((select count(*)::int from public.claim_invoice_emails(10)), 0, 'a second run does not get it too');
update private.invoice_emails set next_try_at = now() - interval '1 second';
select is((select count(*)::int from public.claim_invoice_emails(10)), 1, 'it comes back when the sender never reported');

select is(public.finish_invoice_email((pg_temp.mail('pay_1')).invoice_id, 'resend 500'), 'pending', 'an error is tried again');
select is((pg_temp.mail('pay_1')).next_try_at, now() + interval '10 minutes', 'and waits longer each time');
update private.invoice_emails set attempts = 50;
select is(public.finish_invoice_email((pg_temp.mail('pay_1')).invoice_id, 'resend 500'), 'pending', 'many attempts do not overflow');
select is((pg_temp.mail('pay_1')).next_try_at, now() + interval '4 hours', 'never more than 4 hours apart');
update private.invoice_emails set queued_at = now() - interval '25 hours';
select is(public.finish_invoice_email((pg_temp.mail('pay_1')).invoice_id, 'resend 500'), 'failed', 'given up after a day');

select is(public.requeue_invoice_email((select invoice_no from public.invoices where razorpay_payment_id = 'pay_1')), 'queued for buyer-a@example.com', 'sent again by hand');
select is((pg_temp.mail('pay_1')).round, 2, 'as a new round');
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select is((select c #>> '{invoice,buyer_email}' from public.claim_invoice_emails(10) c), 'buyer-a@example.com', 'still sent after the account is deleted');
select is(public.finish_invoice_email((pg_temp.mail('pay_1')).invoice_id, null), 'sent', 'sent');
update private.invoice_emails set next_try_at = now() - interval '1 day';
select is((select count(*)::int from public.claim_invoice_emails(10)), 0, 'a sent invoice is never handed out again');

select public.issue_credit_note((select invoice_no from public.invoices where razorpay_payment_id = 'pay_1'), 'Charged twice');
select is((select c ->> 'original_no' from public.claim_invoice_emails(10) c),
  (select invoice_no from public.invoices where razorpay_payment_id = 'pay_1'), 'a credit note is emailed too and names its invoice');

set local role authenticated;
select throws_ok('select public.claim_invoice_emails(1)', '42501', null, 'customers cannot claim');
select throws_ok('select public.finish_invoice_email(1, null)', '42501', null, 'customers cannot finish');
select throws_ok($$ select public.requeue_invoice_email('TS/2627/000001') $$, '42501', null, 'customers cannot resend');
select throws_ok('select * from private.invoice_emails', '42501', null, 'customers cannot read the queue');
reset role;
select * from finish();
rollback;
