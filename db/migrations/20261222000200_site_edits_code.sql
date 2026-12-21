-- Website fixes, phase 2: code. See docs/decisions/0008-site-edits.md.
--
--   * A fix may now change the site's code (src/, public/, scripts/, index.html, package.json,
--     vite.config.js), not only page text, and may create a new file.
--   * Still out of reach whatever is approved: server functions, data models and workflows
--     (base44/), the API client (src/api/), and any file about sign-in, admin, secrets, tokens,
--     payments, lead forms, conversion tracking or attribution. A mistake there breaks leads or
--     ad tracking silently, so those stay manual.
--   * The console runs the site's build in Base44's workspace after every change; if the build
--     fails, the change is put back and the fix fails with the build's error.

alter table public.site_edits drop constraint if exists site_edits_file_path_check;
alter table public.site_edits add constraint site_edits_file_path_check check (
  length(file_path) <= 300
  and file_path !~ '\.\.'
  and file_path !~ '//'
  and file_path ~ '^(src/[A-Za-z0-9_./-]+|public/[A-Za-z0-9_./-]+|scripts/[A-Za-z0-9_.-]+|index\.html|package\.json|vite\.config\.js)$'
  and file_path !~ '^src/api/'
  and file_path !~* '(auth|login|logout|mfa|oauth|password|register|admin|secret|token|payment|checkout|conversion|attribution|leadform|leadguard|quoteform|chatwidget|\.env)'
);

-- 'edit': exact text replacements in an existing file. 'create': a new file (the one "edit"
-- holds its whole content in new_text); undoing it deletes the file again.
alter table public.site_edits add column kind text not null default 'edit' check (kind in ('edit', 'create'));

create or replace function app.check_site_edits() returns trigger
language plpgsql set search_path = '' as $$
declare e jsonb;
begin
  if new.kind = 'create' then
    e := new.edits -> 0;
    if jsonb_array_length(new.edits) <> 1 or jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'new_text') <> 'string' or length(e ->> 'new_text') = 0
       or length(e ->> 'new_text') > 200000
       or (select count(*) from jsonb_object_keys(e)) <> 1 then
      raise exception 'a new file is one edit holding only its non-empty new_text' using errcode = '22023';
    end if;
    return new;
  end if;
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
drop trigger if exists site_edits_check on public.site_edits;
create trigger site_edits_check before insert or update of edits, kind on public.site_edits
  for each row execute function app.check_site_edits();

-- Drafting, now with a kind. The old six-argument form stays callable for text fixes.
create or replace function app.draft_site_edit(
  p_client_slug text, p_title text, p_reason text, p_page_url text, p_file_path text, p_edits jsonb,
  p_proposed_by text default 'claude', p_kind text default 'edit'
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
  insert into public.site_edits (client_id, connection_id, title, reason, page_url, file_path, edits, proposed_by, kind)
  values (v_client, v_conn, trim(p_title), nullif(trim(p_reason), ''), nullif(trim(p_page_url), ''),
          trim(p_file_path), p_edits, p_proposed_by, p_kind)
  returning id into v_id;
  return v_id;
end $$;
drop function if exists app.draft_site_edit(text, text, text, text, text, jsonb, text);
revoke all on function app.draft_site_edit(text, text, text, text, text, jsonb, text, text) from public;

-- decide_site_edit now also returns the kind.
drop function if exists public.decide_site_edit(bigint, text);
create function public.decide_site_edit(p_edit bigint, p_action text)
returns table (id bigint, client_id uuid, connection_id uuid, status text, file_path text,
               edits jsonb, title text, checkpoint_after text, was_published boolean, kind text)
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
    update public.site_edits e
    set status = case when r.status = 'applying' then 'failed' else r.prev_status end,
        error = 'Interrupted before FLO.OS heard back from Base44. Check the site in Base44 before trying again.'
    where e.id = r.id;
  else
    raise exception 'fix % is %; it can''t be %', r.id, r.status, p_action using errcode = '55000';
  end if;

  return query select e.id, e.client_id, e.connection_id, e.status, e.file_path, e.edits, e.title,
                      e.checkpoint_after, r.status = 'published', e.kind
               from public.site_edits e where e.id = r.id;
end $$;
revoke all on function public.decide_site_edit(bigint, text) from public;
grant execute on function public.decide_site_edit(bigint, text) to authenticated;
