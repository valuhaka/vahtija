"""Organisation names in the Finnish genitive, as they stand before a body's
name: "Tampereen" kaupunginvaltuusto, "Pirkanmaan" aluevaltuusto.

A municipality's form is listed in config/genitives.csv (Finnish place names
inflect irregularly: Helsinki, Helsingin; Virrat, Virtain). A wellbeing
county's is its name without " hyvinvointialue" ("Pirkanmaan hyvinvointialue"
is already genitive). Stored in ``organisation.genitive_fi``, which the site
uses to write an authority's name without a comma.
"""

from __future__ import annotations

import csv
from functools import cache
from pathlib import Path

from . import db as dbmod

GENITIVES = Path(__file__).resolve().parent / "config" / "genitives.csv"
_COUNTY_SUFFIX = " hyvinvointialue"


@cache
def municipal_genitives(path: Path = GENITIVES) -> dict[str, str]:
    """Municipality slug -> genitive, from config/genitives.csv."""
    with path.open(encoding="utf-8", newline="") as f:
        return {r["slug"]: r["genitive_fi"] for r in csv.DictReader(f) if r.get("genitive_fi")}


def genitive_fi(slug: str, name_fi: str, kind: str) -> str | None:
    """The organisation's name before a body's name, or None where there is
    no such form (Eduskunta, the government, an unlisted municipality)."""
    if kind == "municipality":
        return municipal_genitives().get(slug)
    if kind == "county" and name_fi.endswith(_COUNTY_SUFFIX):
        return name_fi[: -len(_COUNTY_SUFFIX)]
    return None


def fill_genitives(db: dbmod.Connection) -> int:
    """Set ``organisation.genitive_fi`` wherever it differs from the config;
    return how many rows changed. Does not commit."""
    if "genitive_fi" not in dbmod.columns(db, "organisation"):
        return 0
    changed = 0
    for oid, slug, name_fi, kind, have in db.execute(
        "SELECT id, slug, name_fi, kind, genitive_fi FROM organisation"
    ).fetchall():
        want = genitive_fi(slug, name_fi, kind)
        if want != have:
            db.execute("UPDATE organisation SET genitive_fi = ? WHERE id = ?", (want, oid))
            changed += 1
    return changed
