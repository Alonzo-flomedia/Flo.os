"""ADR 0012: page builder drafts, spending cap and hand-off to website fixes. Synthetic data only."""
import json

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OPERATOR_B, OUTSIDER, OWNER_A, act_as, rows
from test_site_edits import SECRET, Denied, WrongState, connect, raises, set_secret

FACTS = ["Licensed since 2001", "Free estimates", "Family owned"]
SETTINGS = "select public.save_page_settings(%s, %s, %s, 'moonshotai/kimi-k3.1-pro', 'google/gemini-4-hydrogen')"
START = "select public.start_page_draft(%s, 'north', %s, 'roofing', 'Springfield', 'Example County', 'Roofing', null)"
CLAIM = "select public.claim_page_step(%s, %s)"
RECORD = "select public.record_page_step(%s, %s, %s, %s, %s, %s, %s)"
SITE = {"origin": "https://example.com", "dir": "src/data/localPages"}
PAGE = {"h1": "Roofing in Springfield", "status": "published"}


def setup(conn, user=ADMIN, cap=20):
    set_secret(conn)
    act_as(conn, user)
    connect(conn)
    conn.execute(SETTINGS, (CLIENT_A, FACTS, cap))


def start(conn, city="springfield"):
    return rows(conn, START, (CLIENT_A, city))[0][0]


def step(conn, draft, status, patch=None, cost=0.1, err=None):
    act_as(conn, None)
    got = rows(conn, CLAIM, (SECRET, draft))[0][0]
    assert got is not None
    ok = rows(conn, RECORD, (SECRET, draft, got["attempt"], status, json.dumps(patch or {}), err,
                             json.dumps([{"model": "m/x", "tokens_in": 10, "tokens_out": 5, "cost": cost}])))[0][0]
    return got, ok


def to_ready(conn, draft, clean=True):
    step(conn, draft, "writing", {"site": SITE, "research": {"facts": []}})
    step(conn, draft, "checking", {"page": PAGE})
    step(conn, draft, "ready", {"checks": {"clean": clean}})


def field(conn, draft, col="status"):
    conn.execute("reset role")
    return rows(conn, f"select {col} from public.page_drafts where id = %s", (draft,))[0][0]


def test_a_page_goes_from_request_to_a_waiting_fix(conn):
    setup(conn, OPERATOR_A)
    d = start(conn)
    got, ok = step(conn, d, "writing", {"site": SITE, "research": {"facts": []}})
    assert ok and got["facts"] == FACTS and got["writer_model"] == "moonshotai/kimi-k3.1-pro"
    step(conn, d, "checking", {"page": PAGE})
    step(conn, d, "ready", {"checks": {"clean": True}})
    act_as(conn, OPERATOR_A)
    fix = rows(conn, "select public.send_page_draft(%s)", (d,))[0][0]
    kind, st, path, url, edits = rows(
        conn, "select kind, status, file_path, page_url, edits from public.site_edits where id = %s", (fix,))[0]
    assert (kind, st) == ("create", "proposed")
    assert path == "src/data/localPages/north--springfield--roofing.json"
    assert url == "https://example.com/north/springfield/roofing"
    assert json.loads(edits[0]["new_text"]) == PAGE
    assert float(rows(conn, "select sum(cost_usd) from public.ai_usage")[0][0]) == 0.3
    raises(conn, WrongState, "select public.send_page_draft(%s)", (d,))      # once
    conn.execute("select * from public.decide_site_edit(%s, 'reject')", (fix,))
    assert rows(conn, "select public.send_page_draft(%s)", (d,))[0][0] != fix  # again after a rejection


def test_open_questions_need_a_person(conn):
    setup(conn)
    d = start(conn)
    to_ready(conn, d, clean=False)
    act_as(conn, ADMIN)
    raises(conn, WrongState, "select public.send_page_draft(%s)", (d,))
    assert rows(conn, "select public.send_page_draft(%s, true)", (d,))[0][0]


def test_only_staff(conn):
    setup(conn)
    d = start(conn)
    for user in (OWNER_A, OPERATOR_B, OUTSIDER):
        act_as(conn, user)
        assert rows(conn, "select id from public.page_drafts") == []
        assert rows(conn, "select client_id from public.page_settings") == []
        assert rows(conn, "select id from public.ai_usage") == []
        raises(conn, Denied, SETTINGS, (CLIENT_A, FACTS, 5))
        raises(conn, Denied, START, (CLIENT_A, "other"))
        raises(conn, Denied, "select public.decide_page_draft(%s, 'discard')", (d,))
        raises(conn, Denied, "select public.send_page_draft(%s, true)", (d,))
        raises(conn, Denied, CLAIM, ("wrong" * 10, d))
        raises(conn, Denied, RECORD, ("wrong" * 10, d, 1, "ready", "{}", None, "[]"))
    act_as(conn, ADMIN)
    raises(conn, Denied, "update public.page_drafts set status = 'ready'")
    raises(conn, Denied, "delete from public.ai_usage")


def test_start_needs_facts_a_connection_and_a_free_slot(conn):
    set_secret(conn)
    act_as(conn, ADMIN)
    raises(conn, WrongState, START, (CLIENT_A, "springfield"))               # not connected
    connect(conn)
    raises(conn, WrongState, START, (CLIENT_A, "springfield"))               # no facts
    conn.execute(SETTINGS, (CLIENT_A, ["", " One ", "Two"], 20))
    raises(conn, WrongState, START, (CLIENT_A, "springfield"))               # blanks don't count
    conn.execute(SETTINGS, (CLIENT_A, FACTS, 20))
    d = start(conn)
    raises(conn, WrongState, START, (CLIENT_A, "shelbyville"))               # one at a time
    to_ready(conn, d)
    act_as(conn, ADMIN)
    raises(conn, WrongState, START, (CLIENT_A, "springfield"))               # same page
    conn.execute("select public.decide_page_draft(%s, 'discard')", (d,))
    assert start(conn) != d


def test_cap_stops_before_spending(conn):
    setup(conn, cap=1)
    d = start(conn)
    step(conn, d, "writing", {"site": SITE}, cost=1.0)
    act_as(conn, None)
    assert rows(conn, CLAIM, (SECRET, d))[0][0] is None
    assert field(conn, d) == "failed" and "cap" in field(conn, d, "error")
    act_as(conn, ADMIN)
    raises(conn, WrongState, "select public.decide_page_draft(%s, 'retry')", (d,))
    conn.execute(SETTINGS, (CLIENT_A, FACTS, 5))
    conn.execute("select public.decide_page_draft(%s, 'retry')", (d,))
    assert field(conn, d) == "writing"


def test_a_step_runs_once_and_a_late_result_is_ignored(conn):
    setup(conn)
    d = start(conn)
    act_as(conn, None)
    a = rows(conn, CLAIM, (SECRET, d))[0][0]["attempt"]
    assert rows(conn, CLAIM, (SECRET, d))[0][0] is None                      # held
    conn.execute("reset role")
    conn.execute("update public.page_drafts set lease_until = now() - interval '1 minute' where id = %s", (d,))
    act_as(conn, ADMIN)
    conn.execute("select public.decide_page_draft(%s, 'retry')", (d,))
    act_as(conn, None)
    b = rows(conn, CLAIM, (SECRET, d))[0][0]["attempt"]
    assert b > a
    use = json.dumps([{"model": "m/x", "cost": 0.2}])
    assert rows(conn, RECORD, (SECRET, d, a, "ready", "{}", None, use))[0][0] is False
    assert field(conn, d) == "researching"
    assert float(rows(conn, "select sum(cost_usd) from public.ai_usage")[0][0]) == 0.2  # still counted


def test_failure_retry_and_change(conn):
    setup(conn)
    d = start(conn)
    step(conn, d, "failed", err="No answer")
    assert (field(conn, d), field(conn, d, "failed_step")) == ("failed", "researching")
    act_as(conn, ADMIN)
    conn.execute("select public.decide_page_draft(%s, 'retry')", (d,))
    to_ready(conn, d)
    act_as(conn, ADMIN)
    raises(conn, WrongState, "select public.decide_page_draft(%s, 'change', ' ')", (d,))
    conn.execute("select public.decide_page_draft(%s, 'change', 'Shorter intro')", (d,))
    assert field(conn, d) == "fixing" and field(conn, d, "checks")["asked"] == "Shorter intro"
