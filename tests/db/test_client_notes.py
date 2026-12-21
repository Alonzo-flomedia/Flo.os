"""Client notes on the Overview page: Flo Media staff of that client only. Synthetic data only."""
import psycopg
import pytest

from conftest import ADMIN, CLIENT_A, OPERATOR_A, OPERATOR_B, OWNER_A, act_as, rows

ADD = "insert into public.client_notes (client_id, title) values (%s, %s) returning id"
SEE = "select title from public.client_notes where client_id = %s"


def test_staff_add_see_and_close_notes(conn):
    for user in (ADMIN, OPERATOR_A):
        act_as(conn, user)
        note = rows(conn, ADD, (CLIENT_A, f"Check later {user[-1]}"))[0][0]
        conn.execute("update public.client_notes set status = 'done' where id = %s", (note,))
    act_as(conn, OPERATOR_A)
    assert len(rows(conn, SEE, (CLIENT_A,))) == 2


@pytest.mark.parametrize("user", [OWNER_A, OPERATOR_B, None])
def test_others_cannot_see_or_add(conn, user):
    act_as(conn, ADMIN)
    rows(conn, ADD, (CLIENT_A, "Staff only"))
    act_as(conn, user)
    if user is None:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(SEE, (CLIENT_A,))
        return
    assert rows(conn, SEE, (CLIENT_A,)) == []
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with conn.transaction():
            conn.execute(ADD, (CLIENT_A, "Sneaky"))


def test_note_shape_checked(conn):
    act_as(conn, ADMIN)
    for title in ("", "   ", "x" * 201):
        with pytest.raises(psycopg.errors.CheckViolation):
            with conn.transaction():
                conn.execute(ADD, (CLIENT_A, title))
