-- Website fixes through Base44, each one approved by a person. See docs/decisions/0008-site-edits.md.
--
--   * A Base44 app is connected with a personal access token limited to that one app, like the
--     CRM and CallRail keys: staff only, encrypted by the console, ciphertext in
--     connection_credentials. external_account_id = the Base44 app id.
--   * site_edits is the list of proposed fixes. Each is a set of exact text replacements in one
--     file of the site. Nothing reaches the site until staff approve it, and nothing goes live
--     until staff publish it. Every step is recorded with who did it and when.
--   * Fixes are drafted by app.draft_site_edit(), which only the database owner can run (the SQL
--     editor today; a drafting job later). The console can't create them.
--   * Only page content may change: files under src/pages, src/components, src/data, public/,
--     and index.html. Sign-in, server code, data models and settings are out of reach.

alter type public.provider add value if not exists 'base44';

-- ---------------------------------------------------------------------------
-- 1. Key connections: JobTread, CallRail and Base44
-- ---------------------------------------------------------------------------
create or replace function public.connect_api_key(
  p_client uuid, p_provider public.provider, p_account text, p_ciphertext text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_old text;
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider::text not in ('jobtread', 'callrail', 'base44') then
    raise exception 'provider % cannot be connected with a key', p_provider using errcode = '22023';
  end if;
  if p_account is null or length(trim(p_account)) = 0 then
    raise exception 'account required' using errcode = '22023';
  end if;

  select id, external_account_id into v_id, v_old from public.connections
  where client_id = p_client and provider = p_provider
  order by created_at limit 1
  for update;

  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (p_client, p_provider, trim(p_account), 'active')
    returning id into v_id;
  else
    update public.connections
    set external_account_id = trim(p_account), status = 'active', last_error = null, secret_ref = null
    where id = v_id;
    -- Calls belong to the CallRail company they came from: a different company starts clean.
    if p_provider::text = 'callrail' and v_old is distinct from trim(p_account) then
      delete from public.calls where connection_id = v_id;
    end if;
    -- Fixes are written for one site: open ones for a different app are withdrawn.
    if p_provider::text = 'base44' and v_old is distinct from trim(p_account) then
      update public.site_edits
      set status = 'rejected', error = 'Withdrawn: a different Base44 app was connected.'
      where connection_id = v_id and status = 'proposed';
    end if;
  end if;

  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, null, 'api_key')
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = null, scopes = excluded.scopes;

  if p_provider::text = 'jobtread' then
    insert into public.crm_settings (client_id) values (p_client) on conflict do nothing;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Proposed fixes
-- ---------------------------------------------------------------------------
-- Status flow (transient states in brackets are held only while FLO.OS talks to Base44):
--   proposed -> [applying] -> applied -> [publishing] -> published   (publishing is site-wide)
--   proposed -> rejected            applied | published -> [undoing] -> undone
--   [applying] fails -> failed      other failures return to the status before the step
create table public.site_edits (
  id                 bigint generated always as identity primary key,
  client_id          uuid not null,
  connection_id      uuid not null,
  title              text not null check (length(title) between 3 and 200),
  reason             text check (length(reason) <= 4000),
  page_url           text check (length(page_url) <= 500),
  file_path          text not null check (
    length(file_path) <= 300
    and file_path !~ '\.\.'
    and file_path ~ '^(src/(pages|components|data)/[A-Za-z0-9_./-]+|public/[A-Za-z0-9_.-]+|index\.html)$'
    and file_path !~* '(auth|login|logout|mfa|oauth|password|register|admin|secret|token)'
  ),
  edits              jsonb not null check (
    jsonb_typeof(edits) = 'array' and jsonb_array_length(edits) between 1 and 50
  ),
  status             text not null default 'proposed' check (status in (
    'proposed', 'rejected', 'applying', 'applied', 'publishing', 'published', 'undoing', 'undone', 'failed'
  )),
  prev_status        text,
  proposed_by        text not null default 'claude' check (length(proposed_by) between 1 and 80),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  approved_by        uuid references auth.users (id) on delete set null,
  approved_at        timestamptz,
  rejected_by        uuid references auth.users (id) on delete set null,
  rejected_at        timestamptz,
  applied_at         timestamptz,
  published_by       uuid references auth.users (id) on delete set null,
  published_at       timestamptz,
  undone_by          uuid references auth.users (id) on delete set null,
  undone_at          timestamptz,
  checkpoint_before  text check (length(checkpoint_before) <= 64),
  checkpoint_after   text check (length(checkpoint_after) <= 64),
  checkpoint_undo    text check (length(checkpoint_undo) <= 64),
  diff               text check (length(diff) <= 200000),
  error              text check (length(error) <= 2000),
  foreign key (connection_id, client_id) references public.connections (id, client_id) on delete cascade
);
create index site_edits_client_idx on public.site_edits (client_id, id desc);
create trigger site_edits_touch before update on public.site_edits
  for each row execute function app.touch_updated_at();

-- Every edit is {"old_text": "...", "new_text": "..."}: both non-empty and different, so an undo
-- can always find the new text again and put the old text back.
create or replace function app.check_site_edits() returns trigger
language plpgsql set search_path = '' as $$
declare e jsonb;
begin
  for e in select * from jsonb_array_elements(new.edits) loop
    if jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'old_text') <> 'string' or jsonb_typeof(e -> 'new_text') <> 'string'
       or length(e ->> 'old_text') = 0 or length(e ->> 'new_text') = 0
       or length(e ->> 'old_text') > 20000 or length(e ->> 'new_text') > 20000
       or e ->> 'old_text' = e ->> 'new_text'
       or (select count(*) from jsonb_object_keys(e)) <> 2 then
      raise exception 'each edit needs a non-empty old_text and a different, non-empty new_text'
        using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;
create trigger site_edits_check before insert or update of edits on public.site_edits
  for each row execute function app.check_site_edits();

alter table public.site_edits enable row level security;
revoke all on public.site_edits from anon, authenticated;
grant select on public.site_edits to authenticated;
grant all on public.site_edits to service_role;
-- Website editing is Flo Media staff work: only operators and Flo admins see the list.
create policy site_edits_select on public.site_edits for select to authenticated
  using (app.can_operate_client(client_id));

-- Drafting a fix. Not granted to any API role: only the database owner can run it.
create or replace function app.draft_site_edit(
  p_client_slug text, p_title text, p_reason text, p_page_url text, p_file_path text, p_edits jsonb,
  p_proposed_by text default 'claude'
) returns bigint
language plpgsql set search_path = '' as $$
declare v_client uuid; v_conn uuid; v_id bigint;
begin
  select id into v_client from public.clients where slug = p_client_slug;
  if v_client is null then raise exception 'no client %', p_client_slug using errcode = '22023'; end if;
  select id into v_conn from public.connections
  where client_id = v_client and provider::text = 'base44' and status = 'active'
  order by created_at limit 1;
  if v_conn is null then
    raise exception 'client % has no active Base44 connection', p_client_slug using errcode = '22023';
  end if;
  insert into public.site_edits (client_id, connection_id, title, reason, page_url, file_path, edits, proposed_by)
  values (v_client, v_conn, trim(p_title), nullif(trim(p_reason), ''), nullif(trim(p_page_url), ''),
          trim(p_file_path), p_edits, p_proposed_by)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function app.draft_site_edit(text, text, text, text, text, jsonb, text) from public;

-- ---------------------------------------------------------------------------
-- 3. Staff decisions: approve, reject, publish, undo
-- ---------------------------------------------------------------------------
-- Publishing is for the whole site (Base44 publishes the editor's whole version), so it is
-- publish_site_edits() below, not a per-fix action here.
-- Moves a fix into its next step and returns what the console needs to carry it out. The row
-- lock and the status check make a double click or a second tab harmless.
create or replace function public.decide_site_edit(p_edit bigint, p_action text)
returns table (id bigint, client_id uuid, connection_id uuid, status text, file_path text,
               edits jsonb, title text, checkpoint_after text, was_published boolean)
language plpgsql security definer set search_path = '' as $$
declare r public.site_edits;
begin
  select * into r from public.site_edits e where e.id = p_edit for update;
  if r.id is null or not app.can_operate_client(r.client_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if p_action in ('approve', 'undo') and exists (
       select 1 from public.site_edits e where e.client_id = r.client_id and e.id <> r.id
       and e.status in ('applying', 'publishing', 'undoing')) then
    raise exception 'another website step is still running' using errcode = '55000';
  end if;

  if p_action = 'reject' and r.status = 'proposed' then
    update public.site_edits e set status = 'rejected', rejected_by = auth.uid(), rejected_at = now(), error = null
    where e.id = r.id;
  elsif p_action = 'approve' and r.status = 'proposed' then
    update public.site_edits e set status = 'applying', prev_status = r.status,
      approved_by = auth.uid(), approved_at = now(), error = null
    where e.id = r.id;
  elsif p_action = 'undo' and r.status in ('applied', 'published') then
    update public.site_edits e set status = 'undoing', prev_status = r.status, error = null
    where e.id = r.id;
  elsif p_action = 'reset' and r.status in ('applying', 'publishing', 'undoing')
        and r.updated_at < now() - interval '10 minutes' then
    -- A step that never reported back (the server stopped mid-way). Base44's version history
    -- shows what, if anything, landed; the fix returns to where it was before the step.
    update public.site_edits e
    set status = case when r.status = 'applying' then 'failed' else r.prev_status end,
        error = 'Interrupted before FLO.OS heard back from Base44. Check the site in Base44 before trying again.'
    where e.id = r.id;
  else
    raise exception 'fix % is %; it can''t be %', r.id, r.status, p_action using errcode = '55000';
  end if;

  return query select e.id, e.client_id, e.connection_id, e.status, e.file_path, e.edits, e.title,
                      e.checkpoint_after, r.status = 'published'
               from public.site_edits e where e.id = r.id;
end $$;

-- Starts publishing: every applied fix of the client's site goes live together. Returns the ids.
create or replace function public.publish_site_edits(p_client uuid)
returns table (id bigint, connection_id uuid)
language plpgsql security definer set search_path = '' as $$
declare v_ids bigint[];
begin
  if not app.can_operate_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform 1 from public.site_edits e where e.client_id = p_client and e.status = 'applied' for update;
  if exists (select 1 from public.site_edits e where e.client_id = p_client
             and e.status in ('applying', 'publishing', 'undoing')) then
    raise exception 'another website step is still running' using errcode = '55000';
  end if;
  with u as (
    update public.site_edits e set status = 'publishing', prev_status = 'applied', error = null
    where e.client_id = p_client and e.status = 'applied'
    returning e.id
  ) select array_agg(u.id) into v_ids from u;
  return query select e.id, e.connection_id from public.site_edits e
    where e.id = any (coalesce(v_ids, '{}')) order by e.id;
end $$;

-- Records the outcome of a step the console carried out with Base44 (scheduler secret only).
create or replace function public.record_site_edit(
  p_secret text, p_edit bigint, p_ok boolean, p_user uuid default null,
  p_checkpoint text default null, p_checkpoint_before text default null,
  p_diff text default null, p_error text default null, p_deployed boolean default false
) returns text
language plpgsql security definer set search_path = '' as $$
declare r public.site_edits; v_next text;
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into r from public.site_edits e where e.id = p_edit for update;
  if r.id is null or r.status not in ('applying', 'publishing', 'undoing') then
    raise exception 'fix % is not waiting on Base44', p_edit using errcode = '55000';
  end if;

  if not p_ok then
    v_next := case when r.status = 'applying' then 'failed' else r.prev_status end;
    update public.site_edits e set status = v_next, error = left(coalesce(p_error, 'Base44 step failed'), 2000),
      checkpoint_before = coalesce(p_checkpoint_before, e.checkpoint_before)
    where e.id = r.id;
    return v_next;
  end if;

  if r.status = 'applying' then
    v_next := 'applied';
    update public.site_edits e set status = v_next, applied_at = now(), checkpoint_before = p_checkpoint_before,
      checkpoint_after = p_checkpoint, diff = left(p_diff, 200000), error = null
    where e.id = r.id;
  elsif r.status = 'publishing' then
    v_next := 'published';
    update public.site_edits e set status = v_next, published_by = p_user, published_at = now(), error = null
    where e.id = r.id;
  else
    v_next := 'undone';
    update public.site_edits e set status = v_next, undone_by = p_user, undone_at = now(),
      checkpoint_undo = p_checkpoint, error = null
    where e.id = r.id;
    -- Undoing a live fix republishes the site, which takes other applied fixes live with it.
    if p_deployed then
      update public.site_edits e set status = 'published', published_by = p_user, published_at = now()
      where e.connection_id = r.connection_id and e.status = 'applied';
    end if;
  end if;
  return v_next;
end $$;

-- The Base44 app and key for one connection (scheduler secret only).
create or replace function public.scheduler_base44_target(p_secret text, p_connection uuid)
returns table (connection_id uuid, client_id uuid, app_id text, ciphertext text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.scheduler_ok(p_secret) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id, c.client_id, c.external_account_id, k.ciphertext
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.id = p_connection and c.provider::text = 'base44' and c.status = 'active';
end $$;

revoke all on function public.decide_site_edit(bigint, text), public.publish_site_edits(uuid),
  public.record_site_edit(text, bigint, boolean, uuid, text, text, text, text, boolean),
  public.scheduler_base44_target(text, uuid) from public;
grant execute on function public.decide_site_edit(bigint, text), public.publish_site_edits(uuid) to authenticated;
grant execute on function public.record_site_edit(text, bigint, boolean, uuid, text, text, text, text, boolean),
  public.scheduler_base44_target(text, uuid) to anon, authenticated, service_role;
