-- SYNTHETIC data only. Two fictional contractors; no real client data, ever.
-- Users: one Flo admin, one operator per tenant, one owner per tenant, one outsider.
insert into auth.users (id, email) values
  ('00000000-0000-4000-a000-000000000001', 'admin@example.test'),
  ('00000000-0000-4000-a000-000000000002', 'operator-a@example.test'),
  ('00000000-0000-4000-a000-000000000003', 'owner-a@example.test'),
  ('00000000-0000-4000-a000-000000000004', 'operator-b@example.test'),
  ('00000000-0000-4000-a000-000000000005', 'owner-b@example.test'),
  ('00000000-0000-4000-a000-000000000006', 'outsider@example.test');

insert into public.platform_admins (user_id) values ('00000000-0000-4000-a000-000000000001');

insert into public.clients (id, slug, name, business_timezone, trades, service_zips, monthly_budget_cap, targets) values
  ('10000000-0000-4000-b000-00000000000a', 'acme-remodeling', 'Acme Remodeling (synthetic)',
   'America/Los_Angeles', '{kitchen,bath}', '{90001,90002}', 8000, '{"cost_per_signed_job": 900}'),
  ('10000000-0000-4000-b000-00000000000b', 'summit-roofing', 'Summit Roofing (synthetic)',
   'America/Denver', '{roofing}', '{80202}', 5000, '{"cost_per_signed_job": 650}');

insert into public.memberships (user_id, client_id, role) values
  ('00000000-0000-4000-a000-000000000002', '10000000-0000-4000-b000-00000000000a', 'operator'),
  ('00000000-0000-4000-a000-000000000003', '10000000-0000-4000-b000-00000000000a', 'client_owner'),
  ('00000000-0000-4000-a000-000000000004', '10000000-0000-4000-b000-00000000000b', 'operator'),
  ('00000000-0000-4000-a000-000000000005', '10000000-0000-4000-b000-00000000000b', 'client_owner');

insert into public.connections (id, client_id, provider, external_account_id, secret_ref, status) values
  ('20000000-0000-4000-c000-00000000000a', '10000000-0000-4000-b000-00000000000a', 'google_ads', '111-111-1111', 'vault:acme/google_ads', 'active'),
  ('20000000-0000-4000-c000-00000000000b', '10000000-0000-4000-b000-00000000000b', 'jobtread',   'org-summit',   'vault:summit/jobtread',  'pending');

insert into public.sync_runs (client_id, connection_id, status, idempotency_key, records_read, records_written, started_at, finished_at) values
  ('10000000-0000-4000-b000-00000000000a', '20000000-0000-4000-c000-00000000000a', 'succeeded', 'acme-gads-2026-12-16', 42, 42,
   '2026-12-16 08:00Z', '2026-12-16 08:01Z'),
  ('10000000-0000-4000-b000-00000000000b', '20000000-0000-4000-c000-00000000000b', 'failed', 'summit-jt-2026-12-16', 0, 0,
   '2026-12-16 08:00Z', '2026-12-16 08:00:05Z');
