-- Remembers a plan the customer cancelled. Pro stays on until pro_until, and
-- the account dialog shows "Plan cancelled" instead of the Cancel button.
-- Storing the subscription id (not a flag) means a new subscription is never
-- shown as cancelled, with nothing to reset. Written by the billing function.
alter table public.profiles add column cancelled_subscription_id text;

create or replace function private.entitlement_json(p public.profiles) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'credits', p.credits,
    'admin', private.is_admin(p.user_id),
    'pro', private.is_admin(p.user_id) or (p.plan = 'pro' and coalesce(p.pro_until > now(), false)),
    'pro_until', p.pro_until,
    'cancelled', coalesce(p.cancelled_subscription_id = p.razorpay_subscription_id, false));
$$;
