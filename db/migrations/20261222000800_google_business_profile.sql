-- Google Business Profile: read-only daily profile results (views on Search and Maps, calls,
-- website clicks, direction requests) and recent reviews. Connected with Google sign-in
-- (business.manage); FLO.OS only sends read requests. Like Google Ads, one Google login can serve
-- several locations: each chosen location is its own connection (and its own report), holding a
-- copy of the same token. Location ids are stored as "<account id>/<location id>".

create table public.gbp_daily (
  connection_id   uuid not null,
  client_id       uuid not null,
  day             date not null,
  search_views    integer not null default 0 check (search_views >= 0),
  maps_views      integer not null default 0 check (maps_views >= 0),
  calls           integer not null default 0 check (calls >= 0),
  website_clicks  integer not null default 0 check (website_clicks >= 0),
  directions      integer not null default 0 check (directions >= 0),
  messages        integer not null default 0 check (messages >= 0),
  bookings        integer not null default 0 check (bookings >= 0),
  primary key (connection_id, day),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index gbp_daily_client_idx on public.gbp_daily (client_id, day desc);

-- The latest reviews as Google returns them (no reviewer names or photos are stored).
create table public.gbp_reviews (
  connection_id  uuid not null,
  client_id      uuid not null,
  review_id      text not null check (length(review_id) between 1 and 300),
  rating         smallint check (rating between 1 and 5),
  comment        text check (length(comment) <= 5000),
  created_at     timestamptz,
  updated_at     timestamptz,
  replied        boolean not null default false,
  primary key (connection_id, review_id),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index gbp_reviews_recent_idx on public.gbp_reviews (connection_id, created_at desc);

-- Profile name and Google's overall review score for each connected location.
create table public.gbp_profiles (
  connection_id   uuid primary key,
  client_id       uuid not null,
  title           text not null default '' check (length(title) <= 300),
  average_rating  numeric(3, 2) check (average_rating between 0 and 5),
  total_reviews   integer check (total_reviews >= 0),
  captured_at     timestamptz not null default now(),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);

alter table public.gbp_daily enable row level security;
alter table public.gbp_reviews enable row level security;
alter table public.gbp_profiles enable row level security;
revoke all on public.gbp_daily, public.gbp_reviews, public.gbp_profiles from anon, authenticated;
grant select on public.gbp_daily, public.gbp_reviews, public.gbp_profiles to authenticated;
grant all on public.gbp_daily, public.gbp_reviews, public.gbp_profiles to service_role;
create policy gbp_daily_read on public.gbp_daily for select to authenticated
  using (app.can_view_client(client_id));
create policy gbp_reviews_read on public.gbp_reviews for select to authenticated
  using (app.can_view_client(client_id));
create policy gbp_profiles_read on public.gbp_profiles for select to authenticated
  using (app.can_view_client(client_id));

-- Is this location already connected (not disabled) for the client? Compared by location id,
-- since one location can be reached through more than one Google account.
create or replace function app.gbp_location_taken(p_client uuid, p_account text, p_except uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.connections c
    where c.client_id = p_client and c.provider = 'google_business_profile' and c.status <> 'disabled'
      and c.id is distinct from p_except
      and split_part(c.external_account_id, '/', 2) = split_part(p_account, '/', 2));
$$;
revoke all on function app.gbp_location_taken(uuid, text, uuid) from public;

-- Sign-in: Google Ads and Business Profile both keep several accounts per login.
create or replace function public.connect_oauth(
  p_client uuid, p_provider public.provider, p_ciphertext text,
  p_account_email text, p_scopes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_same uuid[]; v_multi boolean := p_provider in ('google_ads', 'google_business_profile');
begin
  if not app.can_view_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('search_console', 'ga4', 'google_ads', 'google_business_profile') then
    raise exception 'provider % cannot be connected here', p_provider using errcode = '22023';
  end if;

  if v_multi then
    select array_agg(c.id order by c.created_at) into v_same
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.client_id = p_client and c.provider = p_provider and c.status <> 'disabled'
      and c.external_account_id <> 'unselected' and k.account_email = p_account_email;
    if v_same is not null then
      update public.connection_credentials
      set ciphertext = p_ciphertext, scopes = p_scopes
      where connection_id = any (v_same);
      update public.connections set last_error = null,
        status = case when status = 'error' then 'active' else status end
      where id = any (v_same);
      return v_same[1];
    end if;
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = p_provider
    -- a disconnected account keeps its own row (and id); a new login starts a fresh one
    and (not v_multi or external_account_id = 'unselected')
  order by (external_account_id = 'unselected') desc, created_at limit 1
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
  if v_provider = 'google_business_profile' then
    if p_account !~ '^[0-9]{1,30}/[0-9]{1,30}$' then
      raise exception 'not a Business Profile location id' using errcode = '22023';
    end if;
    if app.gbp_location_taken(v_client, p_account, p_connection) then
      raise exception 'that location is already connected' using errcode = '23505';
    end if;
  end if;
  if v_provider in ('google_ads', 'meta_ads') then
    if app.ad_account_taken(v_client, v_provider, p_account, p_connection) then
      raise exception 'that ad account is already connected' using errcode = '23505';
    end if;
  end if;
  if v_provider in ('google_ads', 'meta_ads', 'google_business_profile') then
    -- A previously disconnected copy of this account would collide on the unique key: drop it.
    delete from public.connections
    where client_id = v_client and provider = v_provider and status = 'disabled'
      and external_account_id = p_account and id <> p_connection;
  end if;
  update public.connections
  set external_account_id = p_account, status = 'active', last_error = null
  where id = p_connection;
end $$;

-- Add another location using the Google login of an existing Business Profile connection.
create or replace function public.add_gbp_location(p_connection uuid, p_account text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_ct text; v_email text; v_scopes text; v_id uuid;
begin
  select c.client_id, k.ciphertext, k.account_email, k.scopes into v_client, v_ct, v_email, v_scopes
  from public.connections c join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection and c.provider = 'google_business_profile' and c.status <> 'disabled';
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or p_account !~ '^[0-9]{1,30}/[0-9]{1,30}$' then
    raise exception 'not a Business Profile location id' using errcode = '22023';
  end if;
  if app.gbp_location_taken(v_client, p_account, null) then
    raise exception 'that location is already connected' using errcode = '23505';
  end if;

  select id into v_id from public.connections
  where client_id = v_client and provider = 'google_business_profile' and external_account_id = p_account;
  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (v_client, 'google_business_profile', p_account, 'active') returning id into v_id;
  else -- reconnecting a disconnected location keeps its stored history
    update public.connections set status = 'active', last_error = null where id = v_id;
  end if;
  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, v_ct, v_email, v_scopes)
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = excluded.account_email, scopes = excluded.scopes;
  return v_id;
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
        or exists (select 1 from public.gbp_daily d where d.connection_id = c.id)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error')
      and c.provider in ('search_console', 'ga4', 'google_ads', 'meta_ads', 'google_business_profile')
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
  if v_provider in ('google_ads', 'meta_ads', 'google_business_profile') then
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
  elsif v_provider = 'google_business_profile' then
    -- Google revises recent days, so each pull's days replace the stored ones.
    insert into public.gbp_daily (connection_id, client_id, day, search_views, maps_views, calls,
      website_clicks, directions, messages, bookings)
    select p_connection, v_client, (d->>'day')::date,
           coalesce((d->>'search_views')::integer, 0), coalesce((d->>'maps_views')::integer, 0),
           coalesce((d->>'calls')::integer, 0), coalesce((d->>'website_clicks')::integer, 0),
           coalesce((d->>'directions')::integer, 0), coalesce((d->>'messages')::integer, 0),
           coalesce((d->>'bookings')::integer, 0)
    from jsonb_array_elements(p_days) d
    on conflict (connection_id, day) do update set
      search_views = excluded.search_views, maps_views = excluded.maps_views, calls = excluded.calls,
      website_clicks = excluded.website_clicks, directions = excluded.directions,
      messages = excluded.messages, bookings = excluded.bookings;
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

-- Reviews and the profile summary, stored by the scheduler. The latest reviews replace the
-- stored ones (a review removed on Google disappears here too).
create or replace function public.store_gbp_reviews(
  p_connection uuid, p_profile jsonb, p_reviews jsonb, p_secret text
) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_provider public.provider; v_n integer := 0;
begin
  select client_id, provider into v_client, v_provider from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_provider <> 'google_business_profile' then
    raise exception 'not a Business Profile connection' using errcode = '22023';
  end if;
  if jsonb_typeof(p_reviews) <> 'array' or jsonb_typeof(p_profile) <> 'object' then
    raise exception 'bad input' using errcode = '22023';
  end if;
  if jsonb_array_length(p_reviews) > 500 then
    raise exception 'too many reviews' using errcode = '22023';
  end if;

  delete from public.gbp_reviews where connection_id = p_connection;
  insert into public.gbp_reviews (connection_id, client_id, review_id, rating, comment,
    created_at, updated_at, replied)
  select p_connection, v_client, r->>'review_id', nullif(r->>'rating', '')::smallint,
         left(nullif(r->>'comment', ''), 5000), nullif(r->>'created_at', '')::timestamptz,
         nullif(r->>'updated_at', '')::timestamptz, coalesce((r->>'replied')::boolean, false)
  from jsonb_array_elements(p_reviews) r
  on conflict (connection_id, review_id) do nothing;
  get diagnostics v_n = row_count;

  insert into public.gbp_profiles (connection_id, client_id, title, average_rating, total_reviews, captured_at)
  values (p_connection, v_client, coalesce(left(p_profile->>'title', 300), ''),
          nullif(p_profile->>'average_rating', '')::numeric, nullif(p_profile->>'total_reviews', '')::integer, now())
  on conflict (connection_id) do update set title = excluded.title,
    average_rating = excluded.average_rating, total_reviews = excluded.total_reviews, captured_at = now();
  return v_n;
end $$;

revoke all on function public.add_gbp_location(uuid, text), public.store_gbp_reviews(uuid, jsonb, jsonb, text)
  from public, anon;
grant execute on function public.add_gbp_location(uuid, text) to authenticated, service_role;
-- The scheduler has no user session (public key); the function refuses without the scheduler secret.
grant execute on function public.store_gbp_reviews(uuid, jsonb, jsonb, text) to anon, authenticated, service_role;
