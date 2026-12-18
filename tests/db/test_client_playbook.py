"""Acceptance for per-client lead sources, playbook and goals."""
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, CLIENT_B, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, OWNER_B, act_as, rows


def test_every_client_gets_defaults(conn):
    act_as(conn, ADMIN)
    got = rows(conn, "select client_id::text, count(*) from public.lead_sources group by 1 order by 1")
    assert got == [(CLIENT_A, 9), (CLIENT_B, 9)]
    assert rows(conn, "select count(*) from public.client_playbook")[0][0] == 2


def test_new_client_is_seeded(conn):
    act_as(conn, ADMIN)
    cid = rows(conn, "insert into public.clients (slug, name) values ('new-co', 'New Co') returning id")[0][0]
    assert rows(conn, "select count(*) from public.lead_sources where client_id = %s", (cid,))[0][0] == 9
    assert rows(conn, "select close_rate_basis::text from public.client_playbook where client_id = %s", (cid,)) == [("leads",)]


@pytest.mark.parametrize("user", [ADMIN, OPERATOR_A])
def test_staff_shape_sources(conn, user):
    act_as(conn, user)
    conn.execute("insert into public.lead_sources (client_id, name, channel, is_paid) values (%s, 'Angi', 'marketplace', true)", (CLIENT_A,))
    conn.execute("update public.lead_sources set name = 'Calls' where client_id = %s and name = 'Phone call'", (CLIENT_A,))
    names = [r[0] for r in rows(conn, "select name from public.lead_sources where client_id = %s", (CLIENT_A,))]
    assert "Angi" in names and "Calls" in names and "Phone call" not in names


def test_owner_reads_but_cannot_change_sources(conn):
    act_as(conn, OWNER_A)
    assert rows(conn, "select count(*) from public.lead_sources")[0][0] == 9
    conn.execute("update public.lead_sources set name = 'x' where client_id = %s", (CLIENT_A,))
    assert rows(conn, "select count(*) from public.lead_sources where name = 'x'")[0][0] == 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.lead_sources (client_id, name) values (%s, 'Mine')", (CLIENT_A,))


@pytest.mark.parametrize("user", [OWNER_B, OPERATOR_B, OUTSIDER])
def test_sources_isolated(conn, user):
    act_as(conn, user)
    assert rows(conn, "select count(*) from public.lead_sources where client_id = %s", (CLIENT_A,))[0][0] == 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.lead_sources (client_id, name) values (%s, 'Sneaky')", (CLIENT_A,))


def test_source_names_unique_per_client(conn):
    act_as(conn, ADMIN)
    conn.execute("insert into public.lead_sources (client_id, name) values (%s, 'Supplier program')", (CLIENT_A,))
    conn.execute("insert into public.lead_sources (client_id, name) values (%s, 'Supplier program')", (CLIENT_B,))
    with pytest.raises(psycopg.errors.UniqueViolation):
        conn.execute("insert into public.lead_sources (client_id, name) values (%s, ' referral ')", (CLIENT_A,))


def test_source_in_use_cannot_be_deleted(conn):
    act_as(conn, ADMIN)
    sid = rows(conn, "select id from public.lead_sources where client_id = %s and name = 'Referral'", (CLIENT_A,))[0][0]
    conn.execute("insert into public.leads (client_id, lead_source_id) values (%s, %s)", (CLIENT_A, sid))
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        conn.execute("delete from public.lead_sources where id = %s", (sid,))


def test_deleting_client_still_cascades(conn):
    act_as(conn, ADMIN)
    sid = rows(conn, "select id from public.lead_sources where client_id = %s and name = 'Referral'", (CLIENT_B,))[0][0]
    conn.execute("insert into public.leads (client_id, lead_source_id) values (%s, %s)", (CLIENT_B, sid))
    conn.execute("reset role")
    conn.execute("delete from public.clients where id = %s", (CLIENT_B,))
    assert rows(conn, "select count(*) from public.lead_sources where client_id = %s", (CLIENT_B,))[0][0] == 0


def test_source_cannot_move_client(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("update public.lead_sources set client_id = %s where client_id = %s", (CLIENT_B, CLIENT_A))


def test_playbook_staff_edit_owner_reads(conn):
    act_as(conn, OPERATOR_A)
    conn.execute(
        "update public.client_playbook set stage_labels = %s, hidden_stages = '{quoted}', close_rate_basis = 'appointments', "
        "business_goals = 'Fill the fall schedule with siding jobs' where client_id = %s",
        (json.dumps({"booked": "Estimate set", "won": "Contract signed"}), CLIENT_A),
    )
    act_as(conn, OWNER_A)
    got = rows(conn, "select stage_labels, hidden_stages::text[], close_rate_basis::text from public.client_playbook")
    assert got == [({"booked": "Estimate set", "won": "Contract signed"}, ["quoted"], "appointments")]
    conn.execute("update public.client_playbook set business_goals = 'hacked' where client_id = %s", (CLIENT_A,))
    assert rows(conn, "select business_goals from public.client_playbook")[0][0].startswith("Fill")


@pytest.mark.parametrize("labels", [{"nope": "X"}, {"won": ""}, {"won": 5}])
def test_playbook_rejects_bad_labels(conn, labels):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        conn.execute("update public.client_playbook set stage_labels = %s where client_id = %s", (json.dumps(labels), CLIENT_A))


@pytest.mark.parametrize("stage", ["new", "won"])
def test_cannot_hide_core_stages(conn, stage):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("update public.client_playbook set hidden_stages = %s where client_id = %s", ([stage], CLIENT_A))


def test_goals(conn):
    act_as(conn, OPERATOR_A)
    conn.execute("insert into public.client_goals (client_id, metric, period, target) values (%s, 'leads', 'month', 80)", (CLIENT_A,))
    conn.execute("insert into public.client_goals (client_id, metric, target, channel) values (%s, 'revenue', 250000, 'paid_search')", (CLIENT_A,))
    act_as(conn, OWNER_B)
    assert rows(conn, "select count(*) from public.client_goals")[0][0] == 0
    act_as(conn, OWNER_A)
    assert rows(conn, "select count(*) from public.client_goals")[0][0] == 2
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.client_goals (client_id, metric, target) values (%s, 'won', 5)", (CLIENT_A,))


def test_goal_source_must_belong_to_client(conn):
    act_as(conn, ADMIN)
    sid_b = rows(conn, "select id from public.lead_sources where client_id = %s limit 1", (CLIENT_B,))[0][0]
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        conn.execute("insert into public.client_goals (client_id, metric, target, lead_source_id) values (%s, 'leads', 5, %s)", (CLIENT_A, sid_b))


@pytest.mark.parametrize("bad", [
    "insert into public.client_goals (client_id, metric, target) values ('{c}', 'leads', 0)",
    "insert into public.client_goals (client_id, metric, target) values ('{c}', 'close_rate', 150)",
])
def test_goal_checks(conn, bad):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute(bad.format(c=CLIENT_A))
