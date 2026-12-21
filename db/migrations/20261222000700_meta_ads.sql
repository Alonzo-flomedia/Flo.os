-- Meta ads: read-only daily campaign results (spend, impressions, link clicks, leads).
-- Connected with a Meta "system user" key (ads_read) that staff paste once per client; it is
-- encrypted in the console and stored like other keys. One key can read several ad accounts:
-- each chosen account is its own connection (and its own report), holding a copy of the key.
-- Collected by the same nightly job and store function as the Google sources.

create table public.meta_ads_daily (
  connection_id  uuid not null,
  client_id      uuid not null,
  day            date not null,
  campaign_id    text not null check (campaign_id ~ '^[0-9]{1,24}$'),
  campaign_name  text not null default '' check (length(campaign_name) <= 300),
  objective      text check (length(objective) <= 60),
  currency       text check (currency ~ '^[A-Z]{3}$'),
  spend          numeric(14, 2) not null default 0 check (spend >= 0),
  impressions    bigint not null default 0 check (impressions >= 0),
  link_clicks    bigint not null default 0 check (link_clicks >= 0),
  leads          numeric(14, 2) not null default 0 check (leads >= 0),
  primary key (connection_id, day, campaign_id),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index meta_ads_daily_client_idx on public.meta_ads_daily (client_id, day desc);

alter table public.meta_ads_daily enable row level security;
revoke all on public.meta_ads_daily from anon, authenticated;
grant select on public.meta_ads_daily to authenticated;
grant all on public.meta_ads_daily to service_role;
create policy meta_ads_daily_read on public.meta_ads_daily for select to authenticated
  using (app.can_view_client(client_id));

-- Is this ad account already connected (not disabled) for the client? Google Ads ids compare by
-- customer id (before ":manager"); Meta ids as written (act_123...).
create or replace function app.ad_account_taken(p_client uuid, p_provider public.provider, p_account text, p_except uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.connections c
    where c.client_id = p_client and c.provider = p_provider and c.status <> 'disabled'
      and c.id is distinct from p_except
      and split_part(c.external_account_id, ':', 1) = split_part(p_account, ':', 1));
$$;
revoke all on function app.ad_account_taken(uuid, public.provider, text, uuid) from public;

-- Staff paste the key. With accounts already connected, the new key replaces the old one on all
-- of them; otherwise a pending connection waits for the first account choice.
create or replace function public.connect_meta_key(p_client uuid, p_ciphertext text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ids uuid[];
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_ciphertext is null or p_ciphertext not like 'v1:%' then
    raise exception 'bad key' using errcode = '22023';
  end if;

  select array_agg(id order by created_at) into v_ids from public.connections
  where client_id = p_client and provider = 'meta_ads' and status <> 'disabled' and external_account_id <> 'unselected';
  if v_ids is not null then
    insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
    select unnest(v_ids), p_ciphertext, null, 'ads_read'
    on conflict (connection_id) do update set ciphertext = excluded.ciphertext, scopes = excluded.scopes;
    update public.connections set last_error = null,
      status = case when status = 'error' then 'active' else status end
    where id = any (v_ids);
    return v_ids[1];
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = 'meta_ads' and external_account_id = 'unselected'
  limit 1 for update;
  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (p_client, 'meta_ads', 'unselected', 'pending') returning id into v_id;
  else
    update public.connections set status = 'pending', last_error = null where id = v_id;
  end if;
  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, null, 'ads_read')
  on conflict (connection_id) do update set ciphertext = excluded.ciphertext, scopes = excluded.scopes;
  return v_id;
end $$;

-- Add another Meta ad account with the key of an existing Meta connection.
create or replace function public.add_meta_ads_account(p_connection uuid, p_account text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_ct text; v_id uuid;
begin
  select c.client_id, k.ciphertext into v_client, v_ct
  from public.connections c join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection and c.provider = 'meta_ads' and c.status <> 'disabled';
  if v_client is null or not app.can_operate_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or p_account !~ '^act_[0-9]{1,20}$' then
    raise exception 'not a Meta ad account id' using errcode = '22023';
  end if;
  if app.ad_account_taken(v_client, 'meta_ads', p_account, null) then
    raise exception 'that ad account is already connected' using errcode = '23505';
  end if;

  select id into v_id from public.connections
  where client_id = v_client and provider = 'meta_ads' and external_account_id = p_account;
  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (v_client, 'meta_ads', p_account, 'active') returning id into v_id;
  else
    update public.connections set status = 'active', last_error = null where id = v_id;
  end if;
  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, v_ct, null, 'ads_read')
  on conflict (connection_id) do update set ciphertext = excluded.ciphertext, scopes = excluded.scopes;
  return v_id;
end $$;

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
  if v_provider = 'meta_ads' then
    if not app.can_operate_client(v_client) then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_account !~ '^act_[0-9]{1,20}$' then
      raise exception 'not a Meta ad account id' using errcode = '22023';
    end if;
  end if;
  if v_provider in ('google_ads', 'meta_ads') then
    if app.ad_account_taken(v_client, v_provider, p_account, p_connection) then
      raise exception 'that ad account is already connected' using errcode = '23505';
    end if;
    -- A previously disconnected copy of this account would collide on the unique key: drop it.
    delete from public.connections
    where client_id = v_client and provider = v_provider and status = 'disabled'
      and external_account_id = p_account and id <> p_connection;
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
        or exists (select 1 from public.meta_ads_daily d where d.connection_id = c.id)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error') and c.provider in ('search_console', 'ga4', 'google_ads', 'meta_ads')
      and c.external_account_id <> 'unselected';
end $$;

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
  if v_provider in ('google_ads', 'meta_ads') then
    if p_period_start is null or p_period_end is null or p_period_end < p_period_start
       or p_period_end - p_period_start > 400 then
      raise exception 'bad period' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(p_days) d
               where (d->>'day')::date not between p_period_start and p_period_end) then
      raise exception 'row outside the period' using errcode = '22023';
    end if;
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
    -- the rows for the period replace what was stored (conversions keep arriving for weeks)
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
  elsif v_provider = 'meta_ads' then
    delete from public.meta_ads_daily
    where connection_id = p_connection and day between p_period_start and p_period_end;
    insert into public.meta_ads_daily (connection_id, client_id, day, campaign_id, campaign_name,
      objective, currency, spend, impressions, link_clicks, leads)
    select p_connection, v_client, (d->>'day')::date, d->>'campaign_id', coalesce(left(d->>'campaign_name', 300), ''),
           left(d->>'objective', 60), nullif(d->>'currency', ''),
           coalesce((d->>'spend')::numeric, 0), coalesce((d->>'impressions')::bigint, 0),
           coalesce((d->>'link_clicks')::bigint, 0), coalesce((d->>'leads')::numeric, 0)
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

revoke all on function public.connect_meta_key(uuid, text), public.add_meta_ads_account(uuid, text) from public, anon;
grant execute on function public.connect_meta_key(uuid, text), public.add_meta_ads_account(uuid, text)
  to authenticated, service_role;
