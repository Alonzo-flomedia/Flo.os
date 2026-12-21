-- Several Google Ads accounts per client, each its own connection (and its own report).
-- One Google login serves them all: every account's connection holds a copy of the same token.
-- Account ids compare by customer id (the part before ":manager id").

-- Sign-in for Google Ads: if accounts are already connected with this same Google login (same
-- email), refresh the token on those; otherwise start (or reuse) the one pending connection that
-- waits for an account choice, so a second login adds accounts instead of replacing the first.
create or replace function public.connect_oauth(
  p_client uuid, p_provider public.provider, p_ciphertext text,
  p_account_email text, p_scopes text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_same uuid[];
begin
  if not app.can_view_client(p_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_provider not in ('search_console', 'ga4', 'google_ads') then
    raise exception 'provider % cannot be connected here', p_provider using errcode = '22023';
  end if;

  if p_provider = 'google_ads' then
    select array_agg(c.id order by c.created_at) into v_same
    from public.connections c join public.connection_credentials k on k.connection_id = c.id
    where c.client_id = p_client and c.provider = 'google_ads' and c.status <> 'disabled'
      and c.external_account_id <> 'unselected' and k.account_email = p_account_email;
    if v_same is not null then
      update public.connection_credentials
      set ciphertext = p_ciphertext, scopes = p_scopes
      where connection_id = any (v_same);
      update public.connections set last_error = null,
        status = case when status = 'error' then 'active' else status end
      where id = any (v_same);
      return v_same[1];
    end if;
  end if;

  select id into v_id from public.connections
  where client_id = p_client and provider = p_provider
    -- a disconnected ad account keeps its own row (and id); a new login starts a fresh one
    and (p_provider <> 'google_ads' or external_account_id = 'unselected')
  order by (external_account_id = 'unselected') desc, created_at limit 1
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

create or replace function app.ads_account_taken(p_client uuid, p_account text, p_except uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.connections c
    where c.client_id = p_client and c.provider = 'google_ads' and c.status <> 'disabled'
      and c.id is distinct from p_except
      and split_part(c.external_account_id, ':', 1) = split_part(p_account, ':', 1));
$$;
revoke all on function app.ads_account_taken(uuid, text, uuid) from public;

create or replace function public.select_connection_account(p_connection uuid, p_account text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_provider public.provider;
begin
  select c.client_id, c.provider into v_client, v_provider from public.connections c
  join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection;
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or length(trim(p_account)) = 0 or p_account = 'unselected' then
    raise exception 'account required' using errcode = '22023';
  end if;
  if v_provider = 'google_ads' then
    if p_account !~ '^[0-9]{10}(:[0-9]{10})?$' then
      raise exception 'not a Google Ads account id' using errcode = '22023';
    end if;
    if app.ads_account_taken(v_client, p_account, p_connection) then
      raise exception 'that ad account is already connected' using errcode = '23505';
    end if;
    -- A previously disconnected copy of this account would collide on the unique key: drop it
    -- (its stored history goes with it, as on any disconnect-and-reconnect of a new choice).
    delete from public.connections
    where client_id = v_client and provider = 'google_ads' and status = 'disabled'
      and external_account_id = p_account and id <> p_connection;
  end if;
  update public.connections
  set external_account_id = p_account, status = 'active', last_error = null
  where id = p_connection;
end $$;

-- Add another ad account using the Google login of an existing Google Ads connection.
create or replace function public.add_google_ads_account(p_connection uuid, p_account text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_ct text; v_email text; v_scopes text; v_id uuid;
begin
  select c.client_id, k.ciphertext, k.account_email, k.scopes into v_client, v_ct, v_email, v_scopes
  from public.connections c join public.connection_credentials k on k.connection_id = c.id
  where c.id = p_connection and c.provider = 'google_ads' and c.status <> 'disabled';
  if v_client is null or not app.can_view_client(v_client) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_account is null or p_account !~ '^[0-9]{10}(:[0-9]{10})?$' then
    raise exception 'not a Google Ads account id' using errcode = '22023';
  end if;
  if app.ads_account_taken(v_client, p_account, null) then
    raise exception 'that ad account is already connected' using errcode = '23505';
  end if;

  select id into v_id from public.connections
  where client_id = v_client and provider = 'google_ads' and external_account_id = p_account;
  if v_id is null then
    insert into public.connections (client_id, provider, external_account_id, status)
    values (v_client, 'google_ads', p_account, 'active') returning id into v_id;
  else -- reconnecting a disconnected account keeps its stored history
    update public.connections set status = 'active', last_error = null where id = v_id;
  end if;
  insert into public.connection_credentials (connection_id, ciphertext, account_email, scopes)
  values (v_id, v_ct, v_email, v_scopes)
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, account_email = excluded.account_email, scopes = excluded.scopes;
  return v_id;
end $$;

-- Disconnecting one account must not revoke a login other accounts still use:
-- the ciphertext is returned (for revoking at Google) only when no other connection holds it.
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
  if v_ct is not null and exists (select 1 from public.connection_credentials where ciphertext = v_ct) then
    return null;
  end if;
  return v_ct;
end $$;

revoke all on function public.add_google_ads_account(uuid, text) from public, anon;
grant execute on function public.add_google_ads_account(uuid, text) to authenticated, service_role;
