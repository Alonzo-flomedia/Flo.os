-- Self-service Google connections (Search Console, GA4) for the SEO module.
-- Decision (Alonzo, 2026-12-18): client members may connect their own Google accounts,
-- read-only. See docs/decisions/0002-self-service-google-connections.md.
--
-- Refresh tokens are encrypted by the console (AES-256-GCM, key held only in the server
-- environment) and stored here as ciphertext. No role but service_role can read this
-- table directly; members reach their own tenant's ciphertext only through the checked
-- functions below, and it is useless without the server-side key.

create table public.connection_credentials (
  connection_id uuid primary key references public.connections (id) on delete cascade,
  ciphertext    text not null check (ciphertext like 'v1:%'),
  account_email text,
  scopes        text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger connection_credentials_touch before update on public.connection_credentials
  for each row execute function app.touch_updated_at();

alter table public.connection_credentials enable row level security;
revoke all on public.connection_credentials from anon, authenticated;
grant all on public.connection_credentials to service_role;

-- Client owners now see their own tenant's connections (status only; secret_ref stays
-- withheld by column privilege). Sync runs remain staff-only.
drop policy connections_select on public.connections;
create policy connections_select on public.connections
  for select to authenticated using (app.can_view_client(client_id));

-- ---------------------------------------------------------------------------
-- Checked entry points (exposed to the console through PostgREST RPC).
-- ---------------------------------------------------------------------------

-- Store or replace a Google token for (client, provider). Leaves the connection
-- 'pending' until an account (site / property) is chosen.
create or replace function public.connect_oauth(
  p_client uuid, p_provider public.provider, p_ciphertext text,
  p_account_email text, p_scopes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.can_view_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('search_console', 'ga4') then
    raise exception 'provider % cannot be connected here', p_provider using errcode = '22023';
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = p_provider
  order by created_at limit 1
  for update;

  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (p_client, p_provider, 'unselected', 'pending')
    returning id into v_id;
  else
    update public.connections
    set status = 'pending', external_account_id = 'unselected', last_error = null
    where id = v_id;
  end if;

  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, p_ciphertext, p_account_email, p_scopes)
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = excluded.account_email,
        scopes = excluded.scopes;
  return v_id;
end $$;

-- Choose which site / property the connection reads.
create or replace function public.select_connection_account(p_connection uuid, p_account text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select c.client_id into v_client from public.connections c
  join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or length(trim(p_account)) = 0 or p_account = 'unselected' then
    raise exception 'account required' using errcode = '22023';
  end if;
  update public.connections
  set external_account_id = p_account, status = 'active', last_error = null
  where id = p_connection;
end $$;

-- Ciphertext for the server to decrypt. Same tenant check as everything else.
create or replace function public.connection_ciphertext(p_connection uuid)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid; v_ct text;
begin
  select c.client_id, k.ciphertext into v_client, v_ct
  from public.connections c join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return v_ct;
end $$;

-- Record the outcome of a live read (shows on the Integrations page).
create or replace function public.mark_connection_checked(p_connection uuid, p_error text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  select client_id into v_client from public.connections where id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.connections
  set last_synced_at = case when p_error is null then now() else last_synced_at end,
      last_error = left(p_error, 500),
      status = case when p_error is null then status else 'error' end
  where id = p_connection;
end $$;

-- Remove the stored token. Returns the ciphertext so the server can revoke it at Google.
create or replace function public.disconnect_connection(p_connection uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_ct text;
begin
  select c.client_id, k.ciphertext into v_client, v_ct
  from public.connections c left join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.connection_credentials where connection_id = p_connection;
  update public.connections set status = 'disabled', last_error = null where id = p_connection;
  return v_ct;
end $$;

revoke all on function
  public.connect_oauth(uuid, public.provider, text, text, text),
  public.select_connection_account(uuid, text),
  public.connection_ciphertext(uuid),
  public.mark_connection_checked(uuid, text),
  public.disconnect_connection(uuid)
from public, anon;
grant execute on function
  public.connect_oauth(uuid, public.provider, text, text, text),
  public.select_connection_account(uuid, text),
  public.connection_ciphertext(uuid),
  public.mark_connection_checked(uuid, text),
  public.disconnect_connection(uuid)
to authenticated, service_role;
