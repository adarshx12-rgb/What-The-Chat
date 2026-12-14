-- One billing location: a country, plus a GST state for India. It decides the
-- currency (India = INR, anywhere else = USD) and is printed on the invoice.
-- The card still decides the tax (see _shared/gst.ts).
alter table public.profiles add column billing_country text check (billing_country ~ '^[A-Z]{2}$');
update public.profiles set billing_country = 'IN' where billing_state is not null;
alter table public.invoices add column buyer_country text check (buyer_country ~ '^[A-Z]{2}$');

-- Same as 20261209120000, plus buyer_country. Grants carry over.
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

create or replace function public.issue_credit_note(p_invoice_no text, p_reason text) returns public.invoices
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
    invoice_no, kind, original_invoice_id, user_id, buyer_email, buyer_country, razorpay_order_id, razorpay_subscription_id,
    item, description, currency, international, treatment, place_of_supply,
    taxable_minor, cgst_minor, utgst_minor, igst_minor, total_minor, inr_value_minor,
    seller_legal_name, seller_trade_name, seller_address, seller_state_code, seller_gstin, sac_code, lut_arn, credit_reason)
  values (
    private.next_invoice_no(private.invoice_series('CN', now())), 'credit_note', orig.id, orig.user_id, orig.buyer_email, orig.buyer_country,
    orig.razorpay_order_id, orig.razorpay_subscription_id, orig.item, orig.description, orig.currency, orig.international,
    orig.treatment, orig.place_of_supply, -orig.taxable_minor, -orig.cgst_minor, -orig.utgst_minor, -orig.igst_minor,
    -orig.total_minor, -orig.inr_value_minor, orig.seller_legal_name, orig.seller_trade_name, orig.seller_address,
    orig.seller_state_code, orig.seller_gstin, orig.sac_code, orig.lut_arn, p_reason)
  returning * into result;
  return result;
end $$;
