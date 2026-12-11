"""Seats per party in every election of a council, as far back as they go.

``docs/elections/seats.csv`` holds one row per council, election and party:
how many seats the party won (and votes, where the source gives them). The
site draws each council's seats over time from it (site/src/render/
seat-history.ts). Two kinds of rows:

- **Eduskunta, 1907-2023**, written by hand once and checked to add up to
  200 seats an election. 1945-2003 is Statistics Finland's table "Puolueiden
  edustajapaikat eduskuntavaaleissa 1945-2003", 2007-2015 its table for
  1983-2015 (its "Muut" is the Åland seat), 2019 and 2023 its releases for
  those elections, and 1907-1939 the English Wikipedia's page of each
  election (Kokoomus and IKL, one list in 1933, are 18 and 14 seats).
  Parties are kept under the line Statistics Finland draws: the Agrarian
  League is KESK, SKDL is VAS, SMP is PS, SKL is KD; the liberal line from
  the National Progressive Party to LKP is LIB.
- **Municipal councils, 1976-2025**, fetched by ``just elections fetch``
  from Statistics Finland's table 14z7 ("Support for parties according to
  the municipal division of each election year in municipal elections"),
  pxdata.stat.fi, for the pilot cities (``PILOT``). It replaces those
  councils' rows in the CSV; commit the file.

``just elections import`` (offline, ``just pipeline`` runs it) replaces the
``election_result`` table's rows of every council in the CSV.

``party`` is the source's abbreviation, ``party_slug`` Vahti's party where
there is one (pipeline/config/parties.yaml); a party with none (a party
that no longer exists, a local list, "others") carries its own names.
"""

from __future__ import annotations

import argparse
import csv
import logging
import re
import sys
from collections.abc import Iterable, Sequence
from dataclasses import astuple, dataclass, fields
from pathlib import Path

from .db import Connection

log = logging.getLogger(__name__)

CSV_PATH = Path(__file__).resolve().parent.parent / "docs" / "elections" / "seats.csv"

PXWEB_TABLE = "https://pxdata.stat.fi/PxWeb/api/v1/en/StatFin/kvaa/statfin_kvaa_pxt_14z7.px"
PXWEB_PAGE = "https://pxdata.stat.fi/PxWeb/pxweb/en/StatFin/StatFin__kvaa/statfin_kvaa_pxt_14z7.px"

# The pilot cities (docs/municipalities/README.md): organisation slug -> municipality code.
PILOT = {"helsinki": "091", "espoo": "049", "tampere": "837"}

# Municipal election days, by the year table 14z7 gives.
MUNICIPAL_DAYS = {
    "1976": "1976-10-17",
    "1980": "1980-10-19",
    "1984": "1984-10-21",
    "1988": "1988-10-16",
    "1992": "1992-10-18",
    "1996": "1996-10-20",
    "2000": "2000-10-22",
    "2004": "2004-10-24",
    "2008": "2008-10-26",
    "2012": "2012-10-28",
    "2017": "2017-04-09",
    "2021": "2021-06-13",
    "2025": "2025-04-13",
}

# Statistics Finland's party abbreviations -> Vahti's party slugs.
PARTY_SLUGS = {
    "SDP": "sd",
    "KOK": "kok",
    "KESK": "kesk",
    "VIHR": "vihr",
    "VAS": "vas",
    "PS": "ps",
    "RKP": "r",
    "KD": "kd",
    "LIIKE": "liik",
    "LIIK": "liik",
    "VKK": "vkk",
    "SIN": "sin",
}

# Names of the parties 14z7 lists without a Vahti party, as (fi, sv, en).
OTHER_NAMES = {
    "OTHERS": ("Muut", "Övriga", "Others"),
    "LIB": ("Liberaalit", "Liberalerna", "Liberals"),
    "SKP": ("Suomen Kommunistinen Puolue", "Finlands Kommunistiska Parti", "Communist Party"),
    "EOP": ("Eläinoikeuspuolue", "Djurrättspartiet", "Animal Justice Party"),
    "KRIP": ("Kristallipuolue", "Kristallpartiet", "Crystal Party"),
    "PIRATE PTY.": ("Piraattipuolue", "Piratpartiet", "Pirate Party"),
    "FEMIN.P.": ("Feministinen puolue", "Feministiska partiet", "Feminist Party"),
    "KP": ("Kansalaispuolue", "Medborgarpartiet", "Citizens' Party"),
    "SKE": ("Suomen Kansa Ensin", "", "Finnish People First"),
    "IP": ("Itsenäisyyspuolue", "Självständighetspartiet", "Independence Party"),
    "KTP": (
        "Kommunistinen Työväenpuolue",
        "Kommunistiska arbetarpartiet",
        "Communist Workers' Party",
    ),
    "STP": ("Suomen Työväenpuolue", "Finlands Arbetarparti", "Workers' Party of Finland"),
    "KA": ("Köyhien Asialla", "", "For the Poor"),
    "AP": ("Avoin puolue", "Öppna partiet", "Open Party"),
    "VL": ("Valta kuuluu kansalle", "Makten tillhör folket", "Power Belongs to the People"),
}


@dataclass
class Result:
    organisation: str
    date: str
    party: str
    party_slug: str
    name_fi: str
    name_sv: str
    name_en: str
    seats: int
    votes: int | None
    source: str


HEADER = [f.name for f in fields(Result)]


def read_csv(path: Path = CSV_PATH) -> list[Result]:
    with path.open(encoding="utf-8", newline="") as f:
        return [
            Result(
                organisation=r["organisation"],
                date=r["date"],
                party=r["party"],
                party_slug=r["party_slug"],
                name_fi=r["name_fi"],
                name_sv=r["name_sv"],
                name_en=r["name_en"],
                seats=int(r["seats"]),
                votes=int(r["votes"]) if r["votes"] else None,
                source=r["source"],
            )
            for r in csv.DictReader(f)
        ]


def write_csv(rows: Iterable[Result], path: Path = CSV_PATH) -> None:
    ordered = sorted(
        rows,
        key=lambda r: (r.organisation != "eduskunta", r.organisation, r.date, -r.seats, r.party),
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(HEADER)
        for r in ordered:
            values = list(astuple(r))
            values[HEADER.index("votes")] = "" if r.votes is None else r.votes
            w.writerow(values)


def import_results(db: Connection, rows: Sequence[Result]) -> dict[str, int]:
    """Replace ``election_result`` for every council in ``rows``. Commits."""
    orgs = sorted({r.organisation for r in rows})
    for org in orgs:
        db.execute("DELETE FROM election_result WHERE organisation = ?", (org,))
    db.executemany(
        "INSERT INTO election_result (organisation, held_on, party, party_slug, name_fi, name_sv,"
        " name_en, seats, votes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (r.organisation, r.date, r.party, r.party_slug or None, r.name_fi or None,
             r.name_sv or None, r.name_en or None, r.seats, r.votes, r.source)
            for r in rows
        ],
    )  # fmt: skip
    db.commit()
    return {
        "councils": len(orgs),
        "elections": len({(r.organisation, r.date) for r in rows}),
        "rows": len(rows),
    }


# --- Statistics Finland (PxWeb) ---------------------------------------------


def decode_jsonstat(payload: dict) -> list[dict[str, str | float | None]]:
    """A json-stat2 dataset as one dict per cell: each dimension's category
    code, plus ``value``."""
    ids: list[str] = payload["id"]
    sizes: list[int] = payload["size"]
    codes: list[list[str]] = []
    for dim in ids:
        index = payload["dimension"][dim]["category"]["index"]
        if isinstance(index, list):
            codes.append(index)
        else:
            codes.append([c for c, _ in sorted(index.items(), key=lambda kv: kv[1])])
    values = payload["value"]
    if isinstance(values, dict):
        values = [values.get(str(i)) for i in range(_product(sizes))]
    cells = []
    for flat, value in enumerate(values):
        cell: dict[str, str | float | None] = {}
        rest = flat
        for dim, size, dim_codes in reversed(list(zip(ids, sizes, codes, strict=True))):
            cell[dim] = dim_codes[rest % size]
            rest //= size
        cell["value"] = value
        cells.append(cell)
    return cells


def _product(sizes: Iterable[int]) -> int:
    n = 1
    for s in sizes:
        n *= s
    return n


def _variable(meta: dict, *words: str) -> dict:
    for v in meta["variables"]:
        text = f"{v['code']} {v['text']}".lower()
        if any(w in text for w in words):
            return v
    raise LookupError(f"no variable like {words} in {[v['code'] for v in meta['variables']]}")


def _clean_party(text: str) -> str:
    """'KESK (**LKP-84)' -> 'KESK', 'Pirate Pty.' -> 'PIRATE PTY.'."""
    return re.sub(r"\s*\(.*?\)\s*", " ", text).strip().upper()


def municipal_query(meta: dict, codes: Iterable[str]) -> tuple[dict, dict]:
    """The PxWeb query for elected councillors and votes, by year, area and
    party, for the municipalities ``codes``; and what each code means."""
    year = _variable(meta, "vuosi", "year")
    area = _variable(meta, "alue", "area")
    party = _variable(meta, "puolue", "party")
    info = _variable(meta, "tiedot", "information", "unit", "statistic")
    wanted = set(codes)
    areas = {
        code: text
        for code, text in zip(area["values"], area["valueTexts"], strict=True)
        if text.split(" ", 1)[0] in wanted or code.lstrip("KU") in wanted
    }
    missing = (
        wanted - {t.split(" ", 1)[0] for t in areas.values()} - {c.lstrip("KU") for c in areas}
    )
    if missing:
        raise LookupError(f"municipalities not in table 14z7: {sorted(missing)}")
    infos = {}
    for code, text in zip(info["values"], info["valueTexts"], strict=True):
        t = text.lower()
        if "change" in t or "proportion" in t or "share" in t:
            continue
        if "elected" in t or "valitut" in t or "valtuutet" in t:
            infos[code] = "seats"
        elif "votes" in t or "äänet" in t or "ääni" in t:
            infos[code] = "votes"
    if "seats" not in infos.values():
        raise LookupError(f"no 'number of elected' in {info['valueTexts']}")
    parties = {
        code: text
        for code, text in zip(party["values"], party["valueTexts"], strict=True)
        if text.strip().lower() not in ("total", "yhteensä", "puolueet yhteensä")
    }
    years = {c: t for c, t in zip(year["values"], year["valueTexts"], strict=True)}
    query = {
        "query": [
            {"code": year["code"], "selection": {"filter": "item", "values": list(years)}},
            {"code": area["code"], "selection": {"filter": "item", "values": list(areas)}},
            {"code": party["code"], "selection": {"filter": "item", "values": list(parties)}},
            {"code": info["code"], "selection": {"filter": "item", "values": list(infos)}},
        ],
        "response": {"format": "json-stat2"},
    }
    names = {
        "year": (year["code"], years),
        "area": (area["code"], areas),
        "party": (party["code"], parties),
        "info": (info["code"], infos),
    }
    return query, names


def municipal_results(payload: dict, names: dict, orgs: dict[str, str]) -> list[Result]:
    """Rows for the CSV from 14z7's answer: one per municipality, year and
    party that won a seat. ``orgs``: municipality code -> organisation slug."""
    year_dim, years = names["year"]
    area_dim, areas = names["area"]
    party_dim, parties = names["party"]
    info_dim, infos = names["info"]
    got: dict[tuple[str, str, str], dict[str, int]] = {}
    for cell in decode_jsonstat(payload):
        value = cell["value"]
        if value is None:
            continue
        key = (str(cell[area_dim]), str(cell[year_dim]), str(cell[party_dim]))
        got.setdefault(key, {})[infos[str(cell[info_dim])]] = int(value)
    rows = []
    for (area, year, party), v in got.items():
        if not v.get("seats"):
            continue
        text = areas[area]
        code = text.split(" ", 1)[0] if text.split(" ", 1)[0] in orgs else area.lstrip("KU")
        day = MUNICIPAL_DAYS.get(years[year])
        if day is None:
            log.warning("no election day known for %s; skipped", years[year])
            continue
        abbr = _clean_party(parties[party])
        slug = PARTY_SLUGS.get(abbr, "")
        fi, sv, en = (
            ("", "", "") if slug else OTHER_NAMES.get(abbr, (parties[party], "", parties[party]))
        )
        rows.append(
            Result(orgs[code], day, abbr, slug, fi, sv, en, v["seats"], v.get("votes"), PXWEB_PAGE)
        )
    return rows


def fetch_municipal(contact: str, pilot: dict[str, str] = PILOT) -> list[Result]:
    import httpx

    from .http import USER_AGENT_TEMPLATE

    headers = {"User-Agent": USER_AGENT_TEMPLATE.format(contact=contact)}
    with httpx.Client(headers=headers, timeout=60, follow_redirects=True) as client:
        meta = client.get(PXWEB_TABLE)
        meta.raise_for_status()
        query, names = municipal_query(meta.json(), pilot.values())
        answer = client.post(PXWEB_TABLE, json=query)
        answer.raise_for_status()
    return municipal_results(answer.json(), names, {code: org for org, code in pilot.items()})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vahti-elections", description=__doc__.split("\n\n")[0])
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--csv", type=Path, default=CSV_PATH)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("import", help="load the CSV into the database (offline)")
    fetch = sub.add_parser("fetch", help="municipal results from Statistics Finland into the CSV")
    fetch.add_argument("--contact", default=None, help="email for the User-Agent (VAHTI_CONTACT)")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    if args.command == "fetch":
        import os

        contact = args.contact or os.environ.get("VAHTI_CONTACT", "")
        if "@" not in contact:
            print("Set VAHTI_CONTACT to your email first.", file=sys.stderr)
            return 1
        fetched = fetch_municipal(contact)
        orgs = {r.organisation for r in fetched}
        kept = (
            [r for r in read_csv(args.csv) if r.organisation not in orgs]
            if args.csv.exists()
            else []
        )
        write_csv(kept + fetched, args.csv)
        years = sorted({r.date[:4] for r in fetched})
        print(
            f"{len(fetched)} rows for {', '.join(sorted(orgs))}"
            f" ({years[0]}-{years[-1]}) written to {args.csv}. Commit it, then: just elections"
            if fetched
            else "Statistics Finland gave no rows."
        )
        return 0

    from .raw_store import Index

    index = Index.open(args.data_dir)
    try:
        stats = import_results(index.db, read_csv(args.csv))
    finally:
        index.close()
    print("election results: " + ", ".join(f"{k} {v}" for k, v in stats.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
