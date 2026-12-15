-- Apply as the database administrator AFTER creating the credits schema.
-- Re-hardens a live database to match supabase/migrations (safe to re-run).
-- Never silently skip a missing table or apply inferred ownership to an unknown one.
begin;

do $$
declare
  unexpected text;
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.credit_ledger') is null
     or to_regclass('private.app_settings') is null
     or to_regclass('private.visitor_ip_grants') is null
     or to_regclass('private.admin_emails') is null
     or to_regclass('private.email_claims') is null
     or to_regclass('private.disposable_email_domains') is null
     or to_regclass('private.credit_pack_orders') is null
     or to_regclass('public.invoices') is null
     or to_regclass('private.invoice_counters') is null
     or to_regclass('private.invoice_emails') is null
     or to_regclass('private.revoked_payments') is null
     or to_regclass('private.pack_checkouts') is null
     or to_regclass('private.billing_calls') is null then
    raise exception 'Missing credits tables. Create the planned schema before applying RLS.';
  end if;

  select string_agg(format('%I.%I', n.nspname, c.relname), ', ')
    into unexpected
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
      and c.oid not in ('public.profiles'::regclass, 'public.credit_ledger'::regclass, 'public.invoices'::regclass, 'private.invoice_counters'::regclass, 'private.invoice_emails'::regclass,
                       'private.app_settings'::regclass, 'private.visitor_ip_grants'::regclass,
                       'private.admin_emails'::regclass, 'private.email_claims'::regclass, 'private.disposable_email_domains'::regclass, 'private.credit_pack_orders'::regclass, 'private.billing_calls'::regclass, 'private.revoked_payments'::regclass, 'private.pack_checkouts'::regclass)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                      and d.objid = c.oid and d.deptype = 'e');
  if unexpected is not null then
    raise exception 'Unreviewed application tables: %. Audit their ownership and add policies first.', unexpected;
  end if;
end $$;

alter table public.profiles enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.invoices enable row level security;
alter table private.invoice_counters enable row level security;
alter table private.invoice_emails enable row level security;
alter table private.app_settings enable row level security;
alter table private.visitor_ip_grants enable row level security;
alter table private.admin_emails enable row level security;
alter table private.email_claims enable row level security;
alter table private.disposable_email_domains enable row level security;
alter table private.credit_pack_orders enable row level security;
alter table private.revoked_payments enable row level security;
alter table private.pack_checkouts enable row level security;
alter table private.billing_calls enable row level security;

-- Permissive policies are ORed together: remove older policies on these
-- reviewed tables so an existing "allow all" cannot bypass the owner check.
do $$
declare
  p record;
  t record;
  columns text;
  ledger_sequence text;
begin
  for p in select schemaname, tablename, policyname from pg_policies
    where (schemaname = 'public' and tablename in ('profiles', 'credit_ledger', 'invoices'))
       or (schemaname = 'private' and tablename in ('app_settings', 'visitor_ip_grants', 'admin_emails',
                                                    'email_claims', 'disposable_email_domains', 'credit_pack_orders', 'billing_calls', 'revoked_payments', 'pack_checkouts', 'invoice_counters', 'invoice_emails'))
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;

  -- Table REVOKE does not remove previously granted column privileges.
  for t in select unnest(array['public.profiles'::regclass, 'public.credit_ledger'::regclass, 'public.invoices'::regclass, 'private.invoice_counters'::regclass, 'private.invoice_emails'::regclass,
                              'private.app_settings'::regclass, 'private.visitor_ip_grants'::regclass,
                              'private.admin_emails'::regclass, 'private.email_claims'::regclass, 'private.disposable_email_domains'::regclass, 'private.credit_pack_orders'::regclass, 'private.billing_calls'::regclass, 'private.revoked_payments'::regclass, 'private.pack_checkouts'::regclass]) as oid
  loop
    select string_agg(quote_ident(attname), ', ') into columns
      from pg_attribute where attrelid = t.oid and attnum > 0 and not attisdropped;
    execute format('revoke select (%s), insert (%s), update (%s), references (%s) on %s from public, anon, authenticated',
                   columns, columns, columns, columns, t.oid);
  end loop;

  ledger_sequence := pg_get_serial_sequence('public.credit_ledger', 'id');
  if ledger_sequence is not null then
    execute format('revoke all on sequence %s from public, anon, authenticated', ledger_sequence);
    execute format('grant usage, select on sequence %s to service_role', ledger_sequence);
  end if;
end $$;

revoke all on table public.profiles, public.credit_ledger, public.invoices, private.invoice_counters, private.invoice_emails,
  private.app_settings, private.visitor_ip_grants, private.admin_emails,
  private.email_claims, private.disposable_email_domains, private.credit_pack_orders, private.billing_calls, private.revoked_payments, private.pack_checkouts from public, anon, authenticated;
revoke all on schema private from public, anon, authenticated;

grant usage on schema public to authenticated, service_role;
-- Invoices are emailed; customers never read the table.
grant select on table public.profiles, public.credit_ledger to authenticated;
create policy "read own profile" on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy "read own ledger" on public.credit_ledger for select to authenticated
  using (user_id = (select auth.uid()));

-- Settings and IP counters have no user owner. No client policies means default
-- deny. Credits/billing writes also have NO client policy, including own rows.
-- Trusted RPC owners and Supabase's BYPASSRLS service role retain server access.
grant usage on schema private to service_role;
grant select, insert, update, delete on table public.profiles, public.credit_ledger,
  private.app_settings, private.visitor_ip_grants, private.admin_emails,
  private.email_claims, private.disposable_email_domains, private.credit_pack_orders, private.billing_calls, private.revoked_payments, private.pack_checkouts, private.invoice_emails to service_role;
-- Invoices are never deleted.
grant select, insert, update on table public.invoices, private.invoice_counters to service_role;

commit;
