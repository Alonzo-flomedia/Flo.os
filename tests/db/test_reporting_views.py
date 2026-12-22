"""Acceptance for ADR 0009: reporting views, legacy counting settings, spend, financials. Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, CLIENT_B, CONN_A, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "r" * 48
CT = "v1:aXY=:dGFn:Y3Q="


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def source_id(conn, client=CLIENT_A, name=None):
    conn.execute("reset role")
    q = "select id::text from public.lead_sources where client_id = %s" + (" and name = %s" if name else "") + " order by sort_order limit 1"
    return rows(conn, q, (client, name) if name else (client,))[0][0]


def add_line(conn, user=OPERATOR_A, client=CLIENT_A, category="ad_spend", amount=1000):
    act_as(conn, user)
    return str(rows(conn, "insert into public.spend_lines (client_id, name, category, amount, frequency, start_date) "
                          "values (%s, 'Search ads', %s, %s, 'monthly', '2026-01-01') returning id",
                    (client, category, amount))[0][0])


def ad_day(conn, day, cost, channel="SEARCH", camp="1"):
    """Stored by the collector in real life; inserted directly here, outside any user role."""
    conn.execute("reset role")
    conn.execute("insert into public.google_ads_daily (connection_id, client_id, day, campaign_id, channel, cost) "
                 "values (%s, %s, %s, %s, %s, %s)", (CONN_A, CLIENT_A, day, camp, channel, cost))


# --- financials permission ---------------------------------------------------------------

@pytest.mark.parametrize("user,count", [(ADMIN, 1), (OPERATOR_A, 1), (OWNER_A, 0), (OWNER_B, 0), (OPERATOR_B, 0), (OUTSIDER, 0)])
def test_spend_lines_need_the_financials_permission(conn, user, count):
    add_line(conn)
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.spend_lines")[0][0] == count


def test_staff_switch_financials_on_for_an_owner(conn):
    add_line(conn)
    ad_day(conn, "2026-12-01", 50)
    act_as(conn, OWNER_A)
    assert rows(conn, "select public.my_financials(%s)", (CLIENT_A,)) == [(False,)]
    act_as(conn, OPERATOR_A)
    conn.execute("select public.set_member_financials(%s, %s, true)", (CLIENT_A, OWNER_A))
    act_as(conn, OWNER_A)
    assert rows(conn, "select public.my_financials(%s)", (CLIENT_A,)) == [(True,)]
    assert rows(conn, "select count(*) from public.spend_lines")[0][0] == 1
    assert rows(conn, "select count(*) from public.google_ads_daily")[0][0] == 1


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER])
def test_only_staff_switch_financials(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("select public.set_member_financials(%s, %s, true)", (CLIENT_A, OWNER_A))


def test_owner_cannot_write_spend(conn):
    sid = source_id(conn)
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.source_month_spend (client_id, month, lead_source_id, kind, amount) "
                     "values (%s, '2026-11-01', %s, 'override', 10)", (CLIENT_A, sid))


def test_spend_tags_stay_inside_the_tenant(conn):
    line = add_line(conn)
    other = source_id(conn, CLIENT_B)
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        conn.execute("insert into public.spend_line_sources (spend_line_id, client_id, lead_source_id) values (%s, %s, %s)",
                     (line, CLIENT_A, other))


def test_ad_spend_by_month_follows_campaign_type_and_permission(conn):
    line = add_line(conn)
    ad_day(conn, "2026-11-03", 100)
    ad_day(conn, "2026-11-04", 40, channel="LOCAL_SERVICES", camp="2")
    ad_day(conn, "2026-12-01", 7)
    act_as(conn, OPERATOR_A)
    conn.execute("insert into public.spend_line_accounts (spend_line_id, client_id, connection_id) values (%s, %s, %s)",
                 (line, CLIENT_A, CONN_A))
    got = rows(conn, "select month::text, cost::text from public.ad_spend_by_month(%s, '2026-11-01', '2026-12-31') order by 1",
               (CLIENT_A,))
    assert got == [("2026-11-01", "140.00"), ("2026-12-01", "7.00")]
    conn.execute("update public.spend_line_accounts set campaign_type = 'LOCAL_SERVICES'")
    got = rows(conn, "select month::text, cost::text from public.ad_spend_by_month(%s, '2026-11-01', '2026-12-31')", (CLIENT_A,))
    assert got == [("2026-11-01", "40.00")]
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select * from public.ad_spend_by_month(%s, '2026-11-01', '2026-12-31')", (CLIENT_A,))


def test_spend_line_links_only_to_ad_accounts(conn):
    line = add_line(conn)
    act_as(conn, ADMIN)
    jt = str(rows(conn, "select public.connect_api_key(%s, 'jobtread'::public.provider, 'org-x', %s)", (CLIENT_A, CT))[0][0])
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        conn.execute("insert into public.spend_line_accounts (spend_line_id, client_id, connection_id) values (%s, %s, %s)",
                     (line, CLIENT_A, jt))


# --- notes, preferences, settings ---------------------------------------------------------

def test_month_notes_owner_reads_staff_writes(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("insert into public.month_notes (client_id, month, notes) values (%s, '2026-11-01', 'Storm week')", (CLIENT_A,))
    act_as(conn, OWNER_A)
    assert rows(conn, "select notes from public.month_notes") == [("Storm week",)]
    assert conn.execute("update public.month_notes set notes = 'x'").rowcount == 0
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.month_notes") == [(0,)]


def test_month_must_be_the_first_of_the_month(conn):
    act_as(conn, OPERATOR_A)
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("insert into public.month_notes (client_id, month) values (%s, '2026-11-02')", (CLIENT_A,))


def test_preferences_are_per_user(conn):
    act_as(conn, OWNER_A)
    conn.execute("insert into public.user_preferences (hide_spend, cpl_mode) values (true, 'ad_only')")
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.user_preferences") == [(0,)]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.user_preferences (user_id) values (%s)", (OWNER_A,))


def test_ranking_weights_are_checked(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("""update public.client_playbook set ranking_weights = '{"set_rate": 40, "avg_job": 20, "cpl": 20, "cpa": 20}'""")
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        conn.execute("""update public.client_playbook set ranking_weights = '{"set_rate": 40}'""")


def test_owner_cannot_change_counting_settings(conn):
    act_as(conn, OWNER_A)
    assert conn.execute("update public.client_playbook set month_boundary = 'utc'").rowcount == 0


# --- CRM facts --------------------------------------------------------------------------------

def connect_crm(conn):
    act_as(conn, ADMIN)
    cid = str(rows(conn, "select public.connect_api_key(%s, 'jobtread'::public.provider, 'org-acme', %s)", (CLIENT_A, CT))[0][0])
    set_secret(conn)
    return cid


def store(conn, cid, jobs):
    act_as(conn, None)
    return rows(conn, "select public.store_crm_jobs(%s, %s, '{}'::jsonb, %s)", (cid, json.dumps(jobs), SECRET))[0][0]


def job(i, **kw):
    base = {"id": f"job-{i}", "received_at": "2026-11-03T17:00:00Z", "name": f"Customer {i}", "source": "Angi",
            "status": "new", "number": f"{1000 + i}", "sales_rep": "Pat Q"}
    return {**base, **kw}


def test_sync_stores_reps_and_weekly_facts(conn):
    cid = connect_crm(conn)
    store(conn, cid, [job(1, status="won", value=5000, won_at="2026-11-10T18:00:00Z",
                          appointment_set_at="2026-11-04T18:00:00Z", first_estimate_sent_on="2026-11-06",
                          first_signed_at="2026-11-10T18:00:00Z", first_signed_value=4500,
                          child_signings=[{"at": "2026-11-12T18:00:00Z", "value": 250}]),
                      job(2, sales_rep=None)])
    act_as(conn, OWNER_A)
    got = rows(conn, "select crm_number, sales_rep, appointment_set_at is not null, first_estimate_sent_on::text, "
                     "first_signed_value::text, jsonb_array_length(child_signings) from public.leads "
                     "where external_source = 'jobtread' order by crm_number")
    assert got == [("1001", "Pat Q", True, "2026-11-06", "4500.00", 1), ("1002", None, False, None, None, 0)]
    assert rows(conn, "select name from public.salespeople") == [("Pat Q",)]


def test_skip_setting_adds_new_sources_uncounted(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("update public.client_playbook set unlisted_sources = 'skip'")
    cid = connect_crm(conn)
    store(conn, cid, [job(1, source="Brand new source"), job(2, source=None)])
    act_as(conn, OWNER_A)
    got = dict(rows(conn, "select name, counted from public.lead_sources where name in ('Brand new source', 'Not set in CRM')"))
    assert got == {"Brand new source": False, "Not set in CRM": False}
    assert rows(conn, "select count(*) from public.leads where external_source = 'jobtread'") == [(2,)]


def test_crm_leads_cannot_be_edited_or_faked(conn):
    cid = connect_crm(conn)
    store(conn, cid, [job(1)])
    act_as(conn, OWNER_A)
    conn.execute("update public.leads set notes = 'called back' where external_id = 'job-1'")
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        conn.execute("update public.leads set status = 'won', job_value = 99999 where external_id = 'job-1'")
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        conn.execute("update public.leads set sales_rep = 'Me' where external_id = 'job-1'")
    sid = source_id(conn)
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        conn.execute("insert into public.leads (client_id, lead_source_id, external_source, external_id) "
                     "values (%s, %s, 'jobtread', 'fake')", (CLIENT_A, sid))
    # a lead typed in by hand stays editable
    lid = rows(conn, "insert into public.leads (client_id, lead_source_id) values (%s, %s) returning id", (CLIENT_A, sid))[0][0]
    conn.execute("update public.leads set status = 'won', job_value = 100 where id = %s", (lid,))


def test_do_not_group_is_not_a_group(conn):
    connect_crm(conn)
    act_as(conn, OPERATOR_A)
    conn.execute("insert into public.crm_job_groups (client_id, parent_job_id, child_job_ids) values (%s, 'p', '{c}')", (CLIENT_A,))
    conn.execute("insert into public.crm_job_groups (client_id, name, decision, job_numbers) "
                 "values (%s, 'Hill jobs', 'do_not_group', '{1001,1002}')", (CLIENT_A,))
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        conn.execute("insert into public.crm_job_groups (client_id, decision, job_numbers) values (%s, 'do_not_group', '{1}')", (CLIENT_A,))
    act_as(conn, None)
    groups, settings = rows(conn, "select job_groups, settings from public.scheduler_crm_targets(%s, %s)", (SECRET, CLIENT_A))[0]
    assert groups == [{"parent": "p", "children": ["c"]}]
    assert settings["not_splits"] == [["1001", "1002"]]
    assert settings["estimate_doc_names"] == ["Proposal", "Contract"]


def test_last_sync_visible_to_members_only(conn):
    cid = connect_crm(conn)
    store(conn, cid, [job(1)])
    act_as(conn, OWNER_A)
    assert rows(conn, "select status::text from public.crm_last_sync(%s)", (CLIENT_A,)) == [("succeeded",)]
    act_as(conn, OWNER_B)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select * from public.crm_last_sync(%s)", (CLIENT_A,))


# --- ad history backfill and the team list -------------------------------------------------------

def test_ad_backfill_runs_once_per_account(conn):
    set_secret(conn)
    act_as(conn, None)
    start = rows(conn, "select public.ads_backfill_start(%s, %s)", (CONN_A, SECRET))[0][0]
    assert start is not None and start.month == 1 and start.day == 1
    conn.execute("select public.record_ads_history(%s, %s, %s)", (CONN_A, start, SECRET))
    assert rows(conn, "select public.ads_backfill_start(%s, %s)", (CONN_A, SECRET)) == [(None,)]
    with pytest.raises(psycopg.errors.InsufficientPrivilege), conn.transaction():
        rows(conn, "select public.ads_backfill_start(%s, %s)", (CONN_A, "x" * 48))
    act_as(conn, OPERATOR_A)
    assert rows(conn, "select first_day = %s from public.ad_history_start(%s)", (start, CLIENT_A)) == [(True,)]


def test_team_financials_list_is_staff_only(conn):
    act_as(conn, OPERATOR_A)
    got = rows(conn, "select user_id::text, can_see_financials from public.member_financials(%s) order by 1", (CLIENT_A,))
    assert (OWNER_A, False) in got
    act_as(conn, OWNER_A)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select * from public.member_financials(%s)", (CLIENT_A,))


def test_import_key_is_unique_per_client(conn):
    act_as(conn, OPERATOR_A)
    q = ("insert into public.spend_lines (client_id, name, category, amount, frequency, start_date, import_key) "
         "values (%s, 'X', 'ad_spend', 1, 'monthly', '2026-01-01', 'legacy-1')")
    conn.execute(q, (CLIENT_A,))
    with pytest.raises(psycopg.errors.UniqueViolation):
        conn.execute(q, (CLIENT_A,))


def test_source_color_must_be_a_hex_color(conn):
    act_as(conn, OPERATOR_A)
    sid = rows(conn, "select id from public.lead_sources where client_id = %s limit 1", (CLIENT_A,))[0][0]
    conn.execute("update public.lead_sources set color = '#336699' where id = %s", (sid,))
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        conn.execute("update public.lead_sources set color = 'navy' where id = %s", (sid,))
