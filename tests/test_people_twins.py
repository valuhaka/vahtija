"""pipeline/people_twins.py: one human split across a county, a municipality and Eduskunta."""

import pytest
import yaml

from pipeline import people, people_links, people_twins
from pipeline.raw_store import Index

COUNTY_OF = {
    "tuusula": "keusote", "parikkala": "eksote", "tampere": "pirha", "ypaja": "omahame",
}  # fmt: skip


def _org(db, slug, kind):
    return db.execute(
        "INSERT INTO organisation (slug, name_fi, kind, platform, base_url)"
        " VALUES (?, ?, ?, 'x', 'x') RETURNING id",
        (slug, slug, kind),
    ).fetchone()[0]


def _seat(db, pid, org_id, kind, party=None):
    db.execute(
        "INSERT INTO membership (person_id, organisation_id, organisation_kind,"
        " organisation_fi, body_fi, role, party_id, source)"
        " VALUES (?, ?, ?, 'o', 'b', 'member', ?, 'election')",
        (pid, org_id, kind, party),
    )


def _person(db, identity, given, family, source, party=None):
    pid = people.create_person(db, identity, family_name=family, given_names=given, source=source)
    if party:
        db.execute(
            "INSERT INTO party_membership (person_id, party_id, source) VALUES (?, ?, 'manual')",
            (pid, party),
        )
    return pid


def test_twins_across_county_municipality_and_eduskunta(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    orgs = {
        s: _org(db, s, k)
        for s, k in [
            ("keusote", "county"), ("eksote", "county"), ("pirha", "county"),
            ("tuusula", "municipality"), ("parikkala", "municipality"),
            ("tampere", "municipality"), ("ristijarvi", "municipality"),
            ("ypaja", "municipality"),
            ("eduskunta", "parliament"),
        ]
    }  # fmt: skip
    kok, sd = (
        db.execute(
            "INSERT INTO party (slug, name_fi) VALUES (?, ?) RETURNING id", (s, s)
        ).fetchone()[0]
        for s in ("kok", "sd")
    )
    # Järvinen: Keusote minutes, Tuusula election -> one.
    a1 = _person(db, ("ballot:keusote", "aarno jarvinen"), "Aarno", "Järvinen", "ballot", kok)
    a2 = _person(db, ("kuntavaalit-2025", "858:1"), "Aarno", "Järvinen", "election")
    _seat(db, a2, orgs["tuusula"], "municipality", kok)
    # Kokko: Keusote minutes, Parikkala (in Eksote) election -> namesakes.
    k1 = _person(db, ("ballot:keusote", "annika kokko"), "Annika", "Kokko", "ballot")
    k2 = _person(db, ("kuntavaalit-2025", "580:1"), "Annika", "Kokko", "election")
    _seat(db, k2, orgs["parikkala"], "municipality")
    # Jäntti: MP, Tampere election, Pirha minutes -> one, kept as the MP.
    j1 = _person(db, ("eduskunta", "1"), "Aleksi", "Jäntti", "eduskunta", kok)
    _seat(db, j1, orgs["eduskunta"], "parliament", kok)
    j2 = _person(db, ("kuntavaalit-2025", "837:1"), "Aleksi", "Jäntti", "election")
    _seat(db, j2, orgs["tampere"], "municipality", kok)
    j3 = _person(db, ("ballot:pirha", "aleksi jantti"), "Aleksi", "Jäntti", "ballot", kok)
    # Tolonen: two in one council -> left alone.
    t1 = _person(db, ("kuntavaalit-2025", "697:1"), "Arto", "Tolonen", "election")
    t2 = _person(db, ("kuntavaalit-2025", "697:2"), "Arto", "Tolonen", "election")
    for t in (t1, t2):
        _seat(db, t, orgs["ristijarvi"], "municipality")
    # Virtanen: an MP and a Pirha councillor of another party -> namesakes.
    v1 = _person(db, ("eduskunta", "2"), "Matti", "Virtanen", "eduskunta", kok)
    v2 = _person(db, ("ballot:pirha", "matti virtanen"), "Matti", "Virtanen", "ballot", sd)

    # Koponen: an MP on the Ypäjä council is not Keusote's Ari Koponen.
    p1 = _person(db, ("eduskunta", "3"), "Ari", "Koponen", "eduskunta", kok)
    _seat(db, p1, orgs["ypaja"], "municipality", kok)
    p2 = _person(db, ("ballot:keusote", "ari koponen"), "Ari", "Koponen", "ballot", kok)

    twins, ambiguous = people_twins.find(db, COUNTY_OF)
    pairs = {t.keep.id: sorted(d.id for d in t.drop) for t in twins}
    assert pairs == {a2: [a1], j1: sorted([j2, j3])}
    assert ambiguous == []
    report = people_twins.report(twins, ambiguous)
    assert "tuusula is in keusote" in report and "MP" in report

    yaml_file = tmp_path / "people.yaml"
    yaml_file.write_text("# comment kept\npeople: []\n")
    people_links.append(people_twins.entries(db, twins), yaml_file)
    text = yaml_file.read_text()
    assert text.startswith("# comment kept\npeople:\n")
    assert "person: eduskunta:1" in text and "ballot:pirha:aleksi jantti" in text
    assert "person: kuntavaalit-2025:858:1" in text
    assert people.apply_overrides(db, yaml_file)["merged"] == 3
    db.commit()
    left = {r[0] for r in db.execute("SELECT id FROM person").fetchall()}
    assert left == {a2, k1, k2, j1, t1, t2, v1, v2, p1, p2}
    slug = db.execute("SELECT slug FROM person WHERE id = ?", (a2,)).fetchone()[0]
    assert slug == "aarno-jarvinen"
    # The address that went away is kept, so the site can redirect it.
    old = db.execute(
        "SELECT value FROM person_identifier WHERE person_id = ? AND scheme = 'slug'", (a2,)
    ).fetchall()
    uid = db.execute("SELECT uuid FROM person WHERE id = ?", (a2,)).fetchone()[0]
    assert f"aarno-jarvinen-{uid[:8]}" in [r[0] for r in old]
    # A new namesake does not take a redirected address.
    new = _person(db, ("ballot:pirha", "aarno jarvinen"), "Aarno", "Järvinen", "ballot")
    taken = {r[0] for r in old}
    assert db.execute("SELECT slug FROM person WHERE id = ?", (new,)).fetchone()[0] not in taken
    db.execute("DELETE FROM person_identifier WHERE person_id = ?", (new,))
    db.execute("DELETE FROM person_name WHERE person_id = ?", (new,))
    db.execute("DELETE FROM person WHERE id = ?", (new,))
    assert people.find_person(db, "ballot:keusote:aarno jarvinen") == a2
    assert people.find_person(db, "ballot:pirha:aleksi jantti") == j1
    assert people_twins.find(db, COUNTY_OF) == ([], [])
    # Applying the file again changes nothing.
    assert people.apply_overrides(db, yaml_file).get("merged", 0) == 0
    index.close()


def test_councils_csv_maps_municipalities_to_counties():
    county_of = people_twins.county_of_municipality()
    assert county_of["tuusula"] == "keusote"
    assert county_of["tampere"] == "pirha"


def test_identities_with_a_colon_in_the_value():
    assert people._identity("kuntavaalit-2025:858:12") == ("kuntavaalit-2025", "858:12")
    assert people._identity("ballot:pirha:Matti Virtanen") == ("ballot:pirha", "matti virtanen")
    assert people._identity("eduskunta:1093") == ("eduskunta", "1093")


def test_same_alias_and_unlink_go_through_people_yaml(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    yaml_file = tmp_path / "people.yaml"
    yaml_file.write_text("people: []\n")
    maija = _person(db, ("kuntavaalit-2025", "245:7"), "Maija", "Meikäläinen", "election")
    maiden = _person(db, ("ballot:kerava", "maija mehilainen"), "Maija", "Mehiläinen", "ballot")

    entry = people_links.same(
        db, "maija-meikalainen", ["maija-mehilainen"], note="her email", path=yaml_file
    )
    assert entry == {
        "person": "kuntavaalit-2025:245:7",
        "same_as": ["ballot:kerava:maija mehilainen"],
        "note": "her email",
    }
    assert people.find_person(db, "ballot:kerava:maija mehilainen") == maija
    assert db.execute("SELECT COUNT(*) FROM person WHERE id = ?", (maiden,)).fetchone()[0] == 0

    people_links.alias(db, "kuntavaalit-2025:245:7", ["M. Meikäläinen"], path=yaml_file)
    keys = {
        r[0] for r in db.execute("SELECT name_key FROM person_name WHERE person_id = ?", (maija,))
    }
    assert people.name_key("M. Meikäläinen") in keys

    loaded = yaml.safe_load(yaml_file.read_text())["people"]
    assert [e["person"] for e in loaded] == ["kuntavaalit-2025:245:7"] * 2
    assert loaded[1]["aliases"] == ["M. Meikäläinen"]

    stats = people_links.unlink(db, "maija-meikalainen")
    assert stats["ballot_identities_dropped"] == 1
    assert people.find_person(db, "ballot:kerava:maija mehilainen") is None
    with pytest.raises(LookupError):
        people_links.same(db, "nobody", ["maija-meikalainen"], path=yaml_file)
    index.close()


def test_people_yaml_remembers_addresses_of_earlier_merges(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    a = _person(db, ("kuntavaalit-2025", "858:1"), "Aarno", "Järvinen", "election")
    b = _person(db, ("ballot:keusote", "aarno jarvinen"), "Aarno", "Järvinen", "ballot")
    before = {r[0] for r in db.execute("SELECT slug FROM person").fetchall()}
    # A merge without the addresses, as made before merge_people kept them.
    db.execute("UPDATE roster_member SET person_id = ? WHERE person_id = ?", (a, b))
    db.execute("UPDATE person_identifier SET person_id = ? WHERE person_id = ?", (a, b))
    db.execute("DELETE FROM person_name WHERE person_id = ?", (b,))
    db.execute("DELETE FROM person WHERE id = ?", (b,))
    yaml_file = tmp_path / "people.yaml"
    yaml_file.write_text(
        "people:\n  - person: kuntavaalit-2025:858:1\n"
        "    same_as: ['ballot:keusote:aarno jarvinen']\n"
    )
    people.apply_overrides(db, yaml_file)
    slug = db.execute("SELECT slug FROM person WHERE id = ?", (a,)).fetchone()[0]
    old = {
        r[0]
        for r in db.execute(
            "SELECT value FROM person_identifier WHERE person_id = ? AND scheme = 'slug'", (a,)
        )
    }
    assert before - {slug} <= old
    index.close()


def test_family_name_alone_joins_the_one_full_name_in_the_same_council(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    satasote = _org(db, "satasote", "county")
    pekka = _person(db, ("aluevaalit-2025", "06:1"), "Pekka", "Uusitalo", "election")
    _seat(db, pekka, satasote, "county")
    short = _person(db, ("ballot:satasote", "uusitalo"), None, "Uusitalo", "ballot")
    # Two Korhonens with full names: 'Korhonen' alone stays as it is.
    for n, given in enumerate(["Liisa", "Pekka"]):
        pid = _person(db, ("aluevaalit-2025", f"06:{n + 2}"), given, "Korhonen", "election")
        _seat(db, pid, satasote, "county")
    _person(db, ("ballot:satasote", "korhonen"), None, "Korhonen", "ballot")
    # An Uusitalo in another county is not a candidate.
    _person(db, ("ballot:pirha", "uusitalo"), None, "Uusitalo", "ballot")

    twins, _ = people_twins.find(db, {})
    assert [(t.keep.id, [d.id for d in t.drop], t.why) for t in twins] == [
        (pekka, [short], ["family name only, same council"])
    ]
    index.close()


def test_name_gives_a_misprinted_person_their_full_name(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    db = index.db
    yaml_file = tmp_path / "people.yaml"
    yaml_file.write_text("people: []\n")
    pid = _person(db, ("ballot:kerava", "thure toivanen"), None, "Thure-Toivanen", "ballot")
    entry = people_links.name(db, "thure-toivanen", "Tiina Thure-Toivainen", path=yaml_file)
    assert entry == {"person": "ballot:kerava:thure toivanen", "name": "Tiina Thure-Toivainen"}
    row = db.execute(
        "SELECT slug, given_names, calling_name, family_name, display_name FROM person"
        " WHERE id = ?",
        (pid,),
    ).fetchone()
    assert tuple(row) == (
        "tiina-thure-toivainen", "Tiina", "Tiina", "Thure-Toivainen", "Tiina Thure-Toivainen",
    )  # fmt: skip
    assert people.find_person(db, "slug:thure-toivanen") == pid
    assert people.find_person(db, "ballot:kerava:tiina thure-toivainen") is None
    keys = {
        r[0] for r in db.execute("SELECT name_key FROM person_name WHERE person_id = ?", (pid,))
    }
    assert people.name_key("Tiina Thure-Toivainen") in keys
    # Applying people.yaml again changes nothing.
    assert people.apply_overrides(db, yaml_file).get("renamed") is None
    index.close()
