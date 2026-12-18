-- FLO memory: Flo Media's private record of decisions, observations and outcomes per client.
-- It is the training and context data for the future FLO.OS AI assistant.
-- Visible ONLY to Flo Media admins (platform_admins). Operators and client owners never see it.

create type public.memory_kind as enum ('decision', 'observation', 'outcome', 'client_feedback', 'lesson');
create type public.memory_verdict as enum ('pending', 'worked', 'did_not_work', 'mixed', 'unclear');

create table public.flo_memory (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references public.clients (id) on delete cascade,  -- null = applies to all clients
  kind        public.memory_kind not null,
  title       text not null check (length(trim(title)) between 1 and 200),
  details     text not null default '' check (length(details) <= 8000),
  channel     public.lead_channel,
  tags        text[] not null default '{}' check (cardinality(tags) <= 20),
  happened_on date not null default current_date,
  expected    text check (expected is null or length(expected) <= 1000),  -- what we expect to happen
  review_on   date,                                                       -- when to check the result
  result      text check (result is null or length(result) <= 4000),      -- what actually happened
  verdict     public.memory_verdict not null default 'pending',
  created_by  uuid references auth.users (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index flo_memory_client_idx on public.flo_memory (client_id, happened_on desc);
create trigger flo_memory_touch before update on public.flo_memory
  for each row execute function app.touch_updated_at();

alter table public.flo_memory enable row level security;
revoke all on public.flo_memory from anon, authenticated;
grant select, insert, update, delete on public.flo_memory to authenticated;
grant all on public.flo_memory to service_role;
create policy flo_memory_admin_only on public.flo_memory for all to authenticated
  using (app.is_flo_admin()) with check (app.is_flo_admin());

-- ===========================================================================
-- Automation
-- ===========================================================================
-- origin: who wrote the entry. why_pending: an automatic entry still waiting for the person's
-- reason (drives the "Why?" pop-up). metric: a measurable expectation that the nightly job
-- checks on review_on; measured + suggested_verdict are filled by that job, and a person confirms.
alter table public.flo_memory
  add column origin            text not null default 'manual'
    check (origin in ('manual', 'auto_change', 'auto_observation')),
  add column why_pending       boolean not null default false,
  add column change            jsonb,
  add column metric            jsonb check (metric is null or jsonb_typeof(metric) = 'object'),
  add column measured          jsonb,
  add column suggested_verdict public.memory_verdict,
  add column dedupe_key        text;
create unique index flo_memory_dedupe on public.flo_memory (client_id, dedupe_key) where dedupe_key is not null;
create index flo_memory_why_idx on public.flo_memory (created_by, created_at desc) where why_pending;

-- Validate a measurable expectation: {metric, comparator, target, channel?, source_id?}
create or replace function app.flo_memory_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.metric is not null then
    if coalesce(new.metric->>'metric', '') not in ('leads', 'appointments', 'won', 'revenue', 'close_rate')
       or coalesce(new.metric->>'comparator', '') not in ('at_least', 'at_most')
       or jsonb_typeof(new.metric->'target') <> 'number'
       or new.client_id is null or new.review_on is null then
      raise exception 'a measurable expectation needs a client, metric, comparator, number target and check date'
        using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
create trigger flo_memory_validate before insert or update on public.flo_memory
  for each row execute function app.flo_memory_validate();

-- ---------------------------------------------------------------------------
-- 1. Log staff changes automatically (as "decision" entries waiting for a why)
-- ---------------------------------------------------------------------------
-- Seeding a new client's defaults is not a decision: silence the log while it runs.
create or replace function app.seed_client_defaults(p_client uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('flo.seeding', 'on', true);
  insert into public.lead_sources (client_id, name, channel, is_paid, sort_order)
  select p_client, v.name, v.channel::public.lead_channel, v.paid, v.ord
  from (values
    ('Google Ads', 'paid_search', true, 10),
    ('Google search (organic)', 'seo_organic', false, 20),
    ('Google Business Profile', 'maps_profile', false, 30),
    ('Facebook / Instagram ads', 'paid_social', true, 40),
    ('Referral', 'referral', false, 50),
    ('Website form', 'website_direct', false, 60),
    ('Phone call', 'direct_call', false, 70),
    ('Repeat customer', 'repeat_customer', false, 80),
    ('Other', 'other', false, 90)
  ) as v(name, channel, paid, ord)
  on conflict do nothing;
  insert into public.client_playbook (client_id) values (p_client) on conflict do nothing;
  perform set_config('flo.seeding', '', true);
end $$;

create or replace function app.memory_log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid := coalesce(new.client_id, old.client_id);
  v_title text; v_channel public.lead_channel; parts text[] := '{}';
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
begin
  if auth.uid() is null or coalesce(current_setting('flo.seeding', true), '') = 'on' then return null; end if;
  -- During a client delete the client row is already gone: nothing to log.
  if not exists (select 1 from public.clients where id = v_client) then return null; end if;

  if tg_table_name = 'lead_sources' then
    v_channel := coalesce(new.channel, old.channel);
    if tg_op = 'INSERT' then v_title := format('Added lead source "%s"', new.name);
    elsif tg_op = 'DELETE' then v_title := format('Deleted lead source "%s"', old.name);
    else
      if new.name <> old.name then parts := array_append(parts, format('renamed "%s" to "%s"', old.name, new.name)); end if;
      if new.active <> old.active then parts := array_append(parts, (case when new.active then 'switched on' else 'switched off' end)); end if;
      if new.watch <> old.watch then parts := array_append(parts, (case when new.watch then 'put on watch' else 'taken off watch' end)); end if;
      if new.channel <> old.channel then parts := array_append(parts, format('channel %s → %s', old.channel, new.channel)); end if;
      if new.is_paid <> old.is_paid then parts := array_append(parts, (case when new.is_paid then 'marked paid' else 'marked unpaid' end)); end if;
      if cardinality(parts) = 0 then return null; end if;  -- e.g. only the display order changed
      v_title := format('Lead source "%s": %s', new.name, array_to_string(parts, ', '));
    end if;

  elsif tg_table_name = 'client_playbook' then
    if new.close_rate_basis <> old.close_rate_basis then parts := array_append(parts, format('close rate now based on %s', new.close_rate_basis)); end if;
    if new.spam_counts <> old.spam_counts then parts := array_append(parts, (case when new.spam_counts then 'spam now counts as leads' else 'spam no longer counts' end)); end if;
    if new.week_starts_on <> old.week_starts_on then parts := array_append(parts, (case when new.week_starts_on = 1 then 'weeks start Monday' else 'weeks start Sunday' end)); end if;
    if new.win_definition <> old.win_definition then parts := array_append(parts, format('win rule: %s', new.win_definition)); end if;
    if new.hidden_stages is distinct from old.hidden_stages or new.stage_labels is distinct from old.stage_labels then
      parts := array_append(parts, 'pipeline stages changed');
    end if;
    if new.business_goals <> old.business_goals then parts := array_append(parts, 'business goals updated'); end if;
    if new.marketing_notes <> old.marketing_notes then parts := array_append(parts, 'tactics notes updated'); end if;
    if cardinality(parts) = 0 then return null; end if;
    v_title := 'Playbook: ' || array_to_string(parts, ', ');

  elsif tg_table_name = 'client_goals' then
    v_channel := coalesce(new.channel, old.channel);
    v_title := format('%s target: %s per %s = %s',
      case tg_op when 'INSERT' then 'Set' when 'DELETE' then 'Removed' else 'Changed' end,
      coalesce(new.metric, old.metric), coalesce(new.period, old.period), coalesce(new.target, old.target));
  end if;

  insert into public.flo_memory (client_id, kind, title, channel, origin, why_pending, change, created_by)
  values (v_client, 'decision', left(v_title, 200), v_channel, 'auto_change', true,
          jsonb_build_object('table', tg_table_name, 'op', tg_op, 'before', o, 'after', n), auth.uid());
  return null;
end $$;

create trigger memory_log_lead_sources after insert or update or delete on public.lead_sources
  for each row execute function app.memory_log_change();
create trigger memory_log_playbook after update on public.client_playbook
  for each row execute function app.memory_log_change();
create trigger memory_log_goals after insert or update or delete on public.client_goals
  for each row execute function app.memory_log_change();

-- ---------------------------------------------------------------------------
-- 2 + 3. Nightly: measure due expectations, record notable observations
-- ---------------------------------------------------------------------------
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
         count(*) filter (where l.status in ('booked', 'quoted', 'won')),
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

create or replace function public.scheduler_memory_nightly(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record; v numeric; n_measured int := 0; n_obs int := 0; wk text := to_char(now(), 'IYYY-"W"IW');
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Expectations whose check date has arrived: measure, suggest a verdict, a person confirms.
  for r in select * from public.flo_memory
           where metric is not null and measured is null and verdict = 'pending' and review_on <= current_date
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

  -- Lead volume: last 7 days vs the weekly average of the 4 weeks before (min 3/week baseline).
  for r in
    select c.id, c.name,
           count(*) filter (where l.received_at >= now() - interval '7 days') as last7,
           count(*) filter (where l.received_at < now() - interval '7 days') / 4.0 as base
    from public.clients c join public.leads l on l.client_id = c.id
    where l.received_at >= now() - interval '35 days' and l.status <> 'spam'
    group by c.id, c.name
  loop
    if r.base >= 3 and abs(r.last7 - r.base) / r.base >= 0.3 then
      insert into public.flo_memory (client_id, kind, title, origin, dedupe_key, details)
      values (r.id, 'observation',
        format('Leads %s %s%% this week (%s vs %s/week before)', case when r.last7 > r.base then 'up' else 'down' end,
               round(100 * abs(r.last7 - r.base) / r.base), r.last7, round(r.base, 1)),
        'auto_observation', 'leads-week:' || wk, 'Detected automatically from the lead ledger.')
      on conflict do nothing;
      n_obs := n_obs + 1;
    end if;
  end loop;

  -- Google search clicks: latest 7 stored days vs the 28 before (min 20 clicks/week baseline).
  for r in
    with d as (
      select s.client_id, s.day, sum(s.clicks) as clicks,
             max(s.day) over (partition by s.client_id) as last_day
      from public.search_console_daily s group by s.client_id, s.day
    )
    select client_id,
           sum(clicks) filter (where day > last_day - 7) as last7,
           sum(clicks) filter (where day <= last_day - 7 and day > last_day - 35) / 4.0 as base
    from d group by client_id
  loop
    if r.base >= 20 and abs(r.last7 - r.base) / r.base >= 0.3 then
      insert into public.flo_memory (client_id, kind, title, origin, dedupe_key, details, channel)
      values (r.client_id, 'observation',
        format('Google search clicks %s %s%% (%s vs %s/week before)', case when r.last7 > r.base then 'up' else 'down' end,
               round(100 * abs(r.last7 - r.base) / r.base), r.last7, round(r.base)),
        'auto_observation', 'gsc-week:' || wk, 'Detected automatically from Search Console.', 'seo_organic')
      on conflict do nothing;
      n_obs := n_obs + 1;
    end if;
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
revoke all on function app.measure_expectation(uuid, jsonb, date, date) from public;
grant execute on function public.scheduler_memory_nightly(text) to anon, authenticated, service_role;
