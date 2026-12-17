"""Acceptance: tenant-consistent foreign keys and idempotent sync bookkeeping."""
import psycopg
import pytest

from conftest import CLIENT_A, CLIENT_B, CONN_A, rows


def test_sync_run_cannot_cross_tenants(conn):
    # Connection A belongs to client A; attributing its run to client B must fail.
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        conn.execute(
            "insert into public.sync_runs (client_id, connection_id, idempotency_key) values (%s, %s, 'x')",
            (CLIENT_B, CONN_A),
        )


def test_replayed_sync_run_is_rejected(conn):
    with pytest.raises(psycopg.errors.UniqueViolation):
        conn.execute(
            "insert into public.sync_runs (client_id, connection_id, idempotency_key) values (%s, %s, %s)",
            (CLIENT_A, CONN_A, "acme-gads-2026-12-16"),
        )


def test_replay_with_on_conflict_is_noop(conn):
    before = rows(conn, "select count(*) from public.sync_runs")[0][0]
    conn.execute(
        """insert into public.sync_runs (client_id, connection_id, idempotency_key)
           values (%s, %s, %s) on conflict (connection_id, idempotency_key) do nothing""",
        (CLIENT_A, CONN_A, "acme-gads-2026-12-16"),
    )
    assert rows(conn, "select count(*) from public.sync_runs")[0][0] == before


def test_duplicate_connection_rejected(conn):
    with pytest.raises(psycopg.errors.UniqueViolation):
        conn.execute(
            "insert into public.connections (client_id, provider, external_account_id) values (%s, 'google_ads', '111-111-1111')",
            (CLIENT_A,),
        )


def test_slug_format_enforced(conn):
    with pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("insert into public.clients (slug, name) values ('Bad Slug', 'X')")


def test_updated_at_is_touched(conn):
    # Fixtures were committed in an earlier transaction, so now() here is later.
    before = rows(conn, "select updated_at from public.clients where id = %s", (CLIENT_A,))[0][0]
    conn.execute("update public.clients set name = name where id = %s", (CLIENT_A,))
    after = rows(conn, "select updated_at from public.clients where id = %s", (CLIENT_A,))[0][0]
    assert after > before
