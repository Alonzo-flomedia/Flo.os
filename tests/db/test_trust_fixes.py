"""ADR 0010: one counting rule, a lead alarm that needs fresh data, connection health. Synthetic data only."""
import hashlib
import json

import psycopg
from psycopg import sql
import pytest

from conftest import ADMIN, CLIENT_A, CONN_A, MIGRATIONS, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, ROOT, act_as, rows

SECRET = "t" * 48
LATEST = MIGRATIONS[-1].stem
CASES = json.loads((ROOT / "tests" / "fixtures" / "lead_counting.json").read_text())


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def source_id(conn):
    return rows(conn, "select id from public.lead_sources where client_id = %s and name = 'Referral'", (CLIENT_A,))[0][0]


def lead_ages(conn, ages, status="new"):
    """One lead at noon, client time, that many days ago."""
    conn.execute("reset role")
    sid = source_id(conn)
    for d in ages:
        conn.execute(
            "insert into public.leads (client_id, lead_source_id, status, received_at) values (%s, %s, %s, "
            "(((now() at time zone 'America/Los_Angeles')::date - %s::int) + time '12:00') at time zone 'America/Los_Angeles')",
            (CLIENT_A, sid, status, d))


def crm(conn, status="active", hours_ago=2):
    conn.execute("reset role")
    conn.execute("insert into public.connections (client_id, provider, external_account_id, status, last_synced_at, last_error) "
                 "values (%s, 'jobtread', 'org-acme', %s, now() - make_interval(hours => %s), %s)",
                 (CLIENT_A, status, hours_ago, "bad key" if status == "error" else None))


def alerts(conn, user=OPERATOR_A):
    act_as(conn, user)
    return rows(conn, "select public.client_alerts(%s)", (CLIENT_A,))[0][0]


def nightly(conn):
    set_secret(conn)
    act_as(conn, None)
    rows(conn, "select public.scheduler_memory_nightly(%s)", (SECRET,))
    conn.execute("reset role")
    return [r[0] for r in rows(conn, "select title from public.flo_memory where origin = 'auto_observation' order by title")]


STEADY = range(1, 37)  # one lead a day


# --- the counting rule: the same cases the console is tested with -----------------------------

@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_database_counts_like_the_console(conn, case):
    conn.execute("reset role")
    ids = {}
    for s in CASES["sources"]:
        ids[s["key"]] = rows(conn, "insert into public.lead_sources (client_id, name, channel, counted) values (%s, %s, %s, %s) returning id",
                             (CLIENT_A, s["name"], s["channel"], s["counted"]))[0][0]
    for lead in CASES["leads"]:
        conn.execute("insert into public.leads (client_id, lead_source_id, received_at, status, job_value, appointment_at, appointment_set_at) "
                     "values (%s, %s, %s, %s, %s, %s, %s)",
                     (CLIENT_A, ids[lead["source"]], lead["received_at"], lead["status"], lead.get("job_value"),
                      lead.get("appointment_at"), lead.get("appointment_set_at")))
    for col, val in case["playbook"].items():
        conn.execute(sql.SQL("update public.client_playbook set {} = %s where client_id = %s").format(sql.Identifier(col)),
                     (val, CLIENT_A))
    for metric, want in case["expect"].items():
        spec = {"metric": metric, **({"channel": case["channel"]} if "channel" in case else {})}
        got = rows(conn, "select app.measure_expectation(%s, %s, %s, %s)", (CLIENT_A, json.dumps(spec), CASES["from"], CASES["to"]))[0][0]
        assert float(got) == want, metric


# --- the lead alarm --------------------------------------------------------------------------

def test_steady_leads_never_alarm(conn):
    crm(conn, hours_ago=23)
    lead_ages(conn, STEADY)
    t = alerts(conn)["leads"]
    assert (float(t["base"]), t["notable"]) == (7, False)
    assert nightly(conn) == []


def test_a_real_drop_alarms(conn):
    crm(conn, hours_ago=1)
    lead_ages(conn, [d for d in STEADY if d > 7] + [5, 6])
    t = alerts(conn)["leads"]
    assert t["notable"] and t["change_pct"] <= -30
    titles = nightly(conn)
    assert len(titles) == 1 and titles[0].startswith("Leads down")


@pytest.mark.parametrize("status,hours", [("error", 2), ("active", 40)])
def test_a_broken_sync_is_stale_data_not_a_drop(conn, status, hours):
    crm(conn, status, hours)
    lead_ages(conn, [d for d in STEADY if d > 7])
    a = alerts(conn)
    assert a["leads"] is None and a["leads_stale"] is True
    assert "jobtread" in [p["provider"] for p in a["problems"]]
    assert nightly(conn) == []


def test_short_history_is_not_a_spike(conn):
    lead_ages(conn, range(1, 15))
    assert alerts(conn)["leads"] is None


def test_uncounted_sources_do_not_move_the_alarm(conn):
    lead_ages(conn, STEADY)
    conn.execute("update public.lead_sources set counted = false where id = %s", (source_id(conn),))
    assert alerts(conn)["leads"] is None


def test_the_weekly_entry_follows_the_latest_reading(conn):
    lead_ages(conn, [d for d in STEADY if d > 7] + [2, 3, 4, 5])
    first = nightly(conn)
    conn.execute("delete from public.leads where client_id = %s and received_at > now() - interval '4 days'", (CLIENT_A,))
    second = nightly(conn)
    assert len(first) == len(second) == 1 and first != second


def test_results_wait_while_the_crm_is_stale(conn):
    act_as(conn, ADMIN)
    conn.execute("insert into public.flo_memory (client_id, kind, title, happened_on, review_on, metric) "
                 "values (%s, 'decision', 'Budget up', current_date - 20, current_date - 5, %s)",
                 (CLIENT_A, json.dumps({"metric": "leads", "comparator": "at_least", "target": 1})))
    crm(conn, "error")
    nightly(conn)
    assert rows(conn, "select measured is null from public.flo_memory where title = 'Budget up'") == [(True,)]
    conn.execute("update public.connections set status = 'active', last_synced_at = now() where client_id = %s and provider = 'jobtread'", (CLIENT_A,))
    nightly(conn)
    assert rows(conn, "select measured is null from public.flo_memory where title = 'Budget up'") == [(False,)]


# --- search clicks -----------------------------------------------------------------------------

def clicks(conn, day_ago, n):
    conn.execute("insert into public.search_console_daily (connection_id, client_id, day, clicks, impressions) "
                 "values (%s, %s, current_date - %s::int, %s, 100)", (CONN_A, CLIENT_A, day_ago, n))


@pytest.mark.parametrize("newest,expected", [(2, True), (9, None)])
def test_search_clicks_need_recent_data(conn, newest, expected):
    conn.execute("reset role")
    for i in range(36):
        clicks(conn, newest + i, 2 if i < 7 else 10)
    t = alerts(conn)["clicks"]
    assert (t["notable"] if t else None) is expected


# --- who can see it, and the morning check ------------------------------------------------------

@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER, None])
def test_alerts_are_for_this_clients_staff(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.client_alerts(%s)", (CLIENT_A,))


def test_health_lists_problems_and_missing_changes(conn):
    set_secret(conn)
    conn.execute("update public.connections set last_synced_at = now() where id = %s", (CONN_A,))
    crm(conn, "error")
    act_as(conn, None)
    h = rows(conn, "select public.scheduler_health(%s, %s)", (SECRET, LATEST))[0][0]
    assert [(p["client_name"], p["provider"], p["kind"], p["error"]) for p in h["problems"]] == \
        [("Acme Remodeling (synthetic)", "jobtread", "failed", "bad key")]   # client B's is still pending
    assert h["missing_migration"] is None
    assert rows(conn, "select public.scheduler_health(%s, '29990101_x')", (SECRET,))[0][0]["missing_migration"] == "29990101_x"


def test_health_skips_switched_off_clients(conn):
    set_secret(conn)
    crm(conn, "error")
    conn.execute("update public.clients set is_active = false where id = %s", (CLIENT_A,))
    act_as(conn, None)
    assert rows(conn, "select public.scheduler_health(%s, %s)", (SECRET, LATEST))[0][0]["problems"] == []


def test_health_needs_the_secret(conn):
    set_secret(conn)
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select public.scheduler_health(%s, %s)", ("x" * 48, LATEST))


def test_every_database_change_is_on_the_list(conn):
    conn.execute("reset role")
    assert [r[0] for r in rows(conn, "select name from app.applied_migrations order by name")] == [m.stem for m in MIGRATIONS]
