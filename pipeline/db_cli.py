"""Database commands: ``vahti-db migrate``, ``import``, ``backup``,
``site-role``, ``size`` and ``repack``.

``migrate`` applies ``supabase/migrations/`` to the Postgres database in
``VAHTI_DATABASE_URL`` (the local one from ``just db up``, or a Supabase
project).

``import`` copies a SQLite index (``data/vahti.sqlite``), or another
Postgres given by URL (the local one, to push it to Supabase), into that database,
one time, keeping every id so the raw files and links stay valid. The SQLite
file is first brought up to date (the vote tables of the first step 3
version are moved into ``vote``). The target must be empty unless
``--replace`` is given, which empties the Vahti tables first. Before it
does, ``--replace`` looks for rows the target has and the source lacks
(matched by what they are, not by id: a meeting by its URL, a person by
uuid, ...) and stops if it finds any, unless ``--force``; LLM replies the
source lacks are kept instead, as they cost money to get again.
``--check`` only prints that comparison.

``backup`` copies the database in ``VAHTI_DATABASE_URL`` (production, with
``just prod``) into another Postgres database, by default ``vahti_backup``
on the local server from ``just db up``, creating it if needed. ``just prod
db restore`` copies it back.

``site-role`` creates (or resets the password of) a login role that is a
member of ``vahti_reader``, the read-only role from the migrations, and
prints the connection string the site build should use. The password comes
from ``VAHTI_SITE_DB_PASSWORD`` or is generated, and is only ever printed.

``size`` prints how the database's storage is split: each table's share of
the total, with its long-text (TOAST) and index parts, and the extracted
text by document kind. It only reads, and applies no migrations.

``repack`` finishes the November 2026 slimming (docs/storage.md): it copies
extracted page text out of the database into the local text store
(``<data dir>/text.sqlite``), compresses agenda item text, and runs VACUUM
FULL so Supabase counts the space as free.
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import secrets
import sys
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit

from . import db as dbmod
from . import extract_votes, item_text, rosters, text_store
from .raw_store import Index

# Parents before children, so foreign keys hold while copying.
TABLES = (
    "organisation",
    "body",
    "meeting",
    "document",
    "attachment_text",
    "extraction",
    "agenda_item",
    "roster",
    "roster_member",
    "vote",
    "run_log",
    "missing_file",
    "llm_cache",
    "vote_extraction",
    "party",
    "person",
    "person_name",
    "person_identifier",
    "party_membership",
    "membership",
    "person_link",
    "election_result",
)
# Tables with an identity id whose sequence must move past the copied ids.
IDENTITY = (
    "organisation",
    "body",
    "meeting",
    "document",
    "agenda_item",
    "roster",
    "vote",
    "run_log",
    "missing_file",
    "party",
    "person",
    "party_membership",
    "membership",
    "person_link",
)


# What a row is, independent of its id: ids differ between two databases
# filled separately, and the copy keeps the source's. Each query gives one
# key per row; `--replace` compares them to find what the target would lose.
NATURAL_KEYS = {
    "organisation": "SELECT slug FROM organisation",
    "body": "SELECT o.slug, b.name_fi FROM body b JOIN organisation o ON o.id = b.organisation_id",
    "meeting": "SELECT source_url FROM meeting",
    "document": "SELECT source_url, sha256 FROM document",
    "agenda_item": "SELECT m.source_url, a.section_no FROM agenda_item a"
    " JOIN meeting m ON m.id = a.meeting_id",
    "vote_extraction": "SELECT m.source_url, a.section_no FROM vote_extraction x"
    " JOIN agenda_item a ON a.id = x.agenda_item_id JOIN meeting m ON m.id = a.meeting_id",
    "vote": "SELECT m.source_url, a.section_no, v.seq FROM vote v"
    " JOIN agenda_item a ON a.id = v.agenda_item_id JOIN meeting m ON m.id = a.meeting_id",
    "party": "SELECT slug FROM party",
    "person": "SELECT uuid FROM person",
    "person_identifier": "SELECT scheme, value FROM person_identifier",
    "party_membership": "SELECT p.uuid, y.slug, pm.starts_on FROM party_membership pm"
    " JOIN person p ON p.id = pm.person_id JOIN party y ON y.id = pm.party_id",
    "membership": "SELECT p.uuid, m.body_fi, m.role, m.starts_on FROM membership m"
    " JOIN person p ON p.id = m.person_id",
    "person_link": "SELECT p.uuid, l.url FROM person_link l JOIN person p ON p.id = l.person_id",
    "election_result": "SELECT organisation, held_on, party FROM election_result",
    "llm_cache": "SELECT key FROM llm_cache",
}
# Rows of these the source lacks are added back after a `--replace` instead
# of being lost: an LLM reply is keyed by its prompt, so it fits any copy.
KEPT = ("llm_cache",)


def import_sqlite(
    source: Path, target: dbmod.PgConnection, *, replace: bool = False, force: bool = False
) -> dict:
    """Copy every Vahti table from the SQLite file into ``target``."""
    index = Index(source)  # creates missing tables and adds new columns
    extract_votes.ensure_schema(index.db)  # moves extracted_vote rows into vote
    try:
        return copy_tables(index.db, target, replace=replace, force=force)
    finally:
        index.close()


def import_postgres(
    source_url: str, target: dbmod.PgConnection, *, replace: bool = False, force: bool = False
) -> dict:
    """Copy every Vahti table from another Postgres (e.g. the local one from
    ``just db up``) into ``target`` (e.g. the Supabase project)."""
    src = dbmod.connect_postgres(source_url)  # brings its schema up to date first
    try:
        return copy_tables(src, target, replace=replace, force=force)
    finally:
        src.close()


def open_source(source: str) -> dbmod.Connection:
    """The SQLite file or Postgres URL ``source``, schema brought up to date."""
    if dbmod.is_postgres_url(source):
        return dbmod.connect_postgres(source)
    index = Index(Path(source))
    extract_votes.ensure_schema(index.db)
    return index.db


def target_only(src: dbmod.Connection, target: dbmod.Connection) -> dict[str, list[tuple]]:
    """Per table, the keys (NATURAL_KEYS) of the rows ``target`` has and
    ``src`` lacks: what replacing ``target`` with ``src`` would drop."""
    out = {}
    for table, sql in NATURAL_KEYS.items():
        have = {tuple(r) for r in src.execute(sql)}
        gone = sorted({tuple(r) for r in target.execute(sql)} - have, key=repr)
        if gone:
            out[table] = gone
    return out


# For rows the source lacks, whether the source has the same thing in
# another form: another version of a document (same URL, new hash), or a
# vote on an item the source extracted too (with a different result).
SIMILAR = {
    "document": ("SELECT source_url FROM document", "another version in the source"),
    "vote": (
        "SELECT m.source_url, a.section_no FROM vote_extraction x"
        " JOIN agenda_item a ON a.id = x.agenda_item_id JOIN meeting m ON m.id = a.meeting_id",
        "on items the source extracted differently",
    ),
}


def similar_in_source(src: dbmod.Connection, gone: dict[str, list[tuple]]) -> dict[str, set]:
    """Per SIMILAR table, the keys in ``gone`` the source has a near match for."""
    out = {}
    for table, (sql, _) in SIMILAR.items():
        if table in gone:
            prefixes = {tuple(r) for r in src.execute(sql)}
            n = len(next(iter(prefixes), ()))
            out[table] = {k for k in gone[table] if n and k[:n] in prefixes}
    return out


def compare_report(
    gone: dict[str, list[tuple]], similar: dict[str, set] | None = None, *, examples: int = 3
) -> str:
    """``target_only`` as text: a count per table and a few of the keys,
    those without a near match in the source (``similar_in_source``) first."""
    if not gone:
        return "The target has nothing the source lacks."
    similar = similar or {}
    lines = ["The target has rows the source lacks (matched by URL, uuid, slug, ...):"]
    for table, keys in gone.items():
        near = similar.get(table, set())
        if table in KEPT:
            note = "  (kept: added back after the copy)"
        elif table in similar:
            note = f"  ({len(near)} {SIMILAR[table][1]}, {len(keys) - len(near)} not at all)"
        else:
            note = ""
        lines.append(f"  {table:<18} {len(keys):>6}{note}")
        if table not in KEPT:
            keys = sorted(keys, key=lambda k: k in near)  # stable: missing ones first
            for key in keys[:examples]:
                tag = "  (other version)" if key in near and table == "document" else ""
                lines.append("      " + " · ".join("-" if v is None else str(v) for v in key) + tag)
            if len(keys) > examples:
                lines.append(f"      ... and {len(keys) - examples} more")
    return "\n".join(lines)


def copy_tables(
    src: dbmod.Connection, target: dbmod.PgConnection, *, replace: bool, force: bool = False
) -> dict:
    """Copy the Vahti tables, keeping ids; the target must be empty unless
    ``replace``, and then must have nothing the source lacks unless ``force``."""
    kept: dict[str, tuple[list[str], list[tuple]]] = {}
    try:
        have = dbmod.tables(target)
        missing = [t for t in TABLES if t not in have]
        if missing:
            raise SystemExit(f"target lacks tables {missing}; run `just db migrate` first")
        if replace:
            gone = target_only(src, target)
            lost = {t: k for t, k in gone.items() if t not in KEPT}
            if lost and not force:
                raise SystemExit(
                    compare_report(gone, similar_in_source(src, gone))
                    + "\nNothing was changed. Replacing the target would"
                    " lose the rows above; pass --force to replace it anyway."
                )
            for table in KEPT:
                if table in gone:
                    keep = set(gone[table])
                    cols = sorted(dbmod.columns(src, table) & dbmod.columns(target, table))
                    rows = target.execute(f"SELECT {', '.join(cols)} FROM {table}")
                    kept[table] = (cols, [tuple(r) for r in rows if (r["key"],) in keep])
            target.execute(f"TRUNCATE {', '.join(TABLES)} RESTART IDENTITY CASCADE")
        else:
            busy = [t for t in TABLES if target.execute(f"SELECT 1 FROM {t} LIMIT 1").fetchone()]
            if busy:
                raise SystemExit(
                    f"target already has rows in {', '.join(busy)}; pass --replace to overwrite"
                )
        counts = {}
        for table in TABLES:
            cols = sorted(dbmod.columns(src, table) & dbmod.columns(target, table))
            col_list = ", ".join(cols)
            rows = src.execute(f"SELECT {col_list} FROM {table}")
            counts[table] = target.copy_rows(table, cols, (tuple(r) for r in rows))
        for table, (cols, rows) in kept.items():
            counts[table] += target.copy_rows(table, cols, rows)
        for table in IDENTITY:
            target.execute(
                f"SELECT setval(pg_get_serial_sequence('{table}', 'id'),"
                f" coalesce((SELECT max(id) FROM {table}), 0) + 1, false)"
            )
        target.commit()
        return counts
    except BaseException:
        target.rollback()
        raise


def ensure_database(url: str) -> bool:
    """Create the database ``url`` names on its server if it is not there;
    whether it was created."""
    import psycopg

    parts = urlsplit(url)
    name = parts.path.lstrip("/")
    if not re.fullmatch(r"[a-z_][a-z0-9_]*", name):
        raise SystemExit(f"Not a plain database name: {name!r}")
    admin = urlunsplit(parts._replace(path="/postgres"))
    with psycopg.connect(admin, autocommit=True) as conn:
        if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone():
            return False
        conn.execute(f"CREATE DATABASE {name}")
        return True


def backup(source_url: str, dest_url: str) -> dict:
    """Copy every Vahti table of ``source_url`` into ``dest_url``, creating
    that database if needed and replacing what it had."""
    ensure_database(dest_url)
    dest = dbmod.connect_postgres(dest_url)
    try:
        return import_postgres(source_url, dest, replace=True, force=True)
    finally:
        dest.close()


def site_url(admin_url: str, role: str, password: str) -> str:
    """``admin_url`` with ``role`` and ``password`` as the user. Supabase's
    pooler names the project after a dot (``postgres.<ref>``); that is kept."""
    parts = urlsplit(admin_url)
    user = parts.username or "postgres"
    project = user.split(".", 1)[1] if "." in user else None
    host = parts.hostname or "localhost"
    if ":" in host:
        host = f"[{host}]"
    netloc = f"{role}{'.' + project if project else ''}:{quote(password, safe='')}@{host}"
    if parts.port:
        netloc += f":{parts.port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def is_local(url: str) -> bool:
    """Whether a Postgres URL points at this machine (e.g. the one from `just db up`)."""
    host = (urlsplit(url).hostname or "localhost").lower()
    return host in ("localhost", "::1", "0.0.0.0") or host.startswith("127.")


def create_site_role(target: dbmod.PgConnection, role: str, password: str) -> bool:
    """Create ``role`` as a login member of ``vahti_reader``, or reset its
    password. Returns True when the role was new."""
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role):
        raise SystemExit(f"role name {role!r}: use lower-case letters, digits and _")
    exists = target.execute("SELECT 1 FROM pg_roles WHERE rolname = ?", (role,)).fetchone()
    verb = "ALTER ROLE %I LOGIN PASSWORD %L" if exists else "CREATE ROLE %I LOGIN PASSWORD %L"
    # The templates go in as parameters: the driver would read their % signs.
    ddl, grant = target.execute(
        "SELECT format(?::text, ?::text, ?::text), format(?::text, ?::text)",
        (verb, role, password, "GRANT vahti_reader TO %I", role),
    ).fetchone()
    target.commit()
    # Formatted by the server (%I, %L), sent without placeholder conversion.
    target.executescript(f"{ddl}; {grant};")
    return not exists


# Every table in the schema: rows (planner estimate), long text kept out of
# line (TOAST), the table itself, its indexes, and its share of the total.
SIZE_BY_TABLE = """
SELECT c.relname,
       c.reltuples::bigint,
       pg_table_size(c.oid) - pg_relation_size(c.oid),
       pg_relation_size(c.oid),
       pg_indexes_size(c.oid),
       pg_total_relation_size(c.oid)
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r'
 ORDER BY pg_total_relation_size(c.oid) DESC
"""

# Item text (agenda_item) by source, as stored on disk: text_z
# (zlib-compressed) plus whatever is still in text before `vahti-db repack`.
# Then the packed ballots: the choices on vote and the roster members.
SIZE_BY_KIND = """
SELECT 'agenda_item', source, count(*),
       sum(coalesce(pg_column_size(text_z), 0) + pg_column_size(text))
  FROM agenda_item
 GROUP BY source
UNION ALL
SELECT 'vote', 'choices', count(*), sum(pg_column_size(choices))
  FROM vote WHERE choices IS NOT NULL
UNION ALL
SELECT 'roster_member', 'voters', count(*),
       sum(pg_column_size(name) + coalesce(pg_column_size(party), 0))
  FROM roster_member
 ORDER BY 1, 4 DESC
"""

# What the packed ballots stand for: ballots as the view shows them, and the
# rosters they share.
BALLOT_COUNTS = """
SELECT (SELECT count(*) FROM vote WHERE roster_id IS NOT NULL),
       (SELECT coalesce(sum(r.size), 0) FROM vote v JOIN roster r ON r.id = v.roster_id),
       (SELECT count(*) FROM roster),
       (SELECT count(*) FROM roster_member)
"""


def _mb(n: int | float | None) -> str:
    return f"{(n or 0) / 1024 / 1024:,.1f}"


def size_report(db: dbmod.PgConnection) -> str:
    """The storage split as plain-text tables (see ``vahti-db size``)."""
    tables = db.execute(SIZE_BY_TABLE).fetchall()
    total = sum(r[5] for r in tables) or 1
    lines = [
        f"Tables: {_mb(total)} MB in all (database on disk:"
        f" {_mb(db.execute('SELECT pg_database_size(current_database())').fetchone()[0])} MB)",
        "",
        f"{'table':<18} {'rows':>9} {'text MB':>8} {'table MB':>9} {'index MB':>9}"
        f" {'total MB':>9} {'share':>6}",
    ]
    for name, rows, toast, heap, idx, tot in tables:
        lines.append(
            f"{name:<18} {max(rows, 0):>9,} {_mb(toast):>8} {_mb(heap):>9} {_mb(idx):>9}"
            f" {_mb(tot):>9} {100 * tot / total:>5.1f}%"
        )
    lines += [
        "",
        "text MB is long text kept out of line (TOAST); short text is in table MB.",
        "",
        "Stored text by kind (compressed size on disk):",
        "",
        f"{'table':<14} {'kind':<14} {'rows':>9} {'MB':>8}",
    ]
    names = {r[0] for r in tables}
    if {"agenda_item", "vote", "roster_member"} <= names:
        for table, kind, rows, size in db.execute(SIZE_BY_KIND).fetchall():
            lines.append(f"{table:<14} {kind or '-':<14} {rows:>9,} {_mb(size):>8}")
        votes, ballots, rosters_, members = db.execute(BALLOT_COUNTS).fetchone()
        lines += [
            "",
            f"Named ballots: {ballots:,} in {votes:,} votes, stored as {rosters_:,} rosters"
            f" with {members:,} members.",
        ]
    if "document_text" in names:
        lines += [
            "",
            "document_text is still here: run `vahti-db repack` to move it to the text store.",
        ]
    unpacked = (
        db.execute("SELECT count(*) FROM agenda_item WHERE text_z IS NULL").fetchone()[0]
        if "text_z" in dbmod.columns(db, "agenda_item")
        else 0
    )
    if unpacked:
        lines.append(f"{unpacked:,} agenda items have uncompressed text: run `vahti-db repack`.")
    return "\n".join(lines)


def repack(db: dbmod.Connection, data_dir: Path, *, vacuum: bool = True) -> dict[str, int]:
    """Finish the move to the smaller layout (supabase/migrations/
    20261125120000_pack_ballots.sql): copy ``document_text`` to the local
    text store and drop it, compress item text, drop unused rosters, then
    give the space back (VACUUM FULL). Safe to run again. Commits."""
    store = text_store.TextStore.for_data_dir(data_dir)
    stats = {
        "text_pages_moved": text_store.move_from_database(db, store),
        "vote_attachments_kept": text_store.share_vote_attachments(db),
        "items_compressed": item_text.compress_stored(db),
        "rosters_pruned": rosters.prune(db),
    }
    db.commit()
    if vacuum:
        if db.dialect == "postgres":
            # VACUUM cannot run inside a transaction.
            conn = db._conn
            conn.autocommit = True
            try:
                for table in ("agenda_item", "vote", "roster", "roster_member", "attachment_text"):
                    conn.execute(f"VACUUM (FULL, ANALYZE) {table}")
            finally:
                conn.autocommit = False
        else:
            db.execute("VACUUM")
    return stats


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vahti-db", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate", help="apply supabase/migrations to VAHTI_DATABASE_URL")
    sub.add_parser("size", help="show how storage is split across tables and text kinds")
    sub.add_parser("schema", help="write docs/schema.md and site/data/schema.json (offline)")
    p_chk = sub.add_parser("check", help="read-only integrity checks: orphans, duplicates, counts")
    p_chk.add_argument("--examples", type=int, default=5, help="rows to show per finding")
    p_rep = sub.add_parser(
        "repack",
        help="move document_text to the local text store, compress item text, VACUUM FULL",
    )
    p_rep.add_argument("--data-dir", type=Path, default=Path("data"))
    p_rep.add_argument("--no-vacuum", action="store_true", help="skip VACUUM FULL")
    p_imp = sub.add_parser(
        "import", help="copy a vahti.sqlite, or another Postgres, into VAHTI_DATABASE_URL"
    )
    p_imp.add_argument(
        "source", help="the SQLite file (data/vahti.sqlite) or a postgresql:// URL to copy from"
    )
    p_imp.add_argument("--replace", action="store_true", help="empty the target tables first")
    p_imp.add_argument(
        "--force",
        action="store_true",
        help="with --replace: go ahead even if the target has rows the source lacks",
    )
    p_imp.add_argument(
        "--check",
        action="store_true",
        help="only list what the target has and the source lacks; change nothing",
    )
    p_imp.add_argument(
        "--examples", type=int, default=3, help="with --check: keys to show per table"
    )
    p_bak = sub.add_parser(
        "backup", help="copy VAHTI_DATABASE_URL into another Postgres database (replacing it)"
    )
    p_bak.add_argument("dest", help="postgresql:// URL of the copy, e.g. .../vahti_backup")
    p_role = sub.add_parser("site-role", help="create the site's read-only login role")
    p_role.add_argument("--name", default="vahti_site", help="role name (default vahti_site)")
    p_role.add_argument(
        "--allow-local", action="store_true", help="also create it on a local database"
    )
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    if args.cmd == "schema":
        from . import schema_doc

        for path in schema_doc.write():
            print(f"Wrote {path}")
        return 0
    url = dbmod.database_url()
    if not url:
        print(
            "Set VAHTI_DATABASE_URL to a postgresql:// URL (`just db up` prints the local one).",
            file=sys.stderr,
        )
        return 2
    if args.cmd == "site-role" and is_local(url) and not args.allow_local:
        print(
            f"VAHTI_DATABASE_URL points at this machine ({dbmod.describe(Path('data'))}),\n"
            "so the string would not work for the deploy. Point it at Supabase for this\n"
            "command (the Session pooler string from Connect), e.g.\n"
            "  VAHTI_DATABASE_URL='postgresql://postgres.<ref>:<password>@"
            "aws-0-eu-north-1.pooler.supabase.com:5432/postgres' just db site-role\n"
            "A variable set in your shell wins over .env; check with `echo $VAHTI_DATABASE_URL`.\n"
            "Pass --allow-local to create the role locally anyway.",
            file=sys.stderr,
        )
        return 2
    where = dbmod.describe(Path("data"))
    target = dbmod.connect_postgres(url, migrate=False)
    try:
        if args.cmd == "size":
            print(f"{where}\n\n{size_report(target)}")
            return 0
        if args.cmd == "check":
            from pipeline.db_check import report, run_checks

            text, errors = report(run_checks(target, examples=args.examples))
            print(f"{where} (read only)\n\n{text}")
            print(f"\n{errors} error-level check(s) found rows." if errors else "\nNo errors.")
            return 1 if errors else 0
        applied = dbmod.apply_migrations(target)
        if args.cmd == "migrate":
            print(f"{where}: applied {', '.join(applied)}" if applied else f"{where}: up to date")
            return 0
        if args.cmd == "repack":
            target.data_dir = args.data_dir
            stats = repack(target, args.data_dir, vacuum=not args.no_vacuum)
            print(
                f"{where}: " + ", ".join(f"{k.replace('_', ' ')} {v:,}" for k, v in stats.items())
            )
            print(f"Page text is in {args.data_dir / text_store.FILENAME}.")
            return 0
        if args.cmd == "site-role":
            password = os.environ.get("VAHTI_SITE_DB_PASSWORD") or secrets.token_urlsafe(24)
            new = create_site_role(target, args.name, password)
            print(
                f"{'Created' if new else 'Updated the password of'} role {args.name}"
                " (read-only, member of vahti_reader)."
            )
            print(
                "Site build connection string; store it as the GitHub secret"
                " VAHTI_SITE_DATABASE_URL:"
            )
            print(f"  {site_url(url, args.name, password)}")
            return 0
        if args.cmd == "backup":
            if args.dest.strip() == url.strip():
                print("The backup and VAHTI_DATABASE_URL are the same database.", file=sys.stderr)
                return 2
            dest_label = re.sub(r"://([^:/@]+):[^@]*@", r"://\1:***@", args.dest)
            counts = backup(url, args.dest)
            print(f"Copied {where} into {dest_label}:")
            for table, n in counts.items():
                print(f"  {table:<16} {n:>7}")
            return 0
        if args.check:
            if not dbmod.is_postgres_url(args.source) and not Path(args.source).exists():
                print(f"No SQLite file at {args.source}", file=sys.stderr)
                return 1
            src = open_source(args.source)
            try:
                print(f"Into {where}:")
                gone = target_only(src, target)
                print(compare_report(gone, similar_in_source(src, gone), examples=args.examples))
            finally:
                src.close()
            return 0
        if dbmod.is_postgres_url(args.source):
            if args.source.strip() == url.strip():
                print("The source and VAHTI_DATABASE_URL are the same database.", file=sys.stderr)
                return 2
            label = re.sub(r"://([^:/@]+):[^@]*@", r"://\1:***@", args.source)
            counts = import_postgres(args.source, target, replace=args.replace, force=args.force)
        else:
            label = args.source
            if not Path(args.source).exists():
                print(f"No SQLite file at {args.source}", file=sys.stderr)
                return 1
            counts = import_sqlite(
                Path(args.source), target, replace=args.replace, force=args.force
            )
        print(f"Imported {label} into {where}:")
        for table, n in counts.items():
            print(f"  {table:<16} {n:>7}")
        return 0
    finally:
        target.close()


if __name__ == "__main__":
    sys.exit(main())
