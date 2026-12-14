-- Security review, Dec 14 2026.
-- * apply_subscription_event: only the customer's current subscription can end
--   their Pro, and a late or repeated webhook never shortens paid time.
-- * revoke_payment: a full refund or a lost dispute takes back what was bought.
-- Both are called only by the edge functions (service_role).

create function public.apply_subscription_event(p_user uuid, p_subscription text, p_active boolean, p_until timestamptz)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null or p_subscription is null or p_active is null or (p_active and p_until is null) then
    raise exception 'bad subscription event' using errcode = '22023';
  end if;
  if p_active then
    update public.profiles set
      -- A payment on another subscription never replaces one that is live.
      razorpay_subscription_id = case
        when plan = 'pro' and pro_until > now() and razorpay_subscription_id is not null then razorpay_subscription_id
        else p_subscription end,
      plan = 'pro',
      pro_until = greatest(pro_until, p_until), -- greatest() skips nulls
      updated_at = now()
    where user_id = p_user;
  else
    update public.profiles set plan = 'free', pro_until = null, updated_at = now()
    where user_id = p_user and razorpay_subscription_id = p_subscription;
  end if;
  return found;
end $$;

alter table public.credit_ledger drop constraint credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check check (reason in
  ('visitor_grant', 'signup_bonus', 'monthly_refill', 'screenshot', 'video', 'credit_pack', 'credit_pack_refund'));

create table private.revoked_payments (
  payment_id text primary key,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table private.revoked_payments enable row level security;
revoke all on table private.revoked_payments from public, anon, authenticated;
grant select, insert, update, delete on table private.revoked_payments to service_role;

-- The invoice says what the payment bought. Credits already spent are not
-- chased (the balance stops at 0). Returns what happened, for the logs.
create function public.revoke_payment(p_payment_id text, p_reason text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  inv public.invoices;
  bought integer;
  balance integer;
  taken integer;
begin
  select * into inv from public.invoices where razorpay_payment_id = p_payment_id and kind = 'invoice';
  if not found then return 'unknown_payment'; end if;
  insert into private.revoked_payments (payment_id, reason) values (p_payment_id, p_reason) on conflict do nothing;
  if not found then return 'already_revoked'; end if;
  if inv.user_id is null then return 'account_deleted'; end if;

  if inv.item = 'credit_pack' then
    select credits into bought from private.credit_pack_orders where order_id = inv.razorpay_order_id;
    select credits into balance from public.profiles where user_id = inv.user_id for update;
    taken := least(coalesce(bought, 0), coalesce(balance, 0));
    if taken > 0 then
      update public.profiles set credits = credits - taken, updated_at = now() where user_id = inv.user_id;
      insert into public.credit_ledger (user_id, delta, reason, meta)
        values (inv.user_id, -taken, 'credit_pack_refund', jsonb_build_object('payment', p_payment_id));
    end if;
    return 'credits_removed';
  end if;

  update public.profiles set plan = 'free', pro_until = null, updated_at = now()
    where user_id = inv.user_id and razorpay_subscription_id = inv.razorpay_subscription_id;
  if found then return 'pro_ended'; end if;
  return 'old_subscription';
end $$;

revoke execute on function public.apply_subscription_event(uuid, text, boolean, timestamptz), public.revoke_payment(text, text)
  from public, anon, authenticated;
grant execute on function public.apply_subscription_event(uuid, text, boolean, timestamptz), public.revoke_payment(text, text)
  to service_role;
