-- ADR 0009: reporting views (Weekly, Monthly, Quarterly, Bi-Yearly, Yearly) and legacy counting rules.
-- Tenant-scoped tables, composite FKs, RLS through security-definer helpers. CRM facts are written
-- only by store_crm_jobs() with the scheduler secret.

-- ---------------------------------------------------------------------------
-- 1. Financials permission
-- ---------------------------------------------------------------------------
alter table public.memberships add column can_see_financials boolean not null default false;

-- Flo Media admins and operators always see financials; client members only with the switch on.
create or replace function app.can_see_financials(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_flo_admin() or exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.client_id = p_client
      and (m.role = 'operator' or m.can_see_financials));
$$;
revoke all on function app.can_see_financials(uuid) from public;
grant execute on function app.can_see_financials(uuid) to authenticated, service_role;

-- Staff switch financials on or off for a client member.
create or replace function public.set_member_financials(p_client uuid, p_user uuid, p_on boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.memberships set can_see_financials = coalesce(p_on, false)
  where client_id = p_client and user_id = p_user;
  if not found then
    raise exception 'not a member of this client' using errcode = '22023';
  end if;
end $$;
revoke all on function public.set_member_financials(uuid, uuid, boolean) from public;
grant execute on function public.set_member_financials(uuid, uuid, boolean) to authenticated, service_role;

-- Own financials flag, for the console to decide what to show (the data itself is guarded by RLS).
create or replace function public.my_financials(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.can_see_financials(p_client);
$$;
revoke all on function public.my_financials(uuid) from public;
grant execute on function public.my_financials(uuid) to authenticated, service_role;

-- Real ad spend is financial data too (ADR 0009, answer C).
drop policy google_ads_daily_read on public.google_ads_daily;
create policy google_ads_daily_read on public.google_ads_daily for select to authenticated
  using (app.can_see_financials(client_id));
drop policy meta_ads_daily_read on public.meta_ads_daily;
create policy meta_ads_daily_read on public.meta_ads_daily for select to authenticated
  using (app.can_see_financials(client_id));

-- ---------------------------------------------------------------------------
-- 2. Per-user display preferences (Hide spend, CPL mode)
-- ---------------------------------------------------------------------------
create table public.user_preferences (
  user_id    uuid primary key references auth.users (id) on delete cascade default auth.uid(),
  hide_spend boolean not null default false,
  cpl_mode   text not null default 'blended' check (cpl_mode in ('blended', 'ad_only')),
  updated_at timestamptz not null default now()
);
alter table public.user_preferences enable row level security;
revoke all on public.user_preferences from anon, authenticated;
grant select, insert, update on public.user_preferences to authenticated;
grant all on public.user_preferences to service_role;
create policy user_preferences_own on public.user_preferences for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 3. Counting settings (playbook) and CRM fields
-- ---------------------------------------------------------------------------
alter table public.client_playbook
  add column appointment_rule text not null default 'stage_or_field'
    check (appointment_rule in ('stage_or_field', 'field_only')),
  add column unlisted_sources text not null default 'count'
    check (unlisted_sources in ('count', 'skip')),
  add column month_boundary text not null default 'business_tz'
    check (month_boundary in ('business_tz', 'utc')),
  add column reporting_starts_on date,
  add column ranking_weights jsonb not null
    default '{"set_rate": 30, "avg_job": 30, "cpl": 20, "cpa": 20}'::jsonb,
  add column spend_total_includes_untagged boolean not null default true,
  add column weekly_highlight_source uuid,
  add constraint client_playbook_highlight_fk foreign key (weekly_highlight_source, client_id)
    references public.lead_sources (id, client_id) on delete set null (weekly_highlight_source);

create or replace function app.playbook_weights_validate() returns trigger
language plpgsql set search_path = '' as $$
declare k text; total numeric := 0;
begin
  if jsonb_typeof(new.ranking_weights) <> 'object' then
    raise exception 'ranking weights must be an object' using errcode = '22023';
  end if;
  foreach k in array array['set_rate', 'avg_job', 'cpl', 'cpa'] loop
    if jsonb_typeof(new.ranking_weights -> k) <> 'number' or (new.ranking_weights ->> k)::numeric not between 0 and 100 then
      raise exception 'ranking weight % must be 0-100', k using errcode = '22023';
    end if;
    total := total + (new.ranking_weights ->> k)::numeric;
  end loop;
  if total <= 0 or (select count(*) from jsonb_object_keys(new.ranking_weights)) <> 4 then
    raise exception 'ranking weights need set_rate, avg_job, cpl and cpa, not all zero' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger playbook_weights_validate before insert or update on public.client_playbook
  for each row execute function app.playbook_weights_validate();

alter table public.crm_settings
  add column sales_rep_field text check (sales_rep_field is null or length(trim(sales_rep_field)) between 1 and 80),
  add column estimate_doc_names text[] not null default '{Proposal,Contract}'
    check (cardinality(estimate_doc_names) between 1 and 10);

-- A source the client hasn't accepted yet is stored but left out of the views (setting "skip").
alter table public.lead_sources add column counted boolean not null default true;

-- ---------------------------------------------------------------------------
-- 4. CRM facts on each lead (written only by the sync)
-- ---------------------------------------------------------------------------
alter table public.leads
  add column crm_number            text check (length(crm_number) <= 40),
  add column sales_rep             text check (length(sales_rep) <= 80),
  add column appointment_set_at    timestamptz,
  add column first_estimate_sent_on date,
  add column first_signed_at       timestamptz,
  add column first_signed_value    numeric(14, 2),
  -- first signing of each job-group child: [{"at": timestamptz, "value": number}]
  add column child_signings        jsonb not null default '[]'::jsonb check (jsonb_typeof(child_signings) = 'array');

-- CRM leads are facts from the CRM: people may add notes, but not change what the CRM says,
-- and nobody can create a lead that pretends to come from a CRM (ADR 0005 rule 5, ADR 0006).
create or replace function app.leads_crm_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new; -- the sync (security definer) and service jobs
  end if;
  if tg_op = 'INSERT' then
    if new.external_source is not null or new.crm_number is not null or new.sales_rep is not null
       or new.appointment_set_at is not null or new.first_estimate_sent_on is not null
       or new.first_signed_at is not null or new.first_signed_value is not null or new.child_signings <> '[]'::jsonb then
      raise exception 'CRM fields are written by the CRM sync only' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.external_source, new.external_id, new.crm_number, new.sales_rep, new.appointment_set_at,
      new.first_estimate_sent_on, new.first_signed_at, new.first_signed_value, new.child_signings)
     is distinct from
     (old.external_source, old.external_id, old.crm_number, old.sales_rep, old.appointment_set_at,
      old.first_estimate_sent_on, old.first_signed_at, old.first_signed_value, old.child_signings) then
    raise exception 'CRM fields are written by the CRM sync only' using errcode = '42501';
  end if;
  if old.external_source is not null and
     (new.received_at, new.lead_source_id, new.status, new.job_value, new.appointment_at, new.won_at, new.contact_name, new.zip)
     is distinct from
     (old.received_at, old.lead_source_id, old.status, old.job_value, old.appointment_at, old.won_at, old.contact_name, old.zip) then
    raise exception 'this lead comes from the CRM; change it there' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger leads_crm_guard before insert or update on public.leads
  for each row execute function app.leads_crm_guard();

-- ---------------------------------------------------------------------------
-- 5. Salespeople
-- ---------------------------------------------------------------------------
create table public.salespeople (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references public.clients (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 80),
  active     boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  unique (id, client_id)
);
create unique index salespeople_name_uniq on public.salespeople (client_id, lower(trim(name)));
alter table public.salespeople enable row level security;
revoke all on public.salespeople from anon, authenticated;
grant select, insert, update on public.salespeople to authenticated;
grant all on public.salespeople to service_role;
create policy salespeople_select on public.salespeople for select to authenticated
  using (app.can_view_client(client_id));
create policy salespeople_insert on public.salespeople for insert to authenticated
  with check (app.can_operate_client(client_id));
create policy salespeople_update on public.salespeople for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- 6. Spend: lines, their sources and ad accounts, stored and override figures
-- ---------------------------------------------------------------------------
create table public.spend_lines (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients (id) on delete cascade,
  name           text not null check (length(trim(name)) between 1 and 80),
  category       text not null check (category in ('ad_spend', 'management', 'subscription', 'commercial_campaigns', 'print_marketing')),
  amount         numeric(12, 2) not null check (amount >= 0),
  frequency      text not null check (frequency in ('monthly', 'annually')),
  annual_display text not null default 'spread' check (annual_display in ('spread', 'lump')),
  start_date     date not null,
  end_date       date check (end_date is null or end_date >= start_date),
  created_by     uuid references auth.users (id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- set only by the one-time import from an old dashboard, so re-running it updates instead of duplicating
  import_key     text check (import_key is null or length(import_key) between 1 and 80),
  unique (id, client_id),
  unique (client_id, import_key)
);
create trigger spend_lines_touch before update on public.spend_lines
  for each row execute function app.touch_updated_at();

create table public.spend_line_sources (
  spend_line_id  uuid not null,
  client_id      uuid not null,
  lead_source_id uuid not null,
  primary key (spend_line_id, lead_source_id),
  foreign key (spend_line_id, client_id) references public.spend_lines (id, client_id) on delete cascade,
  foreign key (lead_source_id, client_id) references public.lead_sources (id, client_id) on delete cascade
);

-- A line whose amount comes from connected ad accounts (ADR 0009: real ad-account spend).
create table public.spend_line_accounts (
  spend_line_id uuid not null,
  client_id     uuid not null,
  connection_id uuid not null,
  campaign_type text check (campaign_type is null or campaign_type ~ '^[A-Z_]{2,40}$'), -- Google Ads channel, e.g. LOCAL_SERVICES
  primary key (spend_line_id, connection_id),
  foreign key (spend_line_id, client_id) references public.spend_lines (id, client_id) on delete cascade,
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);

create or replace function app.spend_line_accounts_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_provider public.provider;
begin
  select provider into v_provider from public.connections where id = new.connection_id;
  if v_provider not in ('google_ads', 'meta_ads') then
    raise exception 'a spend line can only link to a Google Ads or Meta ads account' using errcode = '22023';
  end if;
  if new.campaign_type is not null and v_provider <> 'google_ads' then
    raise exception 'campaign type applies to Google Ads only' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger spend_line_accounts_validate before insert or update on public.spend_line_accounts
  for each row execute function app.spend_line_accounts_validate();

-- Per source per month: "stored" = figure imported from an earlier dashboard (used only when the
-- source has no spend line that month); "override" = a real invoice typed in Edit Month (replaces
-- the source's lines for that month).
create table public.source_month_spend (
  client_id      uuid not null,
  month          date not null check (extract(day from month) = 1),
  lead_source_id uuid not null,
  kind           text not null check (kind in ('stored', 'override')),
  amount         numeric(12, 2) not null check (amount >= 0),
  note           text not null default '' check (length(note) <= 300),
  updated_by     uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at     timestamptz not null default now(),
  primary key (client_id, month, lead_source_id, kind),
  foreign key (lead_source_id, client_id) references public.lead_sources (id, client_id) on delete cascade
);
create trigger source_month_spend_touch before update on public.source_month_spend
  for each row execute function app.touch_updated_at();

create table public.month_notes (
  client_id  uuid not null references public.clients (id) on delete cascade,
  month      date not null check (extract(day from month) = 1),
  notes      text not null default '' check (length(notes) <= 4000),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (client_id, month)
);
create trigger month_notes_touch before update on public.month_notes
  for each row execute function app.touch_updated_at();

alter table public.spend_lines enable row level security;
alter table public.spend_line_sources enable row level security;
alter table public.spend_line_accounts enable row level security;
alter table public.source_month_spend enable row level security;
alter table public.month_notes enable row level security;
revoke all on public.spend_lines, public.spend_line_sources, public.spend_line_accounts,
  public.source_month_spend, public.month_notes from anon, authenticated;
grant select, insert, update, delete on public.spend_lines, public.spend_line_sources, public.spend_line_accounts,
  public.source_month_spend, public.month_notes to authenticated;
grant all on public.spend_lines, public.spend_line_sources, public.spend_line_accounts,
  public.source_month_spend, public.month_notes to service_role;

-- Spend: read with the financials permission, write as staff.
create policy spend_lines_select on public.spend_lines for select to authenticated using (app.can_see_financials(client_id));
create policy spend_lines_write on public.spend_lines for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy spend_line_sources_select on public.spend_line_sources for select to authenticated using (app.can_see_financials(client_id));
create policy spend_line_sources_write on public.spend_line_sources for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy spend_line_accounts_select on public.spend_line_accounts for select to authenticated using (app.can_see_financials(client_id));
create policy spend_line_accounts_write on public.spend_line_accounts for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy source_month_spend_select on public.source_month_spend for select to authenticated using (app.can_see_financials(client_id));
create policy source_month_spend_write on public.source_month_spend for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
-- Notes: everyone on the client reads, staff write (answer D).
create policy month_notes_select on public.month_notes for select to authenticated using (app.can_view_client(client_id));
create policy month_notes_write on public.month_notes for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));

-- Monthly actual ad cost per linked line, for the console's spend math. Financials only.
create or replace function public.ad_spend_by_month(p_client uuid, p_from date, p_to date)
returns table (spend_line_id uuid, month date, cost numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_see_financials(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select a.spend_line_id, date_trunc('month', d.day)::date, sum(d.cost)
    from public.spend_line_accounts a
    join public.google_ads_daily d on d.connection_id = a.connection_id
    where a.client_id = p_client and d.day between p_from and p_to
      and (a.campaign_type is null or d.channel = a.campaign_type)
    group by 1, 2
    union all
    select a.spend_line_id, date_trunc('month', d.day)::date, sum(d.spend)
    from public.spend_line_accounts a
    join public.meta_ads_daily d on d.connection_id = a.connection_id
    where a.client_id = p_client and d.day between p_from and p_to
    group by 1, 2;
end $$;
revoke all on function public.ad_spend_by_month(uuid, date, date) from public;
grant execute on function public.ad_spend_by_month(uuid, date, date) to authenticated, service_role;

-- ad_history_start(): see section 9.

-- ---------------------------------------------------------------------------
-- 7. Job groups: "do not group" decisions
-- ---------------------------------------------------------------------------
alter table public.crm_job_groups
  add column decision text not null default 'group' check (decision in ('group', 'do_not_group')),
  add column note text not null default '' check (length(note) <= 500),
  add column job_numbers text[] not null default '{}' check (cardinality(job_numbers) <= 200),
  alter column parent_job_id drop not null,
  drop constraint crm_job_groups_child_job_ids_check,
  drop constraint crm_job_groups_parent_job_id_check,
  add constraint crm_job_groups_shape check (
    (decision = 'group' and parent_job_id is not null and length(trim(parent_job_id)) between 1 and 64
       and cardinality(child_job_ids) between 1 and 200)
    or (decision = 'do_not_group' and cardinality(job_numbers) between 2 and 200));
alter table public.crm_job_groups alter column child_job_ids set default '{}';

-- Only real groups fold jobs; "do not group" numbers are passed so they aren't suggested again.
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
                    '{}'::jsonb)
             || jsonb_build_object('not_splits',
                  coalesce((select jsonb_agg(to_jsonb(g.job_numbers)) from public.crm_job_groups g
                            where g.client_id = c.client_id and g.active and g.decision = 'do_not_group'), '[]'::jsonb)),
           coalesce((select jsonb_agg(jsonb_build_object('parent', g.parent_job_id, 'children', to_jsonb(g.child_job_ids)))
                     from public.crm_job_groups g
                     where g.client_id = c.client_id and g.active and g.decision = 'group'), '[]'::jsonb)
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.status in ('active', 'error') and c.provider = 'jobtread'
      and (p_client is null or c.client_id = p_client);
end $$;

-- ---------------------------------------------------------------------------
-- 8. The sync stores the new CRM facts
-- ---------------------------------------------------------------------------
drop function app.crm_parse_jobs(jsonb);
create function app.crm_parse_jobs(p_jobs jsonb)
returns table (external_id text, received_at timestamptz, contact_name text, zip text, source text,
               status public.lead_status, appointment_at timestamptz, won_at timestamptz, job_value numeric,
               crm_number text, sales_rep text, appointment_set_at timestamptz, first_estimate_sent_on date,
               first_signed_at timestamptz, first_signed_value numeric, child_signings jsonb)
language sql stable set search_path = '' as $$
  select j->>'id',
         (j->>'received_at')::timestamptz,
         left(nullif(trim(j->>'name'), ''), 200),
         case when j->>'zip' ~ '^[0-9]{5}$' then j->>'zip' end,
         left(coalesce(nullif(trim(j->>'source'), ''), 'Not set in CRM'), 60),
         (j->>'status')::public.lead_status,
         nullif(j->>'appointment_at', '')::timestamptz,
         nullif(j->>'won_at', '')::timestamptz,
         round(nullif(j->>'value', '')::numeric, 2),
         left(nullif(trim(j->>'number'), ''), 40),
         left(nullif(trim(j->>'sales_rep'), ''), 80),
         nullif(j->>'appointment_set_at', '')::timestamptz,
         nullif(j->>'first_estimate_sent_on', '')::date,
         nullif(j->>'first_signed_at', '')::timestamptz,
         round(nullif(j->>'first_signed_value', '')::numeric, 2),
         case when jsonb_typeof(j->'child_signings') = 'array' then j->'child_signings' else '[]'::jsonb end
  from jsonb_array_elements(p_jobs) j
  where coalesce(j->>'id', '') <> '';
$$;
revoke all on function app.crm_parse_jobs(jsonb) from public;

create or replace function public.store_crm_jobs(p_connection uuid, p_jobs jsonb, p_report jsonb, p_secret text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_provider public.provider; v_n integer := 0; v_removed integer := 0;
  v_skip boolean;
  v_key text := 'crm-daily:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD');
begin
  select client_id, provider into v_client, v_provider from public.connections where id = p_connection;
  if v_client is null or not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_jobs) <> 'array' or jsonb_array_length(p_jobs) = 0 then
    raise exception 'jobs must be a non-empty array' using errcode = '22023';
  end if;

  -- Safety stop: refuse a sync that would remove more than a quarter of this client's synced leads.
  select count(*) filter (where not exists (select 1 from app.crm_parse_jobs(p_jobs) i where i.external_id = l.external_id)),
         count(*)
    into v_removed, v_n
  from public.leads l where l.client_id = v_client and l.external_source = v_provider::text;
  if v_n >= 20 and v_removed > v_n / 4 then
    raise exception 'sync would remove % of % synced leads; stopped for a person to check', v_removed, v_n
      using errcode = '22023';
  end if;
  v_n := 0; v_removed := 0;

  -- New source names are added so nothing is dropped. With the "skip" setting they start uncounted
  -- until a person accepts them (ADR 0009, rule 4).
  select coalesce((select unlisted_sources = 'skip' from public.client_playbook where client_id = v_client), false)
    into v_skip;
  insert into public.lead_sources (client_id, name, channel, sort_order, counted)
  select distinct v_client, i.source, 'other'::public.lead_channel, 500, not v_skip
  from app.crm_parse_jobs(p_jobs) i
  where not exists (select 1 from public.lead_sources s
                    where s.client_id = v_client and lower(trim(s.name)) = lower(trim(i.source)))
  on conflict do nothing;

  -- New rep names are added automatically.
  insert into public.salespeople (client_id, name, sort_order)
  select distinct v_client, i.sales_rep, 500
  from app.crm_parse_jobs(p_jobs) i
  where i.sales_rep is not null
    and not exists (select 1 from public.salespeople p
                    where p.client_id = v_client and lower(trim(p.name)) = lower(trim(i.sales_rep)))
  on conflict do nothing;

  insert into public.leads (client_id, external_source, external_id, received_at, lead_source_id,
                            contact_name, zip, status, appointment_at, won_at, job_value,
                            crm_number, sales_rep, appointment_set_at, first_estimate_sent_on,
                            first_signed_at, first_signed_value, child_signings)
  select v_client, v_provider::text, i.external_id, i.received_at, s.id,
         i.contact_name, i.zip, i.status, i.appointment_at,
         case when i.status = 'won' then coalesce(i.won_at, i.received_at) end,
         case when i.job_value >= 0 then i.job_value end,
         i.crm_number, i.sales_rep, i.appointment_set_at, i.first_estimate_sent_on,
         i.first_signed_at, case when i.first_signed_value >= 0 then i.first_signed_value end, i.child_signings
  from app.crm_parse_jobs(p_jobs) i
  join public.lead_sources s on s.client_id = v_client and lower(trim(s.name)) = lower(trim(i.source))
  on conflict (client_id, external_source, external_id) do update set
    received_at = excluded.received_at, lead_source_id = excluded.lead_source_id,
    contact_name = excluded.contact_name, zip = excluded.zip, status = excluded.status,
    appointment_at = excluded.appointment_at, won_at = excluded.won_at, job_value = excluded.job_value,
    crm_number = excluded.crm_number, sales_rep = excluded.sales_rep,
    appointment_set_at = excluded.appointment_set_at, first_estimate_sent_on = excluded.first_estimate_sent_on,
    first_signed_at = excluded.first_signed_at, first_signed_value = excluded.first_signed_value,
    child_signings = excluded.child_signings
  where (public.leads.received_at, public.leads.lead_source_id, public.leads.contact_name, public.leads.zip,
         public.leads.status, public.leads.appointment_at, public.leads.won_at, public.leads.job_value,
         public.leads.crm_number, public.leads.sales_rep, public.leads.appointment_set_at,
         public.leads.first_estimate_sent_on, public.leads.first_signed_at, public.leads.first_signed_value,
         public.leads.child_signings)
    is distinct from
        (excluded.received_at, excluded.lead_source_id, excluded.contact_name, excluded.zip,
         excluded.status, excluded.appointment_at, excluded.won_at, excluded.job_value,
         excluded.crm_number, excluded.sales_rep, excluded.appointment_set_at,
         excluded.first_estimate_sent_on, excluded.first_signed_at, excluded.first_signed_value,
         excluded.child_signings);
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
revoke all on function public.store_crm_jobs(uuid, jsonb, jsonb, text) from public;
grant execute on function public.store_crm_jobs(uuid, jsonb, jsonb, text) to anon, authenticated, service_role;

-- The latest CRM sync result for a client (possible splits, uncounted sources), for the views.
create or replace function public.crm_last_sync(p_client uuid)
returns table (finished_at timestamptz, status public.sync_status, report jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_view_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select r.finished_at, r.status, coalesce(r.cursor_after, '{}'::jsonb)
    from public.sync_runs r join public.connections c on c.id = r.connection_id
    where r.client_id = p_client and c.provider = 'jobtread'
    order by r.finished_at desc nulls last limit 1;
end $$;
revoke all on function public.crm_last_sync(uuid) from public;
grant execute on function public.crm_last_sync(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Ad spend history for spend lines linked to ad accounts
-- ---------------------------------------------------------------------------
-- The first day whose ad spend is fully synced. Months before it use the line's typed amount.
alter table public.connections add column ads_history_from date;

-- The scheduler asks how far back to backfill (Jan 1 of the current year), then records what it stored.
create or replace function public.ads_backfill_start(p_connection uuid, p_secret text) returns date
language plpgsql stable security definer set search_path = '' as $$
declare v_provider public.provider; v_from date; v_target date := date_trunc('year', now() at time zone 'utc')::date;
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select provider, ads_history_from into v_provider, v_from from public.connections where id = p_connection;
  if v_provider not in ('google_ads', 'meta_ads') or (v_from is not null and v_from <= v_target) then
    return null;
  end if;
  return v_target;
end $$;

create or replace function public.record_ads_history(p_connection uuid, p_from date, p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.connections set ads_history_from = least(coalesce(ads_history_from, p_from), p_from)
  where id = p_connection and provider in ('google_ads', 'meta_ads');
end $$;
revoke all on function public.ads_backfill_start(uuid, text), public.record_ads_history(uuid, date, text) from public;
grant execute on function public.ads_backfill_start(uuid, text), public.record_ads_history(uuid, date, text)
  to anon, authenticated, service_role;

create or replace function public.ad_history_start(p_client uuid)
returns table (connection_id uuid, first_day date)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_see_financials(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.ads_history_from from public.connections c
    where c.client_id = p_client and c.provider in ('google_ads', 'meta_ads') and c.ads_history_from is not null;
end $$;
revoke all on function public.ad_history_start(uuid) from public;
grant execute on function public.ad_history_start(uuid) to authenticated, service_role;

-- Team list: who has the financials switch on (staff only).
create or replace function public.member_financials(p_client uuid)
returns table (membership_id uuid, user_id uuid, can_see_financials boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query select m.id, m.user_id, m.can_see_financials from public.memberships m where m.client_id = p_client;
end $$;
revoke all on function public.member_financials(uuid) from public;
grant execute on function public.member_financials(uuid) to authenticated, service_role;
