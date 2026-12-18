"""Acceptance for client settings, invitations, the lead ledger and Google snapshots."""
import hashlib
import json
import uuid

import psycopg
import pytest

from conftest import (
    ADMIN, CLIENT_A, CLIENT_B, CONN_A, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, OWNER_B,
    act_as, rows,
)

SECRET = "s" * 48


def settings(conn, client=CLIENT_A, name="Acme", tz="America/Chicago", zips=("60601",), budget=1000,
             website="https://acme.example"):
    conn.execute(
        "select public.update_client_settings(%s, %s, %s, %s, %s, %s, %s)",
        (client, name, tz, ["Roofing ", "roofing", "Siding"], list(zips), budget, website),
    )


# --- settings ---------------------------------------------------------------

@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A])
def test_staff_can_edit_settings(conn, user):
    act_as(conn, user)
    settings(conn)
    got = rows(conn, "select name, business_timezone, trades, service_zips, monthly_budget_cap::int, website_url from public.clients where id = %s", (CLIENT_A,))
    assert got == [("Acme", "America/Chicago", ["roofing", "siding"], ["60601"], 1000, "https://acme.example")]


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER])
def test_others_cannot_edit_settings(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        settings(conn)


def test_settings_validation(conn):
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        settings(conn, tz="Mars/Base")
    conn.rollback()
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        settings(conn, zips=("9000",))


# --- invitations ------------------------------------------------------------

def new_user(conn, email, confirmed=True):
    uid = str(uuid.uuid4())
    conn.execute("reset role")
    conn.execute(
        "insert into auth.users (id, email, email_confirmed_at) values (%s, %s, %s)",
        (uid, email, "2026-12-18" if confirmed else None),
    )
    return uid


def test_operator_invites_owner_and_invitee_claims(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("select public.invite_to_client(%s, %s, 'client_owner')", (CLIENT_A, "  New.Owner@Example.test "))
    uid = new_user(conn, "new.owner@example.test")
    act_as(conn, uid)
    assert rows(conn, "select public.claim_invitations()")[0][0] == 1
    assert rows(conn, "select slug from public.clients") == [("acme-remodeling",)]
    assert rows(conn, "select public.claim_invitations()")[0][0] == 0  # idempotent


def test_unconfirmed_email_cannot_claim(conn):
    act_as(conn, ADMIN)
    conn.execute("select public.invite_to_client(%s, 'x@example.test', 'client_owner')", (CLIENT_A,))
    uid = new_user(conn, "x@example.test", confirmed=False)
    act_as(conn, uid)
    assert rows(conn, "select public.claim_invitations()")[0][0] == 0
    assert rows(conn, "select count(*) from public.clients")[0][0] == 0


def test_operator_cannot_invite_operator(conn):
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.invite_to_client(%s, 'op@example.test', 'operator')", (CLIENT_A,))


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER])
def test_non_staff_cannot_invite(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.invite_to_client(%s, 'z@example.test', 'client_owner')", (CLIENT_A,))


def test_invitations_and_team_hidden_from_other_tenants(conn):
    act_as(conn, ADMIN)
    conn.execute("select public.invite_to_client(%s, 'a@example.test', 'client_owner')", (CLIENT_A,))
    act_as(conn, OPERATOR_B)
    assert rows(conn, "select email from public.client_invitations") == []
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select * from public.client_team(%s)", (CLIENT_A,))


def test_team_lists_members_for_staff(conn):
    act_as(conn, OPERATOR_A)
    got = {r[0] for r in rows(conn, "select email from public.client_team(%s)", (CLIENT_A,))}
    assert got == {"operator-a@example.test", "owner-a@example.test"}


def test_revoke_invitation(conn):
    act_as(conn, OPERATOR_A)
    inv = rows(conn, "select public.invite_to_client(%s, 'r@example.test', 'client_owner')", (CLIENT_A,))[0][0]
    act_as(conn, OPERATOR_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.revoke_invitation(%s)", (inv,))
    conn.rollback()


# --- lead ledger ------------------------------------------------------------

def src(conn, client=CLIENT_A, name="Google search (organic)"):
    """Id of one of a client's own lead sources (looked up as the superuser)."""
    conn.execute("reset role")
    return rows(conn, "select id from public.lead_sources where client_id = %s and name = %s", (client, name))[0][0]


def add_lead(conn, user, client=CLIENT_A, status="new", source_id=None):
    sid = source_id or src(conn, client)
    act_as(conn, user)
    return rows(
        conn,
        "insert into public.leads (client_id, lead_source_id, contact_name, status) values (%s, %s, 'Pat', %s) returning id",
        (client, sid, status),
    )[0][0]


@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A, OWNER_A])
def test_members_log_leads(conn, user):
    lid = add_lead(conn, user)
    assert rows(conn, "select created_by::text from public.leads where id = %s", (lid,)) == [(user,)]


@pytest.mark.parametrize("user", [OWNER_B, OPERATOR_B, OUTSIDER])
def test_cannot_log_leads_for_other_tenant(conn, user):
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        add_lead(conn, user)


def test_leads_isolated(conn):
    add_lead(conn, OWNER_A)
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.leads")[0][0] == 0
    act_as(conn, OUTSIDER)
    assert rows(conn, "select count(*) from public.leads")[0][0] == 0


def test_status_history_and_won_at(conn):
    lid = add_lead(conn, OWNER_A)
    conn.execute("update public.leads set status = 'booked' where id = %s", (lid,))
    conn.execute("update public.leads set status = 'won', job_value = 18500 where id = %s", (lid,))
    assert rows(conn, "select won_at is not null from public.leads where id = %s", (lid,)) == [(True,)]
    trail = rows(conn, "select from_status::text, to_status::text from public.lead_status_changes where lead_id = %s order by id", (lid,))
    assert trail == [(None, "new"), ("new", "booked"), ("booked", "won")]
    conn.execute("update public.leads set status = 'lost' where id = %s", (lid,))
    assert rows(conn, "select won_at from public.leads where id = %s", (lid,)) == [(None,)]


def test_lead_cannot_move_tenant(conn):
    lid = add_lead(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("update public.leads set client_id = %s where id = %s", (CLIENT_B, lid))


def test_owner_cannot_delete_lead_operator_can(conn):
    lid = add_lead(conn, OWNER_A)
    conn.execute("delete from public.leads where id = %s", (lid,))
    assert rows(conn, "select count(*) from public.leads where id = %s", (lid,))[0][0] == 1
    act_as(conn, OPERATOR_A)
    conn.execute("delete from public.leads where id = %s", (lid,))
    assert rows(conn, "select count(*) from public.leads where id = %s", (lid,))[0][0] == 0


def test_lead_cannot_use_another_clients_source(conn):
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        add_lead(conn, ADMIN, client=CLIENT_A, source_id=src(conn, CLIENT_B))


# --- google snapshots -------------------------------------------------------

def sc_connection(conn):
    """A selected Search Console connection on client A, set up as its operator."""
    act_as(conn, OPERATOR_A)
    cid = rows(conn, "select public.connect_oauth(%s, 'search_console', 'v1:a:b:c', null, 's')", (CLIENT_A,))[0][0]
    conn.execute("select public.select_connection_account(%s, 'sc-domain:acme.test')", (cid,))
    return cid


def set_secret(conn):
    conn.execute("reset role")
    conn.execute(
        "insert into app.scheduler_secret (id, secret_sha256) values (true, %s)",
        (hashlib.sha256(SECRET.encode()).hexdigest(),),
    )


DAYS = json.dumps([{"day": "2026-12-10", "clicks": 5, "impressions": 100, "position": 7.5},
                   {"day": "2026-12-11", "clicks": 3, "impressions": 80, "position": 8.1}])
TOP = json.dumps([{"key": "roof repair", "clicks": 4, "impressions": 50}])


def store(conn, cid, secret):
    return rows(conn, "select public.store_google_snapshot(%s, %s, %s, '2026-11-14', '2026-12-11', %s)",
                (cid, DAYS, TOP, secret))[0][0]


def test_scheduler_stores_snapshot_and_members_read_it(conn):
    cid = sc_connection(conn)
    set_secret(conn)
    act_as(conn, None)
    assert store(conn, cid, SECRET) == 2
    assert store(conn, cid, SECRET) == 2  # upsert, re-runnable
    act_as(conn, OWNER_A)
    assert rows(conn, "select sum(clicks) from public.search_console_daily")[0][0] == 8
    assert rows(conn, "select status::text, attempt from public.sync_runs where connection_id = %s", (cid,)) == []  # owners don't see sync runs
    act_as(conn, OPERATOR_A)
    assert rows(conn, "select status::text, attempt from public.sync_runs where connection_id = %s", (cid,)) == [("succeeded", 2)]
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.search_console_daily")[0][0] == 0
    assert rows(conn, "select count(*) from public.google_top_lists")[0][0] == 0


@pytest.mark.parametrize("user", [None, OWNER_A, OPERATOR_A, ADMIN])
def test_nobody_writes_snapshots_without_secret(conn, user):
    cid = sc_connection(conn)
    set_secret(conn)
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        store(conn, cid, "wrong-secret-" + "x" * 40)


def test_scheduler_lists_connections_only_with_secret(conn):
    cid = sc_connection(conn)
    set_secret(conn)
    act_as(conn, None)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select * from public.scheduler_google_connections(%s)", ("nope" * 10,))
    conn.rollback()
    cid = sc_connection(conn)
    set_secret(conn)
    act_as(conn, None)
    got = rows(conn, "select connection_id, has_history from public.scheduler_google_connections(%s)", (SECRET,))
    assert got == [(cid, False)]


def test_no_secret_configured_means_no_access(conn):
    cid = sc_connection(conn)
    act_as(conn, None)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        store(conn, cid, SECRET)


def test_failure_recorded(conn):
    cid = sc_connection(conn)
    set_secret(conn)
    act_as(conn, None)
    conn.execute("select public.record_google_failure(%s, 'token revoked', %s)", (cid, SECRET))
    act_as(conn, OPERATOR_A)
    assert rows(conn, "select status::text, last_error from public.connections where id = %s", (cid,)) == [("error", "token revoked")]


def test_snapshot_tables_not_directly_writable(conn):
    cid = sc_connection(conn)
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.search_console_daily values (%s, %s, '2026-12-01', 1, 1, 1)", (cid, CLIENT_A))
