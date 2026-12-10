"""Municipal councillors into the database, from the 2025 municipal election.

``docs/municipalities/councillors-2025.csv`` (made by ``just scout
councillors``, pipeline/kuntavaalit.py) lists everyone elected to a
municipal council on 13 April 2025 and every substitute (varavaltuutettu),
with their party and the uuid Vahti gives them. ``import_councillors``
turns it into ``membership`` rows (source ``election``, organisation kind
``municipality``) for every municipality, as ``pipeline/elections.py`` does
for the county councils. A municipality whose meetings are not collected
(not in pipeline/config/municipalities.yaml) still gets its organisation and
council, so the site can show its councillors:

- every elected councillor becomes a council member, with the party from the
  election. The person is the one already in the database under the row's
  identity (``kuntavaalit-2025:<municipality code>:<candidate number>``) or
  uuid: the county councillor or MP the scouting matched them to
  (``reused_from``), or someone made from this council's ballots under the
  same name, who is folded into that person. Otherwise a new person is made
  from the identity, whose uuid is the row's;
- a substitute only when they are already a person here (someone of that
  name has voted in the council, or they sit on a county council or in
  Eduskunta), as role ``deputy``, so the 7,700 substitutes who never sit do
  not each get a page.

A row the scouting matched to someone on havain.org who is not in this
database (a county councillor's or MP's ballots not collected here) gets a
person made from the municipal identity, so their uuid differs from the
CSV's. Import the county councillors first (``just people aluevaalit``) to
avoid that; ``just pipeline`` does.

Local lists (valitsijayhdistykset, yhteislistat) have no party slug: each
becomes a group of its own (``party`` kind ``local``, slug
``<municipality>-<list abbreviation>``, named as in the election file).
Party history (``party_membership`` source ``election``) is rebuilt from
every ``election`` seat, county and municipal, by
``elections.rebuild_election_parties``.

Committees and boards are not in the election: their members come from the
minutes (``people.derive_from_ballots``), and a board's reference roster
(``people.reference_roster``) includes the council's members.
"""

from __future__ import annotations

import csv
import logging
from collections import Counter, defaultdict
from pathlib import Path

from . import people
from .adapters.base import Source
from .backfill import load_sources
from .elections import rebuild_election_parties
from .raw_store import Index

log = logging.getLogger(__name__)

SCOUTING = Path(__file__).resolve().parent.parent / "docs" / "municipalities"
COUNCILLORS_CSV = SCOUTING / "councillors-2025.csv"
COUNCILS_CSV = SCOUTING / "councils-2025.csv"
ELECTION = "kuntavaalit-2025"
# The councils elected on 13 April 2025 took office on 1 June 2025.
TERM_STARTS = "2025-06-01"


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def municipality_slugs(path: Path = COUNCILS_CSV) -> dict[str, str]:
    """Municipality code -> Vahti organisation slug."""
    return {r["code"]: r["slug"] for r in read_csv(path)}


def unlisted_council(area: dict[str, str]) -> Source:
    """A council the config does not collect, from its councils-2025.csv row,
    so its councillors and page exist before any of its meetings do. Not
    collected (platform ``none``): the body's name is the usual one for a
    city or a municipality."""
    city = bool(area.get("city"))
    return Source(
        org=area["slug"],
        org_name_fi=area["name_fi"],
        org_name_sv=area.get("name_sv") or area["name_fi"],
        org_kind="municipality",
        platform="none",
        base_url="",
        body_name_fi="Kaupunginvaltuusto" if city else "Kunnanvaltuusto",
        body_name_sv="Stadsfullmäktige" if city else "Kommunfullmäktige",
        body_kind="council",
        enabled=False,
        note="councillors only: meetings not collected",
    )


def _council(index: Index, org: str, sources, areas: dict[str, dict[str, str]]) -> tuple | None:
    """(organisation id, org fi, org sv, body fi, body sv) of the municipality's
    council: the config's, else one made from councils-2025.csv; None when
    neither knows the municipality."""
    source = next((s for s in sources.values() if s.org == org and s.body_kind == "council"), None)
    if source is None and org in areas:
        source = unlisted_council(areas[org])
    if source is None:
        return None
    body_id = index.body_id(source)
    row = index.db.execute(
        "SELECT o.id, o.name_fi, o.name_sv, b.name_fi, b.name_sv FROM body b"
        " JOIN organisation o ON o.id = b.organisation_id WHERE b.id = ?",
        (body_id,),
    ).fetchone()
    return tuple(row)


def _existing(db, row: dict[str, str]) -> int | None:
    """The person this row already is: by its identity, its uuid, or the
    county identity the scouting matched it to."""
    scheme, _, value = row["identity"].partition(":")
    pid = people.find_by_identifier(db, scheme, value)
    if pid is None:
        found = db.execute("SELECT id FROM person WHERE uuid = ?", (row["uuid"],)).fetchone()
        pid = found[0] if found else None
    if pid is None and row.get("county_identity"):
        scheme, _, value = row["county_identity"].partition(":")
        pid = people.find_by_identifier(db, scheme, value)
    return pid


def import_councillors(
    index: Index,
    rows: list[dict[str, str]],
    slugs: dict[str, str],
    *,
    only: set[str] | None = None,
    areas: dict[str, dict[str, str]] | None = None,
) -> dict[str, int]:
    """Store the elected councillors (and substitutes already known) of every
    configured municipality, or of the organisations in ``only``. Idempotent:
    replaces earlier municipal ``election`` rows. Commits."""
    db = index.db
    parties = people.PartyBook(db)
    sources = load_sources()
    by_org: dict[str, list[dict[str, str]]] = defaultdict(list)
    for row in rows:
        org = slugs.get(row["municipality_code"])
        if org and (only is None or org in only):
            by_org[org].append(row)
    if not by_org:
        raise ValueError("No councillors to import: is the file councillors-2025.csv?")

    counts: dict[str, int] = defaultdict(int)
    if areas is None:
        areas = {r["slug"]: r for r in read_csv(COUNCILS_CSV)}
    councils = {org: _council(index, org, sources, areas) for org in sorted(by_org)}
    counts["municipalities_not_collected"] = sum(
        not any(s.org == org for s in sources.values()) for org in by_org
    )
    org_ids = [c[0] for c in councils.values() if c is not None]
    if only is None:
        db.execute(
            "DELETE FROM membership WHERE source = 'election'"
            " AND organisation_kind = 'municipality'"
        )
    elif org_ids:
        db.execute(
            "DELETE FROM membership WHERE source = 'election' AND organisation_id IN"
            f" ({','.join('?' * len(org_ids))})",
            org_ids,
        )
    for org, members in sorted(by_org.items()):
        council = councils[org]
        if council is None:
            continue
        counts["municipalities"] += 1
        org_id, org_fi, org_sv, body_fi, body_sv = council
        scope = people.load_scope(db, org_id, org)
        families = Counter(people.fold(r["family_name"]) for r in members)
        seated = people.Scope()  # the people given a seat here by this import
        taken: set[int] = set()
        # Members first, so a substitute of the same name never takes their place.
        for row in sorted(
            members, key=lambda r: (r["role"] != "member", int(r["candidate_number"] or 0))
        ):
            elected = row["role"] == "member"
            name = f"{row['given_names']} {row['family_name']}".strip()
            scheme, _, value = row["identity"].partition(":")
            pid = _existing(db, row)
            # Only people made from this council's ballots are matched by name:
            # two councillors of one municipality can share a name, or one
            # can be a part of the other's ("Matti Virtanen", "Matti Juhani
            # Virtanen"), and each is their own person.
            found = scope.match(name)
            if not found and families[people.fold(row["family_name"])] == 1:
                # Minutes that print the family name alone ("Blum"): the one
                # councillor or substitute of that family is the person.
                short = scope.family_only(row["family_name"])
                found = (short, "family") if short is not None else None
            if found and (found[0] in taken or not _from_ballots(db, found[0])):
                found = None
            if pid is None:
                if found:
                    pid = found[0]
                    # Minutes print one given name; the election file has them all.
                    db.execute(
                        "UPDATE person SET given_names = ? WHERE id = ? AND source = 'ballot'",
                        (row["given_names"] or None, pid),
                    )
                    counts["matched_ballots"] += 1
                elif elected:
                    pid = people.create_person(
                        db,
                        (scheme, value),
                        family_name=row["family_name"],
                        given_names=row["given_names"],
                        source="election",
                    )
                    counts["people_created"] += 1
                    if row["reused_from"]:
                        counts[f"{row['reused_from']}_person_missing"] += 1
                else:
                    continue
            else:
                counts["people_known"] += 1
                if found and found[0] != pid:
                    # Made from this council's ballots before the import.
                    people.merge_people(db, pid, found[0])
                    counts["ballot_people_merged"] += 1
            # Minutes that print no given name made the person "Blum"; the
            # election file has the full name.
            if people.complete_name(db, pid, name):
                counts["family_names_completed"] += 1
            people.add_identifier(db, pid, scheme, value)
            people.add_names(
                db, pid, people.name_variants(row["given_names"], None, row["family_name"])
            )
            taken.add(pid)
            seated.add(pid, row["family_name"], people.name_key(name))
            if row["party"]:
                party_id = parties.resolve(row["party"])
            elif row.get("list_abbreviation"):
                # A registered party the scouting did not know, else a local list.
                party_id = parties.known(row["list_abbreviation"]) or parties.local_list(
                    org, row["list_abbreviation"], row.get("list_name")
                )
            else:
                party_id = None
            db.execute(
                "INSERT INTO membership (person_id, organisation_id, organisation_kind,"
                " organisation_fi, organisation_sv, body_fi, body_sv, role, party_id, starts_on,"
                " ends_on, source)"
                " VALUES (?, ?, 'municipality', ?, ?, ?, ?, ?, ?, ?, NULL, 'election')",
                (
                    pid,
                    org_id,
                    org_fi,
                    org_sv,
                    body_fi,
                    body_sv,
                    "member" if elected else "deputy",
                    party_id,
                    TERM_STARTS,
                ),
            )
            counts["elected" if elected else "deputies"] += 1
        folded = fold_ballot_people(db, org, seated)
        if folded:
            counts["ballot_people_merged"] += folded
    counts["party_spans"] = rebuild_election_parties(db)
    db.commit()
    return dict(counts)


def _from_ballots(db, person_id: int) -> bool:
    row = db.execute("SELECT source FROM person WHERE id = ?", (person_id,)).fetchone()
    return bool(row) and row[0] == "ballot"


def fold_ballot_people(db, org: str, seated: people.Scope) -> int:
    """Fold people made from this council's ballots into the councillor they
    are, when every name they were printed under points to that one
    councillor ("Korhonen" alone, when one Korhonen was elected). Returns
    how many were folded. Does not commit."""
    rows = db.execute(
        "SELECT p.id, n.name FROM person p JOIN person_name n ON n.person_id = p.id"
        " WHERE p.source = 'ballot' AND p.id IN"
        " (SELECT person_id FROM person_identifier WHERE scheme = ?)",
        (f"ballot:{org}",),
    ).fetchall()
    names: dict[int, list[str]] = defaultdict(list)
    for pid, name in rows:
        if pid not in seated.candidates:
            names[pid].append(name)
    folded = 0
    for pid, written in names.items():
        hits = {seated.match(n) for n in written}
        keep = {h[0] for h in hits if h is not None}
        if len(keep) == 1 and None not in hits:
            people.merge_people(db, keep.pop(), pid)
            folded += 1
    return folded


def pilot_municipalities() -> set[str]:
    return {s.org for s in load_sources().values() if s.org_kind == "municipality" and s.pilot}


def configured_municipalities() -> set[str]:
    return {s.org for s in load_sources().values() if s.org_kind == "municipality"}
