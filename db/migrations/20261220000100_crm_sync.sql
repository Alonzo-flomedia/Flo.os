-- CRM sync (JobTread first). See docs/decisions/0006-crm-sync.md.
--
--   * A CRM is connected with an API key (JobTread "grant key"), encrypted by the console like
--     the Google tokens (ADR 0002) and stored in connection_credentials. Staff only.
--   * crm_settings: which CRM fields hold the lead source, the appointment and the pipeline
--     stage, and how the client's own stage names map onto the 7 shared stages. Per client,
--     edited by staff, so no client's field names live in code.
--   * crm_job_groups: one deal the office split into several CRM jobs. It counts once, in the
--     parent job, with every child job's approved dollars (ADR 0005, rule 2).
--   * leads.appointment_at: when an appointment was set. A lead with an appointment counts as
--     an appointment even if it was later lost, matching how the CRM reports it.
--   * store_crm_jobs(): the nightly / "sync now" writer. Scheduler secret only, like the
--     Google snapshots: no user can write CRM numbers into the ledger directly.

-- ---------------------------------------------------------------------------
-- 1. Appointment as a fact on the lead
-- ---------------------------------------------------------------------------
alter table public.leads add column appointment_at timestamptz;

-- Same measurement as before, now counting a recorded appointment as well.
create or replace function app.measure_expectation(p_client uuid, p_metric jsonb, p_from date, p_to date)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare
  tz text; pb public.client_playbook; s_from timestamptz; s_to timestamptz;
  v_leads numeric; v_appts numeric; v_won numeric; v_rev numeric;
begin
  select business_timezone into tz from public.clients where id = p_client;
  select * into pb from public.client_playbook where client_id = p_client;
  s_from := p_from::timestamp at time zone tz;
  s_to := (p_to + 1)::timestamp at time zone tz;
  select count(*),
         count(*) filter (where l.status in ('booked', 'quoted', 'won') or l.appointment_at is not null),
         count(*) filter (where l.status = 'won'),
         coalesce(sum(l.job_value) filter (where l.status = 'won'), 0)
    into v_leads, v_appts, v_won, v_rev
  from public.leads l join public.lead_sources s on s.id = l.lead_source_id
  where l.client_id = p_client and l.received_at >= s_from and l.received_at < s_to
    and (coalesce(pb.spam_counts, false) or l.status <> 'spam')
    and (p_metric->>'channel' is null or s.channel::text = p_metric->>'channel')
    and (p_metric->>'source_id' is null or s.id::text = p_metric->>'source_id');
  return case p_metric->>'metric'
    when 'leads' then v_leads when 'appointments' then v_appts when 'won' then v_won when 'revenue' then v_rev
    when 'close_rate' then case
      when (case when pb.close_rate_basis = 'appointments' then v_appts else v_leads end) > 0
      then round(100 * v_won / (case when pb.close_rate_basis = 'appointments' then v_appts else v_leads end), 1) end
  end;
end $$;
revoke all on function app.measure_expectation(uuid, jsonb, date, date) from public;

-- ---------------------------------------------------------------------------
-- 2. Per-client CRM field mapping
-- ---------------------------------------------------------------------------
create table public.crm_settings (
  client_id         uuid primary key references public.clients (id) on delete cascade,
  source_field      text not null default 'Source' check (length(trim(source_field)) between 1 and 80),
  appointment_field text not null default 'Appointment' check (length(trim(appointment_field)) between 1 and 80),
  stage_field       text not null default 'Status' check (length(trim(stage_field)) between 1 and 80),
  -- CRM stage option -> shared stage, e.g. {"Closed Lost": "lost", "Estimate Sent": "quoted"}
  stage_map         jsonb not null default '{}'::jsonb check (jsonb_typeof(stage_map) = 'object'),
  updated_at        timestamptz not null default now()
);

create or replace function app.crm_settings_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb;
begin
  for k, v in select * from jsonb_each(new.stage_map) loop
    if jsonb_typeof(v) <> 'string'
       or (v #>> '{}') not in (select unnest(enum_range(null::public.lead_status))::text) then
      raise exception 'stage "%" must map to one of the shared stages', k using errcode = '22023';
    end if;
  end loop;
  new.updated_at := now();
  return new;
end $$;
create trigger crm_settings_validate before insert or update on public.crm_settings
  for each row execute function app.crm_settings_validate();

alter table public.crm_settings enable row level security;
revoke all on public.crm_settings from anon, authenticated;
grant select, insert, update on public.crm_settings to authenticated;
grant all on public.crm_settings to service_role;
create policy crm_settings_select on public.crm_settings for select to authenticated
  using (app.can_view_client(client_id));
create policy crm_settings_insert on public.crm_settings for insert to authenticated
  with check (app.can_operate_client(client_id));
create policy crm_settings_update on public.crm_settings for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- 3. Job groups: one deal split into several CRM jobs
-- ---------------------------------------------------------------------------
create table public.crm_job_groups (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients (id) on delete cascade,
  name          text not null default '' check (length(name) <= 120),
  parent_job_id text not null check (length(trim(parent_job_id)) between 1 and 64),
  child_job_ids text[] not null check (cardinality(child_job_ids) between 1 and 200),
  active        boolean not null default true,
  created_by    uuid references auth.users (id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  check (not (parent_job_id = any (child_job_ids)))
);
create unique index crm_job_groups_parent_uniq on public.crm_job_groups (client_id, parent_job_id) where active;

alter table public.crm_job_groups enable row level security;
revoke all on public.crm_job_groups from anon, authenticated;
grant select, insert, update, delete on public.crm_job_groups to authenticated;
grant all on public.crm_job_groups to service_role;
create policy crm_job_groups_select on public.crm_job_groups for select to authenticated
  using (app.can_view_client(client_id));
create policy crm_job_groups_insert on public.crm_job_groups for insert to authenticated
  with check (app.can_operate_client(client_id));
create policy crm_job_groups_update on public.crm_job_groups for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy crm_job_groups_delete on public.crm_job_groups for delete to authenticated
  using (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- 4. Connect a CRM with an API key (staff only)
-- ---------------------------------------------------------------------------
create or replace function public.connect_api_key(
  p_client uuid, p_provider public.provider, p_account text, p_ciphertext text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('jobtread') then
    raise exception 'provider % cannot be connected with a key', p_provider using errcode = '22023';
  end if;
  if p_account is null or length(trim(p_account)) = 0 then
    raise exception 'account required' using errcode = '22023';
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = p_provider
  order by created_at limit 1
  for update;

  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (p_client, p_provider, trim(p_account), 'active')
    returning id into v_id;
  else
    update public.connections
    set external_account_id = trim(p_account), status = 'active', last_error = null, secret_ref = null
    where id = v_id;
  end if;

  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, null, 'api_key')
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = null, scopes = excluded.scopes;

  insert into public.crm_settings (client_id) values (p_client) on conflict do nothing;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Scheduler: what to sync, and storing the result
-- ---------------------------------------------------------------------------
create or replace function public.scheduler_crm_targets(p_secret text, p_client uuid default null)
returns table (connection_id uuid, client_id uuid, provider public.provider, external_account_id text,
               ciphertext text, settings jsonb, job_groups jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.client_id, c.provider, c.external_account_id, k.ciphertext,
           coalesce((select to_jsonb(s) - 'client_id' - 'updated_at' from public.crm_settings s where s.client_id = c.client_id),
                    '{}'::jsonb),
           coalesce((select jsonb_agg(jsonb_build_object('parent', g.parent_job_id, 'children', to_jsonb(g.child_job_ids)))
                     from public.crm_job_groups g where g.client_id = c.client_id and g.active), '[]'::jsonb)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error') and c.provider = 'jobtread'
      and (p_client is null or c.client_id = p_client);
end $$;

-- Parses the job list sent by the console into typed rows.
create or replace function app.crm_parse_jobs(p_jobs jsonb)
returns table (external_id text, received_at timestamptz, contact_name text, zip text, source text,
               status public.lead_status, appointment_at timestamptz, won_at timestamptz, job_value numeric)
language sql stable set search_path = '' as $$
  select j->>'id',
         (j->>'received_at')::timestamptz,
         left(nullif(trim(j->>'name'), ''), 200),
         case when j->>'zip' ~ '^[0-9]{5}$' then j->>'zip' end,
         left(coalesce(nullif(trim(j->>'source'), ''), 'Not set in CRM'), 60),
         (j->>'status')::public.lead_status,
         nullif(j->>'appointment_at', '')::timestamptz,
         nullif(j->>'won_at', '')::timestamptz,
         round(nullif(j->>'value', '')::numeric, 2)
  from jsonb_array_elements(p_jobs) j
  where coalesce(j->>'id', '') <> '';
$$;

-- Replaces the client's CRM-synced leads with p_jobs (a complete list: jobs missing from it,
-- such as deleted jobs or children of a job group, are removed from the ledger).
-- Each job: {id, received_at, name, zip, source, status, appointment_at, won_at, value}.
-- Only CRM facts are written; notes, service, phone and email are never touched.
-- A source name the client doesn't have yet is added (channel "other") so nothing is dropped;
-- staff then set its channel on the Playbook page.
create or replace function public.store_crm_jobs(p_connection uuid, p_jobs jsonb, p_report jsonb, p_secret text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_provider public.provider; v_n integer := 0; v_removed integer := 0;
  v_key text := 'crm-daily:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD');
begin
  select client_id, provider into v_client, v_provider from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_jobs) <> 'array' or jsonb_array_length(p_jobs) = 0 then
    raise exception 'jobs must be a non-empty array' using errcode = '22023';
  end if;

  -- Safety stop: a CRM outage or a wrong account must not wipe the ledger. Refuse a sync that
  -- would remove more than a quarter of this client's synced leads (when there are 20+).
  select count(*) filter (where not exists (select 1 from app.crm_parse_jobs(p_jobs) i where i.external_id = l.external_id)),
         count(*)
    into v_removed, v_n
  from public.leads l where l.client_id = v_client and l.external_source = v_provider::text;
  if v_n >= 20 and v_removed > v_n / 4 then
    raise exception 'sync would remove % of % synced leads; stopped for a person to check', v_removed, v_n
      using errcode = '22023';
  end if;
  v_n := 0; v_removed := 0;

  insert into public.lead_sources (client_id, name, channel, sort_order)
  select distinct v_client, i.source, 'other'::public.lead_channel, 500
  from app.crm_parse_jobs(p_jobs) i
  where not exists (select 1 from public.lead_sources s
                    where s.client_id = v_client and lower(trim(s.name)) = lower(trim(i.source)))
  on conflict do nothing;

  insert into public.leads (client_id, external_source, external_id, received_at, lead_source_id,
                            contact_name, zip, status, appointment_at, won_at, job_value)
  select v_client, v_provider::text, i.external_id, i.received_at, s.id,
         i.contact_name, i.zip, i.status, i.appointment_at,
         case when i.status = 'won' then coalesce(i.won_at, i.received_at) end,
         case when i.job_value >= 0 then i.job_value end
  from app.crm_parse_jobs(p_jobs) i
  join public.lead_sources s on s.client_id = v_client and lower(trim(s.name)) = lower(trim(i.source))
  on conflict (client_id, external_source, external_id) do update set
    received_at = excluded.received_at, lead_source_id = excluded.lead_source_id,
    contact_name = excluded.contact_name, zip = excluded.zip, status = excluded.status,
    appointment_at = excluded.appointment_at, won_at = excluded.won_at, job_value = excluded.job_value
  where (public.leads.received_at, public.leads.lead_source_id, public.leads.contact_name, public.leads.zip,
         public.leads.status, public.leads.appointment_at, public.leads.won_at, public.leads.job_value)
    is distinct from
        (excluded.received_at, excluded.lead_source_id, excluded.contact_name, excluded.zip,
         excluded.status, excluded.appointment_at, excluded.won_at, excluded.job_value);
  get diagnostics v_n = row_count;

  delete from public.leads l
  where l.client_id = v_client and l.external_source = v_provider::text
    and not exists (select 1 from app.crm_parse_jobs(p_jobs) i where i.external_id = l.external_id);
  get diagnostics v_removed = row_count;

  insert into public.sync_runs (client_id, connection_id, status, idempotency_key, records_read,
                                records_written, cursor_after, started_at, finished_at)
  values (v_client, p_connection, 'succeeded', v_key, jsonb_array_length(p_jobs), v_n + v_removed,
          coalesce(p_report, '{}'::jsonb) || jsonb_build_object('removed', v_removed), now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'succeeded', attempt = public.sync_runs.attempt + 1, error = null,
    records_read = excluded.records_read, records_written = excluded.records_written,
    cursor_after = excluded.cursor_after, finished_at = now();

  update public.connections set last_synced_at = now(), last_error = null,
    status = case when status = 'error' then 'active' else status end
  where id = p_connection;
  return v_n;
end $$;

create or replace function public.record_crm_failure(p_connection uuid, p_error text, p_secret text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.sync_runs (client_id, connection_id, status, idempotency_key, error, started_at, finished_at)
  values (v_client, p_connection, 'failed', 'crm-daily:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'),
          left(p_error, 500), now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'failed', attempt = public.sync_runs.attempt + 1, error = excluded.error, finished_at = now();
  update public.connections set last_error = left(p_error, 500), status = 'error' where id = p_connection;
end $$;

revoke all on function
  public.connect_api_key(uuid, public.provider, text, text),
  public.scheduler_crm_targets(text, uuid),
  public.store_crm_jobs(uuid, jsonb, jsonb, text),
  public.record_crm_failure(uuid, text, text),
  app.crm_settings_validate(),
  app.crm_parse_jobs(jsonb)
from public;
grant execute on function public.connect_api_key(uuid, public.provider, text, text)
  to authenticated, service_role;
-- No user session in the scheduler: callable with the public key, useless without the secret.
grant execute on function
  public.scheduler_crm_targets(text, uuid),
  public.store_crm_jobs(uuid, jsonb, jsonb, text),
  public.record_crm_failure(uuid, text, text)
to anon, authenticated, service_role;
