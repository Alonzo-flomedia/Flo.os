"""Acceptance for self-service Google connections (ADR 0002)."""
import psycopg
import pytest

from conftest import (
    ADMIN, CLIENT_A, CLIENT_B, OPERATOR_A, OUTSIDER, OWNER_A, OWNER_B, act_as, rows,
)

CT = "v1:aXY=:dGFn:Y3Q="  # shape-valid fake ciphertext; real ones come from the console


def connect(conn, client, provider="search_console", ct=CT):
    return rows(
        conn,
        "select public.connect_oauth(%s, %s::public.provider, %s, %s, %s)",
        (client, provider, ct, "owner@example.test", "webmasters.readonly"),
    )[0][0]


@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A, OWNER_A])
def test_members_can_connect_their_client(conn, user):
    act_as(conn, user)
    cid = connect(conn, CLIENT_A)
    got = rows(conn, "select status::text, external_account_id from public.connections where id = %s", (cid,))
    assert got == [("pending", "unselected")]


@pytest.mark.parametrize("user", [OWNER_B, OUTSIDER])
def test_cannot_connect_someone_elses_client(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        connect(conn, CLIENT_A)


def test_only_google_read_providers_allowed(conn):
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        connect(conn, CLIENT_A, provider="google_ads")


def test_reconnect_reuses_the_connection(conn):
    act_as(conn, OWNER_A)
    first = connect(conn, CLIENT_A, provider="ga4")
    second = connect(conn, CLIENT_A, provider="ga4", ct="v1:bmV3:dGFn:Y3Q=")
    assert first == second
    assert rows(conn, "select public.connection_ciphertext(%s)", (first,))[0][0] == "v1:bmV3:dGFn:Y3Q="


def test_credentials_table_not_readable_directly(conn):
    act_as(conn, OWNER_A)
    connect(conn, CLIENT_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select ciphertext from public.connection_credentials")


def test_other_tenant_cannot_fetch_ciphertext(conn):
    act_as(conn, OWNER_A)
    cid = connect(conn, CLIENT_A)
    act_as(conn, OWNER_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.connection_ciphertext(%s)", (cid,))


def test_select_account_activates(conn):
    act_as(conn, OWNER_A)
    cid = connect(conn, CLIENT_A)
    conn.execute("select public.select_connection_account(%s, %s)", (cid, "sc-domain:example.com"))
    got = rows(conn, "select status::text, external_account_id from public.connections where id = %s", (cid,))
    assert got == [("active", "sc-domain:example.com")]


def test_other_tenant_cannot_select_account(conn):
    act_as(conn, OWNER_A)
    cid = connect(conn, CLIENT_A)
    act_as(conn, OWNER_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.select_connection_account(%s, 'x')", (cid,))


def test_mark_checked_records_error_and_success(conn):
    act_as(conn, OWNER_A)
    cid = connect(conn, CLIENT_A)
    conn.execute("select public.select_connection_account(%s, 'site')", (cid,))
    conn.execute("select public.mark_connection_checked(%s, %s)", (cid, "token expired"))
    assert rows(conn, "select status::text, last_error from public.connections where id = %s", (cid,)) == [("error", "token expired")]
    conn.execute("select public.mark_connection_checked(%s, null)", (cid,))
    got = rows(conn, "select last_error, last_synced_at is not null from public.connections where id = %s", (cid,))
    assert got == [(None, True)]


def test_disconnect_removes_token(conn):
    act_as(conn, OWNER_A)
    cid = connect(conn, CLIENT_A)
    assert rows(conn, "select public.disconnect_connection(%s)", (cid,))[0][0] == CT
    assert rows(conn, "select status::text from public.connections where id = %s", (cid,)) == [("disabled",)]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.connection_ciphertext(%s)", (cid,))


def test_anon_cannot_call_functions(conn):
    act_as(conn, None)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute(
            "select public.connect_oauth(%s, 'ga4'::public.provider, %s, null, 'x')", (CLIENT_B, CT)
        )


def test_bad_ciphertext_shape_rejected(conn):
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.CheckViolation):
        connect(conn, CLIENT_A, ct="plaintext-refresh-token")
