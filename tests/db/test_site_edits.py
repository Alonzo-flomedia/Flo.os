"""Acceptance for website fixes through Base44 (ADR 0008). Synthetic data only."""
import hashlib
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OPERATOR_B, OWNER_A, act_as, rows

SECRET = "j" * 48
CT = "v1:aXY=:dGFn:Y3Q="  # shape-valid fake ciphertext
APP = "0123456789abcdef01234567"
E1 = [{"old_text": "Old title", "new_text": "New title"}]

Denied = psycopg.errors.InsufficientPrivilege
BadValue = psycopg.errors.InvalidParameterValue
WrongState = psycopg.errors.ObjectNotInPrerequisiteState
Check = psycopg.errors.CheckViolation


def raises(conn, exc, query, params=None):
    """Expects `query` to fail with `exc`, inside a savepoint so the test can go on."""
    with pytest.raises(exc):
        with conn.transaction():
            conn.execute(query, params)


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


CONNECT = "select public.connect_api_key(%s, 'base44'::public.provider, %s, %s)"


def connect(conn, account=APP):
    return str(rows(conn, CONNECT, (CLIENT_A, account, CT))[0][0])


DRAFT = "select app.draft_site_edit('acme-remodeling', 'Better title', 'Why', 'https://x.com/a', %s, %s)"


def draft(conn, path="src/data/services.js", edits=E1):
    conn.execute("reset role")
    return rows(conn, DRAFT, (path, json.dumps(edits)))[0][0]


def decide(conn, fix, action):
    return rows(conn, "select status, file_path, edits, was_published from public.decide_site_edit(%s, %s)",
                (fix, action))[0]


def record(conn, fix, ok, user=None, cp=None, before=None, diff=None, err=None, deployed=False):
    return rows(conn, "select public.record_site_edit(%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (SECRET, fix, ok, user, cp, before, diff, err, deployed))[0][0]


def status(conn, fix):
    conn.execute("reset role")
    return rows(conn, "select status from public.site_edits where id = %s", (fix,))[0][0]


def apply_ok(conn, fix, user=ADMIN):
    act_as(conn, user)
    decide(conn, fix, "approve")
    act_as(conn, None)
    return record(conn, fix, True, cp=f"after{fix}", before=f"before{fix}", diff="-a\n+b")


def publish(conn, user=ADMIN):
    act_as(conn, user)
    return [r[0] for r in rows(conn, "select id from public.publish_site_edits(%s)", (CLIENT_A,))]


def test_staff_connect_owner_cannot(conn):
    act_as(conn, OPERATOR_A)
    cid = connect(conn)
    assert rows(conn, "select provider::text, external_account_id from public.connections where id = %s",
                (cid,)) == [("base44", APP)]
    act_as(conn, OWNER_A)
    raises(conn, Denied, CONNECT, (CLIENT_A, APP, CT))


def test_draft_needs_a_connection(conn):
    conn.execute("reset role")
    raises(conn, BadValue, DRAFT, ("index.html", json.dumps(E1)))


@pytest.mark.parametrize("path", ["src/data/services.js", "src/pages/About.jsx", "src/components/x/Hero.jsx",
                                  "public/llms.txt", "index.html", "src/lib/seo.js", "src/App.jsx",
                                  "public/a/b/index.html", "scripts/prerender.cjs", "package.json", "vite.config.js"])
def test_content_paths_allowed(conn, path):
    act_as(conn, ADMIN)
    connect(conn)
    assert draft(conn, path)


@pytest.mark.parametrize("path", ["base44/functions/x/entry.ts", "src/lib/leadForm.js", "src/pages/Login.jsx",
                                  "src/components/MfaFlow.jsx", "src/pages/../lib/a.js", "src/api/base44Client.js",
                                  "src/pages/AdminProjects.jsx", "src/lib/conversions.js", "src/lib/attribution.js",
                                  "src/components/x/QuoteForm.jsx", "src/lib/AuthContext.jsx", "scripts/a/b.cjs",
                                  ".env.local", "src//x.js", "base44/entities/User.jsonc", "package-lock.json",
                                  "src/x.env", "/etc/passwd", "src/a b.js"])
def test_other_paths_refused(conn, path):
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    raises(conn, Check, DRAFT, (path, json.dumps(E1)))


@pytest.mark.parametrize("edits", [[{"old_text": "a", "new_text": "a"}], [{"old_text": "", "new_text": "b"}],
                                   [{"old_text": "a", "new_text": ""}], [{"old_text": "a"}], ["x"],
                                   [{"old_text": "a", "new_text": "b", "replace_all": True}]])
def test_edit_shape_checked(conn, edits):
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    raises(conn, BadValue, DRAFT, ("src/data/a.js", json.dumps(edits)))


CREATE = ("select app.draft_site_edit('acme-remodeling', 'New page', 'r', null, 'public/x/index.html', %s, "
          "'claude', %s)")


def test_create_fix_holds_one_new_file(conn):
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    fix = rows(conn, CREATE, (json.dumps([{"new_text": "<p>hi</p>"}]), "create"))[0][0]
    for bad in ([{"new_text": ""}], [{"old_text": "a", "new_text": "b"}], [{"new_text": "a"}, {"new_text": "b"}]):
        raises(conn, BadValue, CREATE, (json.dumps(bad), "create"))
    raises(conn, BadValue, CREATE, (json.dumps([{"new_text": "a"}]), "delete"))
    act_as(conn, ADMIN)
    assert rows(conn, "select kind from public.decide_site_edit(%s, 'approve')", (fix,)) == [("create",)]


SEO = ("select app.draft_site_edit('acme-remodeling', 'Home title', 'r', null, %s, %s, 'claude', %s)")
SEO_OK = [{"old_text": "", "new_text": "Roofing in Springfield | Acme"}]


@pytest.mark.parametrize("path", ["seo:home_title", "seo:home_description", "seo:pages.Blog.title",
                                  "seo:pages.CityServiceDetail.description"])
def test_seo_settings_allowed(conn, path):
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    assert rows(conn, SEO, (path, json.dumps(SEO_OK), "seo"))


@pytest.mark.parametrize("path, kind", [("seo:canonical_url", "seo"), ("seo:pages.ResetPassword.title", "seo"),
                                        ("seo:pages.Blog.og_image", "seo"), ("seo:pages.1x.title", "seo"),
                                        ("seo:home_title", "edit"), ("src/data/x.js", "seo")])
def test_other_seo_targets_refused(conn, path, kind):
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    edits = SEO_OK if kind == "seo" else E1
    raises(conn, Check, SEO, (path, json.dumps(edits), kind))


def test_seo_fix_goes_live_on_approval_and_undoes(conn):
    set_secret(conn)
    act_as(conn, ADMIN)
    connect(conn)
    conn.execute("reset role")
    for bad in ([{"old_text": "", "new_text": ""}], [{"new_text": "x"}], [{"old_text": "x", "new_text": "x"}],
                [{"old_text": "", "new_text": "x" * 301}]):
        raises(conn, BadValue, SEO, ("seo:home_title", json.dumps(bad), "seo"))
    fix = rows(conn, SEO, ("seo:home_title", json.dumps(SEO_OK), "seo"))[0][0]
    act_as(conn, ADMIN)
    assert rows(conn, "select kind from public.decide_site_edit(%s, 'approve')", (fix,)) == [("seo",)]
    act_as(conn, None)
    assert record(conn, fix, True, diff="seo:home_title") == "published"
    conn.execute("reset role")
    assert str(rows(conn, "select published_by from public.site_edits where id = %s", (fix,))[0][0]) == ADMIN
    act_as(conn, ADMIN)
    decide(conn, fix, "undo")
    act_as(conn, None)
    assert record(conn, fix, True, user=ADMIN) == "undone"


def test_only_staff_of_that_client_see_and_decide(conn):
    act_as(conn, ADMIN)
    connect(conn)
    fix = draft(conn)
    for user in (OWNER_A, OPERATOR_B):
        act_as(conn, user)
        assert rows(conn, "select id from public.site_edits") == []
        raises(conn, Denied, "select * from public.decide_site_edit(%s, 'approve')", (fix,))
    act_as(conn, OPERATOR_A)
    assert len(rows(conn, "select id from public.site_edits")) == 1


def test_full_flow(conn):
    act_as(conn, ADMIN)
    connect(conn)
    a, b = draft(conn), draft(conn, "src/pages/About.jsx")
    set_secret(conn)
    act_as(conn, OPERATOR_A)
    st, path, edits, was_live = decide(conn, a, "approve")
    assert (st, path, edits, was_live) == ("applying", "src/data/services.js", E1, False)
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'approve')", (b,))   # one step at a time
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'approve')", (a,))   # double click
    act_as(conn, None)
    assert record(conn, a, True, cp="cpA", before="cpB", diff="-a\n+b") == "applied"
    assert apply_ok(conn, b, OPERATOR_A) == "applied"

    assert sorted(publish(conn, OPERATOR_A)) == sorted([a, b])
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'undo')", (a,))      # publish still running
    act_as(conn, None)
    for fix in (a, b):
        assert record(conn, fix, True, user=OPERATOR_A, cp="P") == "published"

    act_as(conn, OPERATOR_A)
    assert decide(conn, a, "undo")[3] is True
    act_as(conn, None)
    assert record(conn, a, True, user=OPERATOR_A, cp="U", deployed=True) == "undone"
    conn.execute("reset role")
    assert rows(conn, "select approved_by::text, published_by::text, undone_by::text, checkpoint_before, "
                      "checkpoint_after, checkpoint_undo from public.site_edits where id = %s", (a,)) == \
        [(OPERATOR_A, OPERATOR_A, OPERATOR_A, "cpB", "cpA", "U")]


def test_failures_return_to_the_right_place(conn):
    act_as(conn, ADMIN)
    connect(conn)
    a = draft(conn)
    set_secret(conn)
    act_as(conn, ADMIN)
    decide(conn, a, "approve")
    act_as(conn, None)
    assert record(conn, a, False, err="text not found", before="cpX") == "failed"
    act_as(conn, ADMIN)
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'approve')", (a,))   # failed is final

    b = draft(conn)
    apply_ok(conn, b)
    publish(conn)
    act_as(conn, None)
    assert record(conn, b, False, err="deploy failed") == "applied"
    act_as(conn, ADMIN)
    decide(conn, b, "undo")
    act_as(conn, None)
    assert record(conn, b, False, err="x") == "applied"
    raises(conn, WrongState, "select public.record_site_edit(%s, %s, true)", (SECRET, b))    # not waiting


def test_reject_and_reset_only_when_stuck(conn):
    act_as(conn, ADMIN)
    connect(conn)
    a, b = draft(conn), draft(conn)
    act_as(conn, ADMIN)
    assert decide(conn, a, "reject")[0] == "rejected"
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'undo')", (a,))
    decide(conn, b, "approve")
    raises(conn, WrongState, "select * from public.decide_site_edit(%s, 'reset')", (b,))
    conn.execute("reset role")
    conn.execute("alter table public.site_edits disable trigger site_edits_touch")
    conn.execute("update public.site_edits set updated_at = now() - interval '11 minutes' where id = %s", (b,))
    act_as(conn, ADMIN)
    assert decide(conn, b, "reset")[0] == "failed"


def test_live_undo_takes_applied_fixes_live(conn):
    act_as(conn, ADMIN)
    connect(conn)
    a, b = draft(conn), draft(conn)
    set_secret(conn)
    apply_ok(conn, a)
    apply_ok(conn, b)
    publish(conn)
    act_as(conn, None)
    record(conn, a, True, cp="P")
    record(conn, b, True, cp="P")
    c = draft(conn)
    apply_ok(conn, c)
    act_as(conn, ADMIN)
    decide(conn, a, "undo")
    act_as(conn, None)
    record(conn, a, True, cp="U", deployed=True)
    assert [status(conn, x) for x in (a, b, c)] == ["undone", "published", "published"]


def test_scheduler_functions_need_the_secret(conn):
    act_as(conn, ADMIN)
    cid = connect(conn)
    set_secret(conn)
    act_as(conn, None)
    assert rows(conn, "select app_id, ciphertext from public.scheduler_base44_target(%s, %s)",
                (SECRET, cid)) == [(APP, CT)]
    raises(conn, Denied, "select * from public.scheduler_base44_target(%s, %s)", ("x" * 48, cid))
    raises(conn, Denied, "select public.record_site_edit('bad', 1, true)")


def test_draft_not_callable_by_api_roles(conn):
    act_as(conn, ADMIN)
    connect(conn)
    act_as(conn, OPERATOR_A)
    raises(conn, Denied, DRAFT, ("index.html", json.dumps(E1)))


def test_reconnecting_another_app_withdraws_open_fixes(conn):
    act_as(conn, ADMIN)
    connect(conn)
    fix = draft(conn)
    act_as(conn, ADMIN)
    connect(conn, "fedcba9876543210fedcba98")
    assert status(conn, fix) == "rejected"
