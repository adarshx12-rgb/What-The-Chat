-- Invoice emails. Run one statement at a time in the Supabase SQL editor.

-- Send an invoice again (a customer lost it, or it failed):
select public.requeue_invoice_email('TS/2627/000001');

-- Emails that were given up on, or have already failed at least once:
select i.invoice_no, i.buyer_email, e.status, e.attempts, e.next_try_at, e.last_error
from private.invoice_emails e join public.invoices i on i.id = e.invoice_id
where e.status = 'failed' or (e.status = 'pending' and e.last_error is not null)
order by e.queued_at desc;
