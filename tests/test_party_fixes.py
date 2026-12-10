"""Hand-made party fixes: pipeline/party_fixes.py, just parties."""

import yaml

from pipeline import party_fixes, people
from pipeline.raw_store import Index


def _book(tmp_path, fixes):
    db = Index(tmp_path / "vahti.sqlite").db
    return people.PartyBook(db, fixes=fixes)


def _party(db, pid):
    return db.execute(
        "SELECT slug, name_fi, abbreviation_fi, kind FROM party WHERE id = ?", (pid,)
    ).fetchone()


def test_name_a_party_known_only_by_its_abbreviation(tmp_path):
    fixes = tmp_path / "party_fixes.yaml"
    fixes.write_text("# comment\nparties: []\n")
    book = _book(tmp_path, fixes)
    pid = book.resolve("PKPY")
    assert party_fixes.unnamed(*_party(book.db, pid)[1:3], "pkpy")
    party_fixes.name(
        book,
        "PKPY",
        "Pienten kuntien puolesta yhteislista",
        kind="local",
        note="council site",
        path=fixes,
    )
    assert tuple(_party(book.db, pid)) == (
        "pkpy",
        "Pienten kuntien puolesta yhteislista",
        "PKPY",
        "local",
    )
    text = fixes.read_text()
    assert text.startswith("# comment\nparties:\n")
    assert yaml.safe_load(text)["parties"][0]["party"] == "pkpy"
    # A rebuilt database: the row comes from the ballots again, the fix names it.
    db = Index(tmp_path / "rebuilt.sqlite").db
    again = people.PartyBook(db, fixes=fixes)
    pid = again.resolve("pkpy")
    assert _party(db, pid)[1] == "Pienten kuntien puolesta yhteislista"
    assert not party_fixes.unnamed(_party(db, pid)[1], "PKPY", "pkpy")


def test_alias_and_same(tmp_path):
    fixes = tmp_path / "party_fixes.yaml"
    book = _book(tmp_path, fixes)
    kd = book.resolve("KD")
    odd = book.resolve("Krist.")
    assert odd != kd
    db = book.db
    maija = people.create_person(
        db, ("ballot", "x:maija"), family_name="Maija", source="ballot", party_id=odd
    )
    party_fixes.same(book, "kd", ["krist"], path=fixes)
    assert db.execute("SELECT party_id FROM person WHERE id = ?", (maija,)).fetchone()[0] == kd
    assert db.execute("SELECT 1 FROM party WHERE id = ?", (odd,)).fetchone() is None
    party_fixes.alias(book, "kd", ["Kr.dem."], path=fixes)
    fresh = _book(tmp_path, fixes)
    assert fresh.resolve("Krist.") == fresh.resolve("Kr.dem.") == kd
    try:
        party_fixes.name(book, "nope", "Nope", path=fixes)
    except LookupError:
        pass
    else:
        raise AssertionError("an unknown party must not be named")


def test_fix_file_in_repo_is_valid():
    assert isinstance(party_fixes.load(), list)
