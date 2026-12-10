import csv
import sqlite3

from pipeline import genitives
from pipeline.raw_store import Index


def test_every_council_has_a_genitive():
    with open("docs/municipalities/councils-2025.csv", encoding="utf-8") as f:
        slugs = {r["slug"] for r in csv.DictReader(f)}
    listed = genitives.municipal_genitives()
    assert slugs <= set(listed)
    assert all(g and "," not in g for g in listed.values())


def test_genitive_forms():
    assert genitives.genitive_fi("tampere", "Tampere", "municipality") == "Tampereen"
    assert genitives.genitive_fi("helsinki", "Helsinki", "municipality") == "Helsingin"
    assert genitives.genitive_fi("virrat", "Virrat", "municipality") == "Virtain"
    assert genitives.genitive_fi("pirha", "Pirkanmaan hyvinvointialue", "county") == "Pirkanmaan"
    assert genitives.genitive_fi("eduskunta", "Eduskunta", "parliament") is None
    assert genitives.genitive_fi("nowhere", "Nowhere", "municipality") is None


def test_opening_an_old_index_fills_the_column(tmp_path):
    path = tmp_path / "vahti.sqlite"
    old = sqlite3.connect(path)
    old.execute(
        "CREATE TABLE organisation (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE,"
        " name_fi TEXT NOT NULL, name_sv TEXT, kind TEXT NOT NULL, platform TEXT NOT NULL,"
        " base_url TEXT NOT NULL)"
    )
    old.executemany(
        "INSERT INTO organisation (slug, name_fi, kind, platform, base_url)"
        " VALUES (?, ?, ?, 'x', 'x')",
        [
            ("tampere", "Tampere", "municipality"),
            ("pirha", "Pirkanmaan hyvinvointialue", "county"),
            ("eduskunta", "Eduskunta", "parliament"),
        ],
    )
    old.commit()
    old.close()
    index = Index(path)
    rows = dict(index.db.execute("SELECT slug, genitive_fi FROM organisation").fetchall())
    index.close()
    assert rows == {"tampere": "Tampereen", "pirha": "Pirkanmaan", "eduskunta": None}
