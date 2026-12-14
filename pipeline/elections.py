"""County councillors and their parties from the county election results.

Two elections: 2025 (the sitting councils, ``just people aluevaalit``) and
2022 (the first councils, March 2022 to September 2025, ``just people
aluevaalit --year 2022``), so votes of the first term have full names and
parties too. Each is replaced only by its own import.

Council minutes rarely print a councillor's party (Pirkanmaa's never do), so
the party of a wellbeing county councillor comes from the election instead:
the Ministry of Justice's candidate-level result file for the county
elections of 13 April 2025 (aluevaalit), ``av-2025_ehd_maa.csv.zip`` on
https://tulospalvelu.vaalit.fi/AV-2025/ladattavat_tiedostot.html.

The file is ISO-8859-1, one record per line, every field padded to a fixed
width and followed by ';', no header row. Each candidate has one row per
polling district and municipality and one for the whole county (record type
``R``); only the county row says whether the candidate was elected. The
fields used (1-based, as in the ministry's record description
AKV2025_CSV-tiedostojen_kuvaus_fi.pdf):

    2  county number, 01-21          12  party abbreviation (fi)
    4  record type (R = county)      15  candidate number
    18 given names                   19  family name
    39 result: 1 elected, 2 substitute (varalla), 3 not elected

``import_results`` stores, per council:

- every elected candidate as a council member (``membership`` source
  ``election``, party from the result), matched by name to the people
  already made from that council's ballots, or created when nobody has
  voted under that name yet (identity ``aluevaalit-2025:<county>:<number>``);
- substitutes only when someone of that name has voted in the council, as
  role ``deputy``, so the party shows for deputies who stood in, without
  adding thousands of people who never sat.

A person's party then comes from the election whenever ballots do not print
one (``people.derive_from_ballots`` leaves ``election`` rows alone), so the
site can show each party's line in county votes and list its councillors.

**MPs on county councils.** Many MPs also sit on their county council. Names
are never matched across organisations on their own (the same name in two
places is often two people), but here the result file gives the party too:
an elected candidate or substitute whose name matches exactly one MP from
the Eduskunta roster, who belonged to the same party on election day, is
taken to be that MP. A person already made from that name's council
ballots is merged into the MP, so one page shows both seats and every vote.

The file is fetched once and kept in the data directory
(``elections/av-2025_ehd_maa.csv.zip``); ``just pipeline`` imports it on
every run, before step 3, so the vote extractor's members list
(``people.reference_roster``) has every councillor in it.
"""

from __future__ import annotations

import io
import logging
import zipfile
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from . import people
from .backfill import load_sources
from .raw_store import Index

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Election:
    """One county election: where its result file is and the term it elected."""

    year: str
    url: str
    day: str  # election day, when election parties start
    term_starts: str
    term_ends: str | None  # None for the sitting councils

    @property
    def scheme(self) -> str:
        """Identity scheme of the people it makes: 'aluevaalit-2025'."""
        return f"aluevaalit-{self.year}"

    @property
    def file_name(self) -> str:
        return self.url.rsplit("/", 1)[1]


ELECTIONS = {
    # The first county councils, elected on 23 January 2022, sat from
    # 1 March 2022 until the new ones took office.
    "2022": Election(
        "2022",
        "https://tulospalvelu.vaalit.fi/AV-2022/av-2022_ehd_maa.csv.zip",
        "2022-01-23",
        "2022-03-01",
        "2025-09-30",
    ),
    # The councils elected in April 2025 took office on 1 October 2025.
    "2025": Election(
        "2025",
        "https://tulospalvelu.vaalit.fi/AV-2025/av-2025_ehd_maa.csv.zip",
        "2025-04-13",
        "2025-10-01",
        None,
    ),
}
LATEST = ELECTIONS["2025"]
RESULTS_URL = LATEST.url
ELECTION = LATEST.scheme
ELECTION_DAY = LATEST.day
TERM_STARTS = LATEST.term_starts

# County numbers in the result files (the ministry's order, which
# sources.yaml follows) -> Vahti organisation slug.
COUNTY_ORGS = {
    "01": "itauusimaa",
    "02": "keusote",
    "03": "luvn",
    "04": "vakehyva",
    "05": "varha",
    "06": "satasote",
    "07": "omahame",
    "08": "pirha",
    "09": "paijatha",
    "10": "kymenhva",
    "11": "eksote",
    "12": "eloisa",
    "13": "pshva",
    "14": "siunsote",
    "15": "hyvaks",
    "16": "hyvaep",
    "17": "pohjanmaa",
    "18": "soite",
    "19": "pohde",
    "20": "kainuu",
    "21": "lapha",
}

ELECTED, SUBSTITUTE = "1", "2"


@dataclass(frozen=True)
class Candidate:
    county: str
    number: str
    given_names: str
    family_name: str
    party: str
    result: str

    @property
    def org(self) -> str | None:
        return COUNTY_ORGS.get(self.county)

    @property
    def name(self) -> str:
        return f"{self.given_names} {self.family_name}".strip()


def parse_results(data: bytes) -> list[Candidate]:
    """County-level candidate rows from the result file (zip or plain CSV)."""
    if data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            name = next(n for n in zf.namelist() if n.lower().endswith(".csv"))
            data = zf.read(name)
    out: list[Candidate] = []
    for line in io.StringIO(data.decode("iso-8859-1")):
        f = [x.strip() for x in line.rstrip("\r\n").split(";")]
        if len(f) < 39 or f[0] != "AV" or f[3] != "R":
            continue
        out.append(
            Candidate(
                county=f[1].zfill(2),
                number=f[14].lstrip("0") or "0",
                given_names=f[17],
                family_name=f[18],
                party=f[11],
                result=f[38],
            )
        )
    return out


def find_mp(db, c: Candidate, party_id: int | None, day: str = ELECTION_DAY) -> int | None:
    """The one MP from the Eduskunta roster with this candidate's name (all
    given names, or the first one) who belonged to ``party_id`` on election
    day, or None."""
    if party_id is None:
        return None
    given = c.given_names.split()
    keys = {people.name_key(c.name)}
    if given:
        keys.add(people.name_key(f"{given[0]} {c.family_name}"))
    marks = ",".join("?" * len(keys))
    rows = db.execute(
        "SELECT DISTINCT p.id FROM person p JOIN person_name n ON n.person_id = p.id"
        " WHERE p.id IN (SELECT person_id FROM person_identifier WHERE scheme = 'eduskunta')"
        f" AND n.name_key IN ({marks})"
        " AND EXISTS (SELECT 1 FROM party_membership pm WHERE pm.person_id = p.id"
        "  AND pm.party_id = ? AND (pm.starts_on IS NULL OR pm.starts_on <= ?)"
        "  AND (pm.ends_on IS NULL OR pm.ends_on >= ?))",
        (*sorted(keys), party_id, day, day),
    ).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def _council(index: Index, org: str) -> tuple[int, int, str, str | None, str, str | None] | None:
    """(organisation id, body id, org fi, org sv, body fi, body sv) of the county's council."""
    source = next(
        (s for s in load_sources().values() if s.org == org and s.body_kind == "council"), None
    )
    if source is None:
        return None
    body_id = index.body_id(source)
    row = index.db.execute(
        "SELECT o.id, o.name_fi, o.name_sv, b.name_fi, b.name_sv FROM body b"
        " JOIN organisation o ON o.id = b.organisation_id WHERE b.id = ?",
        (body_id,),
    ).fetchone()
    return row[0], body_id, row[1], row[2], row[3], row[4]


def import_results(index: Index, data: bytes, election: Election = LATEST) -> dict[str, int]:
    """Store the elected councillors (and substitutes who have voted) of one
    election with their parties. Idempotent: replaces that election's
    earlier rows (its term's seats). Commits."""
    db = index.db
    parties = people.PartyBook(db)
    by_org: dict[str, list[Candidate]] = defaultdict(list)
    stood: dict[str, list[Candidate]] = defaultdict(list)  # every candidate, elected or not
    for c in parse_results(data):
        if c.org:
            stood[c.org].append(c)
        if c.org and c.result in (ELECTED, SUBSTITUTE):
            by_org[c.org].append(c)
    if not by_org:
        raise ValueError(f"No county rows in the file: is it {election.file_name}?")

    # Municipal councillors (pipeline/kuntavaalit_import.py) and the other
    # county term keep their rows.
    db.execute(
        "DELETE FROM membership WHERE source = 'election' AND organisation_kind = 'county'"
        " AND starts_on = ?",
        (election.term_starts,),
    )
    counts: dict[str, int] = defaultdict(int)
    for org, candidates in sorted(by_org.items()):
        council = _council(index, org)
        if council is None:
            log.warning("No council for %s in sources.yaml; skipped", org)
            continue
        org_id, _body_id, org_fi, org_sv, body_fi, body_sv = council
        scope = people.load_scope(db, org_id, org)
        families = Counter(people.fold(c.family_name) for c in candidates)
        # Elected first, so a substitute with the same name never takes their place.
        for c in sorted(candidates, key=lambda c: (c.result, c.number.zfill(4))):
            identity = (election.scheme, f"{c.county}:{c.number}")
            # A list that is no registered party (an yhteislista of
            # independents) is a local list of the county.
            party_id = parties.list_or_party(org, c.party)
            pid = people.find_by_identifier(db, *identity)
            mp = find_mp(db, c, party_id, election.day)
            if pid is not None and mp is not None and pid != mp:
                # Imported before MPs were matched: fold that person into the MP.
                people.merge_people(db, mp, pid)
                counts["mps_merged"] += 1
                pid = mp
            # Minutes that print the family name alone ("Blum") made a person
            # of it: the one candidate of that family is who voted in this
            # term. A family name alone can stand for one person in the first
            # term and another in the second ("Laakso"), so only this term's
            # ballots are theirs.
            short, short_ballots = None, []
            if families[people.fold(c.family_name)] == 1:
                short = scope.family_only(c.family_name)
            if short is not None:
                short_ballots = people.ballots_between(
                    db, short, election.term_starts, election.term_ends
                )
                if not short_ballots:
                    short = None
            if pid is None:
                found = scope.match(c.name)
                if (
                    not found
                    and short is not None
                    and len(short_ballots) == len(people.ballots_between(db, short))
                ):
                    found = (short, "family")
                if mp is not None:
                    if found and found[0] != mp:
                        people.merge_people(db, mp, found[0])
                        counts["mps_merged"] += 1
                    pid = mp
                    counts["mps_matched"] += 1
                elif found:
                    pid = found[0]
                    # Minutes print one given name; the election file has them all.
                    db.execute(
                        "UPDATE person SET given_names = ? WHERE id = ? AND source = 'ballot'",
                        (c.given_names or None, pid),
                    )
                elif c.result == ELECTED or short is not None:
                    pid = people.create_person(
                        db,
                        identity,
                        family_name=c.family_name,
                        given_names=c.given_names,
                        source="election",
                    )
                    counts["people_created"] += 1
                else:
                    continue
                people.add_identifier(db, pid, *identity)
                people.add_names(db, pid, people.name_variants(c.given_names, None, c.family_name))
            if short is not None and short != pid:
                # Known before (an earlier import, or the other term): this
                # term's ballots of the family name move to them.
                people.move_ballots(db, short_ballots, pid)
                counts["family_only_ballots_moved"] += len(short_ballots)
            # Minutes that print no given name made the person "Blum"; the
            # election file has the full name.
            if people.complete_name(db, pid, c.name):
                counts["family_names_completed"] += 1
            scope.add(pid, c.family_name, people.name_key(c.name))
            role = "member" if c.result == ELECTED else "deputy"
            db.execute(
                "INSERT INTO membership (person_id, organisation_id, organisation_kind,"
                " organisation_fi, organisation_sv, body_fi, body_sv, role, party_id, starts_on,"
                " ends_on, source)"
                " VALUES (?, ?, 'county', ?, ?, ?, ?, ?, ?, ?, ?, 'election')",
                (
                    pid,
                    org_id,
                    org_fi,
                    org_sv,
                    body_fi,
                    body_sv,
                    role,
                    party_id,
                    election.term_starts,
                    election.term_ends,
                ),  # fmt: skip
            )
            counts["elected" if role == "member" else "deputies"] += 1
    counts["party_spans"] = rebuild_election_parties(db)
    counts["candidate_parties"] = candidate_parties(db, index, stood, election)
    if not counts["candidate_parties"]:
        del counts["candidate_parties"]
    db.commit()
    return dict(counts)


def candidate_parties(
    db, index: Index, stood: dict[str, list[Candidate]], election: Election
) -> int:
    """The party of people seen voting in a county who hold no seat from the
    election (board members who were not elected, deputies the minutes name
    differently) but stood as candidates there: the one candidate of that
    full name in the county, with ``party_membership`` source
    ``candidacy:<election>``. Replaces that election's earlier rows. Does
    not commit; returns how many people got a party."""
    source = f"candidacy:{election.scheme}"
    before = {
        r[0]
        for r in db.execute(
            "SELECT person_id FROM party_membership WHERE source = ?", (source,)
        ).fetchall()
    }
    db.execute("DELETE FROM party_membership WHERE source = ?", (source,))
    parties = people.PartyBook(db)
    given: set[int] = set()
    for org, candidates in sorted(stood.items()):
        council = _council(index, org)
        if council is None:
            continue
        by_name: dict[str, list[Candidate]] = defaultdict(list)
        for c in candidates:
            by_name[people.name_key(c.name)].append(c)
        for pid, shown, party in db.execute(
            "SELECT p.id, p.display_name, cp.party_id FROM person p"
            " LEFT JOIN current_party cp ON cp.person_id = p.id"
            " WHERE p.source = 'ballot'"
            " AND p.id IN (SELECT person_id FROM person_identifier WHERE scheme = ?)"
            " AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.person_id = p.id"
            "                 AND m.source = 'election')",
            (f"ballot:{org}",),
        ).fetchall():
            if party is not None and pid not in before:
                continue  # a party from the minutes or another election
            fits = by_name.get(people.name_key(shown), [])
            party_id = parties.list_or_party(org, fits[0].party) if len(fits) == 1 else None
            if party_id is None:
                continue
            db.execute(
                "INSERT INTO party_membership (person_id, party_id, starts_on, ends_on, source)"
                " VALUES (?, ?, ?, NULL, ?)",
                (pid, party_id, election.day, source),
            )
            given.add(pid)
    return len(given)


def rebuild_election_parties(db) -> int:
    """Party history from every seat won in an election (county and
    municipal, ``membership`` source ``election``): one ``party_membership``
    row per person from election day, with the party of their county seat
    when they have one, else of a municipal one, a member's seat before a
    deputy's. MPs are left out: their party history comes from the Eduskunta
    roster. Does not commit; returns the rows."""
    db.execute("DELETE FROM party_membership WHERE source = 'election'")
    rows = db.execute(
        "SELECT ms.person_id, ms.party_id, ms.starts_on FROM membership ms"
        " JOIN person p ON p.id = ms.person_id"
        " WHERE ms.source = 'election' AND ms.party_id IS NOT NULL AND p.source <> 'eduskunta'"
        " ORDER BY ms.person_id, CASE WHEN ms.ends_on IS NULL THEN 0 ELSE 1 END,"
        " CASE ms.organisation_kind WHEN 'county' THEN 0 ELSE 1 END,"
        " CASE ms.role WHEN 'member' THEN 0 ELSE 1 END, ms.id"
    ).fetchall()
    # A seat of an earlier county term dates the party from that election.
    day_of = {e.term_starts: e.day for e in ELECTIONS.values()}
    done: set[int] = set()
    for person_id, party_id, starts_on in rows:
        if person_id in done:
            continue
        done.add(person_id)
        db.execute(
            "INSERT INTO party_membership (person_id, party_id, starts_on, ends_on, source)"
            " VALUES (?, ?, ?, NULL, 'election')",
            (person_id, party_id, day_of.get(starts_on, ELECTION_DAY)),
        )
    return len(done)


def fetch_results(client, election: Election = LATEST) -> bytes:
    return client.get(election.url).content


def cached_path(data_dir: Path, election: Election = LATEST) -> Path:
    return data_dir / "elections" / election.file_name


def load_results(data_dir: Path, contact: str | None, election: Election = LATEST) -> bytes:
    """The result file from the data directory, fetched from vaalit.fi and
    kept there the first time (it does not change after the election)."""
    path = cached_path(data_dir, election)
    if path.exists():
        return path.read_bytes()
    from .http import PoliteClient

    by_hand = (
        f"download {election.url} in a browser (or from the election's"
        " ladattavat_tiedostot.html page) and save it as"
        f" {path.resolve()}, then run the same command again"
    )
    print(f"Fetching {election.url} (if this stalls, {by_hand})", flush=True)
    try:
        # One retry and a short timeout: if vaalit.fi does not answer this
        # client, say so in a minute rather than after many.
        with PoliteClient(contact, timeout=30.0, max_retries=1) as client:
            data = fetch_results(client, election)
    except Exception as e:
        raise SystemExit(
            f"Could not fetch the county election results ({e}). Instead, {by_hand}."
        ) from e
    if not parse_results(data):  # an error page, or another record layout
        raise SystemExit(
            f"{election.url} has no county candidate rows this importer can read."
            f" Instead, {by_hand}."
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def read_results(path: Path) -> bytes:
    return path.read_bytes()
