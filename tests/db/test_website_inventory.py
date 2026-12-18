"""Acceptance for the website inventory (level 1 website integration)."""
import hashlib
import json

import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, CLIENT_B, OPERATOR_A, OUTSIDER, OWNER_A, OWNER_B, act_as, rows

SECRET = "w" * 48


def set_secret(conn):
    conn.execute("reset role")
    conn.execute("insert into app.scheduler_secret (id, secret_sha256) values (true, %s) "
                 "on conflict (id) do update set secret_sha256 = excluded.secret_sha256",
                 (hashlib.sha256(SECRET.encode()).hexdigest(),))


def page(url, h="a", status=200, title="Home", issues=()):
    return {"url": url, "status_code": status, "title": title, "meta_description": "d", "h1": "H",
            "h1_count": 1, "word_count": 300, "content_hash": h, "issues": list(issues)}


def crawl(conn, pages, status="succeeded", client=CLIENT_A, secret=SECRET):
    meta = {"root_url": "https://acme.example", "status": status, "trigger": "manual",
            "pages_found": len(pages), "started_at": "2026-12-18T00:00:00Z"}
    return rows(conn, "select public.store_website_crawl(%s, %s, %s, %s)",
                (client, json.dumps(meta), json.dumps(pages), secret))[0][0]


def changes(conn):
    return sorted(rows(conn, "select url, kind::text from public.website_changes"))


def test_first_crawl_builds_inventory_without_change_noise(conn):
    set_secret(conn)
    act_as(conn, None)
    crawl(conn, [page("https://acme.example/"), page("https://acme.example/roofing", issues=["missing_meta_description"])])
    act_as(conn, OWNER_A)
    assert rows(conn, "select count(*) from public.website_pages")[0][0] == 2
    assert changes(conn) == []
    assert rows(conn, "select issues_found from public.website_crawls") == [(1,)]


def test_second_crawl_detects_changes(conn):
    set_secret(conn)
    act_as(conn, None)
    crawl(conn, [page("https://acme.example/"), page("https://acme.example/a"), page("https://acme.example/b")])
    crawl(conn, [page("https://acme.example/", h="new"),           # content changed
                 page("https://acme.example/a", title="New title"),  # SEO changed
                 page("https://acme.example/c")])                   # added; /b removed
    act_as(conn, OPERATOR_A)
    assert changes(conn) == [
        ("https://acme.example/", "content_changed"),
        ("https://acme.example/a", "seo_changed"),
        ("https://acme.example/b", "removed"),
        ("https://acme.example/c", "added"),
    ]
    assert rows(conn, "select removed_at is not null from public.website_pages where url like '%%/b'") == [(True,)]


def test_partial_crawl_never_marks_pages_removed(conn):
    set_secret(conn)
    act_as(conn, None)
    crawl(conn, [page("https://acme.example/"), page("https://acme.example/a")])
    crawl(conn, [page("https://acme.example/")], status="partial")
    act_as(conn, ADMIN)
    assert rows(conn, "select count(*) from public.website_pages where removed_at is not null")[0][0] == 0


def test_status_change_recorded(conn):
    set_secret(conn)
    act_as(conn, None)
    crawl(conn, [page("https://acme.example/x")])
    crawl(conn, [page("https://acme.example/x", status=404)])
    act_as(conn, ADMIN)
    assert rows(conn, "select kind::text, details from public.website_changes") == [("status_changed", {"from": 200, "to": 404})]


@pytest.mark.parametrize("user", [None, OWNER_A, OPERATOR_A, ADMIN])
def test_nobody_writes_crawls_without_secret(conn, user):
    set_secret(conn)
    act_as(conn, user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        crawl(conn, [page("https://acme.example/")], secret="x" * 40)


def test_inventory_isolated(conn):
    set_secret(conn)
    act_as(conn, None)
    crawl(conn, [page("https://acme.example/")])
    for user in (OWNER_B, OUTSIDER):
        act_as(conn, user)
        assert rows(conn, "select count(*) from public.website_pages")[0][0] == 0
        assert rows(conn, "select count(*) from public.website_crawls")[0][0] == 0


def test_inventory_not_directly_writable(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute("insert into public.website_pages (client_id, url) values (%s, 'https://x.example/')", (CLIENT_A,))


def test_due_sites(conn):
    conn.execute("reset role")
    conn.execute("update public.clients set website_url = 'https://acme.example' where id = %s", (CLIENT_A,))
    set_secret(conn)
    act_as(conn, None)
    assert rows(conn, "select client_id::text from public.scheduler_websites_due(%s)", (SECRET,)) == [(CLIENT_A,)]
    crawl(conn, [page("https://acme.example/")])
    assert rows(conn, "select client_id from public.scheduler_websites_due(%s)", (SECRET,)) == []


def test_bad_website_url_rejected(conn):
    act_as(conn, ADMIN)
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("update public.clients set website_url = 'javascript:alert(1)' where id = %s", (CLIENT_B,))
