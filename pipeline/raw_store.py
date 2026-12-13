"""Raw file store and document queue.

Files are immutable and keyed by sha256: ``raw/{org}/{sha256}.{ext}``
(docs/stack.md, section 2). A file that already exists is never rewritten.

``LocalRawStore`` keeps files on disk. ``R2RawStore`` keeps them in a
Cloudflare R2 bucket with the same ``put``/``exists`` interface; the archive
(``pipeline/archive.py``, docs/archive.md) collects into it.

``Index`` wraps the database every stage reads and writes: Postgres
(Supabase) when ``VAHTI_DATABASE_URL`` is set, else ``data/vahti.sqlite``
(see ``pipeline/db.py``). It holds the scraper's tables (organisation, body,
meeting, document, run_log, missing_file), the build step 2 tables (extraction,
agenda_item) and the shared ``vote`` table with its packed ballots
(``pipeline/rosters.py``). Extracted page text is in the local text store,
not here (``pipeline/text_store.py``). Columns
follow docs/stack.md, section 4. ``SCHEMA`` below is the SQLite form; the
Postgres form is ``supabase/migrations/``, and tests/test_postgres.py checks
they match. ``document.extracted_at`` stays NULL: that is the queue the
extraction step reads.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import mimetypes
import os
import threading
from pathlib import Path

from . import db as dbmod
from . import item_text, rosters, text_store
from .adapters.base import DocumentRef, FetchedDocument, Meeting, Source
from .genitives import fill_genitives, genitive_fi

_EXT_BY_TYPE = {
    "application/pdf": "pdf",
    "text/html": "html",
    "application/xhtml+xml": "html",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/tiff": "tif",
    "text/plain": "txt",
}


def guess_ext(content: bytes, content_type: str, filename: str | None) -> str:
    if content.startswith(b"%PDF"):
        return "pdf"
    if filename and "." in filename:
        ext = filename.rsplit(".", 1)[1].lower()
        if ext.isalnum() and len(ext) <= 5:
            return ext
    if content_type in _EXT_BY_TYPE:
        return _EXT_BY_TYPE[content_type]
    guessed = mimetypes.guess_extension(content_type or "")
    if guessed:
        return guessed.lstrip(".")
    head = content[:512].lstrip().lower()
    if head.startswith(b"<!doctype html") or head.startswith(b"<html"):
        return "html"
    return "bin"


class LocalRawStore:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)

    def key_for(self, org: str, sha256: str, ext: str) -> str:
        return f"raw/{org}/{sha256}.{ext}"

    def exists(self, key: str) -> bool:
        return (self.root / key).exists()

    def put(self, org: str, content: bytes, ext: str) -> tuple[str, str, bool]:
        """Store ``content``; return (key, sha256, written)."""
        sha = hashlib.sha256(content).hexdigest()
        key = self.key_for(org, sha, ext)
        path = self.root / key
        if path.exists():
            return key, sha, False
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(content)
        tmp.replace(path)
        return key, sha, True


# Cloudflare R2, through its S3 API. The token needs Object Read & Write on
# the bucket (docs/archive.md). Any other S3-compatible store works the same
# way with VAHTI_R2_ENDPOINT set to its address, Backblaze B2 for example
# (https://s3.eu-central-003.backblazeb2.com); the account id is then unused.
R2_ENV = (
    "VAHTI_R2_ACCOUNT_ID",
    "VAHTI_R2_ACCESS_KEY_ID",
    "VAHTI_R2_SECRET_ACCESS_KEY",
    "VAHTI_R2_BUCKET",
)


def s3_endpoint() -> tuple[str, str]:
    """The bucket store's address and signing region: VAHTI_R2_ENDPOINT, else R2's."""
    endpoint = os.environ.get("VAHTI_R2_ENDPOINT", "").strip().rstrip("/")
    if not endpoint:
        return f"https://{os.environ['VAHTI_R2_ACCOUNT_ID']}.r2.cloudflarestorage.com", "auto"
    if "://" not in endpoint:
        endpoint = "https://" + endpoint
    region = os.environ.get("VAHTI_R2_REGION", "").strip()
    if not region:
        # B2 and most others name the region in the host: s3.<region>.example.com
        host = endpoint.split("://", 1)[1].split("/", 1)[0]
        parts = host.split(".")
        region = parts[1] if parts[0] == "s3" and len(parts) > 3 else "auto"
    return endpoint, region


def r2_client():
    """An S3 client for the bucket in the VAHTI_R2_* variables, and the bucket."""
    needed = R2_ENV[1:] if os.environ.get("VAHTI_R2_ENDPOINT", "").strip() else R2_ENV
    missing = [name for name in needed if not os.environ.get(name)]
    if missing:
        raise RuntimeError(f"set {', '.join(missing)} (docs/archive.md)")
    import boto3  # only the archive needs it
    from botocore.config import Config

    endpoint, region = s3_endpoint()
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=os.environ["VAHTI_R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["VAHTI_R2_SECRET_ACCESS_KEY"],
        region_name=region,
        config=Config(
            retries={"max_attempts": 8, "mode": "standard"},
            max_pool_connections=32,
            # Checksums only where S3 requires them: not every S3-compatible
            # store accepts the newer default ones.
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        ),
    )
    return client, os.environ["VAHTI_R2_BUCKET"]


class R2RawStore:
    """Raw files in an R2 bucket, at the same keys as ``LocalRawStore``.

    ``exists`` is asked for every file of every meeting on every run, so the
    keys of an organisation are listed once (a thousand to a request) and
    kept; a file this store writes is added to that list. Safe to share
    between the backfill's threads.
    """

    def __init__(self, client=None, bucket: str | None = None) -> None:
        if client is None:
            client, bucket = r2_client()
        self.client = client
        self.bucket = bucket
        self._keys: dict[str, set[str]] = {}
        self._lock = threading.Lock()

    def key_for(self, org: str, sha256: str, ext: str) -> str:
        return f"raw/{org}/{sha256}.{ext}"

    def _org_keys(self, org: str) -> set[str]:
        with self._lock:
            keys = self._keys.get(org)
        if keys is not None:
            return keys
        found: set[str] = set()
        pages = self.client.get_paginator("list_objects_v2")
        for page in pages.paginate(Bucket=self.bucket, Prefix=f"raw/{org}/"):
            found.update(obj["Key"] for obj in page.get("Contents", []))
        with self._lock:
            return self._keys.setdefault(org, found)

    def exists(self, key: str) -> bool:
        parts = key.split("/")
        if len(parts) != 3 or parts[0] != "raw":
            return False
        keys = self._org_keys(parts[1])
        with self._lock:
            return key in keys

    def put(self, org: str, content: bytes, ext: str) -> tuple[str, str, bool]:
        """Store ``content``; return (key, sha256, written)."""
        sha = hashlib.sha256(content).hexdigest()
        key = self.key_for(org, sha, ext)
        if self.exists(key):
            return key, sha, False
        self.client.put_object(Bucket=self.bucket, Key=key, Body=content)
        with self._lock:
            self._keys[org].add(key)
        return key, sha, True


SCHEMA = """
CREATE TABLE IF NOT EXISTS organisation (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name_fi TEXT NOT NULL,
  name_sv TEXT,
  kind TEXT NOT NULL,
  platform TEXT NOT NULL,
  base_url TEXT NOT NULL,
  genitive_fi TEXT
);
CREATE TABLE IF NOT EXISTS body (
  id INTEGER PRIMARY KEY,
  organisation_id INTEGER NOT NULL REFERENCES organisation(id),
  name_fi TEXT NOT NULL,
  name_sv TEXT,
  kind TEXT NOT NULL,
  UNIQUE (organisation_id, name_fi)
);
CREATE TABLE IF NOT EXISTS meeting (
  id INTEGER PRIMARY KEY,
  body_id INTEGER NOT NULL REFERENCES body(id),
  held_on TEXT NOT NULL,
  source_url TEXT NOT NULL UNIQUE,
  -- 'minutes' | 'minutes_unchecked' | 'agenda' as listed on the site
  listed_status TEXT,
  -- listed_status at the last complete collection; NULL = never completed
  collected_status TEXT,
  collected_at TEXT
);
CREATE TABLE IF NOT EXISTS document (
  id INTEGER PRIMARY KEY,
  meeting_id INTEGER NOT NULL REFERENCES meeting(id),
  -- 'agenda' | 'minutes' | 'attachment' | 'item' | 'meeting_page' | 'vote_data'
  kind TEXT NOT NULL,
  source_url TEXT NOT NULL,
  title TEXT,
  section_no TEXT,
  content_type TEXT,
  filename TEXT,
  r2_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  extracted_at TEXT,
  bytes INTEGER,                   -- the file's size; NULL = not known yet (doc_sizes.py)
  UNIQUE (meeting_id, source_url, sha256)
);
CREATE INDEX IF NOT EXISTS document_queue ON document(extracted_at) WHERE extracted_at IS NULL;
-- document_url (source_url alone) was dropped: every lookup also gives
-- meeting_id, which the UNIQUE index above covers.
DROP INDEX IF EXISTS document_url;
-- Build step 2 (pipeline/extract_text.py, split_items.py, filter_votes.py).
-- The extracted page text is not in this database: it is in the local text
-- store next to the raw files (pipeline/text_store.py, data/text.sqlite).
-- The text of the attachments step 3 reads (agenda_item.vote_attachment_ids),
-- pages joined by form feeds and zlib-compressed: step 3 may run where the
-- raw files are not (pipeline/text_store.py, share).
CREATE TABLE IF NOT EXISTS attachment_text (
  document_id INTEGER PRIMARY KEY REFERENCES document(id),
  pages_z BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS extraction (
  document_id INTEGER PRIMARY KEY REFERENCES document(id),
  -- 'ok' | 'empty' | 'needs_ocr' | 'unsupported' | 'error'
  status TEXT NOT NULL,
  method TEXT,
  pages INTEGER NOT NULL DEFAULT 0,
  chars INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  extracted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agenda_item (
  id INTEGER PRIMARY KEY,
  meeting_id INTEGER NOT NULL REFERENCES meeting(id),
  section_no TEXT NOT NULL,
  title TEXT,
  -- The item's text is text_z, zlib-compressed UTF-8 (pipeline/item_text.py);
  -- text is '' once it has been compressed, and is kept only so that files
  -- written before text_z still open.
  text TEXT NOT NULL,
  text_z BLOB,
  -- where the text came from: the item page, or the whole-minutes PDF
  document_id INTEGER NOT NULL REFERENCES document(id),
  source TEXT NOT NULL,            -- 'item_page' | 'minutes_pdf' | 'api'
  -- first page of the item in the whole-minutes PDF, when found
  minutes_document_id INTEGER REFERENCES document(id),
  minutes_page INTEGER,
  -- vote filter: 1 = send to the LLM in step 3, 0 = no sign of a vote
  vote_candidate INTEGER,
  vote_terms TEXT,                 -- JSON list of matched terms
  vote_attachment_ids TEXT,        -- JSON list of attachment document ids that matched
  updated_at TEXT NOT NULL,
  UNIQUE (meeting_id, section_no)
);
-- Votes: one row per vote taken on an agenda item, with the named ballots
-- packed into it (roster_id, choices; see pipeline/rosters.py, which also
-- holds the roster tables and the ballot view). Filled directly from
-- structured sources (Eduskunta, with extracted_by = 'source') and, from
-- step 3, from validated LLM output. The
-- columns follow docs/stack.md section 4, aligned with Eduskunta's
-- SaliDBAanestys / SaliDBAanestysEdustaja tables. Only status = 'valid' is
-- published.
CREATE TABLE IF NOT EXISTS vote (
  id INTEGER PRIMARY KEY,
  agenda_item_id INTEGER NOT NULL REFERENCES agenda_item(id),
  seq INTEGER NOT NULL,            -- order within the item (Eduskunta: vote number in the session)
  question TEXT NOT NULL,
  yes_means TEXT,                  -- the proposal a 'yes' supports, when stated
  no_means TEXT,
  stated_yes INTEGER,              -- counts as stated in the source; NULL = not stated
  stated_no INTEGER,
  stated_blank INTEGER,
  stated_absent INTEGER,
  stated_total INTEGER,
  status TEXT NOT NULL,            -- 'valid' | 'needs_review' | 'rejected'
  problems TEXT,                   -- JSON list of failed checks; NULL or '[]' = none
  -- 'source' (structured data), 'local' | 'frontier' | 'human', or a backend name
  extracted_by TEXT NOT NULL,
  source_url TEXT,                 -- the vote's own page, when the source has one
  source_page INTEGER,
  source_quote TEXT,
  external_id TEXT UNIQUE,         -- source's id, e.g. 'eduskunta:50001'; NULL for councils
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Named ballots, packed (pipeline/rosters.py): who voted, and each
  -- voter's choice in roster order, 2 bits each. Read them through the
  -- ballot view. NULL = no named ballots.
  roster_id INTEGER REFERENCES roster(id),
  choices BLOB,
  -- The vote's public id, its address on the site (pipeline/votes.py,
  -- vote_uuid); set once and never changed. Unique (index vote_uuid).
  uuid TEXT,
  UNIQUE (agenda_item_id, seq)
);
CREATE TABLE IF NOT EXISTS run_log (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  source TEXT NOT NULL,
  fetched INTEGER NOT NULL DEFAULT 0,
  parsed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
-- Files a meeting links to that the publisher's server says do not exist
-- (404 or 410), one row per meeting and URL (pipeline/backfill.py). A recent
-- meeting is looked at again on later runs; ``gave_up_at`` is set once it is
-- older than RETRY_MISSING_DAYS and is no longer retried. The row is deleted
-- when a later run gets the file or the meeting no longer links to it.
CREATE TABLE IF NOT EXISTS missing_file (
  id INTEGER PRIMARY KEY,
  meeting_id INTEGER NOT NULL REFERENCES meeting(id),
  kind TEXT NOT NULL,
  source_url TEXT NOT NULL,
  title TEXT,
  http_status INTEGER,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  gave_up_at TEXT,
  UNIQUE (meeting_id, source_url)
);
-- People (pipeline/people.py). A person is one human across every source:
-- an MP from Eduskunta's roster, or a councillor first seen as a name in
-- the minutes. ``uuid`` is the stable public id (uuid5 of the identity the
-- person was first created from, so a rebuilt database gives the same ids);
-- ``slug`` is the URL segment.
CREATE TABLE IF NOT EXISTS party (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,       -- 'kok', 'sd', ... (pipeline/config/parties.yaml)
  name_fi TEXT NOT NULL,
  name_sv TEXT,
  name_en TEXT,
  abbreviation_fi TEXT,
  abbreviation_sv TEXT,
  -- 'party', or 'local': a municipal local list (valitsijayhdistys,
  -- yhteislista) from the election file, slug '<municipality>-<list>'
  kind TEXT NOT NULL DEFAULT 'party'
);
CREATE TABLE IF NOT EXISTS person (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  -- Names. Finns have one or more given names (etunimet), one of which is
  -- the calling name (kutsumanimi) used in everyday life; sources write any
  -- of them, all of them, or the family name first. Every spelling seen is
  -- in person_name.
  given_names TEXT,                -- all given names in official order, when known
  calling_name TEXT,               -- the one in use, when known
  family_name TEXT NOT NULL,
  display_name TEXT NOT NULL,      -- calling name and family name: 'Petteri Orpo'
  sort_key TEXT NOT NULL,          -- folded 'family given', for ordering
  birth_date TEXT,                 -- YYYY-MM-DD
  birth_place TEXT,
  home_municipality TEXT,
  profession TEXT,
  -- 'eduskunta' (official roster) | 'ballot' (names in minutes only) | 'manual'
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS person_name (
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  name_key TEXT NOT NULL,          -- folded, see people.name_key()
  name TEXT NOT NULL,              -- as written
  -- 'official' (all given names), 'calling', 'given' (one of the given
  -- names), 'written' (as a source printed it), 'manual'
  kind TEXT NOT NULL,
  PRIMARY KEY (person_id, name_key)
);
CREATE INDEX IF NOT EXISTS person_name_key ON person_name(name_key);
CREATE TABLE IF NOT EXISTS person_identifier (
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  -- 'eduskunta' (henkilönumero), 'wikidata', 'ballot:<organisation slug>'
  -- (a name in that organisation's minutes, folded)
  scheme TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (scheme, value)
);
CREATE TABLE IF NOT EXISTS party_membership (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  party_id INTEGER NOT NULL REFERENCES party(id),
  group_name TEXT,                 -- parliamentary group as named in Finnish, for Eduskunta
  group_name_sv TEXT,              -- ... in Swedish
  group_name_en TEXT,              -- ... in English
  starts_on TEXT,                  -- YYYY-MM-DD; NULL = not known
  ends_on TEXT,                    -- NULL = current
  source TEXT NOT NULL             -- 'eduskunta' | 'ballots' | 'manual'
);
CREATE INDEX IF NOT EXISTS party_membership_person ON party_membership(person_id);
-- A person's current party, from party_membership: an open span first, by
-- source (the Eduskunta roster or a hand-made entry, then the party they vote
-- under in the minutes, then a seat's election list, then a candidacy), else
-- the span that ended last. site/src/db/queries.ts currentParty is the same rule.
CREATE VIEW IF NOT EXISTS current_party AS
SELECT person_id, party_id FROM (
  SELECT person_id, party_id, ROW_NUMBER() OVER (
    PARTITION BY person_id
    ORDER BY CASE WHEN ends_on IS NULL THEN 0 ELSE 1 END,
             CASE WHEN ends_on IS NOT NULL THEN 0
                  WHEN source IN ('eduskunta', 'manual') THEN 0
                  WHEN source = 'ballots' THEN 1
                  WHEN source = 'election' THEN 2 ELSE 3 END,
             COALESCE(ends_on, '') DESC, COALESCE(starts_on, '') DESC, id DESC
  ) AS n
  FROM party_membership
) ranked WHERE n = 1;
-- Seats and roles: parliament, councils, committees, government. Bodies
-- Vahti collects link to organisation; others (committees, ministries) are
-- named only.
CREATE TABLE IF NOT EXISTS membership (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  organisation_id INTEGER REFERENCES organisation(id),
  -- 'parliament' | 'county' | 'municipality' | 'government' | 'other'
  organisation_kind TEXT NOT NULL,
  organisation_fi TEXT NOT NULL,
  organisation_sv TEXT,
  body_fi TEXT NOT NULL,
  body_sv TEXT,
  -- 'member' | 'deputy' | 'chair' | 'vice_chair' | 'minister' | 'prime_minister' | 'speaker'
  role TEXT NOT NULL,
  title TEXT,                      -- the role as the source names it, e.g. a minister's portfolio
  constituency_fi TEXT,            -- Eduskunta electoral district
  constituency_sv TEXT,
  party_id INTEGER REFERENCES party(id),
  starts_on TEXT,                  -- YYYY-MM-DD; for source 'ballots', the first vote seen
  ends_on TEXT,                    -- NULL = current; for 'ballots', the last vote seen
  source TEXT NOT NULL             -- 'eduskunta' | 'ballots' | 'manual'
);
CREATE INDEX IF NOT EXISTS membership_person ON membership(person_id);
CREATE TABLE IF NOT EXISTS person_link (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  -- 'email' | 'phone' | 'website' | 'official' (profile on the body's site)
  -- | 'social' | 'wikipedia'
  kind TEXT NOT NULL,
  url TEXT NOT NULL,
  label TEXT,
  source TEXT NOT NULL,            -- 'eduskunta' | 'manual'
  checked_on TEXT,                 -- YYYY-MM-DD the link was last seen at its source
  UNIQUE (person_id, url)
);
-- Seats per party in each election of a council (pipeline/election_history.py,
-- from docs/elections/seats.csv). organisation is the organisation's slug, so
-- a council whose meetings are not collected can have its history too.
CREATE TABLE IF NOT EXISTS election_result (
  organisation TEXT NOT NULL,
  held_on TEXT NOT NULL,           -- election day, YYYY-MM-DD
  party TEXT NOT NULL,             -- the source's abbreviation
  party_slug TEXT,                 -- party.slug, when Vahti has the party
  name_fi TEXT,
  name_sv TEXT,
  name_en TEXT,
  seats INTEGER NOT NULL,
  votes INTEGER,
  source TEXT NOT NULL,
  PRIMARY KEY (organisation, held_on, party)
);
"""


def _text_lost(row) -> bool:
    """No text was extracted from this download: it is still queued, or its
    extraction found the raw file missing."""
    status = row["status"]
    return status is None or (status == "error" and (row["error"] or "").startswith("missing file"))


def _now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


# Columns added after a table first shipped: (table, column, definition).
# ``CREATE TABLE IF NOT EXISTS`` leaves an older table as it was, so these are
# added on open.
_ADDED_COLUMNS = (
    ("vote", "problems", "TEXT"),
    ("vote", "roster_id", "INTEGER REFERENCES roster(id)"),
    ("vote", "choices", "BLOB"),
    ("vote", "uuid", "TEXT"),
    ("agenda_item", "text_z", "BLOB"),
    ("party_membership", "group_name_sv", "TEXT"),
    ("party_membership", "group_name_en", "TEXT"),
    ("document", "bytes", "INTEGER"),
    ("party", "kind", "TEXT NOT NULL DEFAULT 'party'"),
    ("organisation", "genitive_fi", "TEXT"),
)


def migrate(db: dbmod.Connection) -> None:
    """Bring a SQLite index written by an older version up to ``SCHEMA``.
    Postgres changes go in a new file under ``supabase/migrations/``."""
    if db.dialect != "sqlite":
        return
    db.executescript(rosters.SQLITE_TABLES)
    # vote_text was renamed attachment_text; SCHEMA has just made the new one.
    if "vote_text" in dbmod.tables(db):
        db.execute(
            "INSERT OR IGNORE INTO attachment_text SELECT document_id, pages_z FROM vote_text"
            " WHERE document_id IN (SELECT id FROM document)"
        )
        db.execute("DROP TABLE vote_text")
    for table, column, definition in _ADDED_COLUMNS:
        have = dbmod.columns(db, table)
        if have and column not in have:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    db.execute("CREATE INDEX IF NOT EXISTS vote_roster ON vote(roster_id)")
    db.execute("CREATE UNIQUE INDEX IF NOT EXISTS vote_uuid ON vote(uuid)")
    db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS organisation_genitive_fi"
        " ON organisation(genitive_fi) WHERE genitive_fi IS NOT NULL"
    )
    db.execute("DROP INDEX IF EXISTS ballot_person")
    db.execute("DROP INDEX IF EXISTS ballot_person_id")
    rosters.migrate_sqlite(db)
    data_dir = dbmod.data_dir_of(db)
    if data_dir is not None and "document_text" in dbmod.tables(db):
        text_store.move_from_database(db, text_store.TextStore.for_data_dir(data_dir))
        text_store.share_vote_attachments(db)
    item_text.compress_stored(db)
    db.commit()


class Index:
    """The pipeline's database. ``Index(path)`` opens a SQLite file;
    ``Index.open(data_dir)`` follows ``VAHTI_DATABASE_URL`` (pipeline/db.py)."""

    def __init__(self, path: Path | None = None, *, db: dbmod.Connection | None = None) -> None:
        if db is None:
            if path is None:
                raise TypeError("Index needs a SQLite path or a connection")
            db = dbmod.connect_sqlite(path)
        self.db = db
        if db.dialect == "sqlite":
            db.executescript(SCHEMA)
            migrate(db)
        from .votes import fill_uuids  # votes imports this module's neighbours

        if fill_uuids(db):  # votes stored before they had a public id
            db.commit()
        if fill_genitives(db):  # organisations stored before genitive_fi, or a changed config
            db.commit()

    @classmethod
    def open(cls, data_dir: Path) -> Index:
        return cls(db=dbmod.connect(data_dir))

    def close(self) -> None:
        self.db.close()

    def body_id(self, source: Source) -> int:
        cur = self.db.execute(
            "INSERT INTO organisation"
            " (slug, name_fi, name_sv, kind, platform, base_url, genitive_fi)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(slug) DO UPDATE SET name_fi=excluded.name_fi,"
            " name_sv=coalesce(excluded.name_sv, organisation.name_sv), kind=excluded.kind,"
            " platform=excluded.platform, base_url=excluded.base_url,"
            " genitive_fi=excluded.genitive_fi"
            " RETURNING id",
            (
                source.org,
                source.org_name_fi,
                source.org_name_sv,
                source.org_kind,
                source.platform,
                source.base_url,
                genitive_fi(source.org, source.org_name_fi, source.org_kind),
            ),
        )
        org_id = cur.fetchone()[0]
        cur = self.db.execute(
            "INSERT INTO body (organisation_id, name_fi, name_sv, kind) VALUES (?, ?, ?, ?)"
            " ON CONFLICT(organisation_id, name_fi) DO UPDATE SET kind=excluded.kind,"
            " name_sv=coalesce(excluded.name_sv, body.name_sv)"
            " RETURNING id",
            (org_id, source.body_name_fi, source.body_name_sv, source.body_kind),
        )
        body_id = cur.fetchone()[0]
        self.db.commit()
        return body_id

    def upsert_meeting(self, body_id: int, meeting: Meeting) -> dbmod.Row:
        self._take_over_scheme_twin(meeting.source_url)
        self.db.execute(
            "INSERT INTO meeting (body_id, held_on, source_url, listed_status)"
            " VALUES (?, ?, ?, ?)"
            " ON CONFLICT(source_url) DO UPDATE SET listed_status=excluded.listed_status,"
            " held_on=excluded.held_on",
            (body_id, meeting.held_on.isoformat(), meeting.source_url, meeting.status),
        )
        self.db.commit()
        return self.db.execute(
            "SELECT * FROM meeting WHERE source_url = ?", (meeting.source_url,)
        ).fetchone()

    def _take_over_scheme_twin(self, url: str) -> None:
        """A source that moved from http:// to https:// (siunsote, November
        2026) lists its meetings again under the new address. The meeting
        stored under the old address takes the new one, with its documents
        and votes, so the votes keep their addresses; a copy already
        collected under the new address is deleted. Commits when it changes
        anything."""
        scheme, sep, rest = url.partition("://")
        if not sep or scheme not in ("http", "https"):
            return
        twin = ("https" if scheme == "http" else "http") + "://" + rest
        old = self.db.execute("SELECT id FROM meeting WHERE source_url = ?", (twin,)).fetchone()
        if old is None:
            return
        copy = self.db.execute("SELECT id FROM meeting WHERE source_url = ?", (url,)).fetchone()
        if copy is not None:
            self.delete_meeting(copy[0], commit=False)
        # The documents and vote pages on the same site move with it.
        host = rest.split("/", 1)[0]
        was, now = twin.partition("://")[0] + "://" + host, f"{scheme}://{host}"
        for table, where in (
            ("document", "meeting_id = ?"),
            ("vote", "agenda_item_id IN (SELECT id FROM agenda_item WHERE meeting_id = ?)"),
        ):
            self.db.execute(
                f"UPDATE {table} SET source_url = ? || substr(source_url, ?)"
                f" WHERE {where} AND substr(source_url, 1, ?) = ?",
                (now, len(was) + 1, old[0], len(was), was),
            )
        self.db.execute("UPDATE meeting SET source_url = ? WHERE id = ?", (url, old[0]))
        self.db.commit()

    def delete_meeting(self, meeting_id: int, *, commit: bool = True) -> None:
        """A meeting and everything collected or extracted from it."""
        items = "SELECT id FROM agenda_item WHERE meeting_id = ?"
        docs = "SELECT id FROM document WHERE meeting_id = ?"
        have = dbmod.tables(self.db)
        steps = [
            ("ballot", f"vote_id IN (SELECT id FROM vote WHERE agenda_item_id IN ({items}))"),
            ("vote", f"agenda_item_id IN ({items})"),
            ("vote_extraction", f"agenda_item_id IN ({items})"),
            ("agenda_item", "meeting_id = ?"),
            ("attachment_text", f"document_id IN ({docs})"),
            ("extraction", f"document_id IN ({docs})"),
            ("document_text", f"document_id IN ({docs})"),
            ("missing_file", "meeting_id = ?"),
            ("document", "meeting_id = ?"),
            ("meeting", "id = ?"),
        ]
        for table, where in steps:
            if table in have:
                self.db.execute(f"DELETE FROM {table} WHERE {where}", (meeting_id,))
        if commit:
            self.db.commit()

    def mark_collected(self, meeting_id: int, status: str | None) -> None:
        self.db.execute(
            "UPDATE meeting SET collected_status = ?, collected_at = ? WHERE id = ?",
            (status, _now(), meeting_id),
        )
        self.db.commit()

    def has_url(self, meeting_id: int, source_url: str) -> bool:
        return (
            self.db.execute(
                "SELECT 1 FROM document WHERE meeting_id = ? AND source_url = ? LIMIT 1",
                (meeting_id, source_url),
            ).fetchone()
            is not None
        )

    def _downloads(self, meeting_id: int) -> list[dbmod.Row]:
        """The meeting's files read as text, with how their extraction went."""
        return self.db.execute(
            "SELECT d.id, d.source_url, d.r2_key, e.status, e.error FROM document d"
            " LEFT JOIN extraction e ON e.document_id = d.id"
            " WHERE d.meeting_id = ? AND d.kind <> 'vote_data'",
            (meeting_id,),
        ).fetchall()

    def textless_urls(self, meeting_id: int, store: LocalRawStore | R2RawStore) -> set[str]:
        """URLs of this meeting whose file is lost: no download of the URL
        has its text extracted, and none has its raw file here.

        That happens when a run collects a meeting and then stops before its
        raw files are kept (a cancelled GitHub Actions run whose cache was
        not saved): the database says the meeting is collected, but the
        files that step 2 needs are gone. Backfill fetches these URLs again.
        A file whose extraction failed for another reason (a broken PDF) is
        not lost, and an extraction that found the file missing is.
        """
        rows = self._downloads(meeting_id)
        has_text: dict[str, bool] = {}
        for r in rows:
            here = not _text_lost(r) or store.exists(r["r2_key"])
            has_text[r["source_url"]] = has_text.get(r["source_url"], False) or here
        lost = {url for url, here in has_text.items() if not here}
        if lost:
            # Given up on: the site no longer serves the file, or no longer links it.
            lost -= {
                r[0]
                for r in self.db.execute(
                    "SELECT source_url FROM missing_file"
                    " WHERE meeting_id = ? AND gave_up_at IS NOT NULL",
                    (meeting_id,),
                )
            }
        return lost

    def give_up_lost(self, meeting_id: int, urls: set[str]) -> None:
        """Lost files that fetching again did not bring back (the site no
        longer links them): noted as missing and given up on, so later runs
        do not fetch the meeting again for them."""
        if not urls:
            return
        now = _now()
        for r in self._downloads(meeting_id):
            if r["source_url"] not in urls:
                continue
            urls = urls - {r["source_url"]}
            kind = self.db.execute("SELECT kind FROM document WHERE id = ?", (r["id"],)).fetchone()[
                0
            ]
            self.db.execute(
                "INSERT INTO missing_file (meeting_id, kind, source_url, title, http_status,"
                " first_seen, last_seen, gave_up_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(meeting_id, source_url) DO UPDATE SET"
                " last_seen=excluded.last_seen, gave_up_at=excluded.gave_up_at",
                (meeting_id, kind, r["source_url"], "lost, no longer linked", None, now, now, now),
            )
        self.db.commit()

    def requeue_lost(
        self, meeting_id: int, urls: set[str], store: LocalRawStore | R2RawStore
    ) -> int:
        """Put the downloads of these URLs whose raw file is here again, and
        whose text was never extracted, back in the extraction queue.
        Returns how many."""
        if not urls:
            return 0
        ids = [
            r["id"]
            for r in self._downloads(meeting_id)
            if r["source_url"] in urls and _text_lost(r) and store.exists(r["r2_key"])
        ]
        for doc_id in ids:
            self.db.execute("UPDATE document SET extracted_at = NULL WHERE id = ?", (doc_id,))
        self.db.commit()
        return len(ids)

    def add_document(
        self,
        meeting_id: int,
        doc: FetchedDocument,
        key: str,
        sha: str,
        *,
        structured: bool = False,
    ) -> bool:
        """Record a downloaded file. ``structured`` files (API responses that
        are imported directly, not read as text) skip the extraction queue."""
        now = _now()
        cur = self.db.execute(
            "INSERT INTO document (meeting_id, kind, source_url, title, section_no,"
            " content_type, filename, r2_key, sha256, fetched_at, extracted_at, bytes)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(meeting_id, source_url, sha256) DO NOTHING",
            (
                meeting_id,
                doc.ref.kind,
                doc.ref.source_url,
                doc.ref.title,
                doc.ref.section_no,
                doc.content_type,
                doc.filename,
                key,
                sha,
                now,
                now if structured else None,
                len(doc.content),
            ),
        )
        self.db.commit()
        return cur.rowcount > 0

    def document_id(self, meeting_id: int, source_url: str, sha: str) -> int:
        return self.db.execute(
            "SELECT id FROM document WHERE meeting_id = ? AND source_url = ? AND sha256 = ?",
            (meeting_id, source_url, sha),
        ).fetchone()[0]

    def start_run(self, source: str) -> int:
        cur = self.db.execute(
            "INSERT INTO run_log (started_at, source) VALUES (?, ?) RETURNING id",
            (_now(), source),
        )
        run_id = cur.fetchone()[0]
        self.db.commit()
        return run_id

    def finish_run(
        self, run_id: int, fetched: int, parsed: int, failed: int, error: str | None
    ) -> None:
        self.db.execute(
            "UPDATE run_log SET finished_at=?, fetched=?, parsed=?, failed=?, error=? WHERE id=?",
            (_now(), fetched, parsed, failed, error, run_id),
        )
        self.db.commit()

    def record_missing(
        self,
        meeting_id: int,
        missing: list[tuple[DocumentRef, int]],
        *,
        gave_up: bool,
    ) -> None:
        """Note the files of a meeting that were not found on this visit, as
        (ref, HTTP status) pairs. Rows for files not in ``missing`` are
        deleted: the file has arrived, is already held, or is no longer
        linked."""
        now = _now()
        urls = [ref.source_url for ref, _ in missing]
        sql = "DELETE FROM missing_file WHERE meeting_id = ?"
        if urls:
            sql += f" AND source_url NOT IN ({', '.join('?' * len(urls))})"
        self.db.execute(sql, (meeting_id, *urls))
        for ref, status in missing:
            self.db.execute(
                "INSERT INTO missing_file (meeting_id, kind, source_url, title, http_status,"
                " first_seen, last_seen, gave_up_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(meeting_id, source_url) DO UPDATE SET kind=excluded.kind,"
                " title=excluded.title, http_status=excluded.http_status,"
                " last_seen=excluded.last_seen, gave_up_at=excluded.gave_up_at",
                (
                    meeting_id,
                    ref.kind,
                    ref.source_url,
                    ref.title,
                    status,
                    now,
                    now,
                    now if gave_up else None,
                ),
            )
        self.db.commit()
