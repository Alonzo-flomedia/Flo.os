-- Per-client flexibility ("different on the surface, the same underneath"):
--   * lead_sources  : each client names its own sources (J&E, Hardie Alliance, Angi...), each
--                     mapped to one shared channel so clients stay comparable.
--   * client_playbook: the client's stage names, which stages they use, counting rules and their
--                     goals / tactics in their own words (context for the AI, later).
--   * client_goals  : numeric targets per month / quarter / year, overall, per channel or per source.
-- Staff (operators, admins) configure; everyone on the client can read.

create type public.lead_channel as enum (
  'paid_search', 'paid_social', 'local_services', 'seo_organic', 'maps_profile', 'marketplace',
  'partner_program', 'referral', 'repeat_customer', 'website_direct', 'direct_call',
  'print_signs', 'tv_radio', 'events', 'other');

-- ---------------------------------------------------------------------------
-- Lead sources
-- ---------------------------------------------------------------------------
create table public.lead_sources (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references public.clients (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 60),
  channel    public.lead_channel not null default 'other',
  is_paid    boolean not null default false,
  watch      boolean not null default false,
  active     boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  unique (id, client_id)
);
create unique index lead_sources_name_uniq on public.lead_sources (client_id, lower(trim(name)));

alter table public.lead_sources enable row level security;
revoke all on public.lead_sources from anon, authenticated;
grant select, insert, update, delete on public.lead_sources to authenticated;
grant all on public.lead_sources to service_role;
create policy lead_sources_select on public.lead_sources for select to authenticated
  using (app.can_view_client(client_id));
create policy lead_sources_insert on public.lead_sources for insert to authenticated
  with check (app.can_operate_client(client_id));
create policy lead_sources_update on public.lead_sources for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy lead_sources_delete on public.lead_sources for delete to authenticated
  using (app.can_operate_client(client_id));

create or replace function app.lead_sources_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.client_id <> old.client_id then
    raise exception 'a lead source cannot move between clients' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger lead_sources_guard before update on public.lead_sources
  for each row execute function app.lead_sources_guard();

-- ---------------------------------------------------------------------------
-- Playbook (one row per client)
-- ---------------------------------------------------------------------------
create type public.close_rate_basis as enum ('leads', 'appointments');
create type public.win_definition as enum ('status', 'signed_contract');

create table public.client_playbook (
  client_id          uuid primary key references public.clients (id) on delete cascade,
  stage_labels       jsonb not null default '{}'::jsonb,
  hidden_stages      public.lead_status[] not null default '{}',
  close_rate_basis   public.close_rate_basis not null default 'leads',
  spam_counts        boolean not null default false,
  week_starts_on     smallint not null default 0 check (week_starts_on in (0, 1)),
  win_definition     public.win_definition not null default 'status',
  business_goals     text not null default '' check (length(business_goals) <= 4000),
  marketing_notes    text not null default '' check (length(marketing_notes) <= 4000),
  updated_at         timestamptz not null default now(),
  check (jsonb_typeof(stage_labels) = 'object'),
  check (not ('new' = any (hidden_stages)) and not ('won' = any (hidden_stages)))
);

create or replace function app.playbook_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb;
begin
  for k, v in select * from jsonb_each(new.stage_labels) loop
    if k not in (select unnest(enum_range(null::public.lead_status))::text) then
      raise exception 'unknown stage %', k using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'string' or length(trim(v #>> '{}')) not between 1 and 40 then
      raise exception 'stage names must be 1-40 characters' using errcode = '22023';
    end if;
  end loop;
  new.updated_at := now();
  return new;
end $$;
create trigger playbook_validate before insert or update on public.client_playbook
  for each row execute function app.playbook_validate();

alter table public.client_playbook enable row level security;
revoke all on public.client_playbook from anon, authenticated;
grant select, update on public.client_playbook to authenticated;
grant all on public.client_playbook to service_role;
create policy client_playbook_select on public.client_playbook for select to authenticated
  using (app.can_view_client(client_id));
create policy client_playbook_update on public.client_playbook for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- Goals
-- ---------------------------------------------------------------------------
create type public.goal_metric as enum ('leads', 'appointments', 'won', 'revenue', 'close_rate');
create type public.goal_period as enum ('month', 'quarter', 'year');

create table public.client_goals (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients (id) on delete cascade,
  metric         public.goal_metric not null,
  period         public.goal_period not null default 'month',
  target         numeric(14, 2) not null check (target > 0),
  channel        public.lead_channel,
  lead_source_id uuid,
  note           text check (note is null or length(note) <= 200),
  created_at     timestamptz not null default now(),
  foreign key (lead_source_id, client_id) references public.lead_sources (id, client_id) on delete cascade,
  check (channel is null or lead_source_id is null),
  check (metric <> 'close_rate' or target <= 100)
);
create index client_goals_client_idx on public.client_goals (client_id);

alter table public.client_goals enable row level security;
revoke all on public.client_goals from anon, authenticated;
grant select, insert, update, delete on public.client_goals to authenticated;
grant all on public.client_goals to service_role;
create policy client_goals_select on public.client_goals for select to authenticated
  using (app.can_view_client(client_id));
create policy client_goals_insert on public.client_goals for insert to authenticated
  with check (app.can_operate_client(client_id));
create policy client_goals_update on public.client_goals for update to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
create policy client_goals_delete on public.client_goals for delete to authenticated
  using (app.can_operate_client(client_id));

-- ---------------------------------------------------------------------------
-- Seed every client (existing now, new ones automatically)
-- ---------------------------------------------------------------------------
-- Starter set for a new client; staff rename, add and switch off from there.
create or replace function app.seed_client_defaults(p_client uuid) returns void
language sql security definer set search_path = '' as $$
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
$$;

create or replace function app.clients_seed_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.seed_client_defaults(new.id);
  return null;
end $$;
create trigger clients_seed_defaults after insert on public.clients
  for each row execute function app.clients_seed_defaults();

select app.seed_client_defaults(id) from public.clients;

-- ---------------------------------------------------------------------------
-- Leads point at the client's own source (replaces the fixed list)
-- ---------------------------------------------------------------------------
alter table public.leads add column lead_source_id uuid;

update public.leads l set lead_source_id = s.id
from public.lead_sources s
where s.client_id = l.client_id and s.name = case l.source
  when 'google_ads' then 'Google Ads'
  when 'google_organic' then 'Google search (organic)'
  when 'google_maps' then 'Google Business Profile'
  when 'meta_ads' then 'Facebook / Instagram ads'
  when 'referral' then 'Referral'
  when 'website' then 'Website form'
  when 'phone' then 'Phone call'
  when 'repeat_customer' then 'Repeat customer'
  else 'Other' end;

alter table public.leads
  alter column lead_source_id set not null,
  add constraint leads_lead_source_fk foreign key (lead_source_id, client_id)
    references public.lead_sources (id, client_id),  -- no action: in-use sources can't be deleted
  drop column source;
create index leads_source_idx on public.leads (client_id, lead_source_id);
