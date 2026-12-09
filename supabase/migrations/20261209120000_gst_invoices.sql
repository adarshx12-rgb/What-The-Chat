-- GST invoices (Dec 2026). Every Razorpay payment gets a numbered tax
-- invoice, issued by the webhook through issue_invoice(). Invoices are
-- permanent: no edits, no deletes, and they survive account deletion
-- (GST law: keep records 72 months). Seller details (name, address, GSTIN,
-- SAC, LUT) are typed into private.app_settings by hand in the SQL editor;
-- they are never committed. See DEPLOYMENT.md.

alter table public.profiles add column billing_state text
  check (billing_state ~ '^[0-9]{2}$');

create table private.invoice_counters (
  series text primary key,
  last_no integer not null default 0
);

create table public.invoices (
  id bigint generated always as identity primary key,
  invoice_no text not null unique check (length(invoice_no) <= 16),
  kind text not null default 'invoice' check (kind in ('invoice', 'credit_note')),
  original_invoice_id bigint references public.invoices (id),
  user_id uuid references auth.users (id) on delete set null,
  buyer_email text,
  issued_at timestamptz not null default now(),
  razorpay_payment_id text unique,
  razorpay_order_id text,
  razorpay_subscription_id text,
  item text not null check (item in ('pro_month', 'pro_year', 'credit_pack')),
  description text not null,
  currency text not null check (currency in ('INR', 'USD')),
  international boolean,
  treatment text not null check (treatment in ('domestic', 'export')),
  place_of_supply text not null check (place_of_supply ~ '^[0-9]{2}$'),
  taxable_minor bigint not null,
  cgst_minor bigint not null default 0,
  utgst_minor bigint not null default 0,
  igst_minor bigint not null default 0,
  total_minor bigint not null,
  inr_value_minor bigint,
  seller_legal_name text not null,
  seller_trade_name text not null,
  seller_address text not null,
  seller_state_code text not null,
  seller_gstin text not null,
  sac_code text not null,
  lut_arn text,
  credit_reason text,
  check (taxable_minor + cgst_minor + utgst_minor + igst_minor = total_minor)
);
create index invoices_user_idx on public.invoices (user_id, issued_at desc);

alter table private.invoice_counters enable row level security;
alter table public.invoices enable row level security;
create policy "read own invoices" on public.invoices
  for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on table public.invoices, private.invoice_counters from public, anon, authenticated;
grant select on table public.invoices to authenticated;
grant select, insert, update on table public.invoices, private.invoice_counters to service_role;
do $$
declare seq text := pg_get_serial_sequence('public.invoices', 'id');
begin
  execute format('revoke all on sequence %s from public, anon, authenticated', seq);
end $$;

-- Issued invoices never change. The only allowed update is the account
-- deletion cascade clearing user_id.
create function private.invoices_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.user_id is not null and new.user_id is null
     and (to_jsonb(new) - 'user_id') = (to_jsonb(old) - 'user_id') then
    return new;
  end if;
  raise exception 'invoices are permanent and cannot be changed';
end $$;
create trigger invoices_immutable before update or delete on public.invoices
  for each row execute function private.invoices_immutable();

create function private.setting_text(p_key text) returns text
language sql stable security definer set search_path = '' as $$
  select nullif(btrim(value), '') from private.app_settings where key = p_key;
$$;

-- Financial year series in India time, e.g. 'TS/2627'.
create function private.invoice_series(p_prefix text, p_at timestamptz) returns text
language sql immutable set search_path = '' as $$
  select p_prefix || '/'
    || lpad((y % 100)::text, 2, '0') || lpad(((y + 1) % 100)::text, 2, '0')
  from (select case when extract(month from p_at at time zone 'Asia/Kolkata') >= 4
                    then extract(year from p_at at time zone 'Asia/Kolkata')::int
                    else extract(year from p_at at time zone 'Asia/Kolkata')::int - 1 end as y) t;
$$;

-- Next number in a series. The UPDATE row lock serializes concurrent calls;
-- a failed insert later in the same transaction rolls the counter back too,
-- so numbers never skip.
create function private.next_invoice_no(p_series text) returns text
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into private.invoice_counters (series) values (p_series) on conflict do nothing;
  update private.invoice_counters set last_no = last_no + 1 where series = p_series returning last_no into n;
  return p_series || '/' || lpad(n::text, 6, '0');
end $$;

create function public.issue_invoice(p jsonb) returns public.invoices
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
  select * into existing from public.invoices where razorpay_payment_id = p ->> 'payment_id';
  if found then return existing; end if;

  if s_name is null or s_addr is null or s_state is null or s_gstin is null or s_sac is null
     or (p ->> 'treatment' = 'export' and s_lut is null) then
    raise exception 'seller_settings_missing';
  end if;
  -- A webhook can arrive after the buyer deleted their account: still invoice it.
  if usr is not null and not exists (select 1 from auth.users where id = usr) then usr := null; end if;

  insert into public.invoices (
    invoice_no, user_id, buyer_email, issued_at, razorpay_payment_id, razorpay_order_id, razorpay_subscription_id,
    item, description, currency, international, treatment, place_of_supply,
    taxable_minor, cgst_minor, utgst_minor, igst_minor, total_minor, inr_value_minor,
    seller_legal_name, seller_trade_name, seller_address, seller_state_code, seller_gstin, sac_code, lut_arn)
  values (
    private.next_invoice_no(private.invoice_series('TS', at)), usr, p ->> 'buyer_email', at,
    p ->> 'payment_id', p ->> 'order_id', p ->> 'subscription_id',
    p ->> 'item', p ->> 'description', p ->> 'currency', (p ->> 'international')::boolean,
    p ->> 'treatment', p ->> 'place_of_supply',
    (p ->> 'taxable_minor')::bigint, coalesce((p ->> 'cgst_minor')::bigint, 0), coalesce((p ->> 'utgst_minor')::bigint, 0),
    coalesce((p ->> 'igst_minor')::bigint, 0), (p ->> 'total_minor')::bigint, (p ->> 'inr_value_minor')::bigint,
    s_name, s_trade, s_addr, s_state, s_gstin, s_sac, case when p ->> 'treatment' = 'export' then s_lut end)
  returning * into result;
  return result;
end $$;

-- Run by hand in the SQL editor when a refund is given.
create function public.issue_credit_note(p_invoice_no text, p_reason text) returns public.invoices
language plpgsql security definer set search_path = '' as $$
declare
  orig public.invoices;
  result public.invoices;
begin
  select * into orig from public.invoices where invoice_no = p_invoice_no and kind = 'invoice';
  if not found then raise exception 'invoice % not found', p_invoice_no; end if;
  if exists (select 1 from public.invoices where original_invoice_id = orig.id) then
    raise exception 'invoice % already has a credit note', p_invoice_no;
  end if;
  insert into public.invoices (
    invoice_no, kind, original_invoice_id, user_id, buyer_email, razorpay_order_id, razorpay_subscription_id,
    item, description, currency, international, treatment, place_of_supply,
    taxable_minor, cgst_minor, utgst_minor, igst_minor, total_minor, inr_value_minor,
    seller_legal_name, seller_trade_name, seller_address, seller_state_code, seller_gstin, sac_code, lut_arn, credit_reason)
  values (
    private.next_invoice_no(private.invoice_series('CN', now())), 'credit_note', orig.id, orig.user_id, orig.buyer_email,
    orig.razorpay_order_id, orig.razorpay_subscription_id, orig.item, orig.description, orig.currency, orig.international,
    orig.treatment, orig.place_of_supply, -orig.taxable_minor, -orig.cgst_minor, -orig.utgst_minor, -orig.igst_minor,
    -orig.total_minor, -orig.inr_value_minor, orig.seller_legal_name, orig.seller_trade_name, orig.seller_address,
    orig.seller_state_code, orig.seller_gstin, orig.sac_code, orig.lut_arn, p_reason)
  returning * into result;
  return result;
end $$;

create function public.seller_state_code() returns text
language sql stable security definer set search_path = '' as $$
  select private.setting_text('seller_state_code');
$$;

revoke execute on function public.issue_invoice(jsonb), public.issue_credit_note(text, text), public.seller_state_code()
  from public, anon, authenticated;
grant execute on function public.issue_invoice(jsonb), public.issue_credit_note(text, text), public.seller_state_code()
  to service_role;
revoke execute on function private.setting_text(text), private.invoice_series(text, timestamptz),
  private.next_invoice_no(text), private.invoices_immutable() from public, anon, authenticated;
