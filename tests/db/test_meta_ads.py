"""Acceptance for Meta ads daily campaign results (read-only, system user key). Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "m" * 48
CT = "v1:aXY=:dGFn:Y3Q="
CT2 = "v1:bmV3:dGFn:Y3Q="


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def connect(conn, ct=CT, user=OPERATOR_A):
    act_as(conn, user)
    return str(rows(conn, "select public.connect_meta_key(%s, %s)", (CLIENT_A, ct))[0][0])


def day(d, camp="120000000000001", **kw):
    base = {"day": d, "campaign_id": camp, "campaign_name": "Roofing leads", "objective": "OUTCOME_LEADS",
            "currency": "USD", "spend": 40.25, "impressions": 3000, "link_clicks": 50, "leads": 3}
    return {**base, **kw}


def store(conn, cid, days, start, end, secret=SECRET):
    return rows(conn, "select public.store_google_snapshot(%s, %s, '[]'::jsonb, %s, %s, %s)",
                (cid, json.dumps(days), start, end, secret))[0][0]


def metas(conn):
    return rows(conn, "select external_account_id, status::text from public.connections "
                      "where provider = 'meta_ads' order by created_at")


@pytest.mark.parametrize("user", [OWNER_A, OWNER_B, OUTSIDER])
def test_only_staff_connect_meta(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.connect_meta_key(%s, %s)", (CLIENT_A, CT))


def test_pick_add_and_replace_key(conn):
    first = connect(conn)
    assert metas(conn) == [("unselected", "pending")]
    with pytest.raises(psycopg.errors.InvalidParameterValue), conn.transaction():
        rows(conn, "select public.select_connection_account(%s, %s)", (first, "123"))
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "act_111"))
    second = str(rows(conn, "select public.add_meta_ads_account(%s, %s)", (first, "act_222"))[0][0])
    with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
        rows(conn, "select public.add_meta_ads_account(%s, %s)", (first, "act_111"))
    assert metas(conn) == [("act_111", "active"), ("act_222", "active")]
    # A new key replaces the old one on every Meta account of the client, nothing pending.
    assert connect(conn, ct=CT2) == first
    assert len(metas(conn)) == 2
    assert rows(conn, "select public.connection_ciphertext(%s)", (second,))[0][0] == CT2


def test_owner_cannot_pick_meta_accounts(conn):
    first = connect(conn)
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.select_connection_account(%s, %s)", (first, "act_111"))


def test_scheduler_stores_and_replaces_the_period(conn):
    first = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "act_111"))
    set_secret(conn)
    assert "meta_ads" in [r[0] for r in rows(conn, "select provider::text from public.scheduler_google_connections(%s)", (SECRET,))]
    assert store(conn, first, [day("2026-12-01"), day("2026-12-02")], "2026-12-01", "2026-12-02") == 2
    assert store(conn, first, [day("2026-12-02", spend=10)], "2026-12-02", "2026-12-02") == 1
    assert rows(conn, "select day::text, spend::text, leads::text from public.meta_ads_daily order by day") == [
        ("2026-12-01", "40.25", "3.00"), ("2026-12-02", "10.00", "3.00")]
    with pytest.raises(psycopg.errors.InvalidParameterValue), conn.transaction():
        store(conn, first, [day("2026-11-01")], "2026-12-01", "2026-12-02")
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        store(conn, first, [day("2026-12-01")], "2026-12-01", "2026-12-01", secret="x" * 48)


# Client owners need the financials switch (ADR 0009); see test_reporting_views.py.
@pytest.mark.parametrize("user,count", [(OWNER_A, 0), (OPERATOR_A, 1), (ADMIN, 1), (OWNER_B, 0), (OUTSIDER, 0)])
def test_only_the_clients_people_see_results(conn, user, count):
    first = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "act_111"))
    set_secret(conn)
    store(conn, first, [day("2026-12-01")], "2026-12-01", "2026-12-01")
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.meta_ads_daily")[0][0] == count
