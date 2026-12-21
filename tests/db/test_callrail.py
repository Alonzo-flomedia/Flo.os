"""Acceptance for CallRail call tracking (ADR 0007). Synthetic data only."""
import hashlib
import json
from decimal import Decimal

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, act_as, rows

SECRET = "j" * 48
CT = "v1:aXY=:dGFn:Y3Q="  # shape-valid fake ciphertext


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def connect(conn, client=CLIENT_A, account="ACC1/COM1", provider="callrail"):
    return str(rows(conn, "select public.connect_api_key(%s, %s::public.provider, %s, %s)",
                    (client, provider, account, CT))[0][0])


def call(i, **kw):
    # 2026-12-01 10:00 Pacific
    base = {"id": f"CAL{i}", "started_at": "2026-12-01T18:00:00Z", "direction": "inbound", "answered": True,
            "first_call": True, "voicemail": False, "duration": 120, "source": "Google Ads", "tracker": "Website pool"}
    return {**base, **kw}


def store(conn, cid, calls, start="2026-11-01", end="2026-12-20", secret=SECRET):
    return rows(conn, "select public.store_callrail_calls(%s, %s, %s, %s, %s)",
                (cid, json.dumps(calls), start, end, secret))[0][0]


def ids(conn):
    return [r[0] for r in rows(conn, "select external_id from public.calls order by external_id")]


def synced(conn, calls, **kw):
    """Connect CallRail for client A as an admin and store `calls` as the scheduler."""
    act_as(conn, ADMIN)
    cid = connect(conn)
    set_secret(conn)
    act_as(conn, None)
    store(conn, cid, calls, **kw)
    return cid


@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A])
def test_staff_connect_callrail(conn, user):
    act_as(conn, user)
    cid = connect(conn)
    assert rows(conn, "select provider::text, status::text, external_account_id from public.connections where id = %s",
                (cid,)) == [("callrail", "active", "ACC1/COM1")]
    # CRM settings are for CRMs only
    assert rows(conn, "select count(*) from public.crm_settings where client_id = %s", (CLIENT_A,)) == [(0,)]


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER])
def test_owners_and_outsiders_cannot_connect(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        connect(conn)


def test_jobtread_still_gets_crm_settings(conn):
    act_as(conn, ADMIN)
    connect(conn, account="org-x", provider="jobtread")
    assert rows(conn, "select count(*) from public.crm_settings where client_id = %s", (CLIENT_A,)) == [(1,)]


def test_sync_stores_calls_for_the_client_only(conn):
    synced(conn, [call(1), call(2, answered=False, first_call=False, voicemail=True, duration=0, source=""),
                  call(3, direction="outbound", source="Direct"),
                  call(4, lead_status="good_lead", value="250", landing_page="https://x.com/roof")])
    act_as(conn, OWNER_A)
    assert ids(conn) == ["CAL1", "CAL2", "CAL3", "CAL4"]
    assert rows(conn, "select source, voicemail, lead_status, value from public.calls "
                      "where external_id in ('CAL2', 'CAL4') order by external_id") \
        == [("Unknown", True, None, None), ("Google Ads", False, "good_lead", Decimal("250.00"))]
    for other in (OPERATOR_B, OUTSIDER):
        act_as(conn, other)
        assert ids(conn) == []


def test_call_summary_counts_inbound_calls_in_the_clients_days(conn):
    synced(conn, [
        call(1), call(2, answered=False, first_call=False), call(3, direction="outbound"),
        call(4, source="Direct", lead_status="previously_marked_good_lead", duration=60),
        call(5, source="Direct", started_at="2026-12-02T07:30:00Z", duration=30),  # 11:30 pm Pacific, Dec 1
        call(6, source="Direct", started_at="2026-12-02T08:30:00Z"),               # 12:30 am Pacific, Dec 2
    ])
    act_as(conn, OWNER_A)
    assert rows(conn, "select source, calls, first_time, answered, good_leads, avg_duration_s "
                      "from public.call_summary(%s, '2026-12-01', '2026-12-01')", (CLIENT_A,)) \
        == [("Direct", 2, 2, 2, 1, 45), ("Google Ads", 2, 1, 1, 0, 120)]
    act_as(conn, OPERATOR_B)
    assert rows(conn, "select count(*) from public.call_summary(%s, '2026-12-01', '2026-12-01')", (CLIENT_A,)) == [(0,)]


def test_resync_updates_and_removes_only_inside_the_window(conn):
    cid = synced(conn, [call(1), call(2), call(9, started_at="2026-10-01T18:00:00Z")],
                 start="2026-09-01", end="2026-12-20")
    assert store(conn, cid, [call(1, lead_status="good_lead")]) == 1
    act_as(conn, OWNER_A)
    assert ids(conn) == ["CAL1", "CAL9"]  # CAL2 deleted in CallRail; CAL9 is outside the window
    act_as(conn, None)
    assert store(conn, cid, [call(1, lead_status="good_lead")]) == 0  # nothing changed, nothing written
    act_as(conn, ADMIN)
    assert rows(conn, "select status::text, records_written, cursor_after->>'removed' from public.sync_runs "
                      "where connection_id = %s", (cid,)) == [("succeeded", 0, "0")]


def test_empty_answer_is_fine_when_nothing_is_stored(conn):
    cid = synced(conn, [])
    assert store(conn, cid, []) == 0


def test_safety_stop_on_mass_removal(conn):
    cid = synced(conn, [call(i) for i in range(24)])
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        store(conn, cid, [call(i) for i in range(10)])


def test_secret_required(conn):
    cid = synced(conn, [])
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        store(conn, cid, [call(1)], secret="x" * 48)


def test_only_callrail_connections_take_calls(conn):
    act_as(conn, ADMIN)
    jt = connect(conn, account="org-x", provider="jobtread")
    set_secret(conn)
    act_as(conn, None)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        store(conn, jt, [call(1)])


def test_users_cannot_write_calls(conn):
    act_as(conn, ADMIN)
    cid = connect(conn)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.calls (client_id, connection_id, external_id, started_at, direction, source) "
                     "values (%s, %s, 'x', now(), 'inbound', 'y')", (CLIENT_A, cid))


def test_targets_report_history_and_timezone(conn):
    cid = synced(conn, [])
    assert rows(conn, "select external_account_id, time_zone, has_history from public.scheduler_callrail_targets(%s)",
                (SECRET,)) == [("ACC1/COM1", "America/Los_Angeles", False)]
    store(conn, cid, [call(1)])
    assert rows(conn, "select has_history from public.scheduler_callrail_targets(%s, %s)",
                (SECRET, CLIENT_A)) == [(True,)]


def test_reconnecting_another_company_starts_clean(conn):
    cid = synced(conn, [call(1)])
    act_as(conn, ADMIN)
    assert connect(conn) == cid
    assert ids(conn) == ["CAL1"]  # same company keeps its calls
    assert connect(conn, account="ACC1/COM2") == cid
    assert ids(conn) == []


def test_failure_is_recorded(conn):
    cid = synced(conn, [])
    rows(conn, "select public.record_callrail_failure(%s, 'CallRail returned 401', %s)", (cid, SECRET))
    act_as(conn, ADMIN)
    assert rows(conn, "select status::text, last_error from public.connections where id = %s", (cid,)) \
        == [("error", "CallRail returned 401")]
