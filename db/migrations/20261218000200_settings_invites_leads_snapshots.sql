-- Client settings, invitations, lead ledger and daily Google snapshots.
-- Every table is tenant-scoped by client_id and guarded by RLS; writes that need more
-- than a row policy go through SECURITY DEFINER functions with explicit checks.

-- ===========================================================================
-- 0. Fix: app.can_operate_client returned NULL (not false) for non-members, because
--    NULL = 'operator' is NULL. RLS treats NULL as false, but `if not ...` in PL/pgSQL
--    does not. Make it a strict boolean so every caller is safe.
-- ===========================================================================
create or replace function app.can_operate_client(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_flo_admin() or coalesce(app.client_role(p_client) = 'operator', false);
$$;

-- ===========================================================================
-- 1. Client settings (operators and Flo admins may edit their client's profile)
-- ===========================================================================
create or replace function public.update_client_settings(
  p_client uuid, p_name text, p_timezone text, p_trades text[], p_zips text[], p_budget numeric
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'name required' using errcode = '22023';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'unknown timezone %', p_timezone using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_zips, '{}')) z where z !~ '^[0-9]{5}$') then
    raise exception 'ZIP codes must be 5 digits' using errcode = '22023';
  end if;
  update public.clients set
    name = trim(p_name),
    business_timezone = p_timezone,
    trades = coalesce((select array_agg(distinct lower(trim(t)) order by lower(trim(t)))
                       from unnest(coalesce(p_trades, '{}')) t where length(trim(t)) > 0), '{}'),
    service_zips = coalesce((select array_agg(distinct z order by z) from unnest(coalesce(p_zips, '{}')) z), '{}'),
    monthly_budget_cap = p_budget
  where id = p_client;
end $$;

-- ===========================================================================
-- 2. Invitations: staff invite an email; the person claims it after signing in
--    with that (verified) email address.
-- ===========================================================================
create table public.client_invitations (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete cascade,
  email       text not null check (email = lower(trim(email)) and email like '%_@_%'),
  role        public.membership_role not null,
  invited_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null
);
create unique index client_invitations_open_uq
  on public.client_invitations (client_id, email) where accepted_at is null;

alter table public.client_invitations enable row level security;
revoke all on public.client_invitations from anon, authenticated;
grant select on public.client_invitations to authenticated;
grant all on public.client_invitations to service_role;
create policy client_invitations_select on public.client_invitations
  for select to authenticated using (app.can_operate_client(client_id));

-- Operators may invite client owners; only Flo admins may invite operators.
create or replace function public.invite_to_client(p_client uuid, p_email text, p_role public.membership_role)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_email text := lower(trim(p_email));
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_role = 'operator' and not app.is_flo_admin() then
    raise exception 'only Flo Media admins can invite operators' using errcode = '42501';
  end if;
  insert into public.client_invitations (client_id, email, role, invited_by)
  values (p_client, v_email, p_role, auth.uid())
  on conflict (client_id, email) where accepted_at is null
    do update set role = excluded.role, invited_by = excluded.invited_by, created_at = now()
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.revoke_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.client_invitations
  where id = p_invitation and accepted_at is null;
  if v_client is null or not app.can_operate_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.client_invitations where id = p_invitation;
end $$;

-- Turns the caller's open invitations into memberships. Only a confirmed email counts,
-- so nobody can claim an invite by signing up with an address they don't control.
create or replace function public.claim_invitations() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_email text; v_count integer := 0; r record;
begin
  select lower(email) into v_email from auth.users
  where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null then return 0; end if;

  for r in select * from public.client_invitations
           where email = v_email and accepted_at is null for update loop
    insert into public.memberships (user_id, client_id, role)
    values (auth.uid(), r.client_id, r.role)
    on conflict (user_id, client_id) do nothing;
    update public.client_invitations set accepted_at = now(), accepted_by = auth.uid() where id = r.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- Team list for staff of the client (emails come from auth.users, never exposed directly).
create or replace function public.client_team(p_client uuid)
returns table (membership_id uuid, email text, role public.membership_role, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select m.id, u.email::text, m.role, m.created_at
    from public.memberships m join auth.users u on u.id = m.user_id
    where m.client_id = p_client order by m.created_at;
end $$;

-- ===========================================================================
-- 3. Lead ledger
-- ===========================================================================
create type public.lead_status as enum ('new', 'contacted', 'booked', 'quoted', 'won', 'lost', 'spam');

create table public.leads (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients (id) on delete cascade,
  received_at     timestamptz not null default now(),
  source          text not null check (source in (
                    'google_ads', 'google_organic', 'google_maps', 'meta_ads', 'referral',
                    'website', 'phone', 'repeat_customer', 'other')),
  contact_name    text check (contact_name is null or length(contact_name) <= 200),
  phone           text check (phone is null or length(phone) <= 40),
  email           text check (email is null or length(email) <= 320),
  service         text check (service is null or length(service) <= 120),
  zip             text check (zip is null or zip ~ '^[0-9]{5}$'),
  notes           text check (notes is null or length(notes) <= 4000),
  status          public.lead_status not null default 'new',
  job_value       numeric(12, 2) check (job_value is null or job_value >= 0),
  won_at          timestamptz,
  external_source text,
  external_id     text,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, client_id),
  unique (client_id, external_source, external_id),
  check (status <> 'won' or won_at is not null)
);
create index leads_client_received_idx on public.leads (client_id, received_at desc);
create trigger leads_touch before update on public.leads
  for each row execute function app.touch_updated_at();

create table public.lead_status_changes (
  id          bigint generated always as identity primary key,
  lead_id     uuid not null,
  client_id   uuid not null,
  from_status public.lead_status,
  to_status   public.lead_status not null,
  changed_by  uuid references auth.users (id) on delete set null,
  changed_at  timestamptz not null default now(),
  foreign key (lead_id, client_id) references public.leads (id, client_id) on delete cascade
);
create index lead_status_changes_lead_idx on public.lead_status_changes (lead_id, changed_at);

-- Keeps won_at consistent and writes the status history.
create or replace function app.leads_status_trail() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.client_id <> old.client_id then
    raise exception 'a lead cannot move between clients' using errcode = '42501';
  end if;
  if new.status = 'won' and (tg_op = 'INSERT' or old.status <> 'won') then
    new.won_at := coalesce(new.won_at, now());
  elsif new.status <> 'won' then
    new.won_at := null;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
  else
    new.created_by := old.created_by;
  end if;
  return new;
end $$;
create trigger leads_status_trail before insert or update on public.leads
  for each row execute function app.leads_status_trail();

create or replace function app.leads_log_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.lead_status_changes (lead_id, client_id, from_status, to_status, changed_by)
    values (new.id, new.client_id, case when tg_op = 'UPDATE' then old.status end, new.status, auth.uid());
  end if;
  return null;
end $$;
create trigger leads_log_status after insert or update on public.leads
  for each row execute function app.leads_log_status();

alter table public.leads enable row level security;
alter table public.lead_status_changes enable row level security;
revoke all on public.leads, public.lead_status_changes from anon, authenticated;
grant select, insert, update on public.leads to authenticated;
grant delete on public.leads to authenticated;
grant select on public.lead_status_changes to authenticated;
grant all on public.leads, public.lead_status_changes to service_role;

-- Everyone on the client (incl. owners, who know which jobs signed) can log and update
-- leads; only staff can delete.
create policy leads_select on public.leads for select to authenticated
  using (app.can_view_client(client_id));
create policy leads_insert on public.leads for insert to authenticated
  with check (app.can_view_client(client_id));
create policy leads_update on public.leads for update to authenticated
  using (app.can_view_client(client_id)) with check (app.can_view_client(client_id));
create policy leads_delete on public.leads for delete to authenticated
  using (app.can_operate_client(client_id));
create policy lead_status_changes_select on public.lead_status_changes for select to authenticated
  using (app.can_view_client(client_id));

-- ===========================================================================
-- 4. Daily Google snapshots (Search Console, GA4)
-- ===========================================================================
create table public.search_console_daily (
  connection_id uuid not null,
  client_id     uuid not null,
  day           date not null,
  clicks        integer not null check (clicks >= 0),
  impressions   integer not null check (impressions >= 0),
  position      numeric(8, 2),
  primary key (connection_id, day),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create table public.ga4_daily (
  connection_id uuid not null,
  client_id     uuid not null,
  day           date not null,
  sessions      integer not null check (sessions >= 0),
  users         integer not null check (users >= 0),
  key_events    numeric(14, 2) not null check (key_events >= 0),
  primary key (connection_id, day),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
-- Latest "top N" lists (top searches / top pages for the trailing 28 days).
create table public.google_top_lists (
  connection_id uuid primary key,
  client_id     uuid not null,
  period_start  date not null,
  period_end    date not null,
  items         jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  captured_at   timestamptz not null default now(),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);

alter table public.search_console_daily enable row level security;
alter table public.ga4_daily enable row level security;
alter table public.google_top_lists enable row level security;
revoke all on public.search_console_daily, public.ga4_daily, public.google_top_lists from anon, authenticated;
grant select on public.search_console_daily, public.ga4_daily, public.google_top_lists to authenticated;
grant all on public.search_console_daily, public.ga4_daily, public.google_top_lists to service_role;
create policy search_console_daily_select on public.search_console_daily for select to authenticated
  using (app.can_view_client(client_id));
create policy ga4_daily_select on public.ga4_daily for select to authenticated
  using (app.can_view_client(client_id));
create policy google_top_lists_select on public.google_top_lists for select to authenticated
  using (app.can_view_client(client_id));

-- Scheduler secret: only its SHA-256 is stored. Set with
--   insert into app.scheduler_secret (id, secret_sha256) values (true, '<hex>')
--   on conflict (id) do update set secret_sha256 = excluded.secret_sha256;
create table app.scheduler_secret (
  id            boolean primary key default true check (id),
  secret_sha256 text not null check (secret_sha256 ~ '^[0-9a-f]{64}$')
);
revoke all on app.scheduler_secret from public, anon, authenticated;

create or replace function app.scheduler_ok(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_secret is not null and length(p_secret) >= 32 and exists (
    select 1 from app.scheduler_secret
    where secret_sha256 = encode(pg_catalog.sha256(convert_to(p_secret, 'UTF8')), 'hex'));
$$;
revoke all on function app.scheduler_ok(text) from public;

-- For the nightly job: active Google connections with their (encrypted) tokens.
create or replace function public.scheduler_google_connections(p_secret text)
returns table (connection_id uuid, client_id uuid, provider public.provider,
               external_account_id text, ciphertext text, has_history boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.client_id, c.provider, c.external_account_id, k.ciphertext,
           exists (select 1 from public.search_console_daily d where d.connection_id = c.id)
        or exists (select 1 from public.ga4_daily d where d.connection_id = c.id)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error') and c.provider in ('search_console', 'ga4')
      and c.external_account_id <> 'unselected';
end $$;

-- Stores one collection run: daily rows (upsert), the top list, and a sync_runs record.
-- Only callable with the scheduler secret, which lives in the server environment: the
-- console's "refresh now" checks the user's access first and then calls this server-side.
-- So no user, owner or not, can write numbers into the history directly.
create or replace function public.store_google_snapshot(
  p_connection uuid, p_days jsonb, p_top jsonb, p_period_start date, p_period_end date,
  p_secret text
) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_provider public.provider; v_n integer := 0;
begin
  select client_id, provider into v_client, v_provider from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_typeof(p_top) <> 'array' then
    raise exception 'days and top must be arrays' using errcode = '22023';
  end if;

  if v_provider = 'search_console' then
    insert into public.search_console_daily (connection_id, client_id, day, clicks, impressions, position)
    select p_connection, v_client, (d->>'day')::date, (d->>'clicks')::integer,
           (d->>'impressions')::integer, nullif(d->>'position', '')::numeric
    from jsonb_array_elements(p_days) d
    on conflict (connection_id, day) do update set
      clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position;
  elsif v_provider = 'ga4' then
    insert into public.ga4_daily (connection_id, client_id, day, sessions, users, key_events)
    select p_connection, v_client, (d->>'day')::date, (d->>'sessions')::integer,
           (d->>'users')::integer, (d->>'key_events')::numeric
    from jsonb_array_elements(p_days) d
    on conflict (connection_id, day) do update set
      sessions = excluded.sessions, users = excluded.users, key_events = excluded.key_events;
  else
    raise exception 'provider % has no snapshot table', v_provider using errcode = '22023';
  end if;
  get diagnostics v_n = row_count;

  insert into public.google_top_lists (connection_id, client_id, period_start, period_end, items, captured_at)
  values (p_connection, v_client, p_period_start, p_period_end, p_top, now())
  on conflict (connection_id) do update set period_start = excluded.period_start,
    period_end = excluded.period_end, items = excluded.items, captured_at = now();

  insert into public.sync_runs (client_id, connection_id, status, idempotency_key,
                                records_read, records_written, started_at, finished_at)
  values (v_client, p_connection, 'succeeded', 'google-daily:' || p_period_end::text,
          jsonb_array_length(p_days), v_n, now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'succeeded', attempt = public.sync_runs.attempt + 1, error = null,
    records_read = excluded.records_read, records_written = excluded.records_written,
    finished_at = now();

  update public.connections set last_synced_at = now(), last_error = null,
    status = case when status = 'error' then 'active' else status end
  where id = p_connection;
  return v_n;
end $$;

create or replace function public.record_google_failure(p_connection uuid, p_error text, p_secret text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.sync_runs (client_id, connection_id, status, idempotency_key, error, started_at, finished_at)
  values (v_client, p_connection, 'failed', 'google-daily:' || current_date::text, left(p_error, 500), now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'failed', attempt = public.sync_runs.attempt + 1, error = excluded.error, finished_at = now();
  update public.connections set last_error = left(p_error, 500), status = 'error' where id = p_connection;
end $$;

revoke all on function
  public.update_client_settings(uuid, text, text, text[], text[], numeric),
  public.invite_to_client(uuid, text, public.membership_role),
  public.revoke_invitation(uuid),
  public.claim_invitations(),
  public.client_team(uuid),
  public.scheduler_google_connections(text),
  public.store_google_snapshot(uuid, jsonb, jsonb, date, date, text),
  public.record_google_failure(uuid, text, text),
  app.leads_status_trail(), app.leads_log_status()
from public;
grant execute on function
  public.update_client_settings(uuid, text, text, text[], text[], numeric),
  public.invite_to_client(uuid, text, public.membership_role),
  public.revoke_invitation(uuid),
  public.claim_invitations(),
  public.client_team(uuid)
to authenticated, service_role;
-- The scheduler has no user session, so these are callable with the public key;
-- all of them refuse to do anything without the scheduler secret.
grant execute on function
  public.scheduler_google_connections(text),
  public.store_google_snapshot(uuid, jsonb, jsonb, date, date, text),
  public.record_google_failure(uuid, text, text)
to anon, authenticated, service_role;
