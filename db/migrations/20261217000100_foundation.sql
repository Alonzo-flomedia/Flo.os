-- FLO.OS foundation: tenants, memberships, connections, sync runs.
-- Targets Supabase Postgres (auth.users, auth.uid(), roles anon/authenticated/service_role).
-- Tenant isolation is enforced by RLS; the service_role (worker) bypasses RLS by design.

-- gen_random_uuid() is core in Postgres 13+; no pgcrypto needed.

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.membership_role as enum ('operator', 'client_owner');

create type public.provider as enum (
  'google_ads', 'ga4', 'search_console', 'meta_ads',
  'callrail', 'jobtread', 'gohighlevel',
  'google_business_profile', 'microsoft_ads'
);

create type public.connection_status as enum ('pending', 'active', 'error', 'disabled');
create type public.sync_status as enum ('queued', 'running', 'succeeded', 'failed', 'dead_letter');

-- ---------------------------------------------------------------------------
-- Shared trigger
-- ---------------------------------------------------------------------------
create or replace function app.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Flo Media admins (global). Managed only by service_role / migrations.
-- ---------------------------------------------------------------------------
create table public.platform_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Clients (tenants)
-- ---------------------------------------------------------------------------
create table public.clients (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name               text not null check (length(trim(name)) > 0),
  business_timezone  text not null default 'America/Los_Angeles',
  trades             text[] not null default '{}',
  service_zips       text[] not null default '{}',
  monthly_budget_cap numeric(12, 2) check (monthly_budget_cap is null or monthly_budget_cap >= 0),
  targets            jsonb not null default '{}'::jsonb,
  capacity           jsonb not null default '{}'::jsonb,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger clients_touch before update on public.clients
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Memberships: which users may see which client, and as what.
-- ---------------------------------------------------------------------------
create table public.memberships (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  client_id  uuid not null references public.clients (id) on delete cascade,
  role       public.membership_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);
create index memberships_client_idx on public.memberships (client_id);

-- ---------------------------------------------------------------------------
-- Connections: one external account per provider per client.
-- secret_ref points at a secret manager entry (e.g. Supabase Vault id); never the secret.
-- ---------------------------------------------------------------------------
create table public.connections (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.clients (id) on delete cascade,
  provider            public.provider not null,
  external_account_id text not null check (length(trim(external_account_id)) > 0),
  secret_ref          text,
  status              public.connection_status not null default 'pending',
  sync_cursor         jsonb,
  last_synced_at      timestamptz,
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (client_id, provider, external_account_id),
  unique (id, client_id) -- target for tenant-consistent FKs
);
create trigger connections_touch before update on public.connections
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Sync runs: one row per adapter execution. The composite FK guarantees a run
-- can never be attributed to a different tenant than its connection.
-- ---------------------------------------------------------------------------
create table public.sync_runs (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null,
  connection_id   uuid not null,
  status          public.sync_status not null default 'queued',
  idempotency_key text not null,
  attempt         integer not null default 1 check (attempt >= 1),
  cursor_before   jsonb,
  cursor_after    jsonb,
  records_read    integer not null default 0 check (records_read >= 0),
  records_written integer not null default 0 check (records_written >= 0),
  error           text,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  foreign key (connection_id, client_id)
    references public.connections (id, client_id) on delete cascade,
  unique (connection_id, idempotency_key),
  check (finished_at is null or started_at is null or finished_at >= started_at)
);
create index sync_runs_client_created_idx on public.sync_runs (client_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Access helpers. SECURITY DEFINER so policies can read memberships without
-- recursing through memberships' own RLS. search_path pinned.
-- ---------------------------------------------------------------------------
create or replace function app.is_flo_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

create or replace function app.client_role(p_client uuid) returns public.membership_role
language sql stable security definer set search_path = '' as $$
  select role from public.memberships
  where user_id = auth.uid() and client_id = p_client;
$$;

create or replace function app.can_view_client(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_flo_admin() or app.client_role(p_client) is not null;
$$;

-- Operational data (connections, sync health) is for Flo Media staff only.
create or replace function app.can_operate_client(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_flo_admin() or app.client_role(p_client) = 'operator';
$$;

revoke all on function app.is_flo_admin(), app.client_role(uuid),
  app.can_view_client(uuid), app.can_operate_client(uuid) from public;
grant execute on function app.is_flo_admin(), app.client_role(uuid),
  app.can_view_client(uuid), app.can_operate_client(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Privileges: anon gets nothing. authenticated gets table privileges that RLS narrows.
-- ---------------------------------------------------------------------------
revoke all on public.platform_admins, public.clients, public.memberships,
  public.connections, public.sync_runs from anon, authenticated;

grant select on public.platform_admins, public.sync_runs to authenticated;
grant select, insert, update, delete on public.clients, public.memberships to authenticated;
-- secret_ref is readable only by service_role: no column grant to authenticated.
grant select (id, client_id, provider, external_account_id, status, sync_cursor,
              last_synced_at, last_error, created_at, updated_at)
  on public.connections to authenticated;
grant insert (client_id, provider, external_account_id, status)
  on public.connections to authenticated;
grant update (status, external_account_id) on public.connections to authenticated;
grant delete on public.connections to authenticated;

grant all on public.platform_admins, public.clients, public.memberships,
  public.connections, public.sync_runs to service_role;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.platform_admins enable row level security;
alter table public.clients         enable row level security;
alter table public.memberships     enable row level security;
alter table public.connections     enable row level security;
alter table public.sync_runs       enable row level security;

create policy platform_admins_self on public.platform_admins
  for select to authenticated using (user_id = auth.uid());

create policy clients_select on public.clients
  for select to authenticated using (app.can_view_client(id));
create policy clients_admin_write on public.clients
  for all to authenticated using (app.is_flo_admin()) with check (app.is_flo_admin());

create policy memberships_select on public.memberships
  for select to authenticated using (user_id = auth.uid() or app.is_flo_admin());
create policy memberships_admin_write on public.memberships
  for all to authenticated using (app.is_flo_admin()) with check (app.is_flo_admin());

create policy connections_select on public.connections
  for select to authenticated using (app.can_operate_client(client_id));
create policy connections_admin_write on public.connections
  for all to authenticated using (app.is_flo_admin()) with check (app.is_flo_admin());

create policy sync_runs_select on public.sync_runs
  for select to authenticated using (app.can_operate_client(client_id));
-- No write policy: only the worker (service_role) records sync runs.
