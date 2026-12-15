-- Invoices by email (Dec 2026). Every new invoice and credit note is queued
-- here by a trigger; a one-minute cron job calls the invoice-email function,
-- which sends the PDF and reports back. Nothing in the payment path waits for
-- an email. Invoices issued before this migration are not queued.

create extension if not exists pg_net with schema extensions;

create table private.invoice_emails (
  invoice_id bigint primary key references public.invoices (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  round integer not null default 1, -- goes up when an invoice is sent again by hand
  queued_at timestamptz not null default now(),
  next_try_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);
create index invoice_emails_due_idx on private.invoice_emails (next_try_at) where status = 'pending';
alter table private.invoice_emails enable row level security;
revoke all on table private.invoice_emails from public, anon, authenticated;
grant select, insert, update, delete on table private.invoice_emails to service_role;

create function private.queue_invoice_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.buyer_email is not null then
    insert into private.invoice_emails (invoice_id) values (new.id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger invoices_queue_email after insert on public.invoices
  for each row execute function private.queue_invoice_email();

-- Takes the invoices that are due. Each is held for 10 minutes: if the sender
-- dies half-way, the next run tries again with the same idempotency key.
create function public.claim_invoice_emails(p_limit integer) returns setof jsonb
language sql security definer set search_path = '' as $$
  with due as (
    select invoice_id from private.invoice_emails
    where status = 'pending' and next_try_at <= now()
    order by next_try_at, invoice_id limit p_limit
    for update skip locked
  ), taken as (
    update private.invoice_emails e set attempts = e.attempts + 1, next_try_at = now() + interval '10 minutes'
    from due where e.invoice_id = due.invoice_id
    returning e.invoice_id, e.round
  )
  select jsonb_build_object('invoice', to_jsonb(i), 'original_no', o.invoice_no, 'round', t.round)
  from taken t
  join public.invoices i on i.id = t.invoice_id
  left join public.invoices o on o.id = i.original_invoice_id;
$$;

-- No error: sent. Otherwise try again after 5 minutes, then 10, 20 ... up to
-- 4 hours apart, and give up 24 hours after the invoice was queued.
create function public.finish_invoice_email(p_invoice_id bigint, p_error text) returns text
language sql security definer set search_path = '' as $$
  update private.invoice_emails set
    status = case when p_error is null then 'sent'
                  when queued_at < now() - interval '24 hours' then 'failed' else 'pending' end,
    sent_at = case when p_error is null then now() else sent_at end,
    last_error = left(p_error, 500),
    next_try_at = now() + least(interval '5 minutes' * power(2, least(greatest(attempts - 1, 0), 10)), interval '4 hours')
  where invoice_id = p_invoice_id
  returning status;
$$;

-- By hand, when a customer lost the email or a send failed.
create function public.requeue_invoice_email(p_invoice_no text) returns text
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices;
begin
  select * into inv from public.invoices where invoice_no = p_invoice_no;
  if not found then raise exception 'invoice % not found', p_invoice_no; end if;
  if inv.buyer_email is null then raise exception 'invoice % has no email address', p_invoice_no; end if;
  insert into private.invoice_emails as e (invoice_id) values (inv.id)
  on conflict (invoice_id) do update set status = 'pending', attempts = 0, round = e.round + 1,
    queued_at = now(), next_try_at = now(), sent_at = null, last_error = null;
  return 'queued for ' || inv.buyer_email;
end $$;

-- Does nothing until both settings are typed in (DEPLOYMENT.md), so local
-- databases never call out.
create function private.run_invoice_emails() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_url text := private.setting_text('invoice_email_url');
  v_secret text := private.setting_text('invoice_email_secret');
begin
  if v_url is null or v_secret is null then return; end if;
  if not exists (select 1 from private.invoice_emails where status = 'pending' and next_try_at <= now()) then return; end if;
  perform net.http_post(
    url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-invoice-secret', v_secret),
    timeout_milliseconds := 30000);
end $$;

revoke execute on function public.claim_invoice_emails(integer), public.finish_invoice_email(bigint, text),
  public.requeue_invoice_email(text) from public, anon, authenticated;
grant execute on function public.claim_invoice_emails(integer), public.finish_invoice_email(bigint, text),
  public.requeue_invoice_email(text) to service_role;
revoke execute on function private.queue_invoice_email(), private.run_invoice_emails() from public, anon, authenticated;

select cron.schedule('wtc-invoice-emails', '* * * * *', 'select private.run_invoice_emails()');
