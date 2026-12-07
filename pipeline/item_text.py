"""Agenda item text, stored compressed.

``agenda_item.text_z`` holds the item's text as zlib-compressed UTF-8
(level 9). The site shows the text under each item, so it has to stay in the
database the site is built from, but nothing searches it in SQL, so it does
not need to be readable there. Item text runs to a few kilobytes of Finnish
or Swedish prose, which zlib brings to about 40% of its size; Postgres would
compress only values over about 2 kB on its own, and with a weaker method.

``agenda_item.text`` is '' once ``text_z`` is set. Rows written before
``text_z`` keep their text there until ``compress_stored`` (run by
``vahtija-db repack``, and on open for SQLite files) moves it. Read with
``of(row)``, which takes either; write with ``columns(text)``.

The site reads ``text_z`` with Node's zlib (site/src/db/queries.ts), and the
open data dumps have the text uncompressed.
"""

from __future__ import annotations

import zlib
from typing import Any

from .db import Connection


def compress(text: str) -> bytes:
    return zlib.compress(text.encode("utf-8"), 9)


def decompress(data: bytes | memoryview | None) -> str:
    return zlib.decompress(bytes(data)).decode("utf-8") if data else ""


def of(row: Any) -> str:
    """The text of an agenda_item row read with both ``text`` and ``text_z``."""
    z = row["text_z"]
    return decompress(z) if z is not None else (row["text"] or "")


def columns(text: str) -> tuple[str, bytes]:
    """Values for (text, text_z)."""
    return "", compress(text)


def compress_stored(db: Connection, batch: int = 500) -> int:
    """Move text still in ``agenda_item.text`` into ``text_z``. Returns how
    many items. Does not commit."""
    done = 0
    while True:
        rows = db.execute(
            "SELECT id, text FROM agenda_item WHERE text_z IS NULL ORDER BY id LIMIT ?", (batch,)
        ).fetchall()
        if not rows:
            return done
        db.executemany(
            "UPDATE agenda_item SET text = ?, text_z = ? WHERE id = ?",
            [(*columns(r[1] or ""), r[0]) for r in rows],
        )
        done += len(rows)
