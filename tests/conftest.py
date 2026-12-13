"""Test-wide setup.

PyMuPDF's SWIG bindings emit "builtin type ... has no __module__ attribute"
DeprecationWarnings on some Python builds. pyproject.toml ignores them while
tests run; this module-level filter also covers the one Python prints at
interpreter exit ("sys:1: DeprecationWarning ..."), after pytest has restored
its own filters. Nothing else is silenced.
"""

import warnings

warnings.filterwarnings(
    "ignore",
    message=r"builtin type (SwigPyPacked|SwigPyObject|swigvarlink) has no __module__ attribute",
    category=DeprecationWarning,
)


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _sqlite_by_default(monkeypatch):
    """Tests use SQLite files under tmp_path even when the shell has
    VAHTI_DATABASE_URL set (after `just db up`). tests/test_postgres.py
    sets it itself."""
    monkeypatch.delenv("VAHTI_DATABASE_URL", raising=False)


@pytest.fixture(autouse=True)
def _no_party_enrichment(monkeypatch, tmp_path_factory):
    """Tests start from no party enrichment, so entries added to
    pipeline/config/party_enrichment.yaml for real data don't change them.
    A test that needs enrichment passes its own file."""
    from pipeline import party_enrichment

    empty = tmp_path_factory.mktemp("enrichment") / "party_enrichment.yaml"
    empty.write_text("parties: []\n", encoding="utf-8")
    monkeypatch.setattr(party_enrichment, "PARTY_ENRICHMENT_YAML", empty)
