"""Write pipeline/config/municipalities.yaml, the municipal sources the
pipeline collects, from the scouting draft (docs/municipalities/).

    uv run python scripts/municipal_sources.py

The draft (``sources-draft.yaml``, made by ``just scout bodies``) has a
council and a board row for every municipality on a Dynasty or CloudNC site
whose robots.txt lets VahtijaBot in. Read against ``bodies.csv`` it has a few
rows that point at the wrong body; this script drops or corrects them
(``DROP`` and ``FIX`` below say why), adds each municipality's Swedish name
from ``councils-2025.csv`` and appends Helsinki, which has a platform of its
own (``pipeline/adapters/ahjo.py``). Run it again after ``just scout bodies``.
"""

from __future__ import annotations

import csv
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DRAFT = ROOT / "docs/municipalities/sources-draft.yaml"
COUNCILS = ROOT / "docs/municipalities/councils-2025.csv"
OUT = ROOT / "pipeline/config/municipalities.yaml"

# Municipalities whose website links to another organisation's Dynasty or
# CloudNC site: the bodies the draft found there are not theirs.
DROP = {
    "enonkoski": "links to Savonlinna's Dynasty site; the bodies there are Savonlinna's",
    "rantasalmi": "links to Savonlinna's Dynasty site; the bodies there are Savonlinna's",
    "eura": "links to Säkylä's Dynasty site; the bodies there are Säkylä's",
    "lapinjarvi": "links to Kouvola's Dynasty site; the bodies there are Kouvola's",
    "marttila": "links to Pöytyä's Dynasty site; the bodies there are Pöytyä's",
    "miehikkala": "links to Virolahti's Dynasty site; the bodies there are Virolahti's",
    "iitti": "the Dynasty site found is Päijät-Häme's regional council; Iitti is on Tweb",
    "nokia": "the CloudNC site found is Pirkanmaa's county (pirha); Nokia is on Tweb",
}

# Rows where the draft took an old or second-language body.
FIX = {
    # "Kunnanvaltuusto 31.5.2025 saakka" is the council of the last term.
    "kaavi-valtuusto": {
        "body_name_fi": "Valtuusto",
        "body_path": "/cgi/DREQUEST.PHP?page=meetings&id=2756",
    },
    # The site lists the council in both languages; the Finnish one is the
    # municipality's majority language.
    "pyhtaa-valtuusto": {
        "body_name_fi": "Kunnanvaltuusto",
        "body_name_sv": "Kommunfullmäktige",
        "body_path": "/cgi/DREQUEST.PHP?page=meetings&id=44",
    },
}

# Helsinki: the city council and the city board on paatokset.hel.fi. The
# body_path is the decision-maker's slug and Ahjo id (pipeline/adapters/ahjo.py).
HELSINKI = [
    {
        "id": "helsinki-valtuusto",
        "org": "helsinki",
        "org_name_fi": "Helsinki",
        "org_name_sv": "Helsingfors",
        "org_kind": "municipality",
        "platform": "ahjo",
        "base_url": "https://paatokset.hel.fi",
        "body_name_fi": "Kaupunginvaltuusto",
        "body_name_sv": "Stadsfullmäktige",
        "body_kind": "council",
        "body_path": "kaupunginvaltuusto/02900",
        "since": "2025-06-01",
    },
    {
        "id": "helsinki-hallitus",
        "org": "helsinki",
        "org_name_fi": "Helsinki",
        "org_name_sv": "Helsingfors",
        "org_kind": "municipality",
        "platform": "ahjo",
        "base_url": "https://paatokset.hel.fi",
        "body_name_fi": "Kaupunginhallitus",
        "body_name_sv": "Stadsstyrelsen",
        "body_kind": "board",
        "body_path": "kaupunginhallitus/00400",
        "since": "2025-06-01",
    },
]

# Collected by default on the free database plan (pilot: true), decided on
# 1 December 2026: the three largest cities, about a fifth of the voters.
PILOT = ("helsinki", "espoo", "tampere")

HEADER = """\
# Municipal councils (valtuusto) and boards (hallitus) to collect. Made by
# scripts/municipal_sources.py from the scouting draft
# (docs/municipalities/sources-draft.yaml); edit that script, not this file,
# and run it again. Same fields as sources.yaml, which explains them.
#
# The rows marked pilot: true ({pilot}) are collected by default. The
# rest are collected only when VAHTI_KINDS includes "municipality" (or when
# named on the command line, or with --kind municipality): docs/storage.md
# says why. Each council and board from 1 June 2025, when the councils
# elected on 13 April 2025 took office.
#
# Left out of the draft: {dropped}.

"""


def body_name_sv(name_fi: str, kind: str, *, city: bool) -> str:
    """The body's Swedish name, for the site's Swedish pages: the site's own
    when it gives both ("Kunnanhallitus ⁄ Kommunstyrelsen") or only Swedish
    ("Stadsfullmäktige"), else the usual one for a city or a municipality."""
    for sep in ("⁄", "/"):
        if sep in name_fi:
            return name_fi.split(sep, 1)[1].strip()
    if name_fi.lower().endswith(("fullmäktige", "styrelsen", "styrelse")):
        return name_fi
    low = name_fi.lower()
    if low.startswith("kaupungin"):
        city = True
    elif low.startswith("kunnan"):
        city = False
    prefix = "Stads" if city else "Kommun"
    return prefix + ("fullmäktige" if kind == "council" else "styrelsen")


def build() -> tuple[list[dict], list[str]]:
    draft = yaml.safe_load(DRAFT.read_text("utf-8"))["sources"]
    councils = {r["slug"]: r for r in csv.DictReader(COUNCILS.open(encoding="utf-8"))}
    rows: list[dict] = []
    for row in draft:
        if row["org"] in DROP:
            continue
        row = {k: v for k, v in row.items() if k not in ("enabled", "note")}
        row.update(FIX.get(row["id"], {}))
        council = councils[row["org"]]
        row["org_name_sv"] = row.get("org_name_sv") or council["name_sv"]
        row["body_name_sv"] = row.get("body_name_sv") or body_name_sv(
            row["body_name_fi"], row["body_kind"], city=bool(council["city"])
        )
        row["since"] = str(row["since"])
        rows.append(row)
    rows += HELSINKI
    order = [
        "id", "org", "org_name_fi", "org_name_sv", "org_kind", "platform", "base_url",
        "body_name_fi", "body_name_sv", "body_kind", "body_path", "since",
    ]  # fmt: skip
    rows = [{k: r[k] for k in order if r.get(k)} for r in rows]
    for r in rows:
        if r["org"] in PILOT:
            r["pilot"] = True
    return rows, sorted(DROP)


def main() -> int:
    rows, dropped = build()
    body = yaml.safe_dump(
        {"sources": rows}, allow_unicode=True, sort_keys=False, default_flow_style=False
    )
    OUT.write_text(
        HEADER.format(dropped=", ".join(dropped), pilot=", ".join(PILOT)) + body, "utf-8"
    )
    orgs = {r["org"] for r in rows}
    print(f"{OUT.relative_to(ROOT)}: {len(rows)} bodies in {len(orgs)} municipalities")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
