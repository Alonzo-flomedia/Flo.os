-- Google Ads: read-only daily campaign results (spend, clicks, conversions).
-- Connected with Google sign-in like Search Console and Analytics (scope: adwords), then one ad
-- account is chosen. The nightly job stores per-campaign daily rows; the Paid media page reads them.
-- external_account_id is the customer id, or "<customer id>:<manager id>" when the account is
-- reached through a manager account (sent as login-customer-id).

create table public.google_ads_daily (
  connection_id     uuid not null,
  client_id         uuid not null,
  day               date not null,
  campaign_id       text not null check (campaign_id ~ '^[0-9]{1,20}$'),
  campaign_name     text not null default '' check (length(campaign_name) <= 300),
  campaign_status   text check (length(campaign_status) <= 40),
  channel           text check (length(channel) <= 40),
  currency          text check (currency ~ '^[A-Z]{3}$'),
  cost              numeric(14, 2) not null default 0 check (cost >= 0),
  impressions       bigint not null default 0 check (impressions >= 0),
  clicks            bigint not null default 0 check (clicks >= 0),
  conversions       numeric(14, 2) not null default 0 check (conversions >= 0),
  conversions_value numeric(16, 2) not null default 0 check (conversions_value >= 0),
  primary key (connection_id, day, campaign_id),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index google_ads_daily_client_idx on public.google_ads_daily (client_id, day desc);

alter table public.google_ads_daily enable row level security;
revoke all on public.google_ads_daily from anon, authenticated;
grant select on public.google_ads_daily to authenticated;
grant all on public.google_ads_daily to service_role;
create policy google_ads_daily_read on public.google_ads_daily for select to authenticated
  using (app.can_view_client(client_id));

-- Allow Google Ads through the Google sign-in flow.
create or replace function public.connect_oauth(
  p_client uuid, p_provider public.provider, p_ciphertext text,
  p_account_email text, p_scopes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.can_view_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('search_console', 'ga4', 'google_ads') then
    raise exception 'provider % cannot be connected here', p_provider using errcode = '22023';
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = p_provider
  order by created_at limit 1
  for update;

  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (p_client, p_provider, 'unselected', 'pending')
    returning id into v_id;
  else
    update public.connections
    set status = 'pending', external_account_id = 'unselected', last_error = null
    where id = v_id;
  end if;

  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, p_account_email, p_scopes)
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = excluded.account_email,
        scopes = excluded.scopes;
  return v_id;
end $$;

-- A Google Ads account choice must be a customer id, optionally ":manager id".
create or replace function public.select_connection_account(p_connection uuid, p_account text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_provider public.provider;
begin
  select c.client_id, c.provider into v_client, v_provider from public.connections c
  join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or length(trim(p_account)) = 0 or p_account = 'unselected' then
    raise exception 'account required' using errcode = '22023';
  end if;
  if v_provider = 'google_ads' and p_account !~ '^[0-9]{10}(:[0-9]{10})?$' then
    raise exception 'not a Google Ads account id' using errcode = '22023';
  end if;
  update public.connections
  set external_account_id = p_account, status = 'active', last_error = null
  where id = p_connection;
end $$;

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
        or exists (select 1 from public.google_ads_daily d where d.connection_id = c.id)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error') and c.provider in ('search_console', 'ga4', 'google_ads')
      and c.external_account_id <> 'unselected';
end $$;

-- For Google Ads, p_days holds one row per (day, campaign) and the rows for p_period_start..end
-- replace what was stored for those days (conversions keep arriving for several weeks).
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
  elsif v_provider = 'google_ads' then
    if p_period_start is null or p_period_end is null or p_period_end < p_period_start
       or p_period_end - p_period_start > 400 then
      raise exception 'bad period' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(p_days) d
               where (d->>'day')::date not between p_period_start and p_period_end) then
      raise exception 'row outside the period' using errcode = '22023';
    end if;
    delete from public.google_ads_daily
    where connection_id = p_connection and day between p_period_start and p_period_end;
    insert into public.google_ads_daily (connection_id, client_id, day, campaign_id, campaign_name,
      campaign_status, channel, currency, cost, impressions, clicks, conversions, conversions_value)
    select p_connection, v_client, (d->>'day')::date, d->>'campaign_id', coalesce(left(d->>'campaign_name', 300), ''),
           left(d->>'campaign_status', 40), left(d->>'channel', 40), nullif(d->>'currency', ''),
           coalesce((d->>'cost')::numeric, 0), coalesce((d->>'impressions')::bigint, 0),
           coalesce((d->>'clicks')::bigint, 0), coalesce((d->>'conversions')::numeric, 0),
           coalesce((d->>'conversions_value')::numeric, 0)
    from jsonb_array_elements(p_days) d;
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
