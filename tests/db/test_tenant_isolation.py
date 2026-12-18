"""Acceptance: a tenant cannot query another tenant; roles see only what they should."""
import psycopg
import pytest

from conftest import (
    ADMIN, CLIENT_A, CLIENT_B, CONN_A, CONN_B, OPERATOR_A, OPERATOR_B,
    OUTSIDER, OWNER_A, OWNER_B, act_as, rows,
)

CONN_COLS = "id, client_id, provider, status"


def client_ids(conn):
    return {str(r[0]) for r in rows(conn, "select id from public.clients")}


@pytest.mark.parametrize("user, expected", [
    (ADMIN, {CLIENT_A, CLIENT_B}),
    (OPERATOR_A, {CLIENT_A}),
    (OWNER_A, {CLIENT_A}),
    (OPERATOR_B, {CLIENT_B}),
    (OWNER_B, {CLIENT_B}),
    (OUTSIDER, set()),
])
def test_clients_visible_only_to_members(conn, user, expected):
    act_as(conn, user)
    assert client_ids(conn) == expected


@pytest.mark.parametrize("user, expected", [
    (ADMIN, {CONN_A, CONN_B}),
    (OPERATOR_A, {CONN_A}),
    (OPERATOR_B, {CONN_B}),
    (OWNER_A, {CONN_A}),   # owners see their own connection status (ADR 0002)
    (OWNER_B, {CONN_B}),
    (OUTSIDER, set()),
])
def test_connections_visible_to_members_of_that_tenant(conn, user, expected):
    act_as(conn, user)
    assert {str(r[0]) for r in rows(conn, f"select {CONN_COLS} from public.connections")} == expected


@pytest.mark.parametrize("user, expected_clients", [
    (ADMIN, {CLIENT_A, CLIENT_B}),
    (OPERATOR_A, {CLIENT_A}),
    (OWNER_A, set()),
    (OUTSIDER, set()),
])
def test_sync_runs_scoped(conn, user, expected_clients):
    act_as(conn, user)
    assert {str(r[0]) for r in rows(conn, "select client_id from public.sync_runs")} == expected_clients


def test_filtering_by_other_tenant_id_returns_nothing(conn):
    act_as(conn, OPERATOR_A)
    assert rows(conn, "select id from public.clients where id = %s", (CLIENT_B,)) == []
    assert rows(conn, f"select {CONN_COLS} from public.connections where client_id = %s", (CLIENT_B,)) == []


def test_secret_ref_not_readable_by_authenticated(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select secret_ref from public.connections")


def test_anon_has_no_access(conn):
    act_as(conn, None)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select id from public.clients")


def test_memberships_users_see_only_their_own(conn):
    act_as(conn, OPERATOR_A)
    got = rows(conn, "select user_id::text, client_id::text from public.memberships")
    assert got == [(OPERATOR_A, CLIENT_A)]


@pytest.mark.parametrize("user", [OPERATOR_A, OWNER_A, OUTSIDER])
def test_non_admin_cannot_grant_self_access(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute(
            "insert into public.memberships (user_id, client_id, role) values (%s, %s, 'operator')",
            (user, CLIENT_B),
        )


@pytest.mark.parametrize("user", [OPERATOR_A, OWNER_A])
def test_non_admin_cannot_create_clients_or_connections(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.clients (slug, name) values ('x', 'X')")
    conn.rollback()
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute(
            "insert into public.connections (client_id, provider, external_account_id) values (%s, 'ga4', 'p1')",
            (CLIENT_A,),
        )


def test_operator_update_on_other_tenant_affects_nothing(conn):
    act_as(conn, OPERATOR_A)
    cur = conn.execute("update public.clients set name = 'hijacked' where id = %s", (CLIENT_B,))
    assert cur.rowcount == 0


def test_admin_can_manage_clients_and_memberships(conn):
    act_as(conn, ADMIN)
    new_id = rows(conn, "insert into public.clients (slug, name) values ('new-co', 'New Co') returning id")[0][0]
    conn.execute(
        "insert into public.memberships (user_id, client_id, role) values (%s, %s, 'operator')",
        (OUTSIDER, new_id),
    )
    act_as(conn, OUTSIDER)
    assert client_ids(conn) == {str(new_id)}


def test_authenticated_cannot_write_sync_runs(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute(
            "insert into public.sync_runs (client_id, connection_id, idempotency_key) values (%s, %s, 'k')",
            (CLIENT_A, CONN_A),
        )


@pytest.mark.parametrize("user,expected", [
    (ADMIN, True), (OPERATOR_A, True), (OWNER_A, False), (OPERATOR_B, False), (OUTSIDER, False),
])
def test_access_helpers_are_strict_booleans(conn, user, expected):
    """Never NULL: PL/pgSQL `if not helper()` must deny non-members."""
    act_as(conn, user)
    got = rows(conn, "select app.can_operate_client(%s), app.can_view_client(%s)", (CLIENT_A, CLIENT_A))[0]
    assert got[0] is expected
    assert got[1] is not None
