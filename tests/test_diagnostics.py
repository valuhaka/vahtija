"""Vote debugging queries (pipeline/sql) run on SQLite and Postgres alike."""

from test_postgres import needs_pg, pg_url  # noqa: F401  (pytest fixture)

from pipeline import db as dbmod
from pipeline import diagnostics, rosters
from pipeline.raw_store import Index


def fill(db):
    db.execute(
        "INSERT INTO organisation (id, slug, name_fi, kind, platform, base_url)"
        " VALUES (1, 'pirha', 'P', 'county', 'x', 'x'), (2, 'tre', 'T', 'municipality', 'x', 'x')"
    )
    db.execute(
        "INSERT INTO body (id, organisation_id, name_fi, kind)"
        " VALUES (1, 1, 'AV', 'council'), (2, 2, 'KV', 'council')"
    )
    db.execute(
        "INSERT INTO meeting (id, body_id, held_on, source_url) VALUES"
        " (1, 1, '2025-09-15', 'a'), (2, 1, '2025-11-03', 'b'), (3, 2, '2025-06-10', 'c')"
    )
    for m in (1, 2, 3):
        db.execute(
            "INSERT INTO document (id, meeting_id, kind, source_url, r2_key, sha256, fetched_at)"
            " VALUES (?, ?, 'minutes', ?, 'k', 's', 't')",
            (m, m, f"u{m}"),
        )
        db.execute(
            "INSERT INTO agenda_item (id, meeting_id, section_no, text, document_id, source,"
            " updated_at) VALUES (?, ?, '1', '', ?, 'minutes_pdf', 't')",
            (m, m, m),
        )
    for vid, item, counts in [
        (1, 1, (40, 30, 2, 7)),
        (2, 2, (40, 30, 2, None)),
        (3, 2, (40, 30, 2, 7)),
        (4, 3, (None, None, None, None)),
    ]:
        db.execute(
            "INSERT INTO vote (id, agenda_item_id, seq, question, status, extracted_by, created_at,"
            " updated_at, uuid, stated_yes, stated_no, stated_blank, stated_absent)"
            " VALUES (?, ?, ?, 'Q', 'valid', 't', 't', 't', ?, ?, ?, ?, ?)",
            (vid, item, vid, f"00000000-0000-5000-8000-00000000000{vid}", *counts),
        )
    rosters.save_ballots(
        db,
        4,
        [("A", "SDP", None, "yes"), ("B", "SDP", None, "yes"), ("C", "SDP", None, "no"),
         ("D", "PS", None, "absent")],
    )  # fmt: skip
    db.commit()


def check(db):
    fill(db)
    head = diagnostics.run(db, "headcount").splitlines()
    assert head[0].split() == ["slug", "kind", "total", "votes", "no_absent"]
    assert [r.split() for r in head[2:]] == [
        ["pirha", "county", "72", "1", "1"],
        ["pirha", "county", "79", "1", "0"],
        ["tre", "municipality", "4", "1", "0"],
    ]
    dissent = [r.split() for r in diagnostics.run(db, "dissent").splitlines()[2:]]
    assert dissent[0] == ["C", "SDP", "1", "1"]


def test_sqlite(tmp_path):
    index = Index.open(tmp_path)
    check(index.db)
    index.close()


@needs_pg
def test_postgres(pg_url):  # noqa: F811
    check(dbmod.connect_postgres(pg_url))


def test_every_query_has_a_summary():
    assert {"headcount", "dissent"} <= set(diagnostics.names())
    assert all(diagnostics.summary(n) for n in diagnostics.names())
