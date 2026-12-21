-- Website fixes, phase 3: Base44 SEO settings. See docs/decisions/0008-site-edits.md.
--
-- A fix of kind 'seo' changes one title or description in Base44's SEO settings: the home page's
-- (home_title / home_description) or one page type's (pages.<Name>.title / .description). Its
-- file_path names the setting ('seo:home_title', 'seo:pages.Blog.title'); its one edit holds the
-- value it expects now (old_text, '' when unset) and the new value. Base44 applies settings to the
-- live site straight away (there is no draft or publish for them), so an approved SEO fix goes
-- from applying to published. Undo puts the old value back ('' returns to Base44's default).

alter table public.site_edits drop constraint if exists site_edits_kind_check;
alter table public.site_edits add constraint site_edits_kind_check check (kind in ('edit', 'create', 'seo'));

alter table public.site_edits drop constraint if exists site_edits_file_path_check;
alter table public.site_edits add constraint site_edits_file_path_check check (
  length(file_path) <= 300
  and file_path !~* '(auth|login|logout|mfa|oauth|password|register|admin|secret|token|payment|checkout|conversion|attribution|leadform|leadguard|quoteform|chatwidget|\.env)'
  and (
    (kind = 'seo' and file_path ~ '^seo:(home_title|home_description|pages\.[A-Za-z][A-Za-z0-9_]{0,59}\.(title|description))$')
    or (kind <> 'seo'
      and file_path !~ '\.\.'
      and file_path !~ '//'
      and file_path ~ '^(src/[A-Za-z0-9_./-]+|public/[A-Za-z0-9_./-]+|scripts/[A-Za-z0-9_.-]+|index\.html|package\.json|vite\.config\.js)$'
      and file_path !~ '^src/api/')
  )
);

create or replace function app.check_site_edits() returns trigger
language plpgsql set search_path = '' as $$
declare e jsonb;
begin
  if new.kind = 'seo' then
    e := new.edits -> 0;
    if jsonb_array_length(new.edits) <> 1 or jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'old_text') <> 'string' or jsonb_typeof(e -> 'new_text') <> 'string'
       or length(e ->> 'new_text') = 0 or length(e ->> 'new_text') > 300 or length(e ->> 'old_text') > 300
       or e ->> 'old_text' = e ->> 'new_text'
       or (select count(*) from jsonb_object_keys(e)) <> 2 then
      raise exception 'an SEO fix is one edit: the current value (old_text, may be empty) and a different new value of up to 300 characters'
        using errcode = '22023';
    end if;
    return new;
  end if;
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

-- An approved SEO fix is live as soon as Base44 saves it.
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

  if r.status = 'applying' and r.kind = 'seo' then
    v_next := 'published';
    update public.site_edits e set status = v_next, applied_at = now(), published_by = r.approved_by,
      published_at = now(), diff = left(p_diff, 200000), error = null
    where e.id = r.id;
  elsif r.status = 'applying' then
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
    -- Undoing a live code fix republishes the site, which takes other applied fixes live with it.
    if p_deployed then
      update public.site_edits e set status = 'published', published_by = p_user, published_at = now()
      where e.connection_id = r.connection_id and e.status = 'applied';
    end if;
  end if;
  return v_next;
end $$;
