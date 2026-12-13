"""Municipal councils: the config, the opt-in switch, the councillor import
(pipeline/kuntavaalit_import.py) and Swedish minutes."""

import datetime as dt
from collections import Counter
from urllib.parse import urlsplit

import pytest

from pipeline import kuntavaalit_import, people
from pipeline.adapters import ADAPTERS
from pipeline.adapters.base import DocumentRef, FetchedDocument, Meeting
from pipeline.adapters.cloudnc import _status_from_label
from pipeline.backfill import collected_kinds, load_sources
from pipeline.filter_votes import vote_terms
from pipeline.raw_store import Index
from pipeline.votes import Ballot, Vote, save_vote


def municipal():
    return {k: s for k, s in load_sources().items() if s.org_kind == "municipality"}


def test_config():
    sources = municipal()
    assert len({s.org for s in sources.values()}) == 138
    assert sources["helsinki-valtuusto"].platform == "ahjo"
    for sid, s in sources.items():
        assert s.platform in ADAPTERS and s.enabled, sid
        assert s.body_kind in ("council", "board") and s.since == dt.date(2025, 6, 1), sid
        assert s.org_name_sv and s.body_name_sv, sid
    # Each body is one municipality's: no two rows share a site and a body.
    bodies = Counter((urlsplit(s.base_url).netloc, s.body_path) for s in sources.values())
    assert [b for b, n in bodies.items() if n > 1] == []
    # Every municipality has its council.
    councils = {s.org for s in sources.values() if s.body_kind == "council"}
    assert councils == {s.org for s in sources.values()}


def test_councils_slugs_match_config():
    slugs = set(kuntavaalit_import.municipality_slugs().values())
    assert {s.org for s in municipal().values()} <= slugs


def test_kinds_switch(monkeypatch):
    monkeypatch.delenv("VAHTI_KINDS", raising=False)
    assert collected_kinds() == ("parliament", "county")
    assert collected_kinds("county, municipality") == ("county", "municipality")
    with pytest.raises(ValueError, match="unknown kind"):
        collected_kinds("kunta")


def test_swedish_status_labels():
    assert _status_from_label("Protokoll 12.11.2025") == "minutes"
    assert _status_from_label("Ojusterat protokoll") == "minutes_unchecked"
    assert _status_from_label("Föredragningslista") == "agenda"


@pytest.mark.parametrize(
    "text",
    [
        "Omröstningsresultat: 41 ja-röster, 32 nej-röster och 6 blanka röster.",
        "De som understöder förslaget röstar ja.",
        "Ordföranden konstaterade att omröstning ska förrättas.",
        "Jaa-äänet: 41\nNita Austero, ...",
        "Anna Lind JA\nBo Ek JA\nLena Back NEJ\n",
    ],
)
def test_filter_finds_swedish_and_helsinki_votes(text):
    assert vote_terms(text)


# --- councillor import -----------------------------------------------------------


def asikkala_index(tmp_path, ballots):
    src = load_sources()["asikkala-valtuusto"]
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    body = index.body_id(src)
    url = "https://example.org/asikkala/1"
    mid = index.upsert_meeting(body, Meeting(src, dt.date(2025, 9, 1), url, "minutes", ""))["id"]
    ref = DocumentRef(kind="minutes", source_url=url + ".pdf")
    index.add_document(mid, FetchedDocument(ref, b"x", ""), "raw/1", "sha1")
    doc = index.document_id(mid, ref.source_url, "sha1")
    item = db.execute(
        "INSERT INTO agenda_item (meeting_id, section_no, title, text, document_id, source,"
        " updated_at) VALUES (?, '5', 'T', 'T', ?, 'minutes_pdf', 'now') RETURNING id",
        (mid, doc),
    ).fetchone()[0]
    save_vote(db, item, Vote(seq=1, question="Q", ballots=[Ballot(n, c, None) for n, c in ballots]),
              extracted_by="test")  # fmt: skip
    db.commit()
    return index


def row(number, given, family, party, role="member", reused="", uuid=None, county=""):
    identity = f"kuntavaalit-2025:016:{number}"
    return {
        "uuid": uuid or people.person_uuid(identity),
        "identity": identity,
        "reused_from": reused,
        "municipality_code": "016",
        "candidate_number": str(number),
        "role": role,
        "given_names": given,
        "family_name": family,
        "party": party,
        "list_abbreviation": party.upper(),
        "county_identity": county,
    }


def test_import_councillors(tmp_path):
    index = asikkala_index(
        tmp_path, [("Virtanen Matti", "yes"), ("Pekka Lahtinen", "no"), ("Korhonen", "yes")]
    )
    db = index.db
    people.update(db)
    # A county councillor already here, whom the scouting matched by uuid.
    county_identity = "aluevaalit-2025:09:77"
    liisa = people.create_person(
        db, ("aluevaalit-2025", "09:77"), family_name="Korhonen", given_names="Liisa",
        source="election",
    )  # fmt: skip
    db.commit()
    rows = [
        row(5, "Matti Juhani", "Virtanen", "kok"),  # voted as "Virtanen Matti"
        row(9, "Aino", "Mäkelä", "sd"),  # elected, has not voted
        row(
            11,
            "Liisa",
            "Korhonen",
            "kesk",
            reused="county",
            uuid=people.person_uuid(county_identity),
            county=county_identity,
        ),  # fmt: skip
        row(20, "Kalle", "Niemi", "ps", role="deputy"),  # never sat: left out
        row(21, "Pekka", "Lahtinen", "", role="deputy"),  # local list, sat once
    ]
    slugs = {"016": "asikkala"}
    stats = kuntavaalit_import.import_councillors(index, rows, slugs, only={"asikkala"})
    assert stats["elected"] == 3 and stats["deputies"] == 1
    assert stats["people_created"] == 1 and stats["party_spans"] == 3
    # The ballot person "Korhonen" was made before the import and is now Liisa.
    assert stats["ballot_people_merged"] == 1
    again = kuntavaalit_import.import_councillors(index, rows, slugs, only={"asikkala"})
    assert again["elected"] == 3 and "people_created" not in again
    people.update(db)

    seats = {
        r[0]: (r[1], r[2], r[3])
        for r in db.execute(
            "SELECT p.display_name, ms.role, pa.slug, ms.body_fi FROM membership ms"
            " JOIN person p ON p.id = ms.person_id LEFT JOIN party pa ON pa.id = ms.party_id"
            " WHERE ms.source = 'election' AND ms.organisation_kind = 'municipality'"
        )
    }
    assert seats == {
        "Matti Virtanen": ("member", "kok", "Valtuusto"),
        "Aino Mäkelä": ("member", "sd", "Valtuusto"),
        "Liisa Korhonen": ("member", "kesk", "Valtuusto"),
        "Pekka Lahtinen": ("deputy", None, "Valtuusto"),
    }
    aino = db.execute("SELECT uuid FROM person WHERE display_name = 'Aino Mäkelä'").fetchone()[0]
    assert aino == rows[1]["uuid"]
    # Liisa's ballot now points at the county councillor.
    linked = db.execute("SELECT person_id FROM roster_member WHERE name = 'Korhonen'").fetchone()[0]
    assert linked == liisa
    # The reference roster for step 3 has every councillor.
    body = db.execute("SELECT id FROM body WHERE name_fi = 'Valtuusto'").fetchone()[0]
    names = {e.name for e in people.reference_roster(db, body, "2025-10-01")}
    assert {"Virtanen, Matti Juhani", "Mäkelä, Aino", "Korhonen, Liisa"} <= names
    # And the board's roster includes the council.
    board = index.body_id(load_sources()["asikkala-hallitus"])
    board_names = {e.name for e in people.reference_roster(db, board, "2025-10-01")}
    assert "Mäkelä, Aino" in board_names


def test_a_family_name_printed_alone_gets_the_councillors_full_name(tmp_path):
    index = asikkala_index(tmp_path, [("Blum", "yes"), ("Laakso", "no")])
    db = index.db
    people.update(db)
    rows = [
        row(30, "Anna", "Blum", "vihr", role="deputy"),
        row(31, "Mikko", "Laakso", "kok"),
        row(32, "Ville", "Laakso", "sd", role="deputy"),
    ]
    stats = kuntavaalit_import.import_councillors(index, rows, {"016": "asikkala"},
                                                  only={"asikkala"})  # fmt: skip
    assert stats["family_names_completed"] == 1
    names = {r[0] for r in db.execute("SELECT display_name FROM person")}
    assert "Anna Blum" in names and "Blum" not in names
    assert db.execute(
        "SELECT EXISTS (SELECT 1 FROM current_party c JOIN person p ON p.id = c.person_id"
        " WHERE p.slug = 'anna-blum')"
    ).fetchone()[0]
    index.close()


def test_local_lists_are_groups_of_their_own(tmp_path):
    index = asikkala_index(tmp_path, [("Virtanen Matti", "yes")])
    db = index.db
    people.update(db)
    local = row(40, "Matti", "Virtanen", "")
    local["list_abbreviation"], local["list_name"] = "AsYL", "Asikkalan yhteislista"
    liberal = row(41, "Aino", "Mäkelä", "")
    liberal["list_abbreviation"], liberal["list_name"] = "LIBE", "Liberaalipuolue - Vapaus valita"
    kuntavaalit_import.import_councillors(index, [local, liberal], {"016": "asikkala"},
                                          only={"asikkala"})  # fmt: skip
    rows = db.execute(
        "SELECT p.display_name, pa.slug, pa.name_fi, pa.kind FROM person p"
        " JOIN current_party c ON c.person_id = p.id JOIN party pa ON pa.id = c.party_id"
        " ORDER BY 1"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("Aino Mäkelä", "libe", "Liberaalipuolue – Vapaus valita", "party"),
        ("Matti Virtanen", "asikkala-asyl", "Asikkalan yhteislista", "local"),
    ]
    # A ballot printing the list's abbreviation is not read as that list.
    assert people.PartyBook(db).known("AsYL") is None
    index.close()


def test_pilot_is_collected_by_default(monkeypatch):
    from pipeline import backfill

    monkeypatch.delenv("VAHTI_KINDS", raising=False)
    pilot = {sid for sid, s in municipal().items() if s.pilot}
    assert pilot == {
        "helsinki-valtuusto", "helsinki-hallitus", "espoo-valtuusto", "espoo-hallitus",
        "tampere-valtuusto", "tampere-hallitus",
    }  # fmt: skip
    assert kuntavaalit_import.pilot_municipalities() == {"helsinki", "espoo", "tampere"}
    seen = []
    monkeypatch.setattr(backfill, "LocalRawStore", lambda d: None)
    monkeypatch.setattr(backfill.Index, "open", lambda d: None)

    def collected(*argv):
        seen.clear()
        with pytest.raises(RuntimeError, match="stop"):
            backfill.main(["--contact", "x@example.org", "--jobs", "1", *argv])
        return {sid for sid, _ in seen}

    # Selection happens before collecting; stop it there.
    def stop(selected):
        seen.extend(selected)
        raise RuntimeError("stop")

    monkeypatch.setattr(backfill, "by_host", stop)
    default = collected()
    assert pilot <= default and "asikkala-valtuusto" not in default
    assert "pirha-aluevaltuusto" in default
    only_counties = collected("--kind", "county")
    assert not pilot & only_counties
    monkeypatch.setenv("VAHTI_KINDS", "municipality")
    assert "asikkala-valtuusto" in collected()


def test_import_councillors_of_a_municipality_not_collected(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    area = {"slug": "kuntala", "name_fi": "Kuntala", "name_sv": "Kommunby", "city": ""}
    rows = [
        {**row(5, "Matti", "Virtanen", "kok"), "municipality_code": "999"},
        {**row(6, "Matti Juhani", "Virtanen", "sd"), "municipality_code": "999"},
        {**row(7, "Aino", "Mäkelä", "", role="deputy"), "municipality_code": "999"},
    ]
    stats = kuntavaalit_import.import_councillors(
        index, rows, {"999": "kuntala"}, areas={"kuntala": area}
    )
    assert stats["municipalities_not_collected"] == 1
    # Two councillors of one name are two people; the unknown deputy is left out.
    assert stats["elected"] == 2 and stats["people_created"] == 2 and "deputies" not in stats
    org, body = db.execute(
        "SELECT o.name_sv, b.name_fi FROM organisation o"
        " JOIN body b ON b.organisation_id = o.id WHERE o.slug = 'kuntala'"
    ).fetchone()
    assert (org, body) == ("Kommunby", "Kunnanvaltuusto")
