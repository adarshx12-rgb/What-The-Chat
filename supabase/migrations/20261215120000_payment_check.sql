-- Payment check (Dec 2026): the billing function asks Razorpay itself what a
-- customer paid for, right after checkout and from "Paid but not showing?".
-- It runs next to the webhook, so every step is safe to repeat or overlap.
-- All of this is called only by the edge functions (service_role).

-- Every credit pack checkout we open, so a payment can be found again later.
create table private.pack_checkouts (
  order_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index pack_checkouts_user_idx on private.pack_checkouts (user_id, created_at desc);
alter table private.pack_checkouts enable row level security;
revoke all on table private.pack_checkouts from public, anon, authenticated;
grant select, insert, update, delete on table private.pack_checkouts to service_role;

create function public.record_pack_checkout(p_order_id text, p_user uuid) returns void
language sql security definer set search_path = '' as $$
  insert into private.pack_checkouts (order_id, user_id) values (p_order_id, p_user) on conflict do nothing;
$$;

-- Checkouts of the last 90 days that still miss their credits or invoice.
create function public.unfinished_pack_orders(p_user uuid) returns setof text
language sql stable security definer set search_path = '' as $$
  select c.order_id from private.pack_checkouts c
  where c.user_id = p_user and c.created_at > now() - interval '90 days'
    and not (exists (select 1 from private.credit_pack_orders g where g.order_id = c.order_id)
         and exists (select 1 from public.invoices i where i.razorpay_order_id = c.order_id and i.kind = 'invoice'))
  order by c.created_at desc limit 10;
$$;

-- A refunded or disputed payment must never give its purchase back.
create function public.payment_revoked(p_payment_id text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.revoked_payments where payment_id = p_payment_id);
$$;

revoke execute on function public.record_pack_checkout(text, uuid), public.unfinished_pack_orders(uuid), public.payment_revoked(text)
  from public, anon, authenticated;
grant execute on function public.record_pack_checkout(text, uuid), public.unfinished_pack_orders(uuid), public.payment_revoked(text)
  to service_role;

create or replace function private.cleanup_rate_limits() returns void
language sql security definer set search_path = '' as $$
  delete from private.visitor_ip_grants where day < current_date - 2;
  delete from private.billing_calls where window_start < now() - interval '1 day';
  delete from private.pack_checkouts where created_at < now() - interval '90 days';
$$;

-- Same as 20261213, plus the lock. Grants carry over.
create or replace function public.issue_invoice(p jsonb) returns public.invoices
language plpgsql security definer set search_path = '' as $$
declare
  existing public.invoices;
  result public.invoices;
  at timestamptz := coalesce((p ->> 'issued_at')::timestamptz, now());
  usr uuid := (p ->> 'user_id')::uuid;
  s_name text := private.setting_text('seller_legal_name');
  s_trade text := coalesce(private.setting_text('seller_trade_name'), 'Texting Studio');
  s_addr text := private.setting_text('seller_address');
  s_state text := private.setting_text('seller_state_code');
  s_gstin text := private.setting_text('seller_gstin');
  s_sac text := private.setting_text('sac_code');
  s_lut text := private.setting_text('lut_arn');
begin
  if p ->> 'payment_id' is null then raise exception 'payment_id required' using errcode = '22023'; end if;
  -- The webhook and the check after checkout can arrive together: the second
  -- waits here, then finds the invoice the first one wrote.
  perform pg_advisory_xact_lock(hashtextextended('invoice:' || (p ->> 'payment_id'), 0));
  select * into existing from public.invoices where razorpay_payment_id = p ->> 'payment_id';
  if found then return existing; end if;

  if s_name is null or s_addr is null or s_state is null or s_gstin is null or s_sac is null
     or (p ->> 'treatment' = 'export' and s_lut is null) then
    raise exception 'seller_settings_missing';
  end if;
  -- A webhook can arrive after the buyer deleted their account: still invoice it.
  if usr is not null and not exists (select 1 from auth.users where id = usr) then usr := null; end if;

  insert into public.invoices (
    invoice_no, user_id, buyer_email, buyer_country, issued_at, razorpay_payment_id, razorpay_order_id, razorpay_subscription_id,
    item, description, currency, international, treatment, place_of_supply,
    taxable_minor, cgst_minor, utgst_minor, igst_minor, total_minor, inr_value_minor,
    seller_legal_name, seller_trade_name, seller_address, seller_state_code, seller_gstin, sac_code, lut_arn)
  values (
    private.next_invoice_no(private.invoice_series('TS', at)), usr, p ->> 'buyer_email', p ->> 'buyer_country', at,
    p ->> 'payment_id', p ->> 'order_id', p ->> 'subscription_id',
    p ->> 'item', p ->> 'description', p ->> 'currency', (p ->> 'international')::boolean,
    p ->> 'treatment', p ->> 'place_of_supply',
    (p ->> 'taxable_minor')::bigint, coalesce((p ->> 'cgst_minor')::bigint, 0), coalesce((p ->> 'utgst_minor')::bigint, 0),
    coalesce((p ->> 'igst_minor')::bigint, 0), (p ->> 'total_minor')::bigint, (p ->> 'inr_value_minor')::bigint,
    s_name, s_trade, s_addr, s_state, s_gstin, s_sac, case when p ->> 'treatment' = 'export' then s_lut end)
  returning * into result;
  return result;
end $$;
