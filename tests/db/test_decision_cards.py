"""ADR 0011: decision cards for alerts and website fixes. Synthetic data only."""
import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, CLIENT_B, CONN_A, OPERATOR_A, OUTSIDER, OWNER_A, act_as, rows
from test_site_edits import apply_ok, connect, decide, draft, publish, record
from test_site_edits import set_secret as site_secret
from test_trust_fixes import STEADY, alerts, clicks, crm, lead_ages, nightly

DROP = [d for d in STEADY if d > 7] + [5, 6]


def cards(conn, where="origin = 'auto_observation'"):
    conn.execute("reset role")
    return rows(conn, f"select title, needs_call, call from public.flo_memory where {where} order by created_at, title")


def open_card(conn, user=ADMIN, alert="leads"):
    act_as(conn, user)
    return rows(conn, "select public.open_alert_card(%s, %s)", (CLIENT_A, alert))[0][0]


def call(conn, card, choice):
    act_as(conn, ADMIN)
    conn.execute("update public.flo_memory set call = %s, call_why = 'because' where id = %s", (choice, card))


def shown(conn):
    act_as(conn, ADMIN)
    return rows(conn, "select public.alert_cards(%s)", (CLIENT_A,))[0][0]


def last_week(conn, card):
    """Moves a card's key to an earlier week, as if it had been opened then."""
    conn.execute("reset role")
    conn.execute("update public.flo_memory set dedupe_key = 'leads-week:2020-W01:down' where id = %s", (card,))


def drop(conn):
    crm(conn, hours_ago=1)
    lead_ages(conn, DROP)


# --- alerts -------------------------------------------------------------------------------------

def test_an_alert_opens_one_card_that_needs_a_call(conn):
    drop(conn)
    nightly(conn)
    nightly(conn)
    got = cards(conn)
    assert len(got) == 1 and got[0][0].startswith("Leads down") and got[0][1:] == (True, None)
    assert str(open_card(conn)) == shown(conn)["leads"]["id"]   # the Overview button finds the same card
    assert len(cards(conn)) == 1


def test_the_button_works_before_the_nightly_job(conn):
    drop(conn)
    assert shown(conn) == {}
    call(conn, open_card(conn), "act")
    assert shown(conn)["leads"]["call"] == "act"
    assert rows(conn, "select happened_on = (now() at time zone 'America/Los_Angeles')::date from public.flo_memory") == [(True,)]


def test_the_proof_is_frozen_once_a_call_is_made(conn):
    drop(conn)
    card = open_card(conn)
    call(conn, card, "act")
    before = rows(conn, "select evidence, needs_call, decided_by::text, decided_at is not null from public.flo_memory where id = %s", (card,))[0]
    assert before[0]["alert"] == "leads" and before[1:] == (False, ADMIN, True)
    conn.execute("reset role")
    conn.execute("delete from public.leads where client_id = %s and received_at > now() - interval '7 days'", (CLIENT_A,))
    nightly(conn)
    conn.execute("update public.flo_memory set evidence = '{}' where id = %s", (card,))
    ev, latest = rows(conn, "select evidence, latest from public.flo_memory where id = %s", (card,))[0]
    assert ev == before[0] and latest["last7"] < ev["last7"]


@pytest.mark.parametrize("choice", ["act", "watch"])
def test_next_week_the_same_problem_stays_on_its_card(conn, choice):
    drop(conn)
    card = open_card(conn)
    call(conn, card, choice)
    last_week(conn, card)
    nightly(conn)
    assert len(cards(conn)) == 1 and shown(conn)["leads"]["id"] == str(card)


def test_ignore_is_quiet_for_the_week_only(conn):
    drop(conn)
    card = open_card(conn)
    call(conn, card, "ignore")
    nightly(conn)
    assert len(cards(conn)) == 1 and shown(conn)["leads"]["call"] == "ignore"
    last_week(conn, card)
    assert shown(conn) == {}
    nightly(conn)
    assert [c[1:] for c in cards(conn)] == [(False, "ignore"), (True, None)]


def test_a_forgotten_card_does_not_swallow_new_alerts(conn):
    drop(conn)
    card = open_card(conn)
    call(conn, card, "act")
    last_week(conn, card)
    conn.execute("update public.flo_memory set review_on = current_date - 15 where id = %s", (card,))
    nightly(conn)
    assert len(cards(conn)) == 2


def test_back_to_normal_stops_asking_and_can_ask_again(conn):
    drop(conn)
    nightly(conn)
    lead_ages(conn, [1, 2, 3, 4, 7])
    nightly(conn)
    assert [c[1:] for c in cards(conn)] == [(False, None)]
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.ObjectNotInPrerequisiteState):
        with conn.transaction():
            rows(conn, "select public.open_alert_card(%s, 'leads')", (CLIENT_A,))
    conn.execute("reset role")
    conn.execute("delete from public.leads where client_id = %s and received_at > now() - interval '5 days'", (CLIENT_A,))
    nightly(conn)
    assert [c[1:] for c in cards(conn)] == [(True, None)]


def test_stale_data_leaves_cards_alone(conn):
    drop(conn)
    nightly(conn)
    conn.execute("update public.connections set status = 'error' where client_id = %s and provider = 'jobtread'", (CLIENT_A,))
    nightly(conn)
    assert [c[1:] for c in cards(conn)] == [(True, None)]


def test_search_clicks_get_their_own_card(conn):
    conn.execute("reset role")
    for i in range(36):
        clicks(conn, 2 + i, 2 if i < 7 else 10)
    nightly(conn)
    got = cards(conn)
    assert len(got) == 1 and got[0][0].startswith("Google search clicks down") and got[0][1]
    assert list(shown(conn)) == ["clicks"]


@pytest.mark.parametrize("user", [OPERATOR_A, OWNER_A, OUTSIDER, None])
def test_cards_are_for_admins(conn, user):
    drop(conn)
    act_as(conn, user)
    for q in ("select public.open_alert_card(%s, 'leads')", "select public.alert_cards(%s)"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with conn.transaction():
                rows(conn, q, (CLIENT_A,))


# --- website fixes ------------------------------------------------------------------------------

def go_live(conn, n):
    act_as(conn, ADMIN)
    connect(conn)
    fixes = [draft(conn) for _ in range(n)]
    site_secret(conn)
    for f in fixes:
        apply_ok(conn, f)
    publish(conn)
    act_as(conn, None)
    for f in fixes:
        record(conn, f, True, user=OPERATOR_A, cp="P")
    return fixes


def undo(conn, fix):
    act_as(conn, ADMIN)
    decide(conn, fix, "undo")
    act_as(conn, None)
    record(conn, fix, True, user=ADMIN, cp="U")


def fix_cards(conn):
    conn.execute("reset role")
    return rows(conn, "select title, call, acted_on is not null, review_on - happened_on, verdict::text, decided_by::text, "
                      "jsonb_array_length(change->'fixes') from public.flo_memory where dedupe_key like 'site-fixes:%%'")


def test_a_published_fix_gets_a_card(conn):
    go_live(conn, 1)
    assert fix_cards(conn) == [("Website fix live: Better title", "act", True, 28, "pending", OPERATOR_A, 1)]


def test_fixes_published_together_share_a_card(conn):
    a, b = go_live(conn, 2)
    assert [c[0] for c in fix_cards(conn)] == ["Website: 2 fixes went live"]
    undo(conn, a)
    assert [(c[0], c[4]) for c in fix_cards(conn)] == [("Website: 1 of 2 fixes live", "pending")]
    undo(conn, b)
    assert [(c[0], c[3], c[4]) for c in fix_cards(conn)] == [("Website: 2 fixes undone", None, "unclear")]


def test_a_card_problem_never_blocks_publishing(conn):
    conn.execute("reset role")
    conn.execute("alter table public.flo_memory add constraint boom check (coalesce(dedupe_key, '') not like 'site-fixes:%')")
    fix = go_live(conn, 1)[0]
    conn.execute("reset role")
    assert rows(conn, "select status from public.site_edits where id = %s", (fix,)) == [("published",)]
    assert fix_cards(conn) == []


# --- SEO work -----------------------------------------------------------------------------------

def seo(conn):
    return alerts(conn)["seo_work"]


def test_quiet_seo_is_noticed_until_work_is_recorded(conn):
    conn.execute("reset role")
    conn.execute("update public.connections set status = 'active', external_account_id = 'sc' where id = %s", (CONN_A,))
    conn.execute("update public.connections set provider = 'search_console' where id = %s", (CONN_A,))
    assert seo(conn) == {"last": None, "days": None, "idle": True}
    act_as(conn, ADMIN)
    conn.execute("insert into public.flo_memory (client_id, kind, title, channel, call, happened_on) "
                 "values (%s, 'decision', 'Write city pages', 'seo_organic', 'act', current_date - 20)", (CLIENT_A,))
    assert seo(conn)["idle"] is True          # deciding isn't doing
    act_as(conn, ADMIN)
    conn.execute("update public.flo_memory set action = 'Wrote two pages' where title = 'Write city pages'")
    got = seo(conn)
    assert (got["days"], got["idle"]) == (0, False)


def test_old_work_goes_quiet_and_a_fix_counts(conn):
    fix = go_live(conn, 1)[0]
    assert seo(conn)["idle"] is False
    conn.execute("reset role")
    conn.execute("update public.site_edits set published_at = now() - interval '15 days' where id = %s", (fix,))
    assert (seo(conn)["days"], seo(conn)["idle"]) == (15, True)


def test_no_seo_reminder_without_a_connection(conn):
    conn.execute("reset role")
    conn.execute("update public.connections set status = 'pending' where client_id = %s", (CLIENT_A,))
    assert seo(conn) is None


def test_clients_do_not_mix(conn):
    drop(conn)
    nightly(conn)
    assert rows(conn, "select count(*) from public.flo_memory where client_id = %s", (CLIENT_B,)) == [(0,)]
