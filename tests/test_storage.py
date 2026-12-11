"""The smaller storage layout: packed ballots, compressed item text, local page text."""

import json
import random
import shutil
import sqlite3

from test_people import council_index
from test_postgres import needs_pg, pg_url  # noqa: F401  (pytest fixture)
from test_step2 import store  # noqa: F401  (pytest fixture)

from pipeline import db as dbmod
from pipeline import item_text, people, rosters, text_store
from pipeline.raw_store import Index
from pipeline.votes import Ballot, Vote, save_votes

CHOICES = rosters.CHOICES


def test_pack_and_unpack_round_trip():
    assert rosters.pack_choices(["yes", "no", "absent"]) == bytes([0b110100])
    assert rosters.pack_choices([]) == b""
    rng = random.Random(7)
    for n in (1, 3, 4, 5, 199, 200):
        choices = [rng.choice(CHOICES) for _ in range(n)]
        packed = rosters.pack_choices(choices)
        assert len(packed) == (n + 3) // 4
        assert rosters.unpack_choices(packed, n) == choices


def test_votes_with_the_same_voters_share_a_roster(tmp_path):
    names = [("Aalto", "SDP"), ("Björk", "RKP"), ("Ääri", "PS")]
    votes = [
        ("2025-06-10", [(n, p, "yes") for n, p in names]),
        (
            "2025-06-11",
            [(n, p, c) for (n, p), c in zip(names, ["no", "blank", "absent"], strict=True)],
        ),
        ("2025-06-12", [(n, p, "yes") for n, p in reversed(names)]),  # other order, same roster
        ("2025-06-13", [(n, p, "no") for n, p in names[:2]]),  # someone missing
    ]
    db = council_index(tmp_path, votes).db
    assert db.execute("SELECT count(*) FROM roster").fetchone()[0] == 2
    assert db.execute("SELECT count(*) FROM roster_member").fetchone()[0] == 5
    rows = db.execute(
        "SELECT v.id, b.name, b.choice FROM ballot b JOIN vote v ON v.id = b.vote_id"
        " ORDER BY v.id, b.position"
    ).fetchall()
    second = [(r[1], r[2]) for r in rows if r[0] == 2]
    assert second == [("Aalto", "no"), ("Björk", "blank"), ("Ääri", "absent")]
    assert len(rows) == 3 + 3 + 3 + 2
    # Linking writes the roster once, and every vote sees it.
    people.update(db)
    assert db.execute("SELECT count(*) FROM ballot WHERE person_id IS NULL").fetchone()[0] == 0


def test_replaced_votes_leave_no_rosters_behind(tmp_path):
    db = council_index(tmp_path, [("2025-06-10", [("Aalto", None, "yes")])]).db
    item = db.execute("SELECT agenda_item_id FROM vote").fetchone()[0]
    save_votes(
        db, item, [Vote(seq=1, question="Q", ballots=[Ballot("Kokko", "no")])], extracted_by="t"
    )
    assert [r[0] for r in db.execute("SELECT name FROM roster_member")] == ["Kokko"]
    save_votes(db, item, [Vote(seq=1, question="Q", stated_yes=3)], extracted_by="t")
    assert db.execute("SELECT count(*) FROM roster").fetchone()[0] == 0


def test_item_text_round_trip():
    text = "§ 5 Päätös\nAluevaltuusto hyväksyi ehdotuksen äänin 40–39. " * 20
    raw, z = item_text.columns(text)
    assert raw == "" and len(z) < len(text.encode()) / 3
    assert item_text.of({"text": raw, "text_z": z}) == text
    assert item_text.of({"text": "vanha", "text_z": None}) == "vanha"


OLD_BALLOT_TABLE = """
CREATE TABLE ballot (
  id INTEGER PRIMARY KEY,
  vote_id INTEGER NOT NULL REFERENCES vote(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  party TEXT,
  person_external_id TEXT,
  person_id INTEGER,
  choice TEXT NOT NULL,
  match TEXT,
  UNIQUE (vote_id, name)
);
CREATE TABLE document_text (
  document_id INTEGER NOT NULL REFERENCES document(id),
  page_no INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (document_id, page_no)
);
"""


def _unpack_to_old_sqlite(path):
    """Turn a new SQLite file back into the layout before packing."""
    db = sqlite3.connect(path)
    rows = db.execute(
        "SELECT vote_id, name, party, person_external_id, person_id, choice, match FROM ballot"
        " ORDER BY vote_id, position"
    ).fetchall()
    items = db.execute("SELECT id, text, text_z FROM agenda_item").fetchall()
    db.executescript("DROP VIEW ballot; DELETE FROM roster_member; DELETE FROM roster;")
    db.execute("UPDATE vote SET roster_id = NULL, choices = NULL")
    db.executescript(OLD_BALLOT_TABLE)
    db.executemany(
        "INSERT INTO ballot (vote_id, name, party, person_external_id, person_id, choice, match)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    for item_id, text, z in items:
        db.execute(
            "UPDATE agenda_item SET text = ?, text_z = NULL WHERE id = ?",
            (item_text.of({"text": text, "text_z": z}), item_id),
        )
    db.execute("INSERT INTO document_text SELECT id, 1, 'old page text' FROM document LIMIT 1")
    db.commit()
    db.close()
    return rows


def test_an_old_sqlite_file_is_packed_on_open(tmp_path):
    names = [("Aalto", "SDP", "yes"), ("Björk", None, "no"), ("Kokko", "KOK", "absent")]
    index = council_index(tmp_path, [("2025-06-10", names), ("2025-06-11", names)])
    people.update(index.db)
    index.close()
    rows = _unpack_to_old_sqlite(tmp_path / "vahti.sqlite")
    shutil.rmtree(tmp_path / "text.sqlite", ignore_errors=True)

    db = Index(tmp_path / "vahti.sqlite").db
    after = db.execute(
        "SELECT vote_id, name, party, person_external_id, person_id, choice, match FROM ballot"
        " ORDER BY vote_id, position"
    ).fetchall()
    assert [tuple(r) for r in after] == rows
    assert db.execute("SELECT count(*) FROM roster").fetchone()[0] == 1
    assert "document_text" not in dbmod.tables(db)
    assert db.execute("SELECT count(*) FROM agenda_item WHERE text_z IS NULL").fetchone()[0] == 0
    doc = db.execute("SELECT id FROM document ORDER BY id LIMIT 1").fetchone()[0]
    assert text_store.pages(db, doc) == ["old page text"]


@needs_pg
def test_postgres_migration_packs_old_ballots_like_python(pg_url, tmp_path):  # noqa: F811
    """The SQL migration and rosters.py agree on positions, keys and bits."""
    import psycopg

    old = tmp_path / "old-migrations"
    old.mkdir()
    for path in dbmod.migration_files():
        if path.name < "20261125120000":
            shutil.copy(path, old / path.name)
    raw = psycopg.connect(pg_url, autocommit=True)
    pg = dbmod.connect_postgres(pg_url, migrate=False)
    dbmod.apply_migrations(pg, old)

    raw.execute(
        "INSERT INTO organisation (id, slug, name_fi, kind, platform, base_url)"
        " VALUES (1, 'o', 'O', 'county', 'x', 'x');"
        " INSERT INTO body (id, organisation_id, name_fi, kind) VALUES (1, 1, 'B', 'council');"
        " INSERT INTO meeting (id, body_id, held_on, source_url) VALUES (1, 1, '2025-01-01', 'm');"
        " INSERT INTO document (id, meeting_id, kind, source_url, r2_key, sha256, fetched_at)"
        "  VALUES (1, 1, 'minutes', 'u', 'k', 's', 't');"
        " INSERT INTO agenda_item (id, meeting_id, section_no, text, document_id, source,"
        "  updated_at) VALUES (1, 1, '1', 'Teksti', 1, 'minutes_pdf', 't');"
        " INSERT INTO document_text VALUES (1, 1, 'sivu');"
    )
    rng = random.Random(3)
    voters = [(f"Nimi {c}{i}", rng.choice(["SDP", None, "PS"]), None) for i, c in
              enumerate("ÅaBöZ" * 3)] + [("Eduskunta X", "kok", "1093")]  # fmt: skip
    expected = {}
    for vote_id in range(1, 5):
        subset = voters if vote_id < 4 else voters[:7]
        raw.execute(
            "INSERT INTO vote (id, agenda_item_id, seq, question, status, extracted_by,"
            " created_at, updated_at) VALUES (%s, 1, %s, 'Q', 'valid', 't', 't', 't')",
            (vote_id, vote_id),
        )
        for i, (name, party, ext) in enumerate(subset):
            choice = rng.choice(CHOICES)
            raw.execute(
                "INSERT INTO ballot (vote_id, name, party, person_external_id, choice, person_id)"
                " VALUES (%s, %s, %s, %s, %s, %s)",
                (vote_id, name, party, ext, choice, i if vote_id == 1 else None),
            )
            expected[(vote_id, name)] = choice
    pg.close()

    pg = dbmod.connect_postgres(pg_url)  # applies the packing migration
    got = {(r[0], r[1]): r[2] for r in pg.execute("SELECT vote_id, name, choice FROM ballot")}
    assert got == expected
    assert pg.execute("SELECT count(*) FROM roster").fetchone()[0] == 2
    # Links carry over to every vote of a roster (vote 1 was linked; vote 4's
    # smaller roster was not).
    unlinked = pg.execute("SELECT DISTINCT vote_id FROM ballot WHERE person_id IS NULL")
    assert [r[0] for r in unlinked] == [4]
    # Python finds the migration's roster for the same voters, and packs the same bytes.
    sorted_members = rosters.sort_members(voters)
    key = pg.execute("SELECT key FROM roster WHERE size = ?", (len(voters),)).fetchone()[0]
    assert key == rosters.roster_key(sorted_members)
    choices = [expected[(1, m[0])] for m in sorted_members]
    stored = pg.execute("SELECT choices FROM vote WHERE id = 1").fetchone()[0]
    assert bytes(stored) == rosters.pack_choices(choices)
    pg.execute(
        "INSERT INTO vote (id, agenda_item_id, seq, question, status, extracted_by, created_at,"
        " updated_at, uuid) VALUES (5, 1, 5, 'Q', 'valid', 't', 't', 't',"
        " '00000000-0000-5000-8000-000000000005')"
    )
    rosters.save_ballots(pg, 5, [(n, p, e, "yes") for n, p, e in reversed(voters)])
    assert pg.execute("SELECT count(*) FROM roster").fetchone()[0] == 2

    # document_text had rows, so it waits for repack; repack moves it.
    from pipeline.db_cli import repack

    assert "document_text" in dbmod.tables(pg)
    pg.data_dir = tmp_path
    stats = repack(pg, tmp_path)
    assert stats["text_pages_moved"] == 1 and stats["items_compressed"] == 1
    assert "document_text" not in dbmod.tables(pg)
    assert text_store.pages(pg, 1) == ["sivu"]
    item = pg.execute("SELECT text, text_z FROM agenda_item").fetchone()
    assert item_text.of(item) == "Teksti" and item["text"] == ""
    pg.close()
    raw.close()


def test_missing_page_text_is_extracted_again(store, tmp_path):  # noqa: F811
    _, index = store
    from pipeline.process import main as process_main

    data_dir = index.db.data_dir
    assert process_main(["--data-dir", str(data_dir), "extract"]) == 0
    doc = index.db.execute(
        "SELECT d.id FROM document d JOIN extraction e ON e.document_id = d.id"
        " WHERE e.status = 'ok' ORDER BY d.id LIMIT 1"
    ).fetchone()[0]
    before = text_store.pages(index.db, doc)
    assert before
    text_store.TextStore.for_data_dir(data_dir).close()
    (data_dir / text_store.FILENAME).unlink()
    assert text_store.pages(index.db, doc) == before


def test_vote_attachments_stay_readable_without_raw_files(store):  # noqa: F811
    """Step 3 on a machine without the raw files still gets vote-list attachments."""
    _, index = store
    from pipeline.process import main as process_main

    db = index.db
    data_dir = db.data_dir
    assert process_main(["--data-dir", str(data_dir), "all"]) == 0
    ids = {
        i
        for (v,) in db.execute("SELECT vote_attachment_ids FROM agenda_item").fetchall()
        for i in json.loads(v or "[]")
    }
    assert ids, "the fixture store should have a vote-list attachment"
    doc = min(ids)
    before = text_store.pages(db, doc)
    assert db.execute("SELECT count(*) FROM attachment_text").fetchone()[0] == len(ids)
    text_store.TextStore.for_data_dir(data_dir).close()
    (data_dir / text_store.FILENAME).unlink()
    shutil.rmtree(data_dir / "raw")
    assert text_store.pages(db, doc) == before


def test_a_meeting_listed_again_over_https_keeps_its_votes(tmp_path):
    https_takes_over(Index(tmp_path / "vahti.sqlite"))


@needs_pg
def test_a_meeting_listed_again_over_https_on_postgres(pg_url):  # noqa: F811
    https_takes_over(Index(db=dbmod.connect_postgres(pg_url)))


def https_takes_over(index):
    import datetime as dt

    from pipeline.adapters.base import DocumentRef, FetchedDocument, Meeting
    from pipeline.backfill import load_sources

    src = load_sources()["pirha-aluevaltuusto"]
    db = index.db
    body = index.body_id(src)
    day = dt.date(2026, 6, 9)
    old_url, new_url = "http://example.org/m?id=1", "https://example.org/m?id=1"
    ids = []
    for n, url in enumerate((old_url, new_url)):
        # Both stored, as before upsert_meeting looked for the other scheme.
        mid = db.execute(
            "INSERT INTO meeting (body_id, held_on, source_url, listed_status)"
            " VALUES (?, ?, ?, 'minutes') RETURNING id",
            (body, day.isoformat(), url),
        ).fetchone()[0]
        ref = DocumentRef(kind="minutes", source_url=url + "&doc=1")
        index.add_document(mid, FetchedDocument(ref, b"x", ""), f"raw/{n}", "sha")
        doc = index.document_id(mid, ref.source_url, "sha")
        item = db.execute(
            "INSERT INTO agenda_item (meeting_id, section_no, title, text, document_id, source,"
            " updated_at) VALUES (?, '5', 'T', 'T', ?, 'minutes_pdf', 'now') RETURNING id",
            (mid, doc),
        ).fetchone()[0]
        save_votes(db, item, [Vote(seq=1, question="Q", ballots=[Ballot("A", "yes", None)])],
                   extracted_by="test")  # fmt: skip
        ids.append(mid)
    db.commit()
    first_vote = db.execute(
        "SELECT v.uuid FROM vote v JOIN agenda_item a ON a.id = v.agenda_item_id"
        " WHERE a.meeting_id = ?",
        (ids[0],),
    ).fetchone()[0]

    row = index.upsert_meeting(body, Meeting(src, day, new_url, "minutes"))
    assert row["id"] == ids[0]
    assert [r[0] for r in db.execute("SELECT id FROM meeting")] == [ids[0]]
    assert [r[0] for r in db.execute("SELECT source_url FROM document")] == [new_url + "&doc=1"]
    assert [r[0] for r in db.execute("SELECT uuid FROM vote")] == [first_vote]
    index.close()


def test_old_vote_text_moves_to_attachment_text(tmp_path):
    path = tmp_path / "old.sqlite"
    Index(path).close()
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE vote_text (document_id INTEGER PRIMARY KEY, pages_z BLOB NOT NULL)")
    con.executescript(
        "INSERT INTO organisation (id, slug, name_fi, kind, platform, base_url)"
        " VALUES (1, 'o', 'O', 'county', 'x', 'x');"
        " INSERT INTO body (id, organisation_id, name_fi, kind) VALUES (1, 1, 'B', 'council');"
        " INSERT INTO meeting (id, body_id, held_on, source_url) VALUES (1, 1, '2025-01-01', 'm');"
        " INSERT INTO document (id, meeting_id, kind, source_url, r2_key, sha256, fetched_at)"
        "  VALUES (7, 1, 'attachment', 'u', 'k', 's', 't');"
        " INSERT INTO vote_text VALUES (7, x'00'), (8, x'00');"
    )
    con.commit()
    con.close()
    db = Index(path).db
    # A row for a file that is gone is dropped: it was only a cache.
    assert [tuple(r) for r in db.execute("SELECT document_id FROM attachment_text")] == [(7,)]
    assert "vote_text" not in dbmod.tables(db)
