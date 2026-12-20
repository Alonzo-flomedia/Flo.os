"""Acceptance for the CRM sync (ADR 0006). Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, CLIENT_B, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "j" * 48
CT = "v1:aXY=:dGFn:Y3Q="  # shape-valid fake ciphertext


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def connect(conn, client=CLIENT_A, provider="jobtread", account="org-acme"):
    return rows(conn, "select public.connect_api_key(%s, %s::public.provider, %s, %s)",
                (client, provider, account, CT))[0][0]


def job(i, **kw):
    base = {"id": f"job-{i}", "received_at": "2026-12-01T17:00:00Z", "name": f"Customer {i}",
            "zip": "90001", "source": "Angi", "status": "new"}
    return {**base, **kw}


def store(conn, cid, jobs, secret=SECRET):
    return rows(conn, "select public.store_crm_jobs(%s, %s, %s, %s)",
                (cid, json.dumps(jobs), json.dumps({"jobs_read": len(jobs)}), secret))[0][0]


def leads(conn):
    return rows(conn, "select external_id, status::text, job_value, appointment_at is not null, won_at is not null "
                      "from public.leads where external_source = 'jobtread' order by external_id")


@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A])
def test_staff_connect_with_a_key(conn, user):
    act_as(conn, user)
    cid = connect(conn)
    assert rows(conn, "select status::text, external_account_id from public.connections where id = %s", (cid,)) \
        == [("active", "org-acme")]
    assert rows(conn, "select source_field from public.crm_settings where client_id = %s", (CLIENT_A,)) == [("Source",)]


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, OUTSIDER])
def test_owners_and_outsiders_cannot_connect(conn, user):
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        connect(conn)


def test_reconnect_reuses_the_existing_connection(conn):
    act_as(conn, OPERATOR_B)
    cid = connect(conn, client=CLIENT_B, account="org-new")
    assert str(cid) == "20000000-0000-4000-c000-00000000000b"  # fixture's pending JobTread connection
    conn.execute("reset role")  # secret_ref is withheld from members by column privilege
    assert rows(conn, "select secret_ref from public.connections where id = %s", (cid,)) == [(None,)]


def test_only_key_providers(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        connect(conn, provider="google_ads")


def test_sync_writes_leads_and_adds_unknown_sources(conn):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, None)
    n = store(conn, cid, [
        job(1),
        job(2, source="Brand new source", status="booked", appointment_at="2026-12-03T18:00:00Z"),
        job(3, status="won", won_at="2026-12-05T18:00:00Z", value=12500.5, appointment_at="2026-12-02T18:00:00Z"),
        job(4, source=None),
    ])
    assert n == 4
    act_as(conn, OWNER_A)
    assert leads(conn) == [
        ("job-1", "new", None, False, False),
        ("job-2", "booked", None, True, False),
        ("job-3", "won", 12500.50, True, True),
        ("job-4", "new", None, False, False),
    ]
    names = {r[0] for r in rows(conn, "select name from public.lead_sources where client_id = %s", (CLIENT_A,))}
    assert {"Brand new source", "Not set in CRM"} <= names
    assert rows(conn, "select count(*) from public.leads where client_id = %s", (CLIENT_B,)) == [(0,)]


def test_resync_updates_keeps_notes_and_removes_missing_jobs(conn):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, None)
    store(conn, cid, [job(1), job(2)])
    act_as(conn, OWNER_A)
    conn.execute("update public.leads set notes = 'called back' where external_id = 'job-1'")
    act_as(conn, None)
    store(conn, cid, [job(1, status="lost", appointment_at="2026-12-02T18:00:00Z")])
    act_as(conn, OWNER_A)
    assert leads(conn) == [("job-1", "lost", None, True, False)]
    assert rows(conn, "select notes from public.leads where external_id = 'job-1'") == [("called back",)]


def test_unchanged_resync_writes_nothing(conn):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, None)
    store(conn, cid, [job(1), job(2)])
    assert store(conn, cid, [job(1), job(2)]) == 0


def test_safety_stop_on_mass_removal(conn):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, None)
    store(conn, cid, [job(i) for i in range(30)])
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        store(conn, cid, [job(i) for i in range(10)])


@pytest.mark.parametrize("user", [None, OWNER_A, ADMIN])
def test_nobody_stores_without_the_secret(conn, user):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        store(conn, cid, [job(1)], secret="x" * 48)


def test_targets_need_the_secret_and_carry_groups(conn):
    act_as(conn, OPERATOR_A)
    connect(conn)
    conn.execute("insert into public.crm_job_groups (client_id, name, parent_job_id, child_job_ids) "
                 "values (%s, 'Condo block', 'job-1', '{job-2,job-3}')", (CLIENT_A,))
    set_secret(conn)
    act_as(conn, None)
    got = rows(conn, "select external_account_id, job_groups from public.scheduler_crm_targets(%s, %s)", (SECRET, CLIENT_A))
    assert got == [("org-acme", [{"parent": "job-1", "children": ["job-2", "job-3"]}])]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rows(conn, "select * from public.scheduler_crm_targets(%s)", ("x" * 48,))


def test_owners_read_but_cannot_edit_groups_or_settings(conn):
    act_as(conn, OPERATOR_A)
    connect(conn)
    conn.execute("insert into public.crm_job_groups (client_id, parent_job_id, child_job_ids) values (%s, 'p', '{c}')", (CLIENT_A,))
    act_as(conn, OWNER_A)
    assert rows(conn, "select count(*) from public.crm_job_groups") == [(1,)]
    assert conn.execute("update public.crm_settings set source_field = 'X'").rowcount == 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.crm_job_groups (client_id, parent_job_id, child_job_ids) values (%s, 'q', '{d}')", (CLIENT_A,))


def test_other_tenant_sees_no_groups(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("insert into public.crm_job_groups (client_id, parent_job_id, child_job_ids) values (%s, 'p', '{c}')", (CLIENT_A,))
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.crm_job_groups") == [(0,)]


def test_stage_map_must_use_shared_stages(conn):
    act_as(conn, OPERATOR_A)
    connect(conn)
    conn.execute("""update public.crm_settings set stage_map = '{"Closed Lost": "lost"}'""")
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        conn.execute("""update public.crm_settings set stage_map = '{"Closed Lost": "gone"}'""")


def test_appointment_counts_in_measurement_even_when_lost(conn):
    act_as(conn, ADMIN)
    cid = str(connect(conn))
    set_secret(conn)
    act_as(conn, None)
    store(conn, cid, [job(1, status="lost", appointment_at="2026-12-02T18:00:00Z"), job(2)])
    conn.execute("reset role")
    got = rows(conn, "select app.measure_expectation(%s, '{\"metric\": \"appointments\"}', '2026-12-01', '2026-12-31')",
               (CLIENT_A,))
    assert got == [(1,)]  # the lost lead had an appointment; the new one didn't
