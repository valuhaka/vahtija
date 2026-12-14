"""Municipal councillors from the 2025 municipal election (pipeline/kuntavaalit.py)."""

import sqlite3

from pipeline import kuntavaalit, people


def line(election, county, muni, rtype, number, given, family, party, result, *, sex="1",
         age="050", home=None, mp=" "):  # fmt: skip
    f = [""] * 45
    f[0], f[1], f[2], f[3] = election, county, muni or "***", rtype
    f[7], f[11], f[14] = "2", party.ljust(6), number.zfill(4)
    f[15], f[16] = "Tampere", "Tammerfors"
    f[17], f[18], f[19], f[20] = given.ljust(50), family.ljust(50), sex, age
    f[22], f[27], f[38] = home or muni or "837", mp, result
    return ";".join(f) + ";"


def data(*lines):
    return "\n".join(lines).encode("iso-8859-1")


def dump(tmp_path, people_rows, ballots=()):
    """An äänestykset.fi open data dump with the tables Known reads."""
    path = tmp_path / "vahti.sqlite"
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE people (slug, uuid, given_names, family_name, party, eduskunta_id)")
    db.execute("CREATE TABLE ballots (vote_id, person)")
    db.execute("CREATE TABLE votes (id, organisation)")
    db.executemany("INSERT INTO people VALUES (?, ?, ?, ?, ?, ?)", people_rows)
    for i, (slug, org) in enumerate(ballots):
        db.execute("INSERT INTO votes VALUES (?, ?)", (i, org))
        db.execute("INSERT INTO ballots VALUES (?, ?)", (i, slug))
    db.commit()
    db.close()
    return kuntavaalit.Known.from_dump(path)


def test_parse_keeps_municipality_rows_only():
    rows = kuntavaalit.parse_candidates(
        data(
            line("K", "08", "837", "A", "5", "Matti", "Virtanen", "KOK", " "),
            line("K", "08", "837", "K", "5", "Matti", "Virtanen", "KOK", "1"),
            line("AV", "08", None, "K", "7", "Matti", "Virtanen", "KOK", " "),
            line("AV", "08", None, "R", "7", "Matti", "Virtanen", "KOK", "1"),
        )
    )
    assert [(c.election, c.identity, c.result) for c in rows] == [
        ("K", "kuntavaalit-2025:837:5", "1"),
        ("AV", "aluevaalit-2025:08:7", "1"),
    ]


def test_ids_reuse_county_councillors_and_mps(tmp_path):
    aliases = kuntavaalit.party_aliases()
    kv = kuntavaalit.parse_candidates(
        data(
            line("K", "08", "837", "K", "5", "Matti Juhani", "Virtanen", "KOK", "1"),
            line("K", "08", "837", "K", "6", "Liisa", "Korhonen", "SDP", "1", sex="2"),
            line("K", "08", "837", "K", "7", "Aino", "Mäkelä", "SDP", "2", sex="2"),
            line("K", "08", "837", "K", "8", "Pekka", "Lahtinen", "PS", "1"),
            line("K", "08", "837", "K", "9", "Ville", "Ojala", "VAS", "3"),
            line("K", "08", "837", "K", "10", "Kalle", "Niemi", "KD", "1", age="030"),
        )
    )
    av = kuntavaalit.parse_candidates(
        data(
            line("AV", "08", None, "R", "12", "Matti Juhani", "Virtanen", "KOK", "1", home="837"),
            line("AV", "08", None, "R", "40", "Liisa", "Korhonen", "SDP", "1", sex="2", home="837"),
            line("AV", "08", None, "R", "41", "Aino", "Mäkelä", "SDP", "1", sex="2", home="837"),
            # Same name, another age: someone else.
            line("AV", "08", None, "R", "42", "Kalle", "Niemi", "KD", "1", age="060", home="837"),
        )
    )
    county_uuid = people.person_uuid("aluevaalit-2025:08:12")
    known = dump(
        tmp_path,
        [
            ("matti-virtanen", county_uuid, "Matti Juhani", "Virtanen", "kok", None),
            ("liisa-korhonen", "ballot-uuid", "Liisa", "Korhonen", "sd", None),
            ("pekka-lahtinen", "mp-uuid", "Pekka", "Lahtinen", "ps", "1234"),
        ],
        ballots=[("liisa-korhonen", "pirha")],
    )
    kv[3] = kv[3].__class__(**{**kv[3].__dict__, "sitting_mp": True})
    rows, stats = kuntavaalit.build(kv, av, {}, known, aliases)
    by_name = {r["family_name"]: r for r in rows}
    assert "Ojala" not in by_name  # not elected
    assert by_name["Virtanen"]["uuid"] == county_uuid
    assert by_name["Korhonen"]["uuid"] == "ballot-uuid"  # made from ballots in Pirkanmaa
    # Elected to the county council but not on äänestykset.fi yet: the id the import will give.
    assert by_name["Mäkelä"]["uuid"] == people.person_uuid("aluevaalit-2025:08:41")
    assert by_name["Mäkelä"]["role"] == "deputy"
    assert by_name["Lahtinen"]["uuid"] == "mp-uuid"
    assert by_name["Niemi"]["uuid"] == people.person_uuid("kuntavaalit-2025:837:10")
    assert by_name["Virtanen"]["party"] == "kok" and by_name["Korhonen"]["party"] == "sd"
    assert stats["reused_county"] == 3 and stats["reused_eduskunta"] == 1
