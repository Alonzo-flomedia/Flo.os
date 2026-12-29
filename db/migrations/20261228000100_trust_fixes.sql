-- Trust fixes (ADR 0010): one counting rule in SQL, a lead alarm that waits for fresh CRM data,
-- connection health for the Overview page and the morning email, and a record of which database
-- changes have been run.

-- ---------------------------------------------------------------------------
-- 0. Which database changes have been run
-- ---------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.spend_lines') is null or to_regclass('public.gbp_profiles') is null
     or to_regclass('public.client_notes') is null or to_regclass('public.site_edits') is null
     or not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'lead_sources' and column_name = 'color') then
    raise exception 'an earlier database change is missing; run the older files in db/migrations first';
  end if;
end $$;

create table app.applied_migrations (
  name       text primary key,
  applied_at timestamptz not null default now(),
  note       text not null default ''
);
revoke all on app.applied_migrations from public;

insert into app.applied_migrations (name, note)
select n, 'Run before this list existed; date not known' from unnest(array[
  '20261217000100_foundation',
  '20261218000100_oauth_connections',
  '20261218000200_settings_invites_leads_snapshots',
  '20261218000300_website_inventory',
  '20261218000400_client_playbook',
  '20261218000500_flo_memory',
  '20261220000100_crm_sync',
  '20261221000100_callrail',
  '20261222000100_site_edits',
  '20261222000200_site_edits_code',
  '20261222000300_site_edits_seo',
  '20261222000400_client_notes',
  '20261222000500_google_ads',
  '20261222000600_google_ads_accounts',
  '20261222000700_meta_ads',
  '20261222000800_google_business_profile',
  '20261223000100_reporting_views',
  '20261224000100_source_colors'
]) n;

-- ---------------------------------------------------------------------------
-- 1. The counting rule, in SQL
--    Mirrors countedLeads() / isAppointment() in apps/console/src/lib/reporting.ts. Both are run
--    against tests/fixtures/lead_counting.json, so CI fails if they ever disagree.
-- ---------------------------------------------------------------------------
create or replace function app.counted_leads(p_client uuid)
returns table (lead_id uuid, source_id uuid, channel public.lead_channel,
               count_day date,   -- the day used for months and periods (the client's month boundary)
               local_day date,   -- the day in the client's own time zone (used for weeks)
               is_appointment boolean, is_won boolean, value numeric)
language sql stable security definer set search_path = '' as $$
  select x.id, x.lead_source_id, x.channel, x.count_day, x.local_day,
         x.has_field or (x.rule <> 'field_only' and x.status in ('booked', 'quoted', 'won')),
         x.status = 'won', coalesce(x.job_value, 0)
  from (
    select l.id, l.lead_source_id, s.channel, l.status, l.job_value,
           (l.received_at at time zone case when pb.month_boundary = 'utc' then 'UTC' else c.business_timezone end)::date as count_day,
           (l.received_at at time zone c.business_timezone)::date as local_day,
           (l.appointment_set_at is not null or l.appointment_at is not null) as has_field,
           coalesce(pb.appointment_rule, 'stage_or_field') as rule,
           pb.reporting_starts_on as starts_on
    from public.leads l
    join public.clients c on c.id = l.client_id
    join public.lead_sources s on s.id = l.lead_source_id and s.counted
    left join public.client_playbook pb on pb.client_id = l.client_id
    where l.client_id = p_client and (coalesce(pb.spam_counts, false) or l.status <> 'spam')
  ) x
  where x.starts_on is null or x.count_day >= x.starts_on;
$$;
revoke all on function app.counted_leads(uuid) from public;

-- Memory's "did it work" check now uses that rule, so it matches the reports.
create or replace function app.measure_expectation(p_client uuid, p_metric jsonb, p_from date, p_to date)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare v_basis text; v_leads numeric; v_appts numeric; v_won numeric; v_rev numeric; v_base numeric;
begin
  select close_rate_basis into v_basis from public.client_playbook where client_id = p_client;
  select count(*), count(*) filter (where l.is_appointment), count(*) filter (where l.is_won),
         coalesce(sum(l.value) filter (where l.is_won), 0)
    into v_leads, v_appts, v_won, v_rev
  from app.counted_leads(p_client) l
  where l.count_day between p_from and p_to
    and (p_metric->>'channel' is null or l.channel::text = p_metric->>'channel')
    and (p_metric->>'source_id' is null or l.source_id::text = p_metric->>'source_id');
  v_base := case when v_basis = 'appointments' then v_appts else v_leads end;
  return case p_metric->>'metric'
    when 'leads' then v_leads when 'appointments' then v_appts when 'won' then v_won when 'revenue' then v_rev
    when 'close_rate' then case when v_base > 0 then round(100 * v_won / v_base, 1) end
  end;
end $$;
revoke all on function app.measure_expectation(uuid, jsonb, date, date) from public;

-- ---------------------------------------------------------------------------
-- 2. Is the data fresh?
-- ---------------------------------------------------------------------------
-- The last full day the lead ledger covers, or null while the CRM data is stale (its last sync
-- failed, or none has worked for 36 hours). Without a CRM the ledger is kept by hand: yesterday.
create or replace function app.leads_through(p_client uuid) returns date
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_n int; v_bad boolean; v_last timestamptz;
begin
  select business_timezone into v_tz from public.clients where id = p_client;
  select count(*), bool_or(status = 'error' or last_synced_at is null or last_synced_at < now() - interval '36 hours'),
         min(last_synced_at)
    into v_n, v_bad, v_last
  from public.connections
  where client_id = p_client and provider = 'jobtread' and status in ('active', 'error')
    and external_account_id <> 'unselected';
  if v_n > 0 and v_bad then return null; end if;
  return (coalesce(v_last, now()) at time zone v_tz)::date - 1;
end $$;
revoke all on function app.leads_through(uuid) from public;

-- Connections that failed or went quiet. Base44 is left out: it is used on demand, not synced.
create or replace function app.connection_problems(p_client uuid default null)
returns table (client_id uuid, client_name text, slug text, provider text, kind text,
               last_synced_at timestamptz, error text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.name, c.slug, k.provider::text,
         case when k.status = 'error' then 'failed' else 'stale' end, k.last_synced_at,
         case when k.status = 'error' then left(k.last_error, 200) end
  from public.connections k join public.clients c on c.id = k.client_id
  where c.is_active and (p_client is null or c.id = p_client)
    and k.status in ('active', 'error') and k.external_account_id <> 'unselected'
    and k.provider::text in ('google_ads', 'ga4', 'search_console', 'meta_ads', 'google_business_profile', 'callrail', 'jobtread')
    and (k.status = 'error' or coalesce(k.last_synced_at, k.created_at) < now() - interval '36 hours')
  order by c.name, k.provider::text;
$$;
revoke all on function app.connection_problems(uuid) from public;

-- ---------------------------------------------------------------------------
-- 3. Trends: the last 7 full days against the weekly average of the 28 before
-- ---------------------------------------------------------------------------
-- No row when the data is stale or there isn't a full 5 weeks to compare.
create or replace function app.lead_trend(p_client uuid)
returns table (last7 bigint, base numeric, change_pct numeric, from_day date, to_day date, notable boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_to date := app.leads_through(p_client); v_last bigint; v_base numeric; v_first date;
begin
  if v_to is null then return; end if;
  select count(*) filter (where l.local_day > v_to - 7 and l.local_day <= v_to),
         count(*) filter (where l.local_day > v_to - 35 and l.local_day <= v_to - 7) / 4.0,
         min(l.local_day)
    into v_last, v_base, v_first
  from app.counted_leads(p_client) l;
  -- History must reach back into the first of the four comparison weeks.
  if v_first is null or v_first > v_to - 28 or v_base = 0 then return; end if;
  return query select v_last, round(v_base, 1), round(100 * (v_last - v_base) / v_base), v_to - 6, v_to,
                      v_base >= 3 and abs(v_last - v_base) / v_base >= 0.3;
end $$;
revoke all on function app.lead_trend(uuid) from public;

create or replace function app.search_trend(p_client uuid)
returns table (last7 bigint, base numeric, change_pct numeric, from_day date, to_day date, notable boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_to date; v_last bigint; v_base numeric; v_first date;
begin
  select max(s.day), min(s.day) into v_to, v_first from public.search_console_daily s where s.client_id = p_client;
  -- Search Console runs 2-3 days behind; older than that means the sync stopped.
  if v_to is null or v_to < current_date - 5 or v_first > v_to - 28 then return; end if;
  select coalesce(sum(s.clicks) filter (where s.day > v_to - 7), 0),
         coalesce(sum(s.clicks) filter (where s.day > v_to - 35 and s.day <= v_to - 7), 0) / 4.0
    into v_last, v_base
  from public.search_console_daily s where s.client_id = p_client;
  if v_base = 0 then return; end if;
  return query select v_last, round(v_base, 1), round(100 * (v_last - v_base) / v_base), v_to - 6, v_to,
                      v_base >= 20 and abs(v_last - v_base) / v_base >= 0.3;
end $$;
revoke all on function app.search_trend(uuid) from public;

-- ---------------------------------------------------------------------------
-- 4. Nightly memory job: same work, on fresh data only
-- ---------------------------------------------------------------------------
create or replace function public.scheduler_memory_nightly(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record; t record; v numeric; n_measured int := 0; n_obs int := 0; wk text := to_char(now(), 'IYYY-"W"IW');
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Expectations whose check date is fully covered by the data: measure, suggest a verdict, a
  -- person confirms. While the CRM data is stale they wait.
  for r in select * from public.flo_memory m
           where m.metric is not null and m.measured is null and m.verdict = 'pending'
             and m.review_on <= app.leads_through(m.client_id)
  loop
    v := app.measure_expectation(r.client_id, r.metric, r.happened_on, r.review_on);
    update public.flo_memory set
      measured = jsonb_build_object('value', v, 'from', r.happened_on, 'to', r.review_on, 'measured_at', now()),
      suggested_verdict = case
        when v is null then 'unclear'
        when (r.metric->>'comparator' = 'at_least' and v >= (r.metric->>'target')::numeric)
          or (r.metric->>'comparator' = 'at_most' and v <= (r.metric->>'target')::numeric) then 'worked'
        else 'did_not_work' end::public.memory_verdict
    where id = r.id;
    n_measured := n_measured + 1;
  end loop;

  -- One entry a week per trend. Later nights that week update it instead of freezing the first reading.
  for r in select id from public.clients where is_active loop
    for t in
      select 'leads-week:' as key, null::public.lead_channel as channel, 'Detected automatically from the lead ledger.' as details,
             format('Leads %s %s%% (%s in the 7 days to %s vs %s/week before)', case when x.change_pct > 0 then 'up' else 'down' end,
                    abs(x.change_pct), x.last7, to_char(x.to_day, 'Mon FMDD'), x.base) as title
      from app.lead_trend(r.id) x where x.notable
      union all
      select 'gsc-week:', 'seo_organic', 'Detected automatically from Search Console.',
             format('Google search clicks %s %s%% (%s in the 7 days to %s vs %s/week before)', case when x.change_pct > 0 then 'up' else 'down' end,
                    abs(x.change_pct), x.last7, to_char(x.to_day, 'Mon FMDD'), round(x.base))
      from app.search_trend(r.id) x where x.notable
    loop
      insert into public.flo_memory as m (client_id, kind, title, origin, dedupe_key, details, channel)
      values (r.id, 'observation', t.title, 'auto_observation', t.key || wk, t.details, t.channel)
      on conflict (client_id, dedupe_key) where dedupe_key is not null
        do update set title = excluded.title where m.verdict = 'pending';
      n_obs := n_obs + 1;
    end loop;
  end loop;

  -- Website changes found by the latest crawls (one entry per crawl that changed something).
  for r in
    select w.client_id, w.crawl_id,
           count(*) filter (where kind = 'added') as added, count(*) filter (where kind = 'removed') as removed,
           count(*) filter (where kind in ('content_changed', 'seo_changed')) as edited,
           count(*) filter (where kind = 'status_changed') as status
    from public.website_changes w where w.created_at >= now() - interval '2 days'
    group by w.client_id, w.crawl_id
  loop
    insert into public.flo_memory (client_id, kind, title, origin, dedupe_key, details, channel)
    values (r.client_id, 'observation',
      format('Website changed: %s new, %s removed, %s edited, %s status changes', r.added, r.removed, r.edited, r.status),
      'auto_observation', 'crawl:' || r.crawl_id, 'Detected automatically by the website crawler.', 'seo_organic')
    on conflict do nothing;
    n_obs := n_obs + 1;
  end loop;

  return jsonb_build_object('measured', n_measured, 'observations_checked', n_obs);
end $$;
revoke all on function public.scheduler_memory_nightly(text) from public;
grant execute on function public.scheduler_memory_nightly(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. What the Overview page and the morning email read
-- ---------------------------------------------------------------------------
-- Worked out live, so an alert disappears once the problem does. Flo Media staff only.
create or replace function public.client_alerts(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'problems', coalesce((select jsonb_agg(to_jsonb(p) - 'client_id' - 'client_name' - 'slug') from app.connection_problems(p_client) p), '[]'::jsonb),
    'leads_stale', app.leads_through(p_client) is null,
    'leads', (select to_jsonb(t) from app.lead_trend(p_client) t),
    'clicks', (select to_jsonb(t) from app.search_trend(p_client) t));
end $$;
revoke all on function public.client_alerts(uuid) from public, anon;
grant execute on function public.client_alerts(uuid) to authenticated, service_role;

-- p_expected: the newest database change this version of the console needs.
create or replace function public.scheduler_health(p_secret text, p_expected text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'problems', coalesce((select jsonb_agg(to_jsonb(p) - 'client_id') from app.connection_problems() p), '[]'::jsonb),
    'missing_migration', case when not exists (select 1 from app.applied_migrations m where m.name = p_expected) then p_expected end);
end $$;
revoke all on function public.scheduler_health(text, text) from public;
grant execute on function public.scheduler_health(text, text) to anon, authenticated, service_role;

-- Every database change ends with this line, using its own file name.
insert into app.applied_migrations (name) values ('20261228000100_trust_fixes');
