"""Builds a throwaway database: Supabase stub -> migrations -> synthetic fixtures.

DATABASE_URL must point at a Postgres server where the user can CREATE DATABASE.
Each test runs inside a transaction that is rolled back.
"""
import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = sorted((ROOT / "db" / "migrations").glob("*.sql"))
STUB = ROOT / "tests" / "db" / "supabase_stub.sql"
FIXTURES = ROOT / "tests" / "fixtures" / "two_tenants.sql"

ADMIN = "00000000-0000-4000-a000-000000000001"
OPERATOR_A = "00000000-0000-4000-a000-000000000002"
OWNER_A = "00000000-0000-4000-a000-000000000003"
OPERATOR_B = "00000000-0000-4000-a000-000000000004"
OWNER_B = "00000000-0000-4000-a000-000000000005"
OUTSIDER = "00000000-0000-4000-a000-000000000006"
CLIENT_A = "10000000-0000-4000-b000-00000000000a"
CLIENT_B = "10000000-0000-4000-b000-00000000000b"
CONN_A = "20000000-0000-4000-c000-00000000000a"
CONN_B = "20000000-0000-4000-c000-00000000000b"


def _url() -> str:
    url = os.environ.get("DATABASE_URL")
    if not url:
        pytest.skip("DATABASE_URL not set")
    return url


@pytest.fixture(scope="session")
def db_url():
    base = _url()
    name = f"flo_os_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    params = conninfo_to_dict(base)
    params["dbname"] = name
    url = make_conninfo(**params)
    try:
        with psycopg.connect(url, autocommit=True) as c:
            for path in [STUB, *MIGRATIONS, FIXTURES]:
                c.execute(path.read_text())
        yield url
    finally:
        with psycopg.connect(base, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def conn(db_url):
    with psycopg.connect(db_url) as c:
        yield c
        c.rollback()


def act_as(conn, user_id):
    """Switch the current transaction to Supabase's `authenticated` role as user_id
    (or `anon` when user_id is None)."""
    role = "authenticated" if user_id else "anon"
    claims = json.dumps({"sub": user_id, "role": role}) if user_id else "{}"
    conn.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
    conn.execute(sql.SQL("set local role {}").format(sql.Identifier(role)))


def rows(conn, query, params=None):
    return conn.execute(query, params).fetchall()
