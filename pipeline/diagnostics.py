"""Read-only queries for debugging votes: pipeline/sql/<name>.sql, run on
the pipeline's database (SQLite or Postgres) and printed as a table.

    vahti-votes diagnose headcount
"""

from __future__ import annotations

from pathlib import Path

from . import db as dbmod

SQL_DIR = Path(__file__).parent / "sql"


def names() -> list[str]:
    return sorted(p.stem for p in SQL_DIR.glob("*.sql"))


def summary(name: str) -> str:
    """The query's first comment line after its `just` line."""
    for line in (SQL_DIR / f"{name}.sql").read_text(encoding="utf-8").splitlines():
        text = line.removeprefix("--").strip()
        if line.startswith("--") and not text.startswith("just "):
            return text
    return ""


def table(columns: list[str], rows: list[tuple]) -> str:
    cells = [columns] + [["" if v is None else str(v) for v in r] for r in rows]
    widths = [max(len(c[i]) for c in cells) for i in range(len(columns))]
    lines = ["  ".join(v.ljust(w) for v, w in zip(c, widths, strict=True)).rstrip() for c in cells]
    lines.insert(1, "  ".join("-" * w for w in widths))
    return "\n".join(lines)


def run(db: dbmod.Connection, name: str) -> str:
    sql = (SQL_DIR / f"{name}.sql").read_text(encoding="utf-8")
    rows = db.execute(sql).fetchall()
    if not rows:
        return "No rows."
    return table(list(rows[0].keys()), [tuple(r) for r in rows])
