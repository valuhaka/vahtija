"""docs/schema.md matches the schema in the code."""

from pipeline import schema_doc


def test_schema_doc_is_current():
    assert schema_doc.DOC.read_text(encoding="utf-8") == schema_doc.render(), (
        "docs/schema.md is out of date: run just site figures"
    )
    assert schema_doc.FIGURE.read_text(encoding="utf-8") == schema_doc.figure_json(), (
        "site/data/schema.json is out of date: run just site figures"
    )


def test_notes_read_comments_beside_and_above():
    sql = """CREATE TABLE IF NOT EXISTS t (
  id INTEGER PRIMARY KEY,
  -- above
  kind TEXT,
  name TEXT,  -- beside
  UNIQUE (name)
);"""
    assert schema_doc.notes(sql) == {("t", "kind"): "above", ("t", "name"): "beside"}
