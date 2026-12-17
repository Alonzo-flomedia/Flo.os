-- DEV PROJECT ONLY. Run in the Supabase SQL Editor after the foundation migration,
-- and after creating your user under Authentication -> Users.
-- Never run against production.

-- 1. Make the Flo Media account a global admin.
insert into public.platform_admins (user_id)
select id from auth.users where lower(email) = lower('Alonzo@flomediamarketing.com')
on conflict do nothing;

-- Check: should return exactly one row. If it returns none, the user doesn't exist yet.
select u.email from public.platform_admins p join auth.users u on u.id = p.user_id;

-- 2. Two SYNTHETIC demo clients so the console has something to show.
--    Fictional companies, fictional accounts. Delete them before onboarding real clients.
insert into public.clients (slug, name, business_timezone, trades, service_zips, monthly_budget_cap, targets) values
  ('acme-remodeling', 'Acme Remodeling (synthetic)', 'America/Los_Angeles', '{kitchen,bath}', '{90001,90002}', 8000, '{"cost_per_signed_job": 900}'),
  ('summit-roofing',  'Summit Roofing (synthetic)',  'America/Denver',      '{roofing}',      '{80202}',       5000, '{"cost_per_signed_job": 650}')
on conflict (slug) do nothing;

insert into public.connections (client_id, provider, external_account_id, status)
select id, 'google_ads', 'demo-000-0000', 'pending' from public.clients where slug = 'acme-remodeling'
on conflict do nothing;
