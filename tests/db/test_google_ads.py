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


@pytest.mark.parametrize("user,count", [(OWNER_A, 1), (OPERATOR_A, 1), (OWNER_B, 0), (OUTSIDER, 0)])
def test_only_the_clients_people_see_results(conn, user, count):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "1234567890"))
    set_secret(conn)
    store(conn, cid, [day("2026-12-01")], "2026-12-01", "2026-12-01")
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.google_ads_daily")[0][0] == count
