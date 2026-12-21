-- CallRail call tracking. See docs/decisions/0007-callrail.md.
--
--   * Connected with an API key, like the CRM (ADR 0006): staff only, encrypted by the console,
--     ciphertext in connection_credentials. external_account_id = '<account id>/<company id>'.
--   * Calls live in their own table, NOT in the lead ledger: the CRM is the client's list of
--     leads, and most callers become a CRM job too, so a call-as-lead would count them twice.
--   * Only call facts are kept: no caller name, phone number, recording or transcript.
--   * store_callrail_calls(): the nightly / "sync now" writer, scheduler secret only.

-- ---------------------------------------------------------------------------
-- 1. Key connections: JobTread and CallRail
-- ---------------------------------------------------------------------------
create or replace function public.connect_api_key(
  p_client uuid, p_provider public.provider, p_account text, p_ciphertext text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_old text;
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('jobtread', 'callrail') then
    raise exception 'provider % cannot be connected with a key', p_provider using errcode = '22023';
  end if;
  if p_account is null or length(trim(p_account)) = 0 then
    raise exception 'account required' using errcode = '22023';
  end if;

  select id, external_account_id into v_id, v_old from public.connections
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
    -- Calls belong to the CallRail company they came from: a different company starts clean.
    if p_provider = 'callrail' and v_old is distinct from trim(p_account) then
      delete from public.calls where connection_id = v_id;
    end if;
  end if;

  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, null, 'api_key')
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = null, scopes = excluded.scopes;

  if p_provider = 'jobtread' then
    insert into public.crm_settings (client_id) values (p_client) on conflict do nothing;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Calls
-- ---------------------------------------------------------------------------
create table public.calls (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null,
  connection_id  uuid not null,
  external_id    text not null check (length(external_id) between 1 and 64),
  started_at     timestamptz not null,
  direction      text not null check (direction in ('inbound', 'outbound')),
  answered       boolean not null default false,
  first_call     boolean,                      -- null: CallRail didn't say
  voicemail      boolean not null default false,
  duration_s     integer not null default 0 check (duration_s >= 0),
  source         text not null check (length(source) between 1 and 80),   -- e.g. "Google Ads", "Direct"
  tracker        text check (length(tracker) <= 120),                       -- CallRail's tracking number name
  medium         text check (length(medium) <= 80),
  campaign       text check (length(campaign) <= 200),
  keywords       text check (length(keywords) <= 200),
  landing_page   text check (length(landing_page) <= 500),                  -- without query string
  lead_status    text check (lead_status in ('good_lead', 'not_a_lead', 'previously_marked_good_lead')),
  value          numeric(12, 2) check (value >= 0),
  updated_at     timestamptz not null default now(),
  unique (client_id, external_id),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index calls_client_started_idx on public.calls (client_id, started_at desc);

alter table public.calls enable row level security;
revoke all on public.calls from anon, authenticated;
grant select on public.calls to authenticated;
grant all on public.calls to service_role;
create policy calls_select on public.calls for select to authenticated
  using (app.can_view_client(client_id));

-- Calls by source for a period of the client's own calendar days (its business timezone).
-- Runs as the caller, so row-level security decides what it can count.
create or replace function public.call_summary(p_client uuid, p_from date, p_to date)
returns table (source text, calls bigint, first_time bigint, answered bigint, good_leads bigint,
               avg_duration_s integer)
language sql stable set search_path = '' as $$
  select c.source,
         count(*),
         count(*) filter (where c.first_call),
         count(*) filter (where c.answered),
         count(*) filter (where c.lead_status in ('good_lead', 'previously_marked_good_lead')),
         coalesce(round(avg(c.duration_s) filter (where c.answered))::integer, 0)
  from public.calls c join public.clients k on k.id = c.client_id
  where c.client_id = p_client and c.direction = 'inbound'
    and c.started_at >= p_from::timestamp at time zone k.business_timezone
    and c.started_at < (p_to + 1)::timestamp at time zone k.business_timezone
  group by c.source
  order by count(*) desc, c.source;
$$;

-- ---------------------------------------------------------------------------
-- 3. Scheduler: what to sync, and storing the result
-- ---------------------------------------------------------------------------
create or replace function public.scheduler_callrail_targets(p_secret text, p_client uuid default null)
returns table (connection_id uuid, client_id uuid, external_account_id text, ciphertext text,
               time_zone text, has_history boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.client_id, c.external_account_id, k.ciphertext, cl.business_timezone,
           exists (select 1 from public.calls x where x.connection_id = c.id)
    from public.connections c
    join public.connection_credentials k on k.connection_id = c.id
    join public.clients cl on cl.id = c.client_id
    where c.status in ('active', 'error') and c.provider = 'callrail'
      and (p_client is null or c.client_id = p_client);
end $$;

-- Parses the call list sent by the console into typed rows.
create or replace function app.callrail_parse(p_calls jsonb)
returns table (external_id text, started_at timestamptz, direction text, answered boolean, first_call boolean,
               voicemail boolean, duration_s integer, source text, tracker text, medium text, campaign text,
               keywords text, landing_page text, lead_status text, value numeric)
language sql stable set search_path = '' as $$
  select c->>'id',
         (c->>'started_at')::timestamptz,
         case when c->>'direction' = 'outbound' then 'outbound' else 'inbound' end,
         coalesce((c->>'answered')::boolean, false),
         (c->>'first_call')::boolean,
         coalesce((c->>'voicemail')::boolean, false),
         greatest(coalesce((c->>'duration')::numeric, 0), 0)::integer,
         left(coalesce(nullif(trim(c->>'source'), ''), 'Unknown'), 80),
         left(nullif(trim(c->>'tracker'), ''), 120),
         left(nullif(trim(c->>'medium'), ''), 80),
         left(nullif(trim(c->>'campaign'), ''), 200),
         left(nullif(trim(c->>'keywords'), ''), 200),
         left(nullif(trim(c->>'landing_page'), ''), 500),
         case when c->>'lead_status' in ('good_lead', 'not_a_lead', 'previously_marked_good_lead') then c->>'lead_status' end,
         case when (c->>'value') ~ '^[0-9]+(\.[0-9]+)?$' then round((c->>'value')::numeric, 2) end
  from jsonb_array_elements(p_calls) c
  where coalesce(c->>'id', '') <> '' and coalesce(c->>'started_at', '') <> '';
$$;

-- Replaces the client's calls between p_from and p_to (calendar days in the client's timezone,
-- both inclusive) with p_calls: the complete list CallRail returned for those days. Calls
-- missing from it were deleted in CallRail and are removed here too.
create or replace function public.store_callrail_calls(
  p_connection uuid, p_calls jsonb, p_from date, p_to date, p_secret text
) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_provider public.provider; v_tz text; s_from timestamptz; s_to timestamptz;
  v_n integer := 0; v_removed integer := 0; v_have integer := 0;
  v_key text := 'callrail-daily:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD');
begin
  select c.client_id, c.provider, cl.business_timezone into v_client, v_provider, v_tz
  from public.connections c join public.clients cl on cl.id = c.client_id where c.id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_provider <> 'callrail' then
    raise exception 'not a CallRail connection' using errcode = '22023';
  end if;
  if jsonb_typeof(p_calls) <> 'array' then
    raise exception 'calls must be an array' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 800 then
    raise exception 'bad date window' using errcode = '22023';
  end if;
  s_from := p_from::timestamp at time zone v_tz;
  s_to := (p_to + 1)::timestamp at time zone v_tz;

  -- Safety stop: an empty or partial answer must not wipe call history. Refuse a sync that would
  -- remove more than a quarter of the calls already stored for the window (when there are 20+).
  select count(*) filter (where not exists (select 1 from app.callrail_parse(p_calls) i where i.external_id = x.external_id)),
         count(*)
    into v_removed, v_have
  from public.calls x
  where x.connection_id = p_connection and x.started_at >= s_from and x.started_at < s_to;
  if v_have >= 20 and v_removed > v_have / 4 then
    raise exception 'sync would remove % of % stored calls; stopped for a person to check', v_removed, v_have
      using errcode = '22023';
  end if;

  insert into public.calls (client_id, connection_id, external_id, started_at, direction, answered, first_call,
                            voicemail, duration_s, source, tracker, medium, campaign, keywords, landing_page,
                            lead_status, value)
  select v_client, p_connection, i.external_id, i.started_at, i.direction, i.answered, i.first_call,
         i.voicemail, i.duration_s, i.source, i.tracker, i.medium, i.campaign, i.keywords, i.landing_page,
         i.lead_status, i.value
  from app.callrail_parse(p_calls) i
  on conflict (client_id, external_id) do update set
    connection_id = excluded.connection_id, started_at = excluded.started_at, direction = excluded.direction,
    answered = excluded.answered, first_call = excluded.first_call, voicemail = excluded.voicemail,
    duration_s = excluded.duration_s, source = excluded.source, tracker = excluded.tracker,
    medium = excluded.medium, campaign = excluded.campaign, keywords = excluded.keywords,
    landing_page = excluded.landing_page, lead_status = excluded.lead_status, value = excluded.value,
    updated_at = now()
  where (public.calls.connection_id, public.calls.started_at, public.calls.direction, public.calls.answered,
         public.calls.first_call, public.calls.voicemail, public.calls.duration_s, public.calls.source,
         public.calls.tracker, public.calls.medium, public.calls.campaign, public.calls.keywords,
         public.calls.landing_page, public.calls.lead_status, public.calls.value)
    is distinct from
        (excluded.connection_id, excluded.started_at, excluded.direction, excluded.answered,
         excluded.first_call, excluded.voicemail, excluded.duration_s, excluded.source,
         excluded.tracker, excluded.medium, excluded.campaign, excluded.keywords,
         excluded.landing_page, excluded.lead_status, excluded.value);
  get diagnostics v_n = row_count;

  delete from public.calls x
  where x.connection_id = p_connection and x.started_at >= s_from and x.started_at < s_to
    and not exists (select 1 from app.callrail_parse(p_calls) i where i.external_id = x.external_id);
  get diagnostics v_removed = row_count;

  insert into public.sync_runs (client_id, connection_id, status, idempotency_key, records_read,
                                records_written, cursor_after, started_at, finished_at)
  values (v_client, p_connection, 'succeeded', v_key, jsonb_array_length(p_calls), v_n + v_removed,
          jsonb_build_object('from', p_from, 'to', p_to, 'calls', jsonb_array_length(p_calls), 'removed', v_removed),
          now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'succeeded', attempt = public.sync_runs.attempt + 1, error = null,
    records_read = excluded.records_read, records_written = excluded.records_written,
    cursor_after = excluded.cursor_after, finished_at = now();

  update public.connections set last_synced_at = now(), last_error = null,
    status = case when status = 'error' then 'active' else status end
  where id = p_connection;
  return v_n;
end $$;

create or replace function public.record_callrail_failure(p_connection uuid, p_error text, p_secret text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.connections where id = p_connection and provider = 'callrail';
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.sync_runs (client_id, connection_id, status, idempotency_key, error, started_at, finished_at)
  values (v_client, p_connection, 'failed', 'callrail-daily:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'),
          left(p_error, 500), now(), now())
  on conflict (connection_id, idempotency_key) do update set
    status = 'failed', attempt = public.sync_runs.attempt + 1, error = excluded.error, finished_at = now();
  update public.connections set last_error = left(p_error, 500), status = 'error' where id = p_connection;
end $$;

revoke all on function
  public.call_summary(uuid, date, date),
  public.scheduler_callrail_targets(text, uuid),
  public.store_callrail_calls(uuid, jsonb, date, date, text),
  public.record_callrail_failure(uuid, text, text),
  app.callrail_parse(jsonb)
from public;
grant execute on function public.call_summary(uuid, date, date) to authenticated, service_role;
-- No user session in the scheduler: callable with the public key, useless without the secret.
grant execute on function
  public.scheduler_callrail_targets(text, uuid),
  public.store_callrail_calls(uuid, jsonb, date, date, text),
  public.record_callrail_failure(uuid, text, text)
to anon, authenticated, service_role;
