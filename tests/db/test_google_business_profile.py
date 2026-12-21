"""Acceptance for Google Business Profile results and reviews (read-only). Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import CLIENT_A, OPERATOR_A, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "p" * 48
CT = "v1:aXY=:dGFn:Y3Q="


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def connect(conn, email="owner@example.test", ct=CT):
    act_as(conn, OWNER_A)
    return str(rows(conn, "select public.connect_oauth(%s, 'google_business_profile'::public.provider, %s, %s, %s)",
                    (CLIENT_A, ct, email, "business.manage"))[0][0])


def locations(conn):
    return rows(conn, "select external_account_id, status::text from public.connections "
                      "where provider = 'google_business_profile' order by created_at, external_account_id")


def day(d, **kw):
    base = {"day": d, "search_views": 10, "maps_views": 20, "calls": 2, "website_clicks": 3,
            "directions": 1, "messages": 0, "bookings": 0}
    return {**base, **kw}


def store(conn, cid, days, start, end, secret=SECRET):
    return rows(conn, "select public.store_google_snapshot(%s, %s, '[]'::jsonb, %s, %s, %s)",
                (cid, json.dumps(days), start, end, secret))[0][0]


def review(rid, rating=5, **kw):
    base = {"review_id": rid, "rating": rating, "comment": "Great crew", "created_at": "2026-12-01T10:00:00Z",
            "updated_at": "2026-12-01T10:00:00Z", "replied": False}
    return {**base, **kw}


def store_reviews(conn, cid, reviews, secret=SECRET):
    profile = {"title": "Roofing Co", "average_rating": 4.7, "total_reviews": 31}
    return rows(conn, "select public.store_gbp_reviews(%s, %s, %s, %s)",
                (cid, json.dumps(profile), json.dumps(reviews), secret))[0][0]


def test_choose_location_needs_a_location_id(conn):
    cid = connect(conn)
    for bad in ["locations/1", "abc", "1/", "/2"]:
        with pytest.raises(psycopg.errors.InvalidParameterValue), conn.transaction():
            rows(conn, "select public.select_connection_account(%s, %s)", (cid, bad))
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "111/900"))
    assert rows(conn, "select status::text from public.connections where id = %s", (cid,)) == [("active",)]


def test_several_locations_each_their_own_connection(conn):
    first = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "111/900"))
    second = str(rows(conn, "select public.add_gbp_location(%s, %s)", (first, "111/901"))[0][0])
    assert second != first
    assert locations(conn) == [("111/900", "active"), ("111/901", "active")]
    # The same location reached through another Google account is still a duplicate.
    with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
        rows(conn, "select public.add_gbp_location(%s, %s)", (first, "222/900"))
    # The same login again refreshes the token; nothing new is pending.
    assert connect(conn, ct="v1:bmV3:dGFn:Y3Q=") == first
    assert rows(conn, "select public.connection_ciphertext(%s)", (second,))[0][0] == "v1:bmV3:dGFn:Y3Q="
    # Disconnecting one keeps the shared login for the other.
    assert rows(conn, "select public.disconnect_connection(%s)", (second,))[0][0] is None


def test_other_tenant_cannot_add_locations(conn):
    first = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (first, "111/900"))
    act_as(conn, OWNER_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.add_gbp_location(%s, %s)", (first, "111/901"))


def test_scheduler_stores_days_and_reviews(conn):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "111/900"))
    set_secret(conn)
    assert "google_business_profile" in [r[0] for r in rows(
        conn, "select provider::text from public.scheduler_google_connections(%s)", (SECRET,))]
    assert store(conn, cid, [day("2026-12-01"), day("2026-12-02")], "2026-12-01", "2026-12-02") == 2
    assert store(conn, cid, [day("2026-12-02", calls=9)], "2026-12-02", "2026-12-02") == 1
    assert rows(conn, "select day::text, calls from public.gbp_daily order by day") == [("2026-12-01", 2), ("2026-12-02", 9)]
    assert store_reviews(conn, cid, [review("r1"), review("r2", 3, replied=True), review("r3", None, comment="")]) == 3
    assert store_reviews(conn, cid, [review("r1")]) == 1  # the latest list replaces the stored one
    assert rows(conn, "select title, average_rating::text, total_reviews from public.gbp_profiles") == [("Roofing Co", "4.70", 31)]


def test_no_writes_without_the_secret(conn):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "111/900"))
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        store(conn, cid, [day("2026-12-01")], "2026-12-01", "2026-12-01", secret="x" * 48)
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        store_reviews(conn, cid, [review("r1")], secret="x" * 48)
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        conn.execute("insert into public.gbp_reviews (connection_id, client_id, review_id) values (%s, %s, 'x')",
                     (cid, CLIENT_A))


@pytest.mark.parametrize("user,count", [(OWNER_A, 1), (OPERATOR_A, 1), (OWNER_B, 0), (OUTSIDER, 0)])
def test_only_the_clients_people_see_results(conn, user, count):
    cid = connect(conn)
    rows(conn, "select public.select_connection_account(%s, %s)", (cid, "111/900"))
    set_secret(conn)
    store(conn, cid, [day("2026-12-01")], "2026-12-01", "2026-12-01")
    store_reviews(conn, cid, [review("r1")])
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.gbp_daily")[0][0] == count
    assert rows(conn, "select count(*) from public.gbp_reviews")[0][0] == count
    assert rows(conn, "select count(*) from public.gbp_profiles")[0][0] == count
