-- Local e2e runs create many anonymous visitors from 127.0.0.1.
update private.app_settings set value = '1000' where key = 'visitor_ip_daily_limit';
-- Fake seller details for local invoices only. The real ones are typed into
-- the live database by hand (DEPLOYMENT.md) and never committed.
insert into private.app_settings (key, value) values
  ('seller_legal_name', 'Test Seller'), ('seller_trade_name', 'Texting Studio'),
  ('seller_address', 'Test address, Test City'), ('seller_state_code', '35'),
  ('seller_gstin', '35AAAAA0000A1Z5'), ('sac_code', '998314'), ('lut_arn', 'AD350000000000X')
on conflict (key) do update set value = excluded.value;
