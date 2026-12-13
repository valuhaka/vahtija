"""docs/schema.md: the database's tables as a Mermaid ER diagram plus a
column list per table, made from the schema itself so it can't go stale.

    just site figures        write docs/schema.md and site/data/schema.json
                             (the About page's diagram), with the other figures
    just db schema           the same, only these two
    tests/test_schema_doc.py fails when either is out of date

The schema read is the SQLite form (raw_store.SCHEMA, rosters, the vote
extraction tables); Postgres has the same tables (supabase/migrations).
Column notes are the SQL comment beside each column, else the one above it.
"""

from __future__ import annotations

import json
import re
import tempfile
from pathlib import Path

from . import extract_votes, raw_store, rosters

ROOT = Path(__file__).resolve().parent.parent
DOC = ROOT / "docs" / "schema.md"
# What the About page's diagram is drawn from (site/src/render/schema-figure.ts).
FIGURE = ROOT / "site" / "data" / "schema.json"

# Groups for the diagram's reading order and the column lists.
GROUPS = (
    ("Meetings and documents", ("organisation", "body", "meeting", "document", "missing_file")),
    (
        "Agenda items and votes",
        (
            "agenda_item",
            "extraction",
            "attachment_text",
            "vote",
            "vote_extraction",
            "roster",
            "roster_member",
            "ballot",
        ),
    ),
    (
        "People and parties",
        (
            "person",
            "person_name",
            "person_identifier",
            "person_link",
            "party",
            "party_membership",
            "current_party",
            "membership",
            "election_result",
        ),
    ),
    ("Bookkeeping", ("run_log", "llm_cache")),
)

_CREATE = re.compile(r"CREATE (?:TABLE|VIEW) IF NOT EXISTS (\w+)")
_COLUMN = re.compile(r"^\s+(\w+)\s+[A-Z]")


def _sql() -> str:
    return "\n".join((raw_store.SCHEMA, rosters.SQLITE_TABLES, extract_votes.SCHEMA))


def notes(sql: str) -> dict[tuple[str, str], str]:
    """(table, column) -> the comment beside the column, or the comment lines
    right above it."""
    out: dict[tuple[str, str], str] = {}
    table = None
    above: list[str] = []
    for line in sql.splitlines():
        m = _CREATE.search(line)
        if m:
            table, above = m.group(1), []
            continue
        if table is None:
            continue
        if line.startswith(")") or line.startswith("SELECT"):
            table = None
            continue
        stripped = line.strip()
        if stripped.startswith("--"):
            above.append(stripped[2:].strip())
            continue
        col = _COLUMN.match(line)
        if not col or col.group(1) in ("PRIMARY", "UNIQUE", "FOREIGN", "CHECK"):
            above = []
            continue
        beside = line.split("--", 1)[1].strip() if "--" in line else ""
        text = beside or " ".join(above)
        if text:
            out[(table, col.group(1))] = text
        above = []
    return out


def _db():
    path = Path(tempfile.mkdtemp()) / "schema.sqlite"
    db = raw_store.Index(path).db
    db.executescript(extract_votes.SCHEMA)
    return db


def _type(t: str) -> str:
    return (t or "ANY").split("(")[0].split()[0].lower()


def collect() -> dict:
    """Tables, their columns and links, in GROUPS order."""
    db = _db()
    kinds = dict(
        db.execute(
            "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')"
            " AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
    )
    grouped = [t for _, ts in GROUPS for t in ts]
    missing = sorted(set(kinds) - set(grouped))
    if missing:
        raise SystemExit(f"Add these to schema_doc.GROUPS: {', '.join(missing)}")

    columns = {t: db.execute(f'PRAGMA table_info("{t}")').fetchall() for t in grouped}
    links: list[tuple[str, str, str, bool]] = []  # (from, to, column, declared)
    for t in grouped:
        declared = {fk[3]: fk[2] for fk in db.execute(f'PRAGMA foreign_key_list("{t}")')}
        for c in columns[t]:
            name = c[1]
            if name in declared:
                links.append((t, declared[name], name, True))
            elif name.endswith("_id") and name[:-3] in kinds and name[:-3] != t:
                links.append((t, name[:-3], name, False))
    db.close()
    return {
        "groups": [{"title": title, "tables": list(tables)} for title, tables in GROUPS],
        "tables": {
            t: {
                "view": kinds[t] == "view",
                "columns": [
                    {
                        "name": c[1],
                        "type": _type(c[2]),
                        "pk": bool(c[5]),
                        **next(
                            (
                                {"ref": d, "declared": dec}
                                for s, d, col, dec in links
                                if s == t and col == c[1]
                            ),
                            {},
                        ),
                    }
                    for c in columns[t]
                ],
            }
            for t in grouped
        },
        "links": [{"from": s, "to": d, "column": col, "declared": dec} for s, d, col, dec in links],
        "_kinds": kinds,
        "_columns": columns,
        "_links": links,
    }


def figure_json() -> str:
    data = {k: v for k, v in collect().items() if not k.startswith("_")}
    return json.dumps(data, ensure_ascii=False, indent=1) + "\n"


def render() -> str:
    data = collect()
    kinds, columns, links = data["_kinds"], data["_columns"], data["_links"]
    grouped = [t for _, ts in GROUPS for t in ts]
    comment = notes(_sql())

    lines = [
        "# Database schema",
        "",
        "Made by `just db schema` from the schema in the code (pipeline/schema_doc.py);",
        "don't edit by hand. Solid lines are foreign keys; dotted ones are ids the",
        "code joins on without a constraint. `ballot` is a view over `vote` and",
        "`roster_member`. Page text lives in a separate file, data/text.sqlite.",
        "",
        "```mermaid",
        "erDiagram",
    ]
    for t in grouped:
        fks = {link[2] for link in links if link[0] == t}
        lines.append(f"  {t} {{")
        for c in columns[t]:
            key = "PK" if c[5] else ("FK" if c[1] in fks else "")
            lines.append(f"    {_type(c[2])} {c[1]}{' ' + key if key else ''}")
        lines.append("  }")
    for src, dst, col, declared in links:
        lines.append(f'  {dst} ||{"--" if declared else ".."}o{{ {src} : "{col}"')
    lines.append("```")

    for title, tables in GROUPS:
        lines += ["", f"## {title}"]
        for t in tables:
            view = " (view)" if kinds[t] == "view" else ""
            lines += ["", f"### {t}{view}", "", "| column | type | note |", "|---|---|---|"]
            for c in columns[t]:
                ref = next((f"→ {d}" for s, d, col, _ in links if s == t and col == c[1]), "")
                note = " · ".join(x for x in (ref, comment.get((t, c[1]), "")) if x)
                note = note.replace("|", "\\|")
                lines.append(f"| {c[1]}{' (PK)' if c[5] else ''} | {_type(c[2])} | {note} |")
    return "\n".join(lines) + "\n"


def write(doc: Path = DOC, figure: Path = FIGURE) -> list[Path]:
    doc.write_text(render(), encoding="utf-8")
    figure.write_text(figure_json(), encoding="utf-8")
    return [doc, figure]
