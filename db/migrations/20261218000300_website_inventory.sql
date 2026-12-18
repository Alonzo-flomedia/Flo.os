-- Website integration, level 1: the client's website URL, scheduled crawls, a page
-- inventory with SEO checks, and a change log. Platform-agnostic: works from the URL alone.
-- Crawl results are written only with the scheduler secret (same model as ADR 0003).

alter table public.clients
  add column website_url text
  check (website_url is null or website_url ~ '^https?://[^/\s]+\.[^/\s]+(/.*)?$');

-- Settings gain the website URL (replaces the 6-argument version).
drop function public.update_client_settings(uuid, text, text, text[], text[], numeric);
create or replace function public.update_client_settings(
  p_client uuid, p_name text, p_timezone text, p_trades text[], p_zips text[], p_budget numeric,
  p_website text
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
    monthly_budget_cap = p_budget,
    website_url = nullif(trim(p_website), '')
  where id = p_client;
end $$;
revoke all on function public.update_client_settings(uuid, text, text, text[], text[], numeric, text) from public;
grant execute on function public.update_client_settings(uuid, text, text, text[], text[], numeric, text)
  to authenticated, service_role;

create type public.crawl_status as enum ('succeeded', 'partial', 'failed');
create type public.website_change_kind as enum ('added', 'removed', 'content_changed', 'status_changed', 'seo_changed');

create table public.website_crawls (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients (id) on delete cascade,
  root_url      text not null,
  status        public.crawl_status not null,
  trigger       text not null check (trigger in ('schedule', 'manual')),
  pages_found   integer not null default 0 check (pages_found >= 0),
  pages_crawled integer not null default 0 check (pages_crawled >= 0),
  issues_found  integer not null default 0 check (issues_found >= 0),
  error         text,
  started_at    timestamptz not null,
  finished_at   timestamptz not null default now(),
  unique (id, client_id)
);
create index website_crawls_client_idx on public.website_crawls (client_id, finished_at desc);

create table public.website_pages (
  client_id        uuid not null references public.clients (id) on delete cascade,
  url              text not null,
  status_code      integer,
  final_url        text,
  title            text,
  meta_description text,
  h1               text,
  h1_count         integer not null default 0,
  canonical        text,
  noindex          boolean not null default false,
  word_count       integer not null default 0,
  images_missing_alt integer not null default 0,
  internal_links   integer not null default 0,
  response_ms      integer,
  content_hash     text,
  issues           text[] not null default '{}',
  first_seen_at    timestamptz not null default now(),
  last_crawled_at  timestamptz not null default now(),
  last_changed_at  timestamptz not null default now(),
  removed_at       timestamptz,
  primary key (client_id, url)
);

create table public.website_changes (
  id         bigint generated always as identity primary key,
  client_id  uuid not null,
  crawl_id   uuid not null,
  url        text not null,
  kind       public.website_change_kind not null,
  details    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (crawl_id, client_id) references public.website_crawls (id, client_id) on delete cascade
);
create index website_changes_client_idx on public.website_changes (client_id, created_at desc);

alter table public.website_crawls enable row level security;
alter table public.website_pages enable row level security;
alter table public.website_changes enable row level security;
revoke all on public.website_crawls, public.website_pages, public.website_changes from anon, authenticated;
grant select on public.website_crawls, public.website_pages, public.website_changes to authenticated;
grant all on public.website_crawls, public.website_pages, public.website_changes to service_role;
create policy website_crawls_select on public.website_crawls for select to authenticated
  using (app.can_view_client(client_id));
create policy website_pages_select on public.website_pages for select to authenticated
  using (app.can_view_client(client_id));
create policy website_changes_select on public.website_changes for select to authenticated
  using (app.can_view_client(client_id));

-- Clients with a website whose last crawl is older than p_days (or never crawled).
create or replace function public.scheduler_websites_due(p_secret text, p_days integer default 7)
returns table (client_id uuid, website_url text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.website_url from public.clients c
    where c.is_active and c.website_url is not null
      and coalesce((select max(w.finished_at) from public.website_crawls w where w.client_id = c.id),
                   'epoch'::timestamptz) < now() - make_interval(days => p_days)
    order by 1;
end $$;

-- Stores one finished crawl: upserts the inventory, records what changed since last time,
-- and (only for a complete crawl) marks pages that disappeared as removed.
create or replace function public.store_website_crawl(
  p_client uuid, p_crawl jsonb, p_pages jsonb, p_secret text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_crawl uuid; v_status public.crawl_status := (p_crawl->>'status')::public.crawl_status;
  v_first boolean; r record;
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_pages) <> 'array' then
    raise exception 'pages must be an array' using errcode = '22023';
  end if;
  select not exists (select 1 from public.website_pages where client_id = p_client) into v_first;

  insert into public.website_crawls (client_id, root_url, status, trigger, pages_found, pages_crawled,
                                     issues_found, error, started_at)
  values (p_client, p_crawl->>'root_url', v_status, p_crawl->>'trigger',
          coalesce((p_crawl->>'pages_found')::integer, 0), jsonb_array_length(p_pages),
          coalesce((select sum(jsonb_array_length(p->'issues')) from jsonb_array_elements(p_pages) p), 0),
          left(p_crawl->>'error', 500), (p_crawl->>'started_at')::timestamptz)
  returning id into v_crawl;

  if v_status = 'failed' then return v_crawl; end if;

  for r in
    select n.*, o.url as old_url, o.content_hash as old_hash, o.status_code as old_status,
           o.title as old_title, o.meta_description as old_desc, o.removed_at as old_removed
    from jsonb_to_recordset(p_pages) as n(
      url text, status_code integer, final_url text, title text, meta_description text, h1 text,
      h1_count integer, canonical text, noindex boolean, word_count integer, images_missing_alt integer,
      internal_links integer, response_ms integer, content_hash text, issues text[])
    left join public.website_pages o on o.client_id = p_client and o.url = n.url
  loop
    if not v_first then
      if r.old_url is null or r.old_removed is not null then
        insert into public.website_changes (client_id, crawl_id, url, kind)
        values (p_client, v_crawl, r.url, 'added');
      elsif r.old_status is distinct from r.status_code then
        insert into public.website_changes (client_id, crawl_id, url, kind, details)
        values (p_client, v_crawl, r.url, 'status_changed', jsonb_build_object('from', r.old_status, 'to', r.status_code));
      elsif r.old_title is distinct from r.title or r.old_desc is distinct from r.meta_description then
        insert into public.website_changes (client_id, crawl_id, url, kind, details)
        values (p_client, v_crawl, r.url, 'seo_changed', jsonb_build_object(
          'title_from', r.old_title, 'title_to', r.title, 'description_from', r.old_desc, 'description_to', r.meta_description));
      elsif r.old_hash is distinct from r.content_hash then
        insert into public.website_changes (client_id, crawl_id, url, kind)
        values (p_client, v_crawl, r.url, 'content_changed');
      end if;
    end if;

    insert into public.website_pages as w (client_id, url, status_code, final_url, title, meta_description, h1,
      h1_count, canonical, noindex, word_count, images_missing_alt, internal_links, response_ms, content_hash,
      issues, last_crawled_at, last_changed_at, removed_at)
    values (p_client, r.url, r.status_code, r.final_url, left(r.title, 1000), left(r.meta_description, 2000),
      left(r.h1, 1000), coalesce(r.h1_count, 0), r.canonical, coalesce(r.noindex, false), coalesce(r.word_count, 0),
      coalesce(r.images_missing_alt, 0), coalesce(r.internal_links, 0), r.response_ms, r.content_hash,
      coalesce(r.issues, '{}'), now(), now(), null)
    on conflict (client_id, url) do update set
      status_code = excluded.status_code, final_url = excluded.final_url, title = excluded.title,
      meta_description = excluded.meta_description, h1 = excluded.h1, h1_count = excluded.h1_count,
      canonical = excluded.canonical, noindex = excluded.noindex, word_count = excluded.word_count,
      images_missing_alt = excluded.images_missing_alt, internal_links = excluded.internal_links,
      response_ms = excluded.response_ms, issues = excluded.issues, last_crawled_at = now(), removed_at = null,
      last_changed_at = case when w.content_hash is distinct from excluded.content_hash
                              or w.status_code is distinct from excluded.status_code
                             then now() else w.last_changed_at end,
      content_hash = excluded.content_hash;
  end loop;

  -- Only a complete crawl can say a page is gone.
  if v_status = 'succeeded' then
    with gone as (
      update public.website_pages w set removed_at = now()
      where w.client_id = p_client and w.removed_at is null
        and not exists (select 1 from jsonb_array_elements(p_pages) p where p->>'url' = w.url)
      returning w.url
    )
    insert into public.website_changes (client_id, crawl_id, url, kind)
    select p_client, v_crawl, url, 'removed' from gone;
  end if;
  return v_crawl;
end $$;

revoke all on function public.scheduler_websites_due(text, integer), public.store_website_crawl(uuid, jsonb, jsonb, text) from public;
grant execute on function public.scheduler_websites_due(text, integer), public.store_website_crawl(uuid, jsonb, jsonb, text)
  to anon, authenticated, service_role;
