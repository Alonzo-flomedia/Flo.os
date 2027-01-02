-- Page builder (ADR 0012): FLO.OS researches, writes and checks a website page; a person sends it
-- to the site as an ordinary website fix (ADR 0008).
--
--   * page_settings: per client, the facts a person approved, the monthly AI cap and the models.
--   * page_drafts: one page being made: its fact sheet with sources, the page, and the check results.
--   * ai_usage: what every AI call cost.
-- Staff can read these; every change goes through the functions below. The AI steps run on the
-- server with the scheduler secret and can never touch the website: only send_page_draft(), run by a
-- signed-in staff member, turns a finished draft into a fix, using the text saved here.

do $$ begin
  if not exists (select 1 from app.applied_migrations where name = '20261230000100_decision_cards') then
    raise exception 'run 20261230000100_decision_cards first';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table public.page_settings (
  client_id      uuid primary key references public.clients (id) on delete cascade,
  facts          text[] not null default '{}' check (cardinality(facts) <= 60),
  monthly_cap    numeric(8,2) not null default 20 check (monthly_cap between 0 and 500),
  writer_model   text not null default 'moonshotai/kimi-k3.1-pro' check (writer_model ~ '^[a-z0-9._-]+/[A-Za-z0-9._:-]{1,80}$'),
  research_model text not null default 'google/gemini-4-hydrogen' check (research_model ~ '^[a-z0-9._-]+/[A-Za-z0-9._:-]{1,80}$'),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users (id) on delete set null
);

create table public.page_drafts (
  id            bigint generated always as identity primary key,
  client_id     uuid not null,
  connection_id uuid not null,
  region        text not null check (region ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(region) <= 60),
  city          text not null check (city ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(city) <= 60),
  service       text not null check (service ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(service) <= 60),
  city_name     text not null check (length(city_name) between 2 and 80),
  county        text not null check (length(county) between 2 and 80),
  service_name  text not null check (length(service_name) between 2 and 80),
  note          text check (length(note) <= 2000),      -- what the person asked for
  -- researching -> writing -> checking -> (fixing -> checking) -> ready -> sent
  status        text not null default 'researching' check (status in
                  ('researching', 'writing', 'checking', 'fixing', 'ready', 'sent', 'failed', 'discarded')),
  failed_step   text check (failed_step in ('researching', 'writing', 'checking', 'fixing')),
  round         int not null default 0,                 -- automatic corrections made so far
  attempt       int not null default 0,                 -- goes up each time a step is picked up
  lease_until   timestamptz,                            -- a step is running until then
  site          jsonb,                                  -- links, photos and pages the site already has
  research      jsonb,                                  -- the fact sheet
  page          jsonb,                                  -- the page file's contents
  checks        jsonb,
  error         text check (length(error) <= 2000),
  site_edit_id  bigint references public.site_edits (id) on delete set null,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index page_drafts_client_idx on public.page_drafts (client_id, id desc);
-- One draft per address at a time.
create unique index page_drafts_open_idx on public.page_drafts (client_id, region, city, service)
  where status not in ('sent', 'discarded');
create trigger page_drafts_touch before update on public.page_drafts
  for each row execute function app.touch_updated_at();

create table public.ai_usage (
  id         bigint generated always as identity primary key,
  client_id  uuid not null references public.clients (id) on delete cascade,
  draft_id   bigint references public.page_drafts (id) on delete set null,
  step       text not null check (length(step) <= 40),
  model      text not null check (length(model) <= 120),
  tokens_in  int not null default 0 check (tokens_in >= 0),
  tokens_out int not null default 0 check (tokens_out >= 0),
  cost_usd   numeric(10,5) not null default 0 check (cost_usd >= 0),
  created_at timestamptz not null default now()
);
create index ai_usage_client_idx on public.ai_usage (client_id, created_at);

alter table public.page_settings enable row level security;
alter table public.page_drafts enable row level security;
alter table public.ai_usage enable row level security;
revoke all on public.page_settings, public.page_drafts, public.ai_usage from anon, authenticated;
grant select on public.page_settings, public.page_drafts, public.ai_usage to authenticated;
grant all on public.page_settings, public.page_drafts, public.ai_usage to service_role;
create policy page_settings_select on public.page_settings for select to authenticated using (app.can_operate_client(client_id));
create policy page_drafts_select on public.page_drafts for select to authenticated using (app.can_operate_client(client_id));
create policy ai_usage_select on public.ai_usage for select to authenticated using (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------
/* What this client's AI calls cost so far this calendar month (Pacific time). */
create function app.ai_spent(p_client uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cost_usd), 0) from public.ai_usage
  where client_id = p_client
    and created_at >= date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles'
$$;

create function app.ai_over_cap(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.ai_spent(p_client) >= coalesce((select monthly_cap from public.page_settings where client_id = p_client), 0)
$$;

/* Locks a draft for a signed-in staff member, or refuses. */
create function app.lock_page_draft(p_draft bigint) returns public.page_drafts
language plpgsql security definer set search_path = '' as $$
declare r public.page_drafts;
begin
  select * into r from public.page_drafts d where d.id = p_draft for update;
  if r.id is null or not app.can_operate_client(r.client_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return r;
end $$;
revoke all on function app.ai_spent(uuid), app.ai_over_cap(uuid), app.lock_page_draft(bigint) from public;

-- ---------------------------------------------------------------------------
-- 3. What staff can do
-- ---------------------------------------------------------------------------
create function public.save_page_settings(
  p_client uuid, p_facts text[], p_cap numeric, p_writer text, p_research text
) returns void
language plpgsql security definer set search_path = '' as $$
declare v text[];
begin
  if not app.can_operate_client(p_client) then raise exception 'not allowed' using errcode = '42501'; end if;
  select coalesce(array_agg(trim(f) order by n), '{}') into v
  from unnest(p_facts) with ordinality as x(f, n) where trim(f) <> '';
  if exists (select 1 from unnest(v) f where length(f) > 500) then
    raise exception 'each fact can be up to 500 characters' using errcode = '22023';
  end if;
  insert into public.page_settings (client_id, facts, monthly_cap, writer_model, research_model, updated_by)
  values (p_client, v, p_cap, trim(p_writer), trim(p_research), auth.uid())
  on conflict (client_id) do update set facts = excluded.facts, monthly_cap = excluded.monthly_cap,
    writer_model = excluded.writer_model, research_model = excluded.research_model,
    updated_at = now(), updated_by = excluded.updated_by;
end $$;

create function public.start_page_draft(
  p_client uuid, p_region text, p_city text, p_service text,
  p_city_name text, p_county text, p_service_name text, p_note text default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_conn uuid; v_id bigint;
begin
  if not app.can_operate_client(p_client) then raise exception 'not allowed' using errcode = '42501'; end if;
  select id into v_conn from public.connections
  where client_id = p_client and provider::text = 'base44' and status = 'active' order by created_at limit 1;
  if v_conn is null then raise exception 'website not connected' using errcode = '55000', hint = 'not_connected'; end if;
  perform 1 from public.page_settings where client_id = p_client and cardinality(facts) >= 3 for update;
  if not found then raise exception 'approved facts missing' using errcode = '55000', hint = 'no_facts'; end if;
  if app.ai_over_cap(p_client) then raise exception 'monthly AI cap reached' using errcode = '55000', hint = 'cap'; end if;
  if exists (select 1 from public.page_drafts where client_id = p_client
             and status in ('researching', 'writing', 'checking', 'fixing')) then
    raise exception 'another page is being made' using errcode = '55000', hint = 'running';
  end if;
  insert into public.page_drafts (client_id, connection_id, region, city, service, city_name, county, service_name, note, created_by)
  values (p_client, v_conn, p_region, p_city, p_service, trim(p_city_name), trim(p_county), trim(p_service_name),
          nullif(trim(p_note), ''), auth.uid())
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'this page already has a draft' using errcode = '55000', hint = 'duplicate';
end $$;

/* change: rewrite with the person's note. retry: run the failed step again. discard: drop it. */
create function public.decide_page_draft(p_draft bigint, p_action text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.page_drafts := app.lock_page_draft(p_draft);
begin
  if p_action in ('change', 'retry') and app.ai_over_cap(r.client_id) then
    raise exception 'monthly AI cap reached' using errcode = '55000', hint = 'cap';
  end if;
  if p_action = 'change' and r.status = 'ready' and coalesce(trim(p_note), '') <> '' then
    update public.page_drafts set status = 'fixing', round = 0, error = null,
      checks = coalesce(checks, '{}') || jsonb_build_object('asked', left(trim(p_note), 2000)) where id = r.id;
  elsif p_action = 'retry' and r.status = 'failed' then
    update public.page_drafts set status = r.failed_step, failed_step = null, error = null, lease_until = null where id = r.id;
  -- A step that was cut off (its lease ran out) can be picked up again without changing anything.
  elsif p_action = 'retry' and r.status in ('researching', 'writing', 'checking', 'fixing')
        and coalesce(r.lease_until, r.updated_at + interval '1 minute') < now() then
    update public.page_drafts set lease_until = null where id = r.id;
  elsif p_action = 'discard' and r.status in ('ready', 'failed') then
    update public.page_drafts set status = 'discarded' where id = r.id;
  else
    raise exception 'draft % is %; can''t %', r.id, r.status, p_action using errcode = '55000';
  end if;
end $$;

/* Turns a finished draft into a website fix waiting for approval. The file is built here from the
   saved page, so what reaches the site is exactly what was checked and shown. */
create function public.send_page_draft(p_draft bigint, p_reviewed boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare r public.page_drafts := app.lock_page_draft(p_draft); v_edit bigint; v_old text;
begin
  if r.status = 'sent' then
    select status into v_old from public.site_edits where id = r.site_edit_id;
  end if;
  if not (r.status = 'ready' or (r.status = 'sent' and coalesce(v_old, 'rejected') in ('rejected', 'failed', 'undone'))) then
    raise exception 'draft % is %', r.id, r.status using errcode = '55000';
  end if;
  if coalesce((r.checks ->> 'clean')::boolean, false) is not true and p_reviewed is not true then
    raise exception 'open questions on this page need a person''s OK' using errcode = '55000', hint = 'review';
  end if;
  if not exists (select 1 from public.connections where id = r.connection_id and status = 'active') then
    raise exception 'website not connected' using errcode = '55000', hint = 'not_connected';
  end if;
  insert into public.site_edits (client_id, connection_id, title, reason, page_url, file_path, edits, proposed_by, kind)
  values (r.client_id, r.connection_id, left('New page: ' || r.service_name || ' in ' || r.city_name, 200),
          'Made by the page builder (draft ' || r.id || ').',
          coalesce(r.site ->> 'origin', '') || '/' || r.region || '/' || r.city || '/' || r.service,
          (r.site ->> 'dir') || '/' || r.region || '--' || r.city || '--' || r.service || '.json',
          jsonb_build_array(jsonb_build_object('new_text', jsonb_pretty(r.page) || E'\n')),
          'page builder', 'create')
  returning id into v_edit;
  update public.page_drafts set status = 'sent', site_edit_id = v_edit where id = r.id;
  return v_edit;
end $$;

revoke all on function public.save_page_settings(uuid, text[], numeric, text, text) from public, anon;
revoke all on function public.start_page_draft(uuid, text, text, text, text, text, text, text) from public, anon;
revoke all on function public.decide_page_draft(bigint, text, text) from public, anon;
revoke all on function public.send_page_draft(bigint, boolean) from public, anon;
grant execute on function public.save_page_settings(uuid, text[], numeric, text, text) to authenticated;
grant execute on function public.start_page_draft(uuid, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.decide_page_draft(bigint, text, text) to authenticated;
grant execute on function public.send_page_draft(bigint, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The server's steps (scheduler secret only)
-- ---------------------------------------------------------------------------
/* Picks up the draft's current step for 6 minutes. Returns null when there's nothing to run or
   another run holds it. Stops here, before spending, when the month's cap is reached. */
create function public.claim_page_step(p_secret text, p_draft bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.page_drafts;
begin
  if not app.scheduler_ok(p_secret) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from public.page_drafts where id = p_draft for update;
  if r.id is null or r.status not in ('researching', 'writing', 'checking', 'fixing') or r.lease_until > now() then
    return null;
  end if;
  if app.ai_over_cap(r.client_id) then
    update public.page_drafts set status = 'failed', failed_step = r.status, lease_until = null,
      error = 'The monthly AI spending cap was reached. Raise it in the page settings, or wait for next month.' where id = r.id;
    return null;
  end if;
  update public.page_drafts set attempt = attempt + 1, lease_until = now() + interval '6 minutes'
  where id = r.id returning * into r;
  return to_jsonb(r) || (select jsonb_build_object('client_name', c.name, 'facts', to_jsonb(s.facts),
      'writer_model', s.writer_model, 'research_model', s.research_model)
    from public.clients c join public.page_settings s on s.client_id = c.id where c.id = r.client_id);
end $$;

/* Saves a step's result. p_patch may hold site, research, page, checks, round. The cost is always
   kept, even when the run lost its turn. */
create function public.record_page_step(
  p_secret text, p_draft bigint, p_attempt int, p_status text, p_patch jsonb default '{}',
  p_error text default null, p_usage jsonb default '[]'
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare r public.page_drafts;
begin
  if not app.scheduler_ok(p_secret) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from public.page_drafts where id = p_draft for update;
  if r.id is null then return false; end if;
  insert into public.ai_usage (client_id, draft_id, step, model, tokens_in, tokens_out, cost_usd)
  select r.client_id, r.id, r.status, left(u ->> 'model', 120), coalesce((u ->> 'tokens_in')::int, 0),
         coalesce((u ->> 'tokens_out')::int, 0), coalesce((u ->> 'cost')::numeric, 0)
  from jsonb_array_elements(p_usage) u;
  if r.attempt <> p_attempt or r.status not in ('researching', 'writing', 'checking', 'fixing') then return false; end if;
  if p_status not in ('writing', 'checking', 'fixing', 'ready', 'failed') then
    raise exception 'bad status %', p_status using errcode = '22023';
  end if;
  update public.page_drafts set
    status = p_status, failed_step = case when p_status = 'failed' then r.status end, lease_until = null,
    error = left(p_error, 2000),
    site = coalesce(p_patch -> 'site', site), research = coalesce(p_patch -> 'research', research),
    page = coalesce(p_patch -> 'page', page), checks = coalesce(p_patch -> 'checks', checks),
    round = coalesce((p_patch ->> 'round')::int, round)
  where id = r.id;
  return true;
end $$;
revoke all on function public.claim_page_step(text, bigint) from public;
revoke all on function public.record_page_step(text, bigint, int, text, jsonb, text, jsonb) from public;
grant execute on function public.claim_page_step(text, bigint) to anon, authenticated;
grant execute on function public.record_page_step(text, bigint, int, text, jsonb, text, jsonb) to anon, authenticated;

insert into app.applied_migrations (name) values ('20261231000100_page_builder');
