"""FLO memory is visible to Flo Media admins only."""
import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OUTSIDER, OWNER_A, act_as, rows


def add(conn, client=CLIENT_A):
    conn.execute(
        "insert into public.flo_memory (client_id, kind, title, expected, review_on) "
        "values (%s, 'decision', 'Moved $500 from Angi to Google Ads', 'Lower cost per appointment', current_date + 30)",
        (client,),
    )


def test_admin_records_and_reads(conn):
    act_as(conn, ADMIN)
    add(conn)
    add(conn, client=None)
    assert rows(conn, "select count(*), bool_and(created_by::text = %s) from public.flo_memory", (ADMIN,)) == [(2, True)]
    conn.execute("update public.flo_memory set verdict = 'worked', result = 'CPA down 22%%'")
    assert rows(conn, "select distinct verdict::text from public.flo_memory") == [("worked",)]


@pytest.mark.parametrize("user", [OPERATOR_A, OWNER_A, OUTSIDER, None])
def test_nobody_else_sees_it(conn, user):
    act_as(conn, ADMIN)
    add(conn)
    act_as(conn, user)
    if user is None:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            rows(conn, "select count(*) from public.flo_memory")
        return
    assert rows(conn, "select count(*) from public.flo_memory")[0][0] == 0
    conn.execute("update public.flo_memory set title = 'x'")
    conn.execute("delete from public.flo_memory")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        add(conn)


def test_title_required(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("insert into public.flo_memory (kind, title) values ('lesson', '  ')")


# --- automation --------------------------------------------------------------
import hashlib
import json

from conftest import CLIENT_B

SECRET = "m" * 48


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def auto(conn):
    conn.execute("reset role")
    return rows(conn, "select title, why_pending, created_by::text from public.flo_memory where origin = 'auto_change' order by created_at, title")


def test_staff_changes_are_logged_for_a_why(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("update public.lead_sources set active = false, watch = true where client_id = %s and name = 'Referral'", (CLIENT_A,))
    conn.execute("update public.lead_sources set sort_order = 5 where client_id = %s and name = 'Other'", (CLIENT_A,))  # not a decision
    conn.execute("update public.client_playbook set close_rate_basis = 'appointments' where client_id = %s", (CLIENT_A,))
    conn.execute("insert into public.client_goals (client_id, metric, target) values (%s, 'leads', 80)", (CLIENT_A,))
    got = auto(conn)
    assert [g[0] for g in got] == [
        'Lead source "Referral": switched off, put on watch',
        "Playbook: close rate now based on appointments",
        "Set target: leads per month = 80.00",
    ]
    assert all(g[1] and g[2] == OPERATOR_A for g in got)
    act_as(conn, OPERATOR_A)  # the operator still can't read the memory
    assert rows(conn, "select count(*) from public.flo_memory")[0][0] == 0


def test_new_client_seeding_is_not_logged(conn):
    act_as(conn, ADMIN)
    conn.execute("insert into public.clients (slug, name) values ('fresh', 'Fresh Co')")
    assert auto(conn) == []


def test_deleting_a_client_does_not_break_logging(conn):
    conn.execute("reset role")
    conn.execute("delete from public.clients where id = %s", (CLIENT_B,))
    assert rows(conn, "select count(*) from public.clients where id = %s", (CLIENT_B,))[0][0] == 0


def lead(conn, sid, days_ago, status="new", value=None):
    conn.execute("insert into public.leads (client_id, lead_source_id, received_at, status, job_value) "
                 "values (%s, %s, now() - make_interval(days => %s), %s, %s)", (CLIENT_A, sid, days_ago, status, value))


def test_expectation_is_measured_and_verdict_suggested(conn):
    act_as(conn, ADMIN)
    sid = rows(conn, "select id from public.lead_sources where client_id = %s and name = 'Google Ads'", (CLIENT_A,))[0][0]
    for d in (4, 5, 6):
        lead(conn, sid, d)
    lead(conn, sid, 7, "won", 20000)
    conn.execute(
        "insert into public.flo_memory (client_id, kind, title, happened_on, review_on, metric) "
        "values (%s, 'decision', 'Raised Google Ads budget', current_date - 10, current_date - 2, %s)",
        (CLIENT_A, json.dumps({"metric": "leads", "comparator": "at_least", "target": 4, "channel": "paid_search"})))
    set_secret(conn)
    act_as(conn, None)
    out = rows(conn, "select public.scheduler_memory_nightly(%s)", (SECRET,))[0][0]
    assert out["measured"] == 1
    conn.execute("reset role")
    got = rows(conn, "select (measured->>'value')::numeric, suggested_verdict::text, verdict::text from public.flo_memory where title = 'Raised Google Ads budget'")
    assert got == [(4, "worked", "pending")]  # suggested only; a person confirms


def test_expectation_needs_complete_metric(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        conn.execute("insert into public.flo_memory (client_id, kind, title, metric) values (%s, 'decision', 'x', %s)",
                     (CLIENT_A, json.dumps({"metric": "leads"})))


def test_lead_volume_observation_once_per_week(conn):
    act_as(conn, ADMIN)
    sid = rows(conn, "select id from public.lead_sources where client_id = %s and name = 'Referral'", (CLIENT_A,))[0][0]
    for d in range(8, 36, 2):   # 14 leads over the prior 4 weeks -> 3.5/week
        lead(conn, sid, d)
    for d in range(1, 8):       # 7 in the last 7 full days -> up 100%
        lead(conn, sid, d)
    set_secret(conn)
    act_as(conn, None)
    rows(conn, "select public.scheduler_memory_nightly(%s)", (SECRET,))
    rows(conn, "select public.scheduler_memory_nightly(%s)", (SECRET,))
    conn.execute("reset role")
    got = rows(conn, "select title from public.flo_memory where origin = 'auto_observation'")
    assert len(got) == 1 and got[0][0].startswith("Leads up 100%")


def test_nightly_needs_secret(conn):
    set_secret(conn)
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.scheduler_memory_nightly(%s)", ("x" * 40,))
