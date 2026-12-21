-- Client notes: short working notes Flo Media staff keep on a client's Overview page
-- (parked work, open questions, things to check later). Staff only: client owners never see them.

create table public.client_notes (
  id          bigint generated always as identity primary key,
  client_id   uuid not null references public.clients (id) on delete cascade,
  title       text not null check (length(trim(title)) between 1 and 200),
  details     text not null default '' check (length(details) <= 4000),
  status      text not null default 'open' check (status in ('open', 'done')),
  created_by  uuid references auth.users (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  done_by     uuid references auth.users (id) on delete set null,
  done_at     timestamptz,
  updated_at  timestamptz not null default now()
);
create index client_notes_client_idx on public.client_notes (client_id, status, created_at desc);
create trigger client_notes_touch before update on public.client_notes
  for each row execute function app.touch_updated_at();

alter table public.client_notes enable row level security;
revoke all on public.client_notes from anon, authenticated;
grant select, insert, update on public.client_notes to authenticated;
grant all on public.client_notes to service_role;
create policy client_notes_staff on public.client_notes for all to authenticated
  using (app.can_operate_client(client_id)) with check (app.can_operate_client(client_id));
