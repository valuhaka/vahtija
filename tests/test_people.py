"""People: names, identities, linking ballots, the Eduskunta roster."""

import datetime as dt
from pathlib import Path

import httpx
import pytest
from test_sources import EDU, FakeApi, client_for
from test_sources import eduskunta as eduskunta  # noqa: F401  (pytest fixture)

from pipeline import people
from pipeline.adapters.base import DocumentRef, FetchedDocument, Meeting
from pipeline.backfill import load_sources
from pipeline.eduskunta import EduskuntaImporter
from pipeline.raw_store import Index, LocalRawStore
from pipeline.votes import Ballot, Vote, save_vote


def test_name_keys_ignore_order_case_and_diacritics():
    assert people.fold("Häkkinen-Ström, A. (kok)") == "hakkinen strom a"
    assert people.name_key("Virtanen Matti") == people.name_key("matti VIRTANEN")
    assert people.name_key("Hakkinen Åsa") == people.name_key("Åsa Häkkinen")
    assert people.split_written_name("Anna-Maija Korhonen") == ("Anna-Maija", "Korhonen")
    assert people.split_written_name("Korhonen") == (None, "Korhonen")
    assert people.split_written_name("af Hällström") == (None, "af Hällström")
    assert people.split_written_name("Mikael af Hällström") == ("Mikael", "af Hällström")
    assert people.split_written_name("af Hällström Mikael") == ("Mikael", "af Hällström")
    assert people.split_written_name("Anna van der Meer") == ("Anna", "van der Meer")
    variants = people.name_variants("Antti Petteri", "Petteri", "Orpo")
    assert ("Antti Petteri Orpo", "official") in variants
    assert ("Petteri Orpo", "calling") in variants
    assert ("Antti Orpo", "given") in variants
    assert people.iso_date("03.11.1969") == "1969-11-03"
    assert people.iso_date("2019-04-17T00:00:00") == "2019-04-17"
    assert people.iso_date("31.02.2020") is None


def test_party_aliases(tmp_path):
    db = Index(tmp_path / "vahti.sqlite").db
    book = people.PartyBook(db)
    kok = book.resolve("kok")
    assert kok == book.resolve("KOK") == book.resolve("Kok.") == book.resolve("kok01")
    assert book.resolve("SAML") == kok
    assert book.resolve("SDP") == book.resolve("sd")
    assert book.resolve(None) is None
    new = book.resolve("Pirkanmaan Puolue")
    assert new not in (kok, None)
    assert db.execute("SELECT slug FROM party WHERE id = ?", (new,)).fetchone()[0] == (
        "pirkanmaan-puolue"
    )


def test_uuid_is_stable_for_the_same_identity():
    assert people.person_uuid("eduskunta:1093") == people.person_uuid("eduskunta:1093")
    assert people.person_uuid("eduskunta:1093") != people.person_uuid("eduskunta:1094")


# --- councils -------------------------------------------------------------------


def council_index(
    tmp_path,
    votes: list[tuple[str, list[tuple[str, str | None, str]]]],
    source: str = "pirha-aluevaltuusto",
):
    """An index with one Pirha meeting per entry: (date, [(name, party, choice)])."""
    src = load_sources()[source]
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    body = index.body_id(src)
    for n, (day, ballots) in enumerate(votes):
        url = f"https://example.org/meeting/{n}"
        mid = index.upsert_meeting(
            body, Meeting(src, dt.date.fromisoformat(day), url, "minutes", "")
        )["id"]
        ref = DocumentRef(kind="minutes", source_url=url + "/minutes.pdf")
        index.add_document(mid, FetchedDocument(ref, b"x", ""), f"raw/{n}", f"sha{n}")
        doc = index.document_id(mid, ref.source_url, f"sha{n}")
        item = db.execute(
            "INSERT INTO agenda_item (meeting_id, section_no, title, text, document_id, source,"
            " updated_at) VALUES (?, '5', 'T', 'T', ?, 'minutes_pdf', 'now') RETURNING id",
            (mid, doc),
        ).fetchone()[0]
        save_vote(
            db,
            item,
            Vote(
                seq=1, question="Q", ballots=[Ballot(name, c, party) for name, party, c in ballots]
            ),
            extracted_by="test",
        )
    db.commit()
    return index


def person_of(db, name):
    row = db.execute(
        "SELECT person_id, match FROM ballot WHERE name = ? ORDER BY vote_id DESC", (name,)
    ).fetchone()
    return tuple(row)


def test_council_names_link_within_the_organisation(tmp_path):
    index = council_index(
        tmp_path,
        [
            ("2025-06-10", [("Matti Juhani Virtanen", "KOK", "yes"),
                            ("Liisa Korhonen", "SDP", "no"),
                            ("Pekka Korhonen", "PS", "no"), ("Nieminen", "Vihr.", "yes")]),
            ("2025-10-06", [("Virtanen Matti", "Kok.", "yes"), ("Korhonen Liisa", "SDP", "yes"),
                            ("Pekka Korhonen", "KD", "no"), ("Aino Nieminen", "VIHR", "blank")]),
        ],
    )  # fmt: skip
    db = index.db
    stats = people.update(db)
    assert stats["ballots_linked"] == 8
    assert db.execute("SELECT COUNT(*) FROM ballot WHERE person_id IS NULL").fetchone()[0] == 0

    matti, _ = person_of(db, "Matti Juhani Virtanen")
    assert person_of(db, "Virtanen Matti") == (matti, "alias")
    # Same words in another order: one key, one person, shown given name first.
    liisa = person_of(db, "Liisa Korhonen")[0]
    assert person_of(db, "Korhonen Liisa")[0] == liisa
    assert people.written_order("Korhonen Liisa", {"liisa"}) == "Liisa Korhonen"
    assert people.written_order("Liisa Korhonen", {"liisa"}) == "Liisa Korhonen"
    # A bare family name joins the only person with it.
    nieminen, _ = person_of(db, "Aino Nieminen")
    assert person_of(db, "Nieminen") == (nieminen, "family")
    assert db.execute("SELECT COUNT(*) FROM person").fetchone()[0] == 4

    # Pekka Korhonen changed party: PS first, KD now.
    pekka, _ = person_of(db, "Pekka Korhonen")
    spans = db.execute(
        "SELECT pa.slug, pm.starts_on, pm.ends_on FROM party_membership pm JOIN party pa"
        " ON pa.id = pm.party_id WHERE pm.person_id = ? ORDER BY pm.starts_on",
        (pekka,),
    ).fetchall()
    assert [tuple(s) for s in spans] == [
        ("ps", "2025-06-10", "2025-06-10"),
        ("kd", "2025-10-06", None),
    ]
    current = db.execute(
        "SELECT pa.slug FROM person p"
        " JOIN current_party c ON c.person_id = p.id JOIN party pa ON pa.id = c.party_id"
        " WHERE p.id = ?",
        (pekka,),
    ).fetchone()[0]
    assert current == "kd"
    seat = db.execute(
        "SELECT organisation_kind, body_fi, role, starts_on, ends_on FROM membership"
        " WHERE person_id = ?",
        (pekka,),
    ).fetchone()
    assert tuple(seat) == ("county", "Aluevaltuusto", "member", "2025-06-10", None)

    p = db.execute("SELECT * FROM person WHERE id = ?", (matti,)).fetchone()
    assert p["display_name"] == "Matti Juhani Virtanen"
    names = {r[0]: r[1] for r in db.execute("SELECT id, display_name FROM person")}
    assert names[liisa] == "Liisa Korhonen"
    assert p["uuid"] == people.person_uuid("ballot:pirha:juhani matti virtanen")
    assert p["slug"] == "matti-juhani-virtanen"

    # Running again changes nothing.
    again = people.update(db)
    assert again.get("ballots_linked", 0) == 0
    assert db.execute("SELECT COUNT(*) FROM person").fetchone()[0] == 4
    index.close()


def test_ambiguous_family_name_makes_a_new_person(tmp_path):
    index = council_index(
        tmp_path,
        [("2025-06-10", [("Liisa Korhonen", None, "no"), ("Pekka Korhonen", None, "no"),
                         ("Korhonen", None, "yes")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    _, how = person_of(db, "Korhonen")
    assert how == "new"
    assert db.execute("SELECT COUNT(*) FROM person").fetchone()[0] == 3
    index.close()


def test_shown_spelling_keeps_diacritics_and_given_name_first(tmp_path):
    index = council_index(
        tmp_path,
        [("2025-06-10", [("Hakkinen Pekka", None, "no")]),
         ("2025-09-01", [("Pekka Häkkinen", None, "yes")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    rows = db.execute("SELECT display_name, given_names, family_name FROM person").fetchall()
    assert [tuple(r) for r in rows] == [("Pekka Häkkinen", "Pekka", "Häkkinen")]
    index.close()


def test_slug_collision_gets_a_uuid_suffix(tmp_path):
    db = Index(tmp_path / "vahti.sqlite").db
    a = people.create_person(
        db, ("ballot:a", "x"), family_name="Virtanen", given_names="Matti", source="ballot"
    )
    b = people.create_person(
        db, ("ballot:b", "x"), family_name="Virtanen", given_names="Matti", source="ballot"
    )
    slugs = [
        db.execute("SELECT slug, uuid FROM person WHERE id = ?", (i,)).fetchone() for i in (a, b)
    ]
    assert slugs[0][0] == "matti-virtanen"
    assert slugs[1][0] == f"matti-virtanen-{slugs[1][1][:8]}"


def test_overrides_merge_and_add_links(tmp_path):
    index = council_index(tmp_path, [("2025-06-10", [("Matti Virtanen", "KOK", "yes")])])
    db = index.db
    mp = people.create_person(
        db,
        ("eduskunta", "1"),
        family_name="Virtanen",
        given_names="Matti Juhani",
        calling_name="Matti",
        source="eduskunta",
    )
    yaml_file = tmp_path / "people.yaml"
    yaml_file.write_text(
        "people:\n"
        "  - person: eduskunta:1\n"
        "    same_as: ['ballot:pirha:Virtanen Matti']\n"
        "    aliases: [M. J. Virtanen]\n"
        "    identifiers: {wikidata: Q1}\n"
        "    links: [{kind: website, url: 'https://example.org/', label: example.org}]\n"
    )
    people.update(db)  # creates the council person
    stats = people.apply_overrides(db, yaml_file)
    assert stats == {"merged": 1, "applied": 1}
    assert person_of(db, "Matti Virtanen")[0] == mp
    assert db.execute("SELECT COUNT(*) FROM person").fetchone()[0] == 1
    assert people.find_person(db, "wikidata:Q1") == mp
    assert people.find_person(db, "ballot:pirha:matti virtanen") == mp
    url = db.execute("SELECT url FROM person_link WHERE person_id = ?", (mp,)).fetchone()[0]
    assert url == "https://example.org/"
    index.close()


# --- Eduskunta --------------------------------------------------------------------


def test_eduskunta_ballots_link_by_person_number(tmp_path, eduskunta):  # noqa: F811
    api = FakeApi(per_page=100)
    index = Index(tmp_path / "vahti.sqlite")
    with client_for(api.handler) as client:
        EduskuntaImporter(client).import_source(
            "eduskunta-taysistunto", eduskunta, LocalRawStore(tmp_path), index,
            today=dt.date(2023, 1, 10),
        )  # fmt: skip
    db = index.db
    stats = people.update(db)
    assert db.execute("SELECT COUNT(*) FROM ballot WHERE person_id IS NULL").fetchone()[0] == 0
    assert stats["people_created"] == 199 + 5
    aino = people.find_person(db, "eduskunta:9001")
    p = db.execute("SELECT * FROM person WHERE id = ?", (aino,)).fetchone()
    assert (p["display_name"], p["family_name"], p["source"]) == (
        "Aino Esimerkki",
        "Esimerkki",
        "ballot",
    )
    matches = {r[0] for r in db.execute("SELECT DISTINCT match FROM ballot")}
    assert matches == {"identifier"}
    seat = db.execute(
        "SELECT organisation_kind, body_fi FROM membership WHERE person_id = ?", (aino,)
    ).fetchone()
    assert tuple(seat) == ("parliament", "Täysistunto")
    index.close()


def test_member_xml(tmp_path):
    m = people.parse_member_xml((EDU / "member_9001.xml").read_text())
    assert m is not None
    assert (m.number, m.given_names, m.calling_name, m.family_name) == (
        "9001",
        "Maria Aino",
        "Aino",
        "Esimerkki",
    )
    assert m.birth_date == "1975-11-03"
    assert [(g.code, g.starts_on, g.ends_on, g.current) for g in m.groups] == [
        ("kok01", "2017-06-01", None, True),
        ("sin01", "2015-04-20", "2017-05-31", False),
    ]
    assert [c.name for c in m.constituencies] == ["Pirkanmaan vaalipiiri", "Hämeen vaalipiiri"]
    assert m.emails == ["aino.esimerkki@example.org"]
    assert m.urls == [
        "https://aino.example.org/",
        "https://www.facebook.com/aino.esimerkki.example",
    ]
    assert people.parse_member_xml("<Henkilo/>") is None
    assert people.parse_member_xml("not xml") is None


def test_roster_import_takes_over_ballot_identity(tmp_path, eduskunta):  # noqa: F811
    api = FakeApi(per_page=100)
    index = Index(tmp_path / "vahti.sqlite")
    with client_for(api.handler) as client:
        EduskuntaImporter(client).import_source(
            "eduskunta-taysistunto", eduskunta, LocalRawStore(tmp_path), index,
            today=dt.date(2023, 1, 10),
        )  # fmt: skip
    db = index.db
    people.update(db)
    before = db.execute("SELECT id, uuid, slug FROM person WHERE id = ?",
                        (people.find_person(db, "eduskunta:9001"),)).fetchone()  # fmt: skip

    xml = (EDU / "member_9001.xml").read_text()
    rows = {"columnNames": ["personId", "lastname", "firstname", "party", "minister", "XmlDataFi"],
            "rowData": [["9001", "Esimerkki", "Aino", "kok", "f", xml],
                        ["9999", "Muu", "Mikko", "sd", "f", None]],
            "hasMore": False}  # fmt: skip

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.url.path.endswith("/MemberOfParliament/rows")
        return httpx.Response(200, json=rows)

    with client_for(handler) as client:
        stats = people.import_eduskunta_members(client, db, only_known=True)
    assert stats == {"members": 1, "skipped": 1, "unreadable": 0}
    people.update(db)

    p = db.execute("SELECT * FROM person WHERE id = ?", (before["id"],)).fetchone()
    assert (p["uuid"], p["slug"]) == (before["uuid"], before["slug"])  # identity is kept
    assert (p["given_names"], p["calling_name"], p["source"]) == ("Maria Aino", "Aino", "eduskunta")
    assert p["birth_date"] == "1975-11-03"
    assert (
        db.execute(
            "SELECT pa.slug FROM current_party c JOIN party pa ON pa.id = c.party_id"
            " WHERE c.person_id = ?",
            (p["id"],),
        ).fetchone()[0]
        == "kok"
    )
    # Every given name now matches.
    keys = {
        r[0] for r in db.execute("SELECT name_key FROM person_name WHERE person_id = ?", (p["id"],))
    }
    assert people.name_key("Maria Esimerkki") in keys
    assert people.name_key("Maria Aino Esimerkki") in keys

    parties = db.execute(
        "SELECT pa.slug, pm.starts_on, pm.ends_on, pm.source FROM party_membership pm"
        " JOIN party pa ON pa.id = pm.party_id WHERE pm.person_id = ? ORDER BY pm.starts_on",
        (p["id"],),
    ).fetchall()
    assert [tuple(r) for r in parties] == [
        ("sin", "2015-04-20", "2017-05-31", "eduskunta"),
        ("kok", "2017-06-01", None, "eduskunta"),
    ]
    seats = db.execute(
        "SELECT organisation_kind, body_fi, role, title, constituency_fi, constituency_sv,"
        " starts_on, ends_on FROM membership WHERE person_id = ? ORDER BY starts_on, body_fi",
        (p["id"],),
    ).fetchall()
    assert [tuple(s) for s in seats] == [
        ("parliament", "Eduskunta", "member", None, "Hämeen vaalipiiri", "Tavastlands valkrets",
         "2015-04-20", "2019-04-16"),
        ("parliament", "Eduskunta", "member", None, "Pirkanmaan vaalipiiri", "Birkalands valkrets",
         "2019-04-17", None),
        ("government", "Liikenne- ja viestintäministeri", "minister", "Esimerkin hallitus", None,
         None, "2020-01-01", "2020-12-31"),
        ("parliament", "Valtiovarainvaliokunta", "vice_chair", "varapuheenjohtaja", None, None,
         "2023-05-05", None),
    ]  # fmt: skip
    links = {
        (r[0], r[1])
        for r in db.execute("SELECT kind, url FROM person_link WHERE person_id = ?", (p["id"],))
    }
    assert links == {
        (
            "official",
            "https://www.eduskunta.fi/kansanedustajat-ja-toimielimet/kansanedustajat/9001",
        ),
        ("email", "mailto:aino.esimerkki@example.org"),
        ("website", "https://aino.example.org/"),
        ("social", "https://www.facebook.com/aino.esimerkki.example"),
    }
    index.close()


@pytest.mark.parametrize(
    "text, code",
    [("jäsen", "member"), ("varajäsen", "deputy"), ("puheenjohtaja", "chair"),
     ("ensimmäinen varapuheenjohtaja", "vice_chair"), ("Pääministeri", "prime_minister"),
     ("Valtiovarainministeri", "minister")],
)  # fmt: skip
def test_role_codes(text, code):
    assert people.role_code(text) == code


def test_yaml_files_load():
    assert Path(people.PEOPLE_YAML).exists()
    assert people.apply_overrides  # people.yaml with an empty list is valid


def _translated(xml: str, lang: str) -> str:
    """member_9001.xml with its group, constituency, committee and ministry
    names in Swedish or English, as the XmlDataSv / XmlDataEn documents give."""
    names = {
        "sv": [("Kansallisen kokoomuksen eduskuntaryhmä", "Samlingspartiets riksdagsgrupp"),
               ("Sinisten eduskuntaryhmä", "Blå framtids riksdagsgrupp"),
               ("Pirkanmaan vaalipiiri", "Birkalands valkrets"),
               ("Hämeen vaalipiiri", "Tavastlands valkrets"),
               ("Valtiovarainvaliokunta", "Finansutskottet"),
               ("Liikenne- ja viestintäministeri", "Kommunikationsminister")],
        "en": [("Kansallisen kokoomuksen eduskuntaryhmä",
                "Parliamentary Group of the National Coalition Party"),
               ("Sinisten eduskuntaryhmä", "Blue Reform Parliamentary Group"),
               ("Pirkanmaan vaalipiiri", "Electoral District of Pirkanmaa"),
               ("Hämeen vaalipiiri", "Electoral District of Häme"),
               ("Valtiovarainvaliokunta", "Finance Committee"),
               ("Liikenne- ja viestintäministeri", "Minister of Transport and Communications")],
    }[lang]  # fmt: skip
    for fi, other in names:
        xml = xml.replace(fi, other)
    return xml


def test_roster_names_are_finnish_with_translations(tmp_path):
    xml = (EDU / "member_9001.xml").read_text()
    row = {"personId": "9001", "lastname": "Esimerkki", "firstname": "Aino",
           "XmlDataEn": _translated(xml, "en"), "XmlDataSv": _translated(xml, "sv"),
           "XmlDataFi": xml}  # fmt: skip
    m = people.member_from_row(row)
    assert [(g.name, g.name_sv, g.name_en) for g in m.groups][0] == (
        "Kansallisen kokoomuksen eduskuntaryhmä",
        "Samlingspartiets riksdagsgrupp",
        "Parliamentary Group of the National Coalition Party",
    )
    assert m.committees[0].name_sv == "Finansutskottet"

    # An English document in the Finnish column is recognised as English:
    # no Finnish names are taken from it, and the parties still resolve.
    english_only = {
        "personId": "9001",
        "lastname": "Esimerkki",
        "XmlDataFi": _translated(xml, "en"),
    }
    m = people.member_from_row(english_only)
    assert [g.name for g in m.groups] == [None, None]
    assert m.groups[0].name_en == "Parliamentary Group of the National Coalition Party"

    db = Index(tmp_path / "vahti.sqlite").db
    book = people.PartyBook(db)
    pid = people.save_member(db, m, book)
    rows = db.execute(
        "SELECT pa.slug, pm.group_name, pm.group_name_en FROM party_membership pm"
        " JOIN party pa ON pa.id = pm.party_id WHERE pm.person_id = ? ORDER BY pm.starts_on",
        (pid,),
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("sin", None, "Blue Reform Parliamentary Group"),
        ("kok", None, "Parliamentary Group of the National Coalition Party"),
    ]
    # Only the parties of parties.yaml: none made up from the group names.
    assert db.execute("SELECT COUNT(*) FROM party").fetchone()[0] == len(book.known_slugs)


def test_group_names_never_become_parties(tmp_path):
    db = Index(tmp_path / "vahti.sqlite").db
    book = people.PartyBook(db)
    kok = book.resolve("kok")
    for text in (
        "Parliamentary Group of the National Coalition Party",
        "Kansallisen kokoomuksen eduskuntaryhmä",
        "Samlingspartiets riksdagsgrupp",
    ):
        assert book.resolve_group(None, text) == kok, text  # fmt: skip
    assert book.resolve_group("xyz", "Some Unknown Group") is None
    # A party an older import added from an English group name is folded back.
    bad = book._upsert("parliamentary-group-of-the-finns-party",
                       "Parliamentary Group of the Finns Party", None, None, "X", None)  # fmt: skip
    pid = people.create_person(db, ("eduskunta", "1"), family_name="Koe", source="eduskunta")
    db.execute(
        "INSERT INTO party_membership (person_id, party_id, source) VALUES (?, ?, 'manual')",
        (pid, bad),
    )
    stats = people.update(db)
    assert stats["parties_folded"] == 1
    slug = db.execute(
        "SELECT pa.slug FROM person p"
        " JOIN current_party c ON c.person_id = p.id JOIN party pa ON pa.id = c.party_id"
        " WHERE p.id = ?",
        (pid,),
    ).fetchone()[0]
    assert slug == "ps"


def test_role_names_from_real_linking_are_cleaned(tmp_path):
    index = council_index(tmp_path, [("2025-06-10", [("Rehn-Kivi", None, "yes")])])
    db = index.db
    db.execute("UPDATE roster_member SET name = '2. varapuheenjohtaja Rehn-Kivi'")
    # Link as before the fix: the role made it into the person.
    import pipeline.people as mod

    real, mod.clean_role_names = mod.clean_role_names, lambda db: {}
    try:
        people.update(db)
    finally:
        mod.clean_role_names = real
    assert db.execute("SELECT display_name FROM person").fetchone()[0].startswith("2.")
    stats = people.update(db)
    assert stats["ballot_names_cleaned"] == 1 and stats["people_dropped"] == 1
    assert [r[0] for r in db.execute("SELECT display_name FROM person")] == ["Rehn-Kivi"]
    index.close()


def test_role_names_are_cleaned_and_their_people_dropped(tmp_path):
    votes = [("2025-06-10", [("Rehn-Kivi", None, "yes"), ("Kokko", None, "no")])]
    index = council_index(tmp_path, votes)
    db = index.db
    # Stored before roles were taken out of ballot names at extraction.
    db.execute(
        "UPDATE roster_member SET name = '2. varapuheenjohtaja Rehn-Kivi' WHERE name = 'Rehn-Kivi'"
    )
    db.execute(
        "UPDATE roster_member SET match = 'new', person_id = ("
        " SELECT max(id) + 1 FROM (SELECT id FROM person UNION SELECT 0)) WHERE name LIKE '2.%'"
    )
    db.execute(
        "INSERT INTO person (id, uuid, slug, family_name, display_name, sort_key, source,"
        " created_at, updated_at) SELECT person_id, 'u', 'varapuheenjohtaja-rehn-kivi',"
        " 'Rehn-Kivi', '2. varapuheenjohtaja Rehn-Kivi', 'x', 'ballot', 'now', 'now'"
        " FROM ballot WHERE name LIKE '2.%'"
    )
    stats = people.update(db)
    assert stats["ballot_names_cleaned"] == 1
    assert stats["people_dropped"] == 1
    names = sorted(r[0] for r in db.execute("SELECT display_name FROM person"))
    assert names == ["Kokko", "Rehn-Kivi"]
    assert db.execute("SELECT COUNT(*) FROM ballot WHERE person_id IS NULL").fetchone()[0] == 0
    index.close()


def test_nameless_ballots_are_dropped_with_their_person(tmp_path):
    votes = [("2022-03-29", [("Kokko", None, "yes"), ("Laiho", None, "no"), ("-", None, "yes")])]
    index = council_index(tmp_path, votes)
    db = index.db
    # Stored before extraction skipped "-": linked, it was a person called "-".
    db.execute(
        "INSERT INTO person (id, uuid, slug, family_name, display_name, sort_key, source,"
        " created_at, updated_at) VALUES (99, 'u', 'person', '-', '-', '-', 'ballot', 'now', 'now')"
    )
    db.execute("UPDATE roster_member SET person_id = 99, match = 'new' WHERE name = '-'")
    assert "-" in [r[0] for r in db.execute("SELECT display_name FROM person")]
    db.execute(
        "UPDATE vote SET stated_yes = 1, stated_no = 1, status = 'needs_review', problems = ?",
        ('["count_mismatch: yes stated 1, ballots tally 2"]',),
    )
    stats = people.update(db)
    assert stats["nameless_ballots_votes"] == 1 and stats["people_dropped"] == 1
    names = sorted(r[0] for r in db.execute("SELECT display_name FROM person"))
    assert names == ["Kokko", "Laiho"]
    assert tuple(db.execute("SELECT status, problems FROM vote").fetchone()) == ("valid", "[]")
    got = db.execute("SELECT name, choice FROM ballot ORDER BY name").fetchall()
    assert [tuple(r) for r in got] == [("Kokko", "yes"), ("Laiho", "no")]
    assert db.execute("SELECT COUNT(*) FROM ballot WHERE person_id IS NULL").fetchone()[0] == 0
    assert people.update(db).get("nameless_ballots_votes") is None
    index.close()


# --- county election results ------------------------------------------------------


def result_line(county, rtype, number, given, family, party, result):
    f = [""] * 45
    f[0], f[1], f[3], f[11], f[14] = "AV", county, rtype, party.ljust(6), number.zfill(4)
    f[17], f[18], f[38] = given.ljust(50), family.ljust(50), result
    return ";".join(f) + ";"


def test_county_councillors_take_their_party_from_the_election(tmp_path):
    from pipeline import elections

    # Pirkanmaa's minutes print no party.
    index = council_index(
        tmp_path,
        [("2025-11-03", [("Virtanen Matti", None, "yes"), ("Liisa Korhonen", None, "no"),
                         ("Pekka Lahtinen", None, "yes")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    lines = [
        result_line("08", "A", "12", "Matti Juhani", "Virtanen", "KOK", " "),  # district row
        result_line("08", "R", "12", "Matti Juhani", "Virtanen", "KOK", "1"),
        result_line("08", "R", "40", "Liisa", "Korhonen", "SDP", "1"),
        result_line("08", "R", "41", "Aino", "Mäkelä", "SDP", "1"),  # elected, not voted yet
        result_line("08", "R", "55", "Pekka", "Lahtinen", "PS", "2"),  # deputy who voted
        result_line("08", "R", "56", "Kalle", "Niemi", "PS", "2"),  # deputy who did not
        result_line("08", "R", "57", "Ville", "Ojala", "VAS", "3"),  # not elected
    ]
    data = "\n".join(lines).encode("iso-8859-1")
    stats = elections.import_results(index, data)
    assert stats == {"elected": 3, "deputies": 1, "people_created": 1, "party_spans": 4}
    stats2 = elections.import_results(index, data)  # idempotent
    assert stats2 == {"elected": 3, "deputies": 1, "party_spans": 4}
    people.update(db)

    def party_seat(name):
        return db.execute(
            "SELECT pa.slug, ms.role, ms.source FROM membership ms JOIN party pa"
            " ON pa.id = ms.party_id JOIN person p ON p.id = ms.person_id"
            " WHERE p.display_name = ?",
            (name,),
        ).fetchall()

    matti, _ = person_of(db, "Virtanen Matti")
    assert db.execute("SELECT display_name FROM person WHERE id = ?", (matti,)).fetchone()[0] == (
        "Matti Virtanen"
    )
    assert [tuple(r) for r in party_seat("Matti Virtanen")] == [("kok", "member", "election")]
    assert [tuple(r) for r in party_seat("Aino Mäkelä")] == [("sd", "member", "election")]
    assert [tuple(r) for r in party_seat("Pekka Lahtinen")] == [("ps", "deputy", "election")]
    # No second seat from ballots in the same council, and nobody made for the rest.
    assert (
        db.execute("SELECT COUNT(*) FROM membership WHERE person_id = ?", (matti,)).fetchone()[0]
        == 1
    )
    names = {r[0] for r in db.execute("SELECT display_name FROM person")}
    assert names == {"Matti Virtanen", "Liisa Korhonen", "Aino Mäkelä", "Pekka Lahtinen"}
    current = db.execute(
        "SELECT pa.slug FROM person p"
        " JOIN current_party c ON c.person_id = p.id JOIN party pa ON pa.id = c.party_id"
        " WHERE p.id = ?",
        (matti,),
    ).fetchone()[0]
    assert current == "kok"


def test_first_county_term_from_the_2022_election(tmp_path):
    from pipeline import elections

    # A vote of the first term, and one of the second.
    index = council_index(
        tmp_path,
        [("2024-05-06", [("Virtanen", None, "yes"), ("Korhonen", None, "no")]),
         ("2025-11-03", [("Korhonen", None, "yes")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    y2025 = [result_line("08", "R", "40", "Liisa", "Korhonen", "SDP", "1")]
    y2022 = [
        result_line("08", "R", "12", "Matti Juhani", "Virtanen", "KOK", "1"),
        result_line("08", "R", "40", "Liisa", "Korhonen", "SDP", "1"),
    ]
    elections.import_results(index, "\n".join(y2025).encode("iso-8859-1"))
    stats = elections.import_results(
        index, "\n".join(y2022).encode("iso-8859-1"), elections.ELECTIONS["2022"]
    )
    assert stats["elected"] == 2
    # Each import replaces only its own term.
    seats = db.execute(
        "SELECT p.display_name, ms.starts_on, ms.ends_on FROM membership ms"
        " JOIN person p ON p.id = ms.person_id WHERE ms.source = 'election'"
        " ORDER BY ms.starts_on, p.display_name"
    ).fetchall()
    assert [tuple(r) for r in seats] == [
        ("Liisa Korhonen", "2022-03-01", "2025-09-30"),
        ("Matti Juhani Virtanen", "2022-03-01", "2025-09-30"),
        ("Liisa Korhonen", "2025-10-01", None),
    ]
    elections.import_results(index, "\n".join(y2025).encode("iso-8859-1"))
    assert (
        db.execute("SELECT COUNT(*) FROM membership WHERE source = 'election'").fetchone()[0] == 3
    )
    # Liisa is one person across both terms; Matti, elected only in 2022,
    # is a member on the first term's dates only, with that election's party.
    assert (
        db.execute("SELECT COUNT(*) FROM person WHERE family_name = 'Korhonen'").fetchone()[0] >= 1
    )
    matti = db.execute(
        "SELECT pm.starts_on FROM party_membership pm JOIN person p ON p.id = pm.person_id"
        " WHERE p.family_name = 'Virtanen' AND pm.source = 'election'"
    ).fetchone()[0]
    assert matti == "2022-01-23"
    body = db.execute("SELECT id FROM body WHERE kind = 'council'").fetchone()[0]
    first = {e.name.split(",")[0] for e in people.reference_roster(db, body, "2024-05-06")}
    second = {e.name.split(",")[0] for e in people.reference_roster(db, body, "2025-11-03")}
    assert "Virtanen" in first and "Virtanen" not in second
    index.close()


def test_family_names_printed_alone_get_the_full_name_from_the_election(tmp_path):
    from pipeline import elections

    # Minutes that print family names only: a substitute and a particle name.
    index = council_index(
        tmp_path,
        [("2025-11-03", [("Blum", None, "yes"), ("af Hällström", None, "no"),
                         ("Laakso", None, "yes")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    lines = [
        result_line("08", "R", "12", "Anna", "Blum", "VIHR", "2"),
        result_line("08", "R", "13", "Mikael", "af Hällström", "RKP", "1"),
        # Two Laaksos on the lists: nobody can tell which one voted.
        result_line("08", "R", "14", "Mikko", "Laakso", "KOK", "1"),
        result_line("08", "R", "15", "Ville", "Laakso", "SDP", "2"),
    ]
    stats = elections.import_results(index, "\n".join(lines).encode("iso-8859-1"))
    assert stats["family_names_completed"] == 2
    rows = db.execute(
        "SELECT p.slug, p.display_name, pa.slug FROM person p"
        " LEFT JOIN current_party c ON c.person_id = p.id LEFT JOIN party pa ON pa.id = c.party_id"
        " ORDER BY p.slug"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("anna-blum", "Anna Blum", "vihr"),
        ("laakso", "Laakso", None),
        ("mikael-af-hallstrom", "Mikael af Hällström", "r"),
        ("mikko-laakso", "Mikko Laakso", "kok"),
    ]
    # The old addresses redirect.
    assert people.find_person(db, "slug:blum") == people.find_person(db, "anna-blum")
    index.close()


def test_family_names_printed_alone_join_councillors_known_before(tmp_path):
    from pipeline import elections

    # LUVN: Nina af Hällström was imported from the election before her
    # family-name-only ballots were linked; "Laakso" was Ville Laakso in the
    # first term and Mikko Laakso, a substitute, in the second.
    index = council_index(
        tmp_path,
        [("2024-05-06", [("af Hällström", None, "no"), ("Laakso", None, "yes")]),
         ("2025-12-01", [("af Hällström", None, "yes"), ("Laakso", None, "no"),
                         ("Virtanen", None, "no")])],
    )  # fmt: skip
    db = index.db
    people.update(db)
    people.create_person(
        db, ("aluevaalit-2022", "08:13"), family_name="af Hällström", given_names="Nina",
        source="election",
    )  # fmt: skip
    y2022 = [
        result_line("08", "R", "13", "Nina", "af Hällström", "RKP", "1"),
        result_line("08", "R", "14", "Ville", "Laakso", "SDP", "1"),
    ]
    y2025 = [
        result_line("08", "R", "13", "Nina", "af Hällström", "RKP", "1"),
        result_line("08", "R", "14", "Mikko", "Laakso", "KOK", "2"),
    ]
    stats = elections.import_results(
        index, "\n".join(y2022).encode("iso-8859-1"), elections.ELECTIONS["2022"]
    )
    assert stats["family_only_ballots_moved"] == 2
    elections.import_results(index, "\n".join(y2025).encode("iso-8859-1"))
    people.update(db)
    rows = db.execute(
        "SELECT p.display_name, m.held_on FROM ballot b JOIN person p ON p.id = b.person_id"
        " JOIN vote v ON v.id = b.vote_id JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id WHERE p.display_name <> 'Virtanen'"
        " ORDER BY m.held_on, p.display_name"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("Nina af Hällström", "2024-05-06"),
        ("Ville Laakso", "2024-05-06"),
        ("Mikko Laakso", "2025-12-01"),
        ("Nina af Hällström", "2025-12-01"),
    ]
    names = {r[0] for r in db.execute("SELECT display_name FROM person")}
    assert names == {"Nina af Hällström", "Ville Laakso", "Mikko Laakso", "Virtanen"}
    # A rerun changes nothing.
    stats = elections.import_results(index, "\n".join(y2025).encode("iso-8859-1"))
    assert "family_only_ballots_moved" not in stats
    index.close()


def _councillors(index, lines):
    from pipeline import elections

    data = "\n".join(lines).encode("iso-8859-1")
    return elections.import_results(index, data)


def test_mp_on_a_county_council_is_one_person(tmp_path):
    # Aino Esimerkki (MP, Kokoomus) also votes in Pirkanmaa's council; a
    # namesake from another party is someone else.
    index = council_index(
        tmp_path,
        [("2025-11-03", [("Esimerkki Aino", None, "yes"), ("Pekka Lahtinen", None, "no")])],
    )
    db = index.db
    people.update(db)
    before = person_of(db, "Esimerkki Aino")[0]
    member = people.parse_member_xml((EDU / "member_9001.xml").read_text())
    mp = people.save_member(db, member, people.PartyBook(db), today="2025-11-01")
    db.commit()
    assert mp != before
    stats = _councillors(
        index,
        [
            result_line("08", "R", "12", "Aino", "Esimerkki", "KOK", "1"),
            result_line("08", "R", "13", "Pekka", "Lahtinen", "KOK", "1"),
            result_line(
                "16", "R", "14", "Aino", "Esimerkki", "SDP", "1"
            ),  # Pohjanmaa, another party
        ],
    )
    assert stats["mps_matched"] == 1 and stats["mps_merged"] == 1
    people.update(db)
    assert person_of(db, "Esimerkki Aino")[0] == mp
    seats = {
        (r[0], r[1])
        for r in db.execute(
            "SELECT organisation_kind, source FROM membership WHERE person_id = ?", (mp,)
        )
    }
    assert ("county", "election") in seats and ("parliament", "eduskunta") in seats
    # Party history stays the roster's; no second span from the election.
    assert not db.execute(
        "SELECT 1 FROM party_membership WHERE person_id = ? AND source = 'election'", (mp,)
    ).fetchone()
    namesakes = db.execute(
        "SELECT COUNT(*) FROM person WHERE family_name = 'Esimerkki'"
    ).fetchone()[0]
    assert namesakes == 2  # the MP and the Social Democrat in Pohjanmaa
    # Running the import again changes nothing.
    again = _councillors(
        index,
        [
            result_line("08", "R", "12", "Aino", "Esimerkki", "KOK", "1"),
            result_line("08", "R", "13", "Pekka", "Lahtinen", "KOK", "1"),
            result_line("16", "R", "14", "Aino", "Esimerkki", "SDP", "1"),
        ],
    )
    assert "mps_merged" not in again and "mps_matched" not in again
    index.close()


def test_board_roster_offers_the_councillors(tmp_path):
    """A board's voters are councillors: before its own ballots are linked
    the board's reference roster is the council's, and the board seat wins
    once it is known."""
    index = council_index(tmp_path, [("2025-10-20", [("Virtanen Matti", None, "yes")])])
    db = index.db
    _councillors(
        index,
        [
            result_line("08", "R", "12", "Matti Juhani", "Virtanen", "KOK", "1"),
            result_line("08", "R", "40", "Liisa", "Korhonen", "SDP", "1"),
        ],
    )
    people.update(db)
    board_src = load_sources()["pirha-aluehallitus"]
    assert board_src.body_kind == "board"
    board = index.body_id(board_src)
    names = {r.name: r for r in people.reference_roster(db, board, "2025-11-03")}
    assert set(names) == {"Korhonen, Liisa", "Virtanen, Matti Juhani"}
    assert names["Korhonen, Liisa"].party == "sdp"

    # Once Korhonen has voted in the board, her board seat is the one offered.
    korhonen = names["Korhonen, Liisa"].person_id
    db.execute(
        "INSERT INTO membership (person_id, organisation_id, organisation_kind, organisation_fi,"
        " body_fi, role, starts_on, source) SELECT ?, organisation_id, 'county', 'Pirha',"
        " name_fi, 'chair', '2025-10-01', 'manual' FROM body WHERE id = ?",
        (korhonen, board),
    )
    names = {r.name: r for r in people.reference_roster(db, board, "2025-11-03")}
    assert names["Korhonen, Liisa"].role == "chair"
    # The council's own roster is unchanged by the board.
    council = db.execute("SELECT body_id FROM meeting LIMIT 1").fetchone()[0]
    council_names = {r.name: r for r in people.reference_roster(db, council, "2025-11-03")}
    assert council_names["Korhonen, Liisa"].role == "member"
    index.close()


def test_board_seats_from_an_earlier_term_are_not_current(tmp_path):
    """A board's seats come from its latest named vote, but only within the
    sitting term: voters of a vote before the term began are the old board
    (or, when a council vote was misread as the board's, the old council)."""
    old = council_index(
        tmp_path / "old",
        [("2025-02-25", [("Matti Virtanen", "KOK", "yes"), ("Liisa Korhonen", "SDP", "no")])],
        source="pirha-aluehallitus",
    )
    people.update(old.db)
    ends = {r[0] for r in old.db.execute("SELECT ends_on FROM membership WHERE source = 'ballots'")}
    assert ends == {"2025-02-25"}
    old.close()

    new = council_index(
        tmp_path / "new",
        [
            ("2025-02-25", [("Matti Virtanen", "KOK", "yes"), ("Liisa Korhonen", "SDP", "no")]),
            ("2025-11-03", [("Liisa Korhonen", "SDP", "yes"), ("Aino Nieminen", "VIHR", "no")]),
        ],
        source="pirha-aluehallitus",
    )
    people.update(new.db)
    seats = {
        r[0]: r[1]
        for r in new.db.execute(
            "SELECT p.display_name, m.ends_on FROM membership m JOIN person p ON p.id = m.person_id"
            " WHERE m.source = 'ballots'"
        )
    }
    assert seats == {"Matti Virtanen": "2025-02-25", "Liisa Korhonen": None, "Aino Nieminen": None}
    new.close()


def test_vote_extraction_names_the_person_from_the_members_list(tmp_path):
    import json

    from pipeline import extract_votes
    from pipeline.llm_backends import LLMReply

    index = council_index(tmp_path, [("2025-10-20", [("Virtanen Matti", None, "yes")])])
    db = index.db
    people.update(db)
    _councillors(
        index,
        [
            result_line("08", "R", "12", "Matti Juhani", "Virtanen", "KOK", "1"),
            result_line("08", "R", "13", "Ville", "Virtanen", "SDP", "1"),
            result_line("08", "R", "40", "Liisa", "Korhonen", "SDP", "1"),
        ],
    )
    people.update(db)
    body = db.execute("SELECT body_id FROM meeting LIMIT 1").fetchone()[0]
    roster = people.reference_roster(db, body, "2025-11-03")
    by_name = {r.name: r for r in roster}
    assert set(by_name) == {"Korhonen, Liisa", "Virtanen, Matti Juhani", "Virtanen, Ville"}
    assert by_name["Virtanen, Ville"].party == "sdp"
    # Before the term the elected councillors are not members yet.
    assert {r.name for r in people.reference_roster(db, body, "2025-09-01")} == set()

    # A new meeting whose minutes print family names only.
    mid = db.execute("SELECT meeting_id, document_id FROM agenda_item LIMIT 1").fetchone()
    db.execute("UPDATE meeting SET held_on = '2025-11-03' WHERE id = ?", (mid[0],))
    text = (
        "Äänestys. JAA: Virtanen M., Korhonen. EI: Virtanen V.\n"
        "Aluevaltuusto hyväksyi ehdotuksen äänin 2-1."
    )
    db.execute(
        "UPDATE agenda_item SET text = ?, vote_candidate = 1 WHERE meeting_id = ?", (text, mid[0])
    )
    db.commit()
    names = ("Virtanen, Matti Juhani", "Virtanen, Ville", "Korhonen, Liisa")
    matti, ville, liisa = (by_name[n].uuid for n in names)
    prompts = []

    class Picker:
        name, model, cache_id = "test", None, "test:1"

        def check(self):
            return []

        def complete(self, request):
            prompts.append(request.prompt)
            vote = {
                "question": "Ehdotus",
                "yes_means": None,
                "no_means": None,
                "stated_counts": {"yes": 2, "no": 1, "blank": None, "absent": None},
                "ballots": [
                    {"name": "Virtanen M.", "choice": "yes", "person": matti},
                    {"name": "Korhonen", "choice": "yes", "person": liisa},
                    {"name": "Virtanen V.", "choice": "no", "person": ville},
                ],
                "source_quote": "Aluevaltuusto hyväksyi ehdotuksen äänin 2-1.",
            }
            return LLMReply(json.dumps({"votes": [vote]}), 0.1)

    stats = extract_votes.run(db, Picker(), force=True)
    assert stats.by_status == {"ok": 1}
    assert f"{matti} | Virtanen, Matti Juhani | kok | member" in prompts[0]
    rows = db.execute(
        "SELECT b.name, b.match, p.uuid FROM ballot b JOIN person p ON p.id = b.person_id"
        " JOIN vote v ON v.id = b.vote_id WHERE v.extracted_by = 'test' ORDER BY b.name"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("Korhonen", "roster", liisa),
        ("Virtanen M.", "roster", matti),
        ("Virtanen V.", "roster", ville),
    ]
    # Linking leaves picked voters alone and learns how they were written.
    people.update(db)
    assert person_of(db, "Virtanen V.") == (people.find_person(db, ville), "roster")
    assert db.execute("SELECT 1 FROM person_name WHERE name = 'Virtanen V.'").fetchone()

    # An id that was not on the list is dropped and the vote flagged.
    vote = {
        "ballots": [{"name": "X", "choice": "yes", "person": "not-an-id"}],
        "stated_counts": {"yes": 1, "no": None, "blank": None, "absent": None},
        "source_quote": "x",
    }
    [(v, problems, _)] = extract_votes.combine([(vote, "k")], "x", [matti])
    assert v["ballots"][0]["person"] is None
    assert problems == ["unknown_person: X"]
    index.close()


def test_election_results_that_cannot_be_fetched_say_what_to_do(tmp_path, monkeypatch):
    import functools

    import httpx

    from pipeline import elections, http

    def handler(request):
        raise httpx.ReadTimeout("The read operation timed out", request=request)

    sleeps = []
    monkeypatch.setattr(
        http,
        "PoliteClient",
        functools.partial(
            http.PoliteClient, transport=httpx.MockTransport(handler), sleep=sleeps.append
        ),
    )
    with pytest.raises(SystemExit) as err:
        elections.load_results(tmp_path, "bot@example.org")
    assert "in a browser" in str(err.value) and "save it as" in str(err.value)
    assert str(tmp_path / "elections" / "av-2025_ehd_maa.csv.zip") in str(err.value)
    # One retry after a short wait, not minutes of them.
    assert sum(sleeps) < 5
    # A copy put there by hand is used without fetching.
    path = elections.cached_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(b"x")
    assert elections.load_results(tmp_path, "bot@example.org") == b"x"


def test_seat_span_from_constituencies_and_groups_when_no_term():
    from pipeline.people import Span, _span_of

    assert _span_of([]) == Span(None, None, None)
    closed = [
        Span("Pirkanmaa", "2019-04-17", "2023-04-04"),
        Span("kesk", "2015-04-22", "2019-04-16"),
    ]
    assert _span_of(closed) == Span(None, "2015-04-22", "2023-04-04")
    still = [*closed, Span("kesk", "2023-04-05", None)]
    assert _span_of(still) == Span(None, "2015-04-22", None)


def test_people_who_stood_but_hold_no_seat_take_their_candidacy_party(tmp_path):
    from pipeline import elections

    # A board member who was a candidate but was not elected, and a namesake
    # pair that cannot be told apart.
    index = council_index(
        tmp_path,
        [("2025-11-03", [("Kalle Niemi", None, "yes"), ("Ville Ojala", None, "no")])],
    )
    db = index.db
    people.update(db)
    lines = [
        result_line("08", "R", "41", "Aino", "Mäkelä", "SDP", "1"),
        result_line("08", "R", "56", "Kalle", "Niemi", "PS", "3"),
        result_line("08", "R", "57", "Ville", "Ojala", "VAS", "3"),
        result_line("08", "R", "58", "Ville", "Ojala", "KOK", "3"),
    ]
    data = "\n".join(lines).encode("iso-8859-1")
    stats = elections.import_results(index, data)
    assert stats["candidate_parties"] == 1
    assert elections.import_results(index, data)["candidate_parties"] == 1  # idempotent
    people.update(db)
    rows = db.execute(
        "SELECT p.display_name, pa.slug FROM person p"
        " LEFT JOIN current_party c ON c.person_id = p.id LEFT JOIN party pa ON pa.id = c.party_id"
        " ORDER BY 1"
    ).fetchall()
    assert [tuple(r) for r in rows] == [
        ("Aino Mäkelä", "sd"), ("Kalle Niemi", "ps"), ("Ville Ojala", None),
    ]  # fmt: skip
    index.close()


def test_a_county_list_of_independents_is_a_local_list(tmp_path):
    from pipeline import elections

    index = council_index(tmp_path, [("2025-11-03", [("Matti Virtanen", None, "yes")])])
    db = index.db
    people.update(db)
    # Imported as a party of its own before local lists were.
    db.execute("INSERT INTO party (slug, name_fi) VALUES ('uskuy', 'USKUY')")
    lines = [result_line("08", "R", "12", "Matti", "Virtanen", "USKUY", "1")]
    elections.import_results(index, "\n".join(lines).encode("iso-8859-1"))
    stats = people.update(db)
    assert stats["parties_dropped"] == 1
    row = db.execute(
        "SELECT pa.slug, pa.kind FROM person p"
        " JOIN current_party c ON c.person_id = p.id JOIN party pa ON pa.id = c.party_id"
    ).fetchone()
    assert tuple(row) == ("pirha-uskuy", "local")
    index.close()
