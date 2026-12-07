"""pipeline/people_twins.py: one human split across a county, a municipality and Eduskunta."""

from pipeline import people, people_twins
from pipeline.raw_store import Index

COUNTY_OF = {"tuusula": "keusote", "parikkala": "eksote", "tampere": "pirha"}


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
    pid = people.create_person(
        db, identity, family_name=family, given_names=given, source=source, party_id=party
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

    twins, ambiguous = people_twins.find(db, COUNTY_OF)
    pairs = {t.keep.id: sorted(d.id for d in t.drop) for t in twins}
    assert pairs == {a2: [a1], j1: sorted([j2, j3])}
    assert ambiguous == []
    report = people_twins.report(twins, ambiguous)
    assert "tuusula is in keusote" in report and "MP" in report

    assert people_twins.merge(db, twins) == 3
    db.commit()
    left = {r[0] for r in db.execute("SELECT id FROM person").fetchall()}
    assert left == {a2, k1, k2, j1, t1, t2, v1, v2}
    slug = db.execute("SELECT slug FROM person WHERE id = ?", (a2,)).fetchone()[0]
    assert slug == "aarno-jarvinen"
    assert people.find_person(db, "ballot:keusote:aarno jarvinen") == a2
    assert people.find_person(db, "ballot:pirha:aleksi jantti") == j1
    assert people_twins.find(db, COUNTY_OF) == ([], [])
    index.close()


def test_councils_csv_maps_municipalities_to_counties():
    county_of = people_twins.county_of_municipality()
    assert county_of["tuusula"] == "keusote"
    assert county_of["tampere"] == "pirha"
