"""Municipal councillors and their parties from the 2025 municipal election.

A scouting step for the municipal councils (docs/municipalities/): nothing
here writes to the database (pipeline/kuntavaalit_import.py imports the CSV
it writes). It reads the Ministry of Justice's result
files for the municipal elections of 13 April 2025 (kuntavaalit, held on the
same day as the county elections) from
https://tulospalvelu.vaalit.fi/KV-2025/fi/ladattavat_tiedostot.html and
writes ``docs/municipalities/councillors-2025.csv`` (everyone elected or a
substitute) and ``docs/municipalities/municipalities.csv`` (one row per
council: size, language, county).

The files are in the same fixed-width ISO-8859-1 format as the county files
(``pipeline/elections.py``; record description AKV2025_CSV-tiedostojen_kuvaus_fi.pdf).
In the municipal election a candidate stands in one municipality and only the
municipality row (record type ``K``) says whether they were elected. Fields
used from the candidate file (1-based):

    2  county number         3  municipality code   4  record type (K)
    8  permanent party id    12 party abbreviation fi  13 sv
    15 candidate number      16 municipality fi      17 sv
    18 given names           19 family name          20 sex
    21 age on election day   23 home municipality code
    28 sitting MP            30 sitting county councillor
    39 result: 1 elected, 2 substitute (varalla), 3 not elected

The party file (``kv-2025_puo_maa.csv``) gives each list's full name, and the
area file (``kv-2025_alu_maa.csv``) each council's size (field 20), whether
the municipality is a city (12), its language (13) and its electorate (14).

**Ids.** Each councillor gets the uuid Vahti would give them, the uuid5 of
the identity ``kuntavaalit-2025:<municipality code>:<candidate number>``
(``people.person_uuid``), unless Vahti already has the person:

- *County councillors.* The county election was on the same day, so a
  municipal candidate and a county candidate with the same given names,
  family name, sex, age and home municipality are one person. When that
  county candidate is already on äänestykset.fi (as ``aluevaalit-2025:<county>:
  <number>``, or made from ballots in that county under the same name and
  party), the municipal row takes that person's uuid.
- *MPs.* A candidate the file marks as a sitting MP, with the name and party
  of exactly one MP on äänestykset.fi, takes that MP's uuid.

Existing people come from äänestykset.fi's open data (``/data/vahti.sqlite.gz``),
so this needs no database. Åland's 16 municipalities vote separately (their
last election was in October 2023) and are not in these files.
"""

from __future__ import annotations

import argparse
import csv
import io
import sqlite3
import zipfile
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import yaml

from . import people
from .elections import COUNTY_ORGS

BASE_URL = "https://tulospalvelu.vaalit.fi/KV-2025/"
CANDIDATES_URL = BASE_URL + "kv-2025_ehd_maa.csv.zip"
PARTIES_URL = BASE_URL + "kv-2025_puo_maa.csv.zip"
AREAS_URL = BASE_URL + "kv-2025_alu_maa.csv.zip"
COUNTY_CANDIDATES_URL = "https://tulospalvelu.vaalit.fi/AV-2025/av-2025_ehd_maa.csv.zip"
VAHTI_DUMP_URL = "https://xn--nestykset-u2aa.fi/data/vahti.sqlite.gz"
ELECTION = "kuntavaalit-2025"
ELECTION_DAY = "2025-04-13"
# Councils elected in April 2025 took office on 1 June 2025.
TERM_STARTS = "2025-06-01"

ELECTED, SUBSTITUTE = "1", "2"
LANGUAGE = {"1": "fi", "2": "sv", "3": "fi+sv", "4": "sv+fi"}
# Helsinki is in no wellbeing county; the files give it number 90.
HELSINKI_COUNTY = "90"


def _rows(data: bytes) -> list[list[str]]:
    """The fields of every record of a result file (zip or plain CSV)."""
    if data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            name = next(n for n in zf.namelist() if n.lower().endswith(".csv"))
            data = zf.read(name)
    return [
        [x.strip() for x in line.rstrip("\r\n").split(";")]
        for line in io.StringIO(data.decode("iso-8859-1"))
    ]


@dataclass(frozen=True)
class Candidate:
    """One candidate's row for the area they stood in (municipality or county)."""

    election: str  # 'K' or 'AV'
    county: str
    municipality: str  # code of the municipality stood in ('' for a county candidate)
    municipality_fi: str
    municipality_sv: str
    number: str
    given_names: str
    family_name: str
    sex: str
    age: str
    home: str  # home municipality code
    party_id: str  # the ministry's permanent party / list id
    party_fi: str
    party_sv: str
    result: str
    sitting_mp: bool
    sitting_county: bool

    @property
    def name(self) -> str:
        return f"{self.given_names} {self.family_name}".strip()

    @property
    def same_human(self) -> tuple[str, str, str, str, str]:
        """What identifies a candidate across the two elections of one day."""
        return (
            people.fold(self.given_names),
            people.fold(self.family_name),
            self.sex,
            self.age,
            self.home,
        )

    @property
    def identity(self) -> str:
        if self.election == "K":
            return f"{ELECTION}:{self.municipality}:{self.number}"
        return f"aluevaalit-2025:{self.county}:{self.number}"


def parse_candidates(data: bytes) -> list[Candidate]:
    """Candidate rows at the level candidates stand at: K rows of the municipal
    file, R rows of the county file."""
    out = []
    for f in _rows(data):
        if len(f) < 39 or (f[0], f[3]) not in (("K", "K"), ("AV", "R")):
            continue
        out.append(
            Candidate(
                election=f[0],
                county=f[1].zfill(2),
                municipality=f[2] if f[0] == "K" else "",
                municipality_fi=f[15] if f[0] == "K" else "",
                municipality_sv=f[16] if f[0] == "K" else "",
                number=f[14].lstrip("0") or "0",
                given_names=f[17],
                family_name=f[18],
                sex=f[19],
                age=f[20].lstrip("0"),
                home=f[22],
                party_id=f[7],
                party_fi=f[11],
                party_sv=f[12],
                result=f[38],
                sitting_mp=f[27] == "1",
                sitting_county=f[29] == "1",
            )
        )
    return out


def parse_lists(data: bytes) -> dict[tuple[str, str], str]:
    """(municipality code, permanent party id) -> the list's full Finnish name."""
    return {(f[2], f[7]): f[15] for f in _rows(data) if len(f) > 16 and f[3] == "K"}


@dataclass(frozen=True)
class Council:
    code: str
    name_fi: str
    name_sv: str
    county: str
    city: bool
    language: str
    seats: int
    electorate: int


def parse_areas(data: bytes) -> list[Council]:
    out = []
    for f in _rows(data):
        if len(f) < 21 or f[3] != "K":
            continue
        out.append(
            Council(
                code=f[2],
                name_fi=f[9],
                name_sv=f[10],
                county=f[1].zfill(2),
                city=f[11] == "1",
                language=LANGUAGE.get(f[12], f[12]),
                seats=int(f[19]),
                electorate=int(f[13]),
            )
        )
    return sorted(out, key=lambda c: c.code)


def party_aliases(path: Path = people.PARTIES_YAML) -> dict[str, str]:
    """Party slug by every alias in parties.yaml (as ``people.PartyBook``)."""
    out: dict[str, str] = {}
    for p in (yaml.safe_load(path.read_text()) or {}).get("parties", []):
        for alias in [
            p["slug"],
            p.get("abbreviation_fi"),
            p.get("abbreviation_sv"),
            p["name_fi"],
            p.get("name_sv"),
            *p.get("aliases", []),
        ]:
            if alias:
                out.setdefault(people.party_alias(alias), p["slug"])
    return out


@dataclass
class Known:
    """People already on äänestykset.fi, from its open data dump."""

    by_uuid: dict[str, str]  # uuid -> party slug
    # (county org, name key) -> {(uuid, party)} of people with ballots there
    voters: dict[tuple[str, str], set[tuple[str, str | None]]]
    # name key -> {(uuid, party)} of MPs
    mps: dict[str, set[tuple[str, str | None]]]

    @classmethod
    def from_dump(cls, path: Path) -> Known:
        db = sqlite3.connect(path)
        by_uuid: dict[str, str] = {}
        mps: dict[str, set] = defaultdict(set)
        names: dict[str, tuple[str, str | None, list[str]]] = {}
        for slug, uid, given, family, party, edu in db.execute(
            "SELECT slug, uuid, given_names, family_name, party, eduskunta_id FROM people"
        ):
            by_uuid[uid] = party
            keys = _keys(given or "", family or "")
            names[slug] = (uid, party, keys)
            if edu:
                for k in keys:
                    mps[k].add((uid, party))
        voters: dict[tuple[str, str], set] = defaultdict(set)
        for slug, org in db.execute(
            "SELECT DISTINCT b.person, v.organisation FROM ballots b"
            " JOIN votes v ON v.id = b.vote_id WHERE b.person IS NOT NULL"
        ):
            if slug in names:
                uid, party, keys = names[slug]
                for k in keys:
                    voters[(org, k)].add((uid, party))
        return cls(by_uuid, voters, mps)


def _keys(given: str, family: str) -> list[str]:
    """Name keys: all given names, and the first one only."""
    words = given.split()
    keys = {people.name_key(f"{given} {family}")}
    if words:
        keys.add(people.name_key(f"{words[0]} {family}"))
    return sorted(keys)


def _one(found: set[tuple[str, str | None]], party: str | None) -> str | None:
    """The uuid of the one person in ``found`` of this party (or of no recorded party)."""
    fits = {uid for uid, p in found if party is None or p in (party, None)}
    return next(iter(fits)) if len(fits) == 1 else None


def build(
    candidates: list[Candidate],
    county_candidates: list[Candidate],
    lists: dict[tuple[str, str], str],
    known: Known | None,
    aliases: dict[str, str],
) -> tuple[list[dict], dict[str, int]]:
    """One row per elected councillor and substitute, with ids."""
    by_human: dict[tuple, list[Candidate]] = defaultdict(list)
    for c in county_candidates:
        by_human[c.same_human].append(c)
    stats: dict[str, int] = defaultdict(int)
    rows = []
    for c in candidates:
        if c.result not in (ELECTED, SUBSTITUTE):
            continue
        party = aliases.get(people.party_alias(c.party_fi))
        county_match = by_human.get(c.same_human, [])
        county = county_match[0] if len(county_match) == 1 else None
        uid, reused = None, ""
        if known is not None and county is not None:
            county_uid = people.person_uuid(county.identity)
            if county_uid in known.by_uuid:
                uid, reused = county_uid, "county"
            else:
                org = COUNTY_ORGS.get(county.county)
                county_party = aliases.get(people.party_alias(county.party_fi))
                found = set().union(
                    *(
                        known.voters.get((org, k), set())
                        for k in _keys(c.given_names, c.family_name)
                    )
                )
                uid = _one(found, county_party)
                reused = "county" if uid else ""
        if uid is None and known is not None and (c.sitting_mp or county is not None):
            # The county import folds a councillor into the MP of the same name
            # and party (elections.find_mp); a sitting MP is matched the same way.
            found = set().union(
                *(known.mps.get(k, set()) for k in _keys(c.given_names, c.family_name))
            )
            uid = _one(found, party)
            reused = "eduskunta" if uid else ""
        if uid is None and county is not None and county.result == ELECTED:
            # Not on äänestykset.fi yet, but `just people aluevaalit` makes every
            # elected county councillor under this id.
            uid, reused = people.person_uuid(county.identity), "county"
        if uid is None:
            uid = people.person_uuid(c.identity)
        stats["elected" if c.result == ELECTED else "substitutes"] += 1
        stats[f"reused_{reused}" if reused else "new_ids"] += 1
        if county is not None:
            stats["also_county_candidate"] += 1
        rows.append(
            {
                "uuid": uid,
                "identity": c.identity,
                "reused_from": reused,
                "municipality_code": c.municipality,
                "municipality_fi": c.municipality_fi,
                "municipality_sv": c.municipality_sv,
                "county": COUNTY_ORGS.get(
                    c.county, "helsinki" if c.county == HELSINKI_COUNTY else ""
                ),
                "candidate_number": c.number,
                "role": "member" if c.result == ELECTED else "deputy",
                "given_names": c.given_names,
                "family_name": c.family_name,
                "party": party or "",
                "list_abbreviation": c.party_fi,
                "list_name": lists.get((c.municipality, c.party_id), ""),
                "county_identity": county.identity if county else "",
                "county_result": {"1": "elected", "2": "deputy", "3": "not elected"}.get(
                    county.result, ""
                )
                if county
                else "",
                "sitting_mp": "1" if c.sitting_mp else "",
            }
        )
    rows.sort(
        key=lambda r: (r["municipality_code"], r["role"] != "member", int(r["candidate_number"]))
    )
    return rows, dict(stats)


def write_csv(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(rows)


def municipality_rows(councils: list[Council], councillors: list[dict]) -> list[dict]:
    seats: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for r in councillors:
        if r["role"] == "member":
            seats[r["municipality_code"]][r["party"] or r["list_abbreviation"]] += 1
    out = []
    for c in councils:
        s = seats[c.code]
        out.append(
            {
                "code": c.code,
                "slug": "-".join(people.fold(c.name_fi).split()),
                "name_fi": c.name_fi,
                "name_sv": c.name_sv,
                "county": COUNTY_ORGS.get(
                    c.county, "helsinki" if c.county == HELSINKI_COUNTY else ""
                ),
                "city": "1" if c.city else "",
                "language": c.language,
                "electorate": c.electorate,
                "council_seats": c.seats,
                "elected": sum(s.values()),
                "seats_by_party": " ".join(
                    f"{p}:{n}" for p, n in sorted(s.items(), key=lambda kv: (-kv[1], kv[0]))
                ),
            }
        )
    return out


def fetch(data_dir: Path, contact: str | None, url: str) -> Path:
    """The file at ``url``, kept in DATA_DIR/elections/ (fetched the first time)."""
    path = data_dir / "elections" / url.rsplit("/", 1)[1]
    if not path.exists():
        from .http import PoliteClient

        if url == VAHTI_DUMP_URL:
            path = path.with_suffix("")  # vahti.sqlite, unzipped
            if path.exists():
                return path
        print(f"Fetching {url}", flush=True)
        with PoliteClient(contact or "", timeout=120.0, max_retries=1) as client:
            body = client.get(url).content
        if url == VAHTI_DUMP_URL:
            import gzip

            body = gzip.decompress(body)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--contact", default=None, help="email for the User-Agent (VAHTI_CONTACT)")
    parser.add_argument("--no-reuse", action="store_true", help="skip äänestykset.fi's people")
    parser.add_argument("--out", type=Path, default=Path("docs/municipalities"))
    args = parser.parse_args(argv)
    import os

    contact = args.contact or os.environ.get("VAHTI_CONTACT")
    get = lambda url: fetch(args.data_dir, contact, url).read_bytes()  # noqa: E731
    rows, stats = build(
        parse_candidates(get(CANDIDATES_URL)),
        parse_candidates(get(COUNTY_CANDIDATES_URL)),
        parse_lists(get(PARTIES_URL)),
        None if args.no_reuse else Known.from_dump(fetch(args.data_dir, contact, VAHTI_DUMP_URL)),
        party_aliases(),
    )
    write_csv(args.out / "councillors-2025.csv", rows)
    councils = parse_areas(get(AREAS_URL))
    write_csv(args.out / "councils-2025.csv", municipality_rows(councils, rows))
    print(", ".join(f"{k} {v}" for k, v in sorted(stats.items())))
    print(f"{len(councils)} councils, {sum(c.seats for c in councils)} seats")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
