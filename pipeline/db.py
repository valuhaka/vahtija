"""Database connections: Postgres (Supabase) or a local SQLite file.

Every stage of the pipeline reads and writes one database. ``connect``
picks it:

- ``VAHTI_DATABASE_URL=postgresql://...`` (or ``postgres://``): Postgres,
  for example a Supabase project or the local one from ``just db up``. The
  schema is the SQL files in ``supabase/migrations/``, applied on connect
  when they have not been (``apply_migrations``) and recorded in
  ``supabase_migrations.schema_migrations``, the table the Supabase CLI
  uses, so ``supabase db push`` and this module agree on what has run.
- Otherwise: the SQLite file ``<data dir>/vahti.sqlite``, with the schema
  in ``raw_store.SCHEMA``. This is what the offline tests use, and it still
  works for local runs without a database server.

Both connections look like ``sqlite3.Connection``: ``execute`` with ``?``
placeholders, ``executemany``, ``executescript``, ``commit``, and rows that
can be read by position or by column name. SQL is written once in the
subset both engines accept; the few differences go through the helpers at
the bottom (``tables``, ``columns``, ``section_number``, ``joined_lines``).
"""

from __future__ import annotations

import logging
import os
import re
import sqlite3
import time
from collections.abc import Iterable, Iterator, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any, Protocol

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
ENV = "VAHTI_DATABASE_URL"

log = logging.getLogger("vahti.db")


class Row(Protocol):
    def __getitem__(self, key: int | str) -> Any: ...
    def keys(self) -> list[str]: ...


class Connection(Protocol):
    dialect: str

    def execute(self, sql: str, params: Sequence[Any] = ...) -> Any: ...
    def executemany(self, sql: str, rows: Iterable[Sequence[Any]]) -> Any: ...
    def executescript(self, script: str) -> Any: ...
    def commit(self) -> None: ...
    def rollback(self) -> None: ...
    def close(self) -> None: ...


def is_postgres_url(value: str | None) -> bool:
    return bool(value) and re.match(r"^postgres(ql)?://", value.strip(), re.I) is not None


def database_url() -> str | None:
    """The Postgres URL from the environment, or None for SQLite."""
    value = os.environ.get(ENV, "").strip()
    return value if is_postgres_url(value) else None


def describe(data_dir: Path) -> str:
    """Where ``connect`` will go, for messages. Hides the password."""
    url = database_url()
    if url:
        return re.sub(r"://([^:/@]+):[^@]*@", r"://\1:***@", url)
    return str(Path(data_dir) / "vahti.sqlite")


# --- SQLite -------------------------------------------------------------------


class SqliteConnection(sqlite3.Connection):
    dialect = "sqlite"
    data_dir: Path | None = None


def connect_sqlite(path: Path) -> SqliteConnection:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, factory=SqliteConnection)
    db.data_dir = Path(path).parent
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    # The backfill's jobs share the file (WAL, pipeline/backfill.py): wait for
    # another job's write instead of failing.
    db.execute("PRAGMA busy_timeout = 60000")
    return db


# --- Postgres -----------------------------------------------------------------


class PgRow(tuple):
    """A row readable by position and by column name, like ``sqlite3.Row``."""

    _names: tuple[str, ...] = ()

    def __getitem__(self, key):  # type: ignore[override]
        if isinstance(key, str):
            try:
                return tuple.__getitem__(self, self._names.index(key))
            except ValueError:
                raise IndexError(f"no such column: {key}") from None
        return tuple.__getitem__(self, key)

    def keys(self) -> list[str]:
        return list(self._names)


def _row_factory(cursor):
    names = tuple(d.name for d in cursor.description or ())
    cls = type("Row", (PgRow,), {"_names": names, "__slots__": ()})
    return lambda values: cls(values)


_TOKEN = re.compile(r"'(?:[^']|'')*'|\"(?:[^\"]|\"\")*\"|--[^\n]*|\?|%")


def to_pyformat(sql: str) -> str:
    """``?`` placeholders to psycopg's ``%s``, and a literal ``%`` to ``%%``.
    Quoted strings and comments are left alone."""

    def sub(m: re.Match) -> str:
        tok = m.group(0)
        if tok == "?":
            return "%s"
        if tok == "%":
            return "%%"
        return tok

    return _TOKEN.sub(sub, sql)


def _clean(params: Sequence[Any]) -> tuple:
    """Postgres text cannot hold NUL, which PDF text sometimes has; SQLite
    keeps it. Drop it so both stores accept the same rows."""
    return tuple(p.replace("\x00", "") if isinstance(p, str) else p for p in params)


class PgCursor:
    def __init__(self, cur, rows: list | None = None) -> None:
        self._cur = cur
        self._rows = rows  # fetched already, when the read's transaction was ended

    @property
    def rowcount(self) -> int:
        return self._cur.rowcount

    def fetchone(self):
        if self._rows is not None:
            return self._rows.pop(0) if self._rows else None
        return self._cur.fetchone() if self._cur.description else None

    def fetchall(self):
        if self._rows is not None:
            rows, self._rows = self._rows, []
            return rows
        return self._cur.fetchall() if self._cur.description else []

    def __iter__(self) -> Iterator:
        return iter(self.fetchall())


class ConnectionLost(Exception):
    """The database connection dropped inside a transaction, so the
    transaction's earlier statements are gone. The connection has been opened
    again; run the whole unit of work (whatever the last commit closed) again."""


# How often a statement that starts a transaction is tried again on a new
# connection when the old one turns out to be gone, and the pause before each.
RETRY_PAUSES = (1.0, 5.0, 15.0)

# TCP keepalives: a long quiet wait (an LLM call, a slow site) must not let a
# NAT, a router or the pooler forget the connection. The URL wins if it sets them.
KEEPALIVES = {
    "keepalives": 1,
    "keepalives_idle": 30,
    "keepalives_interval": 10,
    "keepalives_count": 6,
}

_READ = re.compile(r"^\s*SELECT\b", re.I)
_LOCKS = re.compile(r"\bFOR\s+(UPDATE|SHARE|NO\s+KEY|KEY)\b", re.I)


def _is_plain_read(sql: str) -> bool:
    return bool(_READ.match(sql)) and not _LOCKS.search(sql)


class PgConnection:
    """psycopg connection with the sqlite3-style surface the pipeline uses.

    It survives dropped connections. Supabase's pooler, a NAT or a laptop
    going to sleep can close a connection that waited a long time between
    statements (an LLM call, a slow site). So:

    - A plain ``SELECT`` that opens a transaction closes it again at once:
      its rows are already fetched, and under READ COMMITTED a later
      statement sees the same data either way. The connection then sits
      idle, not idle in transaction, while the caller does slow work.
    - A statement that starts a transaction, when the connection turns out
      to be gone, is run again on a new connection: nothing was lost.
    - A connection lost inside a transaction is opened again, and
      ``ConnectionLost`` is raised: the caller redoes its unit of work.
    """

    dialect = "postgres"
    # The pipeline's data directory, set by ``connect``: where the local text
    # store is (pipeline/text_store.py). None for a bare connection.
    data_dir: Path | None = None

    def __init__(self, url: str) -> None:
        self._url = url
        self.reconnects = 0
        self._conn = self._open()

    def _open(self):
        import psycopg

        given = set(psycopg.conninfo.conninfo_to_dict(self._url))
        extra = {k: v for k, v in KEEPALIVES.items() if k not in given}
        # prepare_threshold=None: Supabase's transaction pooler (port 6543)
        # does not support prepared statements.
        return psycopg.connect(self._url, row_factory=_row_factory, prepare_threshold=None, **extra)

    def _idle(self) -> bool:
        from psycopg.pq import TransactionStatus

        return self._conn.info.transaction_status == TransactionStatus.IDLE

    def _gone(self) -> bool:
        return self._conn.closed or self._conn.broken

    def _reopen(self, pause: float = 0.0) -> None:
        with suppress(Exception):
            self._conn.close()
        if pause:
            time.sleep(pause)
        self._conn = self._open()
        self.reconnects += 1

    def _run(self, work):
        """Run ``work(cursor)``, on a new connection if the old one is gone."""
        import psycopg

        for attempt in range(len(RETRY_PAUSES) + 1):
            idle = not self._gone() and self._idle()
            try:
                cur = self._conn.cursor()
                work(cur)
                return cur
            except psycopg.OperationalError as e:
                if not self._gone():
                    raise  # an error from the server, not a lost connection
                pause = RETRY_PAUSES[min(attempt, len(RETRY_PAUSES) - 1)]
                if not idle:
                    self._reopen_or_raise(pause, e)
                    raise ConnectionLost(
                        f"the database connection was lost inside a transaction: {e}"
                    ) from e
                if attempt == len(RETRY_PAUSES):
                    raise
                log.warning("database connection lost (%s); connecting again", _first_line(e))
                self._reopen_or_raise(pause, e)
        raise AssertionError("unreachable")

    def _reopen_or_raise(self, pause: float, cause: Exception) -> None:
        import psycopg

        for wait in (pause, *RETRY_PAUSES):
            try:
                self._reopen(wait)
                return
            except psycopg.OperationalError as e:
                log.warning("could not connect again yet: %s", _first_line(e))
        raise cause

    def execute(self, sql: str, params: Sequence[Any] = ()) -> PgCursor:
        opens = self._gone() or self._idle()
        cur = self._run(lambda c: c.execute(to_pyformat(sql), _clean(params)))
        if opens and _is_plain_read(sql):
            # The rows are on the client; end the transaction the SELECT opened.
            rows = cur.fetchall() if cur.description else []
            self._end_read()
            return PgCursor(cur, rows)
        return PgCursor(cur)

    def _end_read(self) -> None:
        import psycopg

        try:
            self._conn.commit()
        except psycopg.OperationalError as e:
            if not self._gone():
                raise
            self._reopen_or_raise(RETRY_PAUSES[0], e)  # the read itself got its rows

    def executemany(self, sql: str, rows: Iterable[Sequence[Any]]) -> PgCursor:
        clean = [_clean(r) for r in rows]
        return PgCursor(self._run(lambda c: c.executemany(to_pyformat(sql), clean)))

    def executescript(self, script: str) -> None:
        # Without parameters psycopg sends the text as is, several statements at once.
        self._run(lambda c: c.execute(script))
        self._conn.commit()

    def copy_rows(self, table: str, columns: Sequence[str], rows: Iterable[Sequence[Any]]) -> int:
        """Bulk insert with COPY; returns the number of rows."""
        n = 0
        cols = ", ".join(columns)
        with self._conn.cursor().copy(f"COPY {table} ({cols}) FROM STDIN") as copy:
            for row in rows:
                copy.write_row(_clean(row))
                n += 1
        return n

    def commit(self) -> None:
        import psycopg

        try:
            self._conn.commit()
        except psycopg.OperationalError as e:
            if not self._gone():
                raise
            self._reopen_or_raise(RETRY_PAUSES[0], e)
            raise ConnectionLost(f"the database connection was lost before a commit: {e}") from e

    def rollback(self) -> None:
        if self._gone():
            self._reopen_or_raise(0.0, ConnectionLost("lost"))
            return
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


def _first_line(e: BaseException) -> str:
    return (str(e).strip().splitlines() or [type(e).__name__])[0]


def retry_lost(db: Connection, work, *args, **kwargs):
    """Run ``work(*args, **kwargs)``, a unit of work that ends with a commit,
    again when the connection drops inside it (``ConnectionLost``)."""
    attempts = 3
    for attempt in range(attempts):
        try:
            return work(*args, **kwargs)
        except ConnectionLost as e:
            if attempt == attempts - 1:
                raise
            log.warning("%s; doing that work again", _first_line(e))


def connect_postgres(url: str, *, migrate: bool = True) -> PgConnection:
    db = PgConnection(url)
    if migrate:
        apply_migrations(db)
    return db


def migration_files(directory: Path = MIGRATIONS_DIR) -> list[Path]:
    """``<version>_<name>.sql`` files in version order, as the Supabase CLI reads them."""
    return sorted(p for p in directory.glob("*.sql") if re.match(r"^\d+_", p.name))


def apply_migrations(db: PgConnection, directory: Path = MIGRATIONS_DIR) -> list[str]:
    """Run the migrations not yet recorded; return their versions."""
    db.executescript(
        "CREATE SCHEMA IF NOT EXISTS supabase_migrations;"
        " CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations"
        " (version text NOT NULL PRIMARY KEY, statements text[], name text);"
    )
    done = {r[0] for r in db.execute("SELECT version FROM supabase_migrations.schema_migrations")}
    applied = []
    for path in migration_files(directory):
        version, _, name = path.stem.partition("_")
        if version in done:
            continue
        sql = path.read_text()
        try:
            db._conn.execute(sql)
            db.execute(
                "INSERT INTO supabase_migrations.schema_migrations (version, statements, name)"
                " VALUES (?, ?, ?)",
                (version, [sql], name),
            )
            db.commit()
        except Exception:
            db.rollback()
            raise
        applied.append(version)
    return applied


# --- choosing one ---------------------------------------------------------------


def connect(data_dir: Path, *, migrate: bool = True) -> Connection:
    """Postgres when VAHTI_DATABASE_URL is a Postgres URL, else
    ``<data_dir>/vahti.sqlite``."""
    url = database_url()
    if url:
        db = connect_postgres(url, migrate=migrate)
        db.data_dir = Path(data_dir)
        return db
    return connect_sqlite(Path(data_dir) / "vahti.sqlite")


def data_dir_of(db: Connection) -> Path | None:
    """The data directory a connection was opened for, if known."""
    return getattr(db, "data_dir", None)


def exists(data_dir: Path) -> bool:
    """Whether there is a database to open (Postgres always counts)."""
    return database_url() is not None or (Path(data_dir) / "vahti.sqlite").exists()


# --- dialect helpers --------------------------------------------------------------


def tables(db: Connection) -> set[str]:
    if db.dialect == "postgres":
        sql = "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()"
    else:
        sql = "SELECT name FROM sqlite_master WHERE type = 'table'"
    return {r[0] for r in db.execute(sql)}


def columns(db: Connection, table: str) -> set[str]:
    if db.dialect == "postgres":
        rows = db.execute(
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema = current_schema() AND table_name = ?",
            (table,),
        )
        return {r[0] for r in rows}
    return {r[1] for r in db.execute(f"PRAGMA table_info({table})")}


def section_number(db: Connection, column: str) -> str:
    """SQL for the leading number of a § like '12a', for sorting.

    SQLite's CAST reads the leading digits; Postgres raises on '12a'."""
    if db.dialect == "postgres":
        return f"CAST(NULLIF(substring({column} from '^[0-9]+'), '') AS INTEGER)"
    return f"CAST({column} AS INTEGER)"


def joined_lines(db: Connection, column: str, order_by: str) -> str:
    """Aggregate SQL joining ``column`` with newlines in ``order_by`` order."""
    if db.dialect == "postgres":
        return f"string_agg({column}, chr(10) ORDER BY {order_by})"
    # SQLite keeps the order of the rows fed to the aggregate.
    return f"group_concat({column}, char(10))"
