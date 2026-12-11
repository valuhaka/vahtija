import csv
import sqlite3
from collections import Counter

import pytest
import yaml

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


def test_no_two_organisations_share_a_genitive():
    orgs = {}
    for name in ("sources.yaml", "municipalities.yaml"):
        for s in yaml.safe_load((genitives.GENITIVES.parent / name).read_text("utf-8"))["sources"]:
            orgs[s["org"]] = (s["org_name_fi"], s["org_kind"])
    with open("docs/municipalities/councils-2025.csv", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            orgs.setdefault(r["slug"], (r["name_fi"], "municipality"))
    forms = Counter(genitives.genitive_fi(slug, *org) for slug, org in orgs.items())
    forms.pop(None, None)
    assert [g for g, n in forms.items() if n > 1] == []


def test_the_database_refuses_a_second_organisation_with_one_genitive(tmp_path):
    index = Index(tmp_path / "vahti.sqlite")
    insert = (
        "INSERT INTO organisation (slug, name_fi, kind, platform, base_url, genitive_fi)"
        " VALUES (?, ?, 'municipality', 'x', 'x', 'Tampereen')"
    )
    index.db.execute(insert, ("tampere", "Tampere"))
    with pytest.raises(sqlite3.IntegrityError):
        index.db.execute(insert, ("tampere-2", "Tampere"))
    index.close()
