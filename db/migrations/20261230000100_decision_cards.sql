-- Decision cards (ADR 0011). FLO memory becomes one card per problem or idea, followed from
-- "noticed" to "did it work". Nothing already saved is removed.
--
--   * Trend alerts open a card that needs a call: act, watch or ignore.
--   * The numbers behind a card are frozen once a call is made.
--   * Website fixes get a card when they go live, one per client per day.
--   * Overview can say when no SEO or website work has been recorded lately.
-- Cards stay visible to Flo Media admins only (the existing flo_memory policy).

do $$ begin
  if to_regclass('app.applied_migrations') is null then
    raise exception 'run 20261228000100_trust_fixes first';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. The card
-- ---------------------------------------------------------------------------
alter table public.flo_memory
  add column needs_call boolean not null default false,          -- waiting for a person to decide
  add column call       text check (call in ('act', 'watch', 'ignore')),
  add column call_why   text check (length(call_why) <= 4000),
  add column cause      text check (length(cause) <= 1000),      -- a person's best guess, not a finding
  add column action     text check (length(action) <= 4000),     -- what was actually done
  add column acted_on   date,
  add column evidence   jsonb,                                   -- the numbers when the call was made
  add column latest     jsonb,                                   -- newest reading after the call
  add column decided_at timestamptz,
  add column decided_by uuid references auth.users (id) on delete set null;

create or replace function app.flo_memory_card() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_today date;
begin
  if new.call is not null then
    new.needs_call := false;
    if tg_op = 'INSERT' then
      new.decided_at := coalesce(new.decided_at, now());
      new.decided_by := coalesce(auth.uid(), new.decided_by);
    elsif old.call is distinct from new.call then
      new.decided_at := now();
      new.decided_by := coalesce(auth.uid(), new.decided_by);
    end if;
  end if;
  -- The proof can't be rewritten after the call it was used for.
  if tg_op = 'UPDATE' and old.call is not null then new.evidence := old.evidence; end if;

  if coalesce(trim(new.action), '') = '' then
    new.action := null; new.acted_on := null;
  elsif new.acted_on is null then
    select (now() at time zone coalesce((select c.business_timezone from public.clients c where c.id = new.client_id),
                                        'America/Los_Angeles'))::date into v_today;
    new.acted_on := case when tg_op = 'INSERT' then least(new.happened_on, v_today) else v_today end;
  end if;
  return new;
end $$;
revoke all on function app.flo_memory_card() from public;
create trigger flo_memory_card before insert or update on public.flo_memory
  for each row execute function app.flo_memory_card();

-- ---------------------------------------------------------------------------
-- 2. Trend alerts and their cards
-- ---------------------------------------------------------------------------
-- Keys look like leads-week:2026-W53:down, so a drop and a jump are never the same card.
update public.flo_memory
set dedupe_key = dedupe_key || case when title ~ ' up [0-9]' then ':up' else ':down' end,
    -- This week's alerts wait for a call. Older ones stay as history.
    needs_call = verdict = 'pending' and split_part(dedupe_key, ':', 2) = to_char(now(), 'IYYY-"W"IW')
where dedupe_key ~ '^(leads|gsc)-week:[0-9]{4}-W[0-9]{2}$';

-- The current reading of one alert ('leads' or 'clicks'), or null when it can't be compared.
create or replace function app.alert_reading(p_client uuid, p_alert text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_alert = 'leads' then
    select jsonb_build_object('prefix', 'leads-week:', 'channel', null, 'notable', x.notable,
             'dir', case when x.change_pct > 0 then 'up' else 'down' end,
             'details', 'Detected automatically from the lead ledger.',
             'title', format('Leads %s %s%% (%s in the 7 days to %s vs %s/week before)', case when x.change_pct > 0 then 'up' else 'down' end,
                             abs(x.change_pct), x.last7, to_char(x.to_day, 'Mon FMDD'), x.base),
             'evidence', to_jsonb(x) - 'notable' || jsonb_build_object('alert', 'leads', 'read_at', now()))
      into v from app.lead_trend(p_client) x;
  elsif p_alert = 'clicks' then
    select jsonb_build_object('prefix', 'gsc-week:', 'channel', 'seo_organic', 'notable', x.notable,
             'dir', case when x.change_pct > 0 then 'up' else 'down' end,
             'details', 'Detected automatically from Search Console.',
             'title', format('Google search clicks %s %s%% (%s in the 7 days to %s vs %s/week before)', case when x.change_pct > 0 then 'up' else 'down' end,
                             abs(x.change_pct), x.last7, to_char(x.to_day, 'Mon FMDD'), round(x.base)),
             'evidence', to_jsonb(x) - 'notable' || jsonb_build_object('alert', 'clicks', 'read_at', now()))
      into v from app.search_trend(p_client) x;
  end if;
  return v;
end $$;
revoke all on function app.alert_reading(uuid, text) from public;

-- The card an alert belongs to. First one being acted on or watched (until two weeks past its check
-- date, so a forgotten card can't swallow new alerts), then one waiting for a call, then whatever
-- was decided this week: an ignored alert stays quiet until next week.
create or replace function app.find_alert_card(p_client uuid, p_prefix text, p_dir text) returns uuid
language sql stable security definer set search_path = '' as $$
  select m.id from public.flo_memory m
  cross join lateral (select case
    when m.verdict = 'pending' and m.call in ('act', 'watch')
         and coalesce(m.review_on, m.decided_at::date + 28) >= current_date - 14 then 1
    when m.verdict = 'pending' and m.needs_call then 2
    when m.dedupe_key = p_prefix || to_char(now(), 'IYYY-"W"IW') || ':' || p_dir then 3 end as rank) r
  where m.client_id = p_client and m.dedupe_key like p_prefix || '%:' || p_dir and r.rank is not null
  order by r.rank, m.created_at desc limit 1;
$$;
revoke all on function app.find_alert_card(uuid, text, text) from public;

-- Opens or refreshes the card for an alert. Null when there is nothing to decide.
create or replace function app.upsert_alert_card(p_client uuid, p_alert text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r jsonb := app.alert_reading(p_client, p_alert); v_id uuid; v_on boolean;
begin
  if r is null then return null; end if;   -- stale or too little data: leave every card as it is
  v_on := (r->>'notable')::boolean;

  -- Back to normal, or now moving the other way: an undecided card no longer needs a call.
  update public.flo_memory m set needs_call = false
  where m.client_id = p_client and m.needs_call and m.dedupe_key like (r->>'prefix') || '%'
    and (not v_on or m.dedupe_key not like '%:' || (r->>'dir'));
  if not v_on then return null; end if;

  v_id := app.find_alert_card(p_client, r->>'prefix', r->>'dir');
  if v_id is null then
    insert into public.flo_memory (client_id, kind, title, happened_on, origin, dedupe_key, details, channel, needs_call, evidence)
    values (p_client, 'observation', r->>'title',
            (now() at time zone (select c.business_timezone from public.clients c where c.id = p_client))::date, 'auto_observation',
            (r->>'prefix') || to_char(now(), 'IYYY-"W"IW') || ':' || (r->>'dir'),
            r->>'details', (r->>'channel')::public.lead_channel, true, r->'evidence')
    on conflict (client_id, dedupe_key) where dedupe_key is not null do nothing
    returning id into v_id;
    return coalesce(v_id, app.find_alert_card(p_client, r->>'prefix', r->>'dir'));
  end if;

  update public.flo_memory m set
    title      = case when m.call is null then r->>'title' else m.title end,
    evidence   = case when m.call is null then r->'evidence' else m.evidence end,
    latest     = case when m.call is null then null else r->'evidence' end,
    needs_call = m.call is null
  where m.id = v_id and m.verdict = 'pending';
  return v_id;
end $$;
revoke all on function app.upsert_alert_card(uuid, text) from public;

-- For the buttons on Overview: an alert can show up there before the nightly job has made its card.
create or replace function public.open_alert_card(p_client uuid, p_alert text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.is_flo_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(p_alert, '') not in ('leads', 'clicks') then raise exception 'unknown alert' using errcode = '22023'; end if;
  v_id := app.upsert_alert_card(p_client, p_alert);
  if v_id is null then raise exception 'this alert has cleared' using errcode = '55000'; end if;
  return v_id;
end $$;

-- The card behind each alert showing right now: {"leads": {...}, "clicks": {...}}
create or replace function public.alert_cards(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb := '{}'; r jsonb; a text;
begin
  if not app.is_flo_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  foreach a in array array['leads', 'clicks'] loop
    r := app.alert_reading(p_client, a);
    if (r->>'notable')::boolean then
      v := v || coalesce((select jsonb_build_object(a, jsonb_build_object('id', m.id, 'call', m.call,
             'call_why', m.call_why, 'action', m.action, 'review_on', m.review_on))
           from public.flo_memory m where m.id = app.find_alert_card(p_client, r->>'prefix', r->>'dir')), '{}');
    end if;
  end loop;
  return v;
end $$;
revoke all on function public.open_alert_card(uuid, text), public.alert_cards(uuid) from public, anon;
grant execute on function public.open_alert_card(uuid, text), public.alert_cards(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Website fixes remember themselves
-- ---------------------------------------------------------------------------
-- Rebuilt from site_edits each time, so running it twice changes nothing. Fixes that go live on the
-- same day share a card: their effect on the site can't be told apart anyway.
create or replace function app.refresh_site_fix_card(p_client uuid, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
declare v_fixes jsonb; v_live int; v_all int; v_title text; v_by uuid; v_at timestamptz;
begin
  select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'reason', left(e.reason, 300),
                                      'page_url', e.page_url, 'undone', e.status = 'undone') order by e.id),
         count(*) filter (where e.status <> 'undone'), count(*), min(e.title),
         (array_agg(e.published_by order by e.published_at))[1], min(e.published_at)
    into v_fixes, v_live, v_all, v_title, v_by, v_at
  from public.site_edits e join public.clients c on c.id = e.client_id
  where e.client_id = p_client and e.status in ('published', 'undoing', 'undone')
    and (e.published_at at time zone c.business_timezone)::date = p_day;
  if v_all = 0 then return; end if;

  v_title := left(case
    when v_live = 0 then format('Website: %s undone', case when v_all = 1 then '1 fix' else v_all || ' fixes' end)
    when v_all = 1 then 'Website fix live: ' || v_title
    else format('Website: %s of %s fixes live', v_live, v_all) end, 200);
  if v_live = v_all and v_all > 1 then v_title := format('Website: %s fixes went live', v_all); end if;

  insert into public.flo_memory as m (client_id, kind, title, origin, dedupe_key, channel, happened_on, call, action,
                                 acted_on, review_on, change, created_by, decided_by, decided_at)
  values (p_client, 'decision', v_title, 'auto_change', 'site-fixes:' || p_day, 'seo_organic', p_day, 'act',
          'Published to the live website.', p_day, p_day + 28, jsonb_build_object('fixes', v_fixes), v_by, v_by, v_at)
  on conflict (client_id, dedupe_key) where dedupe_key is not null
    do update set title = excluded.title, change = excluded.change;

  if v_live = 0 then
    update public.flo_memory m set verdict = 'unclear', review_on = null, result = 'Undone, so there is nothing to check.'
    where m.client_id = p_client and m.dedupe_key = 'site-fixes:' || p_day and m.verdict = 'pending';
  end if;
end $$;
revoke all on function app.refresh_site_fix_card(uuid, date) from public;

create or replace function app.site_edit_log() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A problem here must never stop a fix from publishing or being undone.
  begin
    if new.status in ('published', 'undone') and new.published_at is not null then
      perform app.refresh_site_fix_card(new.client_id,
        (new.published_at at time zone (select c.business_timezone from public.clients c where c.id = new.client_id))::date);
    end if;
  exception when others then raise warning 'decision card not saved for fix %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function app.site_edit_log() from public;
create trigger site_edit_log after update of status on public.site_edits
  for each row when (old.status is distinct from new.status) execute function app.site_edit_log();

-- Fixes that are already live get their cards too.
do $$ declare r record; begin
  for r in select distinct e.client_id, (e.published_at at time zone c.business_timezone)::date as day
           from public.site_edits e join public.clients c on c.id = e.client_id
           where e.status in ('published', 'undone') and e.published_at is not null
  loop perform app.refresh_site_fix_card(r.client_id, r.day); end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Is anyone working on SEO?
-- ---------------------------------------------------------------------------
-- Null for clients whose search or website isn't connected. Work = a fix still live, or a card on
-- the organic search channel that says what was done. Deciding to act doesn't count; doing it does.
create or replace function app.seo_work(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_last date; v_days int;
begin
  if not exists (select 1 from public.connections k where k.client_id = p_client and k.status in ('active', 'error')
                 and k.external_account_id <> 'unselected' and k.provider::text in ('search_console', 'base44')) then
    return null;
  end if;
  select business_timezone into v_tz from public.clients where id = p_client;
  select greatest(
    (select max((e.published_at at time zone v_tz)::date) from public.site_edits e
     where e.client_id = p_client and e.status = 'published'),
    (select max(m.acted_on) from public.flo_memory m
     where m.client_id = p_client and m.channel = 'seo_organic' and coalesce(m.dedupe_key, '') not like 'site-fixes:%'))
    into v_last;
  v_days := (now() at time zone v_tz)::date - v_last;
  return jsonb_build_object('last', v_last, 'days', v_days, 'idle', v_last is null or v_days >= 14);
end $$;
revoke all on function app.seo_work(uuid) from public;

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
    'clicks', (select to_jsonb(t) from app.search_trend(p_client) t),
    'seo_work', app.seo_work(p_client));
end $$;

-- ---------------------------------------------------------------------------
-- 5. Nightly job: same work, trends now go through the cards
-- ---------------------------------------------------------------------------
create or replace function public.scheduler_memory_nightly(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record; v numeric; a text; n_measured int := 0; n_obs int := 0;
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

  for r in select id from public.clients where is_active loop
    foreach a in array array['leads', 'clicks'] loop
      if app.upsert_alert_card(r.id, a) is not null then n_obs := n_obs + 1; end if;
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

insert into app.applied_migrations (name) values ('20261230000100_decision_cards');
