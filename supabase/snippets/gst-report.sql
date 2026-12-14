-- GST figures for one month, for filing GSTR-1 and GSTR-3B.
-- Run in the Supabase SQL editor. Edit the two dates (India time) first:
-- the first day of the month, and the first day of the next month.
-- All amounts are in rupees. Credit notes are included as negative amounts.

-- 1. Domestic sales (B2C) by place of supply. GSTR-1 table 7; 3B table 3.1(a).
--    Same state as the seller = CGST + UTGST; other states = IGST.
with period as (
  select timestamptz '2026-12-01 00:00 Asia/Kolkata' as from_at,
         timestamptz '2027-01-01 00:00 Asia/Kolkata' as to_at
)
select place_of_supply,
       count(*) as documents,
       round(sum(taxable_minor) / 100.0, 2) as taxable_value,
       round(sum(igst_minor) / 100.0, 2) as igst,
       round(sum(cgst_minor) / 100.0, 2) as cgst,
       round(sum(utgst_minor) / 100.0, 2) as utgst_or_sgst,
       round(sum(total_minor) / 100.0, 2) as total
from public.invoices, period
where treatment = 'domestic' and currency = 'INR'
  and issued_at >= period.from_at and issued_at < period.to_at
group by place_of_supply
order by place_of_supply;

-- 2. Exports under LUT (zero-rated, no tax). GSTR-1 table 6A (WOPAY);
--    3B table 3.1(b). The INR value is what Razorpay converted the payment to.
with period as (
  select timestamptz '2026-12-01 00:00 Asia/Kolkata' as from_at,
         timestamptz '2027-01-01 00:00 Asia/Kolkata' as to_at
)
select invoice_no, issued_at at time zone 'Asia/Kolkata' as issued_ist, buyer_country, currency,
       round(total_minor / 100.0, 2) as amount, round(inr_value_minor / 100.0, 2) as inr_value
from public.invoices, period
where treatment = 'export'
  and issued_at >= period.from_at and issued_at < period.to_at
order by invoice_no;

-- 3. Domestic sales paid in US dollars with an Indian card but no INR value
--    from Razorpay (should be empty; if not, look up the INR amount in the
--    Razorpay dashboard and add it to table 1 by hand).
with period as (
  select timestamptz '2026-12-01 00:00 Asia/Kolkata' as from_at,
         timestamptz '2027-01-01 00:00 Asia/Kolkata' as to_at
)
select invoice_no, round(total_minor / 100.0, 2) as usd_amount
from public.invoices, period
where treatment = 'domestic' and currency = 'USD'
  and issued_at >= period.from_at and issued_at < period.to_at;

-- 4. Documents issued, per series. GSTR-1 table 13.
with period as (
  select timestamptz '2026-12-01 00:00 Asia/Kolkata' as from_at,
         timestamptz '2027-01-01 00:00 Asia/Kolkata' as to_at
)
select case when kind = 'invoice' then 'Invoices for outward supply' else 'Credit notes' end as nature,
       min(invoice_no) as from_no, max(invoice_no) as to_no, count(*) as total_issued
from public.invoices, period
where issued_at >= period.from_at and issued_at < period.to_at
group by kind
order by kind desc;
