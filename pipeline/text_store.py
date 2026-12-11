"""Local store of extracted page text, next to the raw files.

Build step 2 turns each raw file into plain text, page by page. Only the
pipeline reads that text (splitting into agenda items, the vote filter, vote
extraction, ``explain``); the site never does. It was 43% of the Supabase
database, so it lives here instead: a SQLite file ``<data dir>/text.sqlite``
beside ``<data dir>/raw/``, whichever database the pipeline writes to.

Text is keyed by the raw file's sha256, not by ``document.id``, so it means
the same thing for the local database and Supabase, and a file collected
twice is stored once. It is a cache: it can always be made again from the
raw file, and ``pages`` does that when a page set is missing (a new machine,
a cleared cache) and the raw file is there. What extraction found (status,
method, page and character counts) stays in the database's ``extraction``
table.

The GitHub Actions pipeline keeps this file in the Actions cache with
``data/raw`` (.github/workflows/pipeline.yml).

One kind of text does stay in the database: the attachments the vote filter
found vote wording in (``agenda_item.vote_attachment_ids``), in table
``attachment_text``, compressed. Step 3 sends them to the model, and step 3 runs
on a machine that may not have the raw files of meetings collected in
GitHub Actions. They are a small share of all text. ``share`` writes them
(the filter calls it); ``pages`` falls back to them.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import zlib
from collections.abc import Sequence
from pathlib import Path

from . import db as dbmod
from .db import Connection

log = logging.getLogger(__name__)

FILENAME = "text.sqlite"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS page_text (
  sha256 TEXT NOT NULL,            -- of the raw file (document.sha256)
  page_no INTEGER NOT NULL,        -- 1, 2, ...; HTML and DOCX are a single page 1
  text TEXT NOT NULL,
  PRIMARY KEY (sha256, page_no)
);
"""


class TextStore:
    _open: dict[Path, TextStore] = {}

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Shared for the process (for_data_dir), so a server thread may use
        # it too (just gym label); nothing uses it from two threads at once.
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.executescript(_SCHEMA)

    @classmethod
    def for_data_dir(cls, data_dir: Path) -> TextStore:
        """One shared store per data directory for the life of the process."""
        path = (Path(data_dir) / FILENAME).resolve()
        store = cls._open.get(path)
        if store is None or not path.exists():
            store = cls._open[path] = cls(path)
        return store

    def get(self, sha256: str) -> list[str] | None:
        rows = self.db.execute(
            "SELECT text FROM page_text WHERE sha256 = ? ORDER BY page_no", (sha256,)
        ).fetchall()
        return [r[0] for r in rows] if rows else None

    def put(self, sha256: str, pages: Sequence[str]) -> None:
        self.db.execute("DELETE FROM page_text WHERE sha256 = ?", (sha256,))
        self.db.executemany(
            "INSERT INTO page_text (sha256, page_no, text) VALUES (?, ?, ?)",
            [(sha256, i, text) for i, text in enumerate(pages, start=1)],
        )
        self.db.commit()

    def close(self) -> None:
        self.db.close()
        self._open.pop(self.path.resolve(), None)


def store_for(db: Connection) -> TextStore:
    data_dir = dbmod.data_dir_of(db)
    if data_dir is None:
        raise RuntimeError("this connection has no data directory; open it with db.connect")
    return TextStore.for_data_dir(data_dir)


def save(db: Connection, document_id: int, pages: Sequence[str]) -> None:
    sha = db.execute("SELECT sha256 FROM document WHERE id = ?", (document_id,)).fetchone()[0]
    store_for(db).put(sha, pages)


def pages(db: Connection, document_id: int) -> list[str]:
    """A document's extracted text, one string per page; [] if it has none.

    Missing from the store but extracted before (the store was made on
    another machine, or cleared): extracted again from the raw file, the
    same way, and kept."""
    return pages_or_none(db, document_id) or []


def pages_or_none(db: Connection, document_id: int) -> list[str] | None:
    """``pages``, but None when the document was extracted and its text is
    not here: not in this store, no raw file to extract it again, and not
    shared in the database. That is "unknown", not "empty": a caller that
    writes derived rows (agenda items, vote flags) must leave them as they
    are rather than overwrite them from nothing. This happens where the
    database is shared but the files are not, e.g. GitHub Actions working on
    meetings first collected on another machine."""
    doc = db.execute(
        "SELECT d.sha256, d.r2_key, e.status, e.method FROM document d"
        " LEFT JOIN extraction e ON e.document_id = d.id WHERE d.id = ?",
        (document_id,),
    ).fetchone()
    if doc is None:
        return []
    store = store_for(db)
    found = store.get(doc[0])
    if found is not None:
        return found
    if doc[2] not in ("ok", "needs_ocr", "empty"):
        return []
    path = store.path.parent / doc[1]
    if not path.exists():
        shared = _shared(db, document_id)
        if shared is not None:
            store.put(doc[0], shared)
            return shared
        log.debug("document %s: no text stored and no raw file %s", document_id, doc[1])
        return None
    from .extract_text import extract_bytes, tesseract_available

    ocr = doc[3] == "pdf+ocr" and tesseract_available()
    result = extract_bytes(path.read_bytes(), path.suffix.lstrip("."), ocr=ocr)
    store.put(doc[0], result.pages)
    return result.pages


def text(db: Connection, document_id: int) -> str:
    return "\n".join(pages(db, document_id))


_PAGE_BREAK = "\f"


def share(db: Connection, document_id: int) -> None:
    """Keep a document's text in the database's ``attachment_text`` too, for step 3
    on another machine. Does not commit."""
    found = pages(db, document_id)
    data = zlib.compress(_PAGE_BREAK.join(found).encode("utf-8"), 9)
    held = db.execute("SELECT pages_z FROM attachment_text WHERE document_id = ?", (document_id,))
    row = held.fetchone()
    if row is not None and bytes(row[0]) == data:
        return  # the filter runs over every item each time; leave unchanged rows be
    db.execute(
        "INSERT INTO attachment_text (document_id, pages_z) VALUES (?, ?)"
        " ON CONFLICT(document_id) DO UPDATE SET pages_z = excluded.pages_z",
        (document_id, data),
    )


def share_vote_attachments(db: Connection) -> int:
    """``share`` every attachment an agenda item lists in
    ``vote_attachment_ids``. Returns how many. Does not commit."""
    ids: set[int] = set()
    for (value,) in db.execute(
        "SELECT vote_attachment_ids FROM agenda_item WHERE vote_attachment_ids IS NOT NULL"
        " AND vote_attachment_ids <> '[]'"
    ).fetchall():
        ids.update(int(i) for i in json.loads(value))
    for document_id in sorted(ids):
        share(db, document_id)
    return len(ids)


def _shared(db: Connection, document_id: int) -> list[str] | None:
    row = db.execute("SELECT pages_z FROM attachment_text WHERE document_id = ?", (document_id,))
    found = row.fetchone()
    if found is None:
        return None
    return zlib.decompress(bytes(found[0])).decode("utf-8").split(_PAGE_BREAK)


def move_from_database(db: Connection, store: TextStore, batch: int = 2000) -> int:
    """Copy a ``document_text`` table (the old place of this text) into the
    store, then drop it. Returns the number of pages moved. Commits."""
    if "document_text" not in dbmod.tables(db):
        return 0
    moved = 0
    last = (0, 0)
    while True:
        rows = db.execute(
            "SELECT t.document_id, t.page_no, t.text, d.sha256 FROM document_text t"
            " JOIN document d ON d.id = t.document_id"
            " WHERE t.document_id > ? OR (t.document_id = ? AND t.page_no > ?)"
            " ORDER BY t.document_id, t.page_no LIMIT ?",
            (last[0], last[0], last[1], batch),
        ).fetchall()
        if not rows:
            break
        store.db.executemany(
            "INSERT INTO page_text (sha256, page_no, text) VALUES (?, ?, ?)"
            " ON CONFLICT(sha256, page_no) DO UPDATE SET text = excluded.text",
            [(r[3], r[1], r[2]) for r in rows],
        )
        store.db.commit()
        moved += len(rows)
        last = (rows[-1][0], rows[-1][1])
    db.execute("DROP TABLE document_text")
    db.commit()
    log.info("moved %d pages of text from the database to %s", moved, store.path)
    return moved
