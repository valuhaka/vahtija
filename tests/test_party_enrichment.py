"""Party enrichment: pipeline/party_enrichment.py, just parties."""

import yaml

from pipeline import party_enrichment, people
from pipeline.raw_store import Index


def _book(tmp_path, enrichment):
    db = Index(tmp_path / "vahti.sqlite").db
    return people.PartyBook(db, enrichment=enrichment)


def _party(db, pid):
    return db.execute(
        "SELECT slug, name_fi, abbreviation_fi, kind FROM party WHERE id = ?", (pid,)
    ).fetchone()


def test_name_a_party_known_only_by_its_abbreviation(tmp_path):
    enrichment = tmp_path / "party_enrichment.yaml"
    enrichment.write_text("# comment\nparties: []\n")
    book = _book(tmp_path, enrichment)
    pid = book.resolve("PKPY")
    assert party_enrichment.unnamed(*_party(book.db, pid)[1:3], "pkpy")
    party_enrichment.name(
        book,
        "PKPY",
        "Pienten kuntien puolesta yhteislista",
        kind="local",
        note="council site",
        path=enrichment,
    )
    assert tuple(_party(book.db, pid)) == (
        "pkpy",
        "Pienten kuntien puolesta yhteislista",
        "PKPY",
        "local",
    )
    text = enrichment.read_text()
    assert text.startswith("# comment\nparties:\n")
    assert yaml.safe_load(text)["parties"][0]["party"] == "pkpy"
    # A rebuilt database: the row comes from the ballots again, the entry names it.
    db = Index(tmp_path / "rebuilt.sqlite").db
    again = people.PartyBook(db, enrichment=enrichment)
    pid = again.resolve("pkpy")
    assert _party(db, pid)[1] == "Pienten kuntien puolesta yhteislista"
    assert not party_enrichment.unnamed(_party(db, pid)[1], "PKPY", "pkpy")


def test_alias_and_same(tmp_path):
    enrichment = tmp_path / "party_enrichment.yaml"
    book = _book(tmp_path, enrichment)
    kd = book.resolve("KD")
    odd = book.resolve("Krist.")
    assert odd != kd
    db = book.db
    maija = people.create_person(db, ("ballot", "x:maija"), family_name="Maija", source="ballot")
    db.execute(
        "INSERT INTO party_membership (person_id, party_id, source) VALUES (?, ?, 'manual')",
        (maija, odd),
    )
    party_enrichment.same(book, "kd", ["krist"], path=enrichment)
    assert (
        db.execute("SELECT party_id FROM current_party WHERE person_id = ?", (maija,)).fetchone()[0]
        == kd
    )
    assert db.execute("SELECT 1 FROM party WHERE id = ?", (odd,)).fetchone() is None
    party_enrichment.alias(book, "kd", ["Kr.dem."], path=enrichment)
    fresh = _book(tmp_path, enrichment)
    assert fresh.resolve("Krist.") == fresh.resolve("Kr.dem.") == kd
    try:
        party_enrichment.name(book, "nope", "Nope", path=enrichment)
    except LookupError:
        pass
    else:
        raise AssertionError("an unknown party must not be named")


def test_enrichment_file_in_repo_is_valid():
    assert isinstance(party_enrichment.load(), list)
