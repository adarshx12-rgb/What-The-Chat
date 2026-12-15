-- Invoices are emailed, no longer shown on the website: customers can't read
-- the table any more. Push this only once the new site is live (DEPLOYMENT.md).
drop policy "read own invoices" on public.invoices;
revoke select on table public.invoices from authenticated;
