"""Acceptance for Google Ads daily campaign results (read-only). Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import CLIENT_A, OPERATOR_A, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "g" * 48
CT = "v1:aXY=:dGFn:Y3Q="


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def connect(conn):
    act_as(conn, OWNER_A)
    return str(rows(conn, "select public.connect_oauth(%s, 'google_ads'::public.provider, %s, %s, %s)",
                    (CLIENT_A, CT, "owner@example.test", "adwords"))[0][0])


def day(d, camp="111", **kw):
    base = {"day": d, "campaign_id": camp, "campaign_name": "Roofing search", "campaign_status": "ENABLED",
            "channel": "SEARCH", "currency": "USD", "cost": 12.5, "impressions": 100, "clicks": 9,
            "conversions": 1, "conversions_value": 0}
    return {**base, **kw}


def store(conn, cid, days, start, end, secret=SECRET):
    return rows(conn, "select public.store_google_snapshot(%s, %s, '[]'::jsonb, %s, %s, %s)",
                (cid, json.dumps(days), start, end, secret))[0][0]


def test_choose_account_needs_a_customer_id(conn):
    cid = connect(conn)
    for bad in ["123", "123-456-7890", "1234567890:12", "abc"]:
        with pytest.raises(psycopg.errors.InvalidParameterValue), conn.transaction():
            rows(conn, "select public.select_connection_account(%s, %s)", (cid, bad))
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890:9876543210"))
    assert rows(conn, "select status::text from public.connections where id = %s", (cid,)) == [("active",)]


def test_scheduler_stores_and_replaces_the_period(conn):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890"))
    set_secret(conn)
    assert [r[0] for r in rows(conn, "select provider::text from public.scheduler_google_connections(%s)", (SECRET,))] == ["google_ads"]
    assert store(conn, cid, [day("2026-12-01"), day("2026-12-02"), day("2026-12-02", camp="222")], "2026-12-01", "2026-12-02") == 3
    # A later pull of 12-02 only replaces that day (a campaign that dropped out is removed).
    assert store(conn, cid, [day("2026-12-02", cost=20)], "2026-12-02", "2026-12-02") == 1
    got = rows(conn, "select day::text, campaign_id, cost::text from public.google_ads_daily order by day, campaign_id")
    assert got == [("2026-12-01", "111", "12.50"), ("2026-12-02", "111", "20.00")]
    assert rows(conn, "select has_history from public.scheduler_google_connections(%s)", (SECRET,)) == [(True,)]


def test_rows_outside_the_period_refused(conn):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890"))
    set_secret(conn)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        store(conn, cid, [day("2026-11-01")], "2026-12-01", "2026-12-02")


def test_no_writes_without_the_secret(conn):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890"))
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        store(conn, cid, [day("2026-12-01")], "2026-12-01", "2026-12-01", secret="x" * 48)
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        conn.execute("insert into public.google_ads_daily (connection_id, client_id, day, campaign_id) "
                     "values (%s, %s, '2026-12-01', '1')", (cid, CLIENT_A))


# Client owners need the financials switch (ADR 0009); see test_reporting_views.py.
@pytest.mark.parametrize("user,count", [(OWNER_A, 0), (OPERATOR_A, 1), (OWNER_B, 0), (OUTSIDER, 0)])
def test_only_the_clients_people_see_results(conn, user, count):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890"))
    set_secret(conn)
    store(conn, cid, [day("2026-12-01")], "2026-12-01", "2026-12-01")
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.google_ads_daily")[0][0] == count


# --- several ad accounts per client --------------------------------------------------------

def connect_as(conn, email, ct=CT):
    act_as(conn, OWNER_A)
    return str(rows(conn, "select public.connect_oauth(%s, 'google_ads'::public.provider, %s, %s, 'adwords')",
                    (CLIENT_A, ct, email))[0][0])


def ads(conn):
    return rows(conn, "select external_account_id, status::text from public.connections "
                      "where provider = 'google_ads' and external_account_id ~ '^[0-9]{10}' "
                      "order by created_at, external_account_id")


def test_second_account_is_its_own_connection(conn):
    first = connect_as(conn, "a@example.test")
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "1111111111"))
    second = str(rows(conn, "select public.add_google_ads_account(%s, %s)", (first, "2222222222:9999999999"))[0][0])
    assert second != first
    assert ads(conn) == [("1111111111", "active"), ("2222222222:9999999999", "active")]
    # The same customer can't be added twice, with or without a manager.
    for dup in ["1111111111", "2222222222"]:
        with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
            rows(conn, "select public.add_google_ads_account(%s, %s)", (first, dup))


def test_disconnecting_one_keeps_the_shared_login(conn):
    first = connect_as(conn, "a@example.test")
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "1111111111"))
    second = str(rows(conn, "select public.add_google_ads_account(%s, %s)", (first, "2222222222"))[0][0])
    assert rows(conn, "select public.disconnect_connection(%s)", (second,))[0][0] is None  # still used
    assert rows(conn, "select public.disconnect_connection(%s)", (first,))[0][0] == CT     # last one: revoke
    # Re-adding a disconnected account reuses its row (and history).
    third = connect_as(conn, "a@example.test")
    rows(conn, "select public.select_connection_account(%s, %s)", (third, "1111111111"))
    again = str(rows(conn, "select public.add_google_ads_account(%s, %s)", (third, "2222222222"))[0][0])
    assert again == second


def test_same_login_refreshes_other_login_adds(conn):
    first = connect_as(conn, "a@example.test")
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "1111111111"))
    rows(conn, "select public.add_google_ads_account(%s, %s)", (first, "2222222222"))
    # Same login again: token refreshed on both, nothing pending.
    assert connect_as(conn, "a@example.test", ct="v1:bmV3:dGFn:Y3Q=") == first
    assert [r[1] for r in ads(conn)] == ["active", "active"]
    # A different login: a new pending connection; the existing accounts keep their login.
    other = connect_as(conn, "b@example.test", ct="v1:b3Ro:dGFn:Y3Q=")
    assert other != first
    assert rows(conn, "select status::text from public.connections where id = %s", (other,)) == [("pending",)]
    assert rows(conn, "select public.connection_ciphertext(%s)", (first,))[0][0] == "v1:bmV3:dGFn:Y3Q="
    with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
        rows(conn, "select public.select_connection_account(%s, %s)", (other, "1111111111"))
    rows(conn, "select public.select_connection_account(%s, %s)", (other, "3333333333"))
    assert len(ads(conn)) == 3


def test_other_tenant_cannot_add_accounts(conn):
    first = connect_as(conn, "a@example.test")
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "1111111111"))
    act_as(conn, OWNER_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.add_google_ads_account(%s, %s)", (first, "2222222222"))
