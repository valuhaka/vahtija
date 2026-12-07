"""One human recorded as two people, one per organisation.

Linking works one organisation at a time, so a councillor of Tuusula who
also sits on the Keusote county council can get one person from the
municipal election file and another from the county's minutes. An MP who
sits on a county or municipal council can be split the same way. This
finds such pairs and, when asked, merges them.

Two people with the same name are taken for one human when

- one is tied to a wellbeing county and the other to a municipality inside
  it (docs/municipalities/councils-2025.csv), or one is an MP and the other
  is not, and
- their parties agree: neither has a recorded party, or they share one, and
- they live in one place: one municipal council at most, and a county
  council only of the county that municipality is in.

Pairs that share a person are joined (an MP on a county council and on a
municipal council is three people). A group is left alone when it has two
MPs, two people tied to the same organisation (two councillors of one
council can share a name: db check person-split), or two parties that
disagree.

    vahti-people twins            # list what would be merged
    vahti-people twins --write    # add them to people.yaml (same_as) and merge
"""

from __future__ import annotations

import csv
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

from .db import Connection
from .people import name_key

COUNCILS_CSV = Path(__file__).resolve().parent.parent / "docs/municipalities/councils-2025.csv"


@dataclass
class Who:
    id: int
    slug: str
    source: str
    name: str
    orgs: set[str]
    parties: set[int]
    mp: bool


@dataclass
class Twin:
    keep: Who
    drop: list[Who]
    why: list[str]


def county_of_municipality(path: Path = COUNCILS_CSV) -> dict[str, str]:
    """Municipality slug -> wellbeing county slug."""
    with path.open(encoding="utf-8", newline="") as fh:
        return {r["slug"]: r["county"] for r in csv.DictReader(fh) if r["county"]}


def _people(db: Connection) -> dict[str, list[Who]]:
    """Everyone who shares a name with someone, by name key."""
    by_name: dict[str, list[Who]] = defaultdict(list)
    for pid, slug, source, name, party in db.execute(
        "SELECT id, slug, source, display_name, party_id FROM person"
    ).fetchall():
        by_name[name_key(name)].append(
            Who(pid, slug, source, name, set(), {party} if party else set(), False)
        )
    by_name = {k: v for k, v in by_name.items() if len(v) > 1}
    who = {w.id: w for ws in by_name.values() for w in ws}
    if not who:
        return {}
    for pid, org in db.execute(
        "SELECT m.person_id, o.slug FROM membership m JOIN organisation o"
        " ON o.id = m.organisation_id"
        " UNION SELECT person_id, substr(scheme, 8) FROM person_identifier"
        " WHERE scheme LIKE ?"
        " UNION SELECT rm.person_id, o.slug FROM roster_member rm"
        " JOIN roster r ON r.id = rm.roster_id JOIN body b ON b.id = r.body_id"
        " JOIN organisation o ON o.id = b.organisation_id WHERE rm.person_id IS NOT NULL",
        ("ballot:%",),
    ).fetchall():
        if pid in who:
            who[pid].orgs.add(org)
    for pid, party in db.execute(
        "SELECT person_id, party_id FROM party_membership"
        " UNION SELECT person_id, party_id FROM membership WHERE party_id IS NOT NULL"
    ).fetchall():
        if pid in who:
            who[pid].parties.add(party)
    for (pid,) in db.execute(
        "SELECT person_id FROM person_identifier WHERE scheme = 'eduskunta'"
    ).fetchall():
        if pid in who:
            who[pid].mp = True
            who[pid].orgs.discard("eduskunta")
    return by_name


def _why(a: Who, b: Who, county_of: dict[str, str]) -> str | None:
    """Why ``a`` and ``b`` are one human, or None."""
    if not _compatible([a, b], county_of):
        return None
    if a.mp or b.mp:
        return "MP"
    for x, y in ((a, b), (b, a)):
        for org in x.orgs:
            county = county_of.get(org)
            if county and county != org and county in y.orgs:
                return f"{org} is in {county}"
    return None


def _rank(w: Who) -> tuple:
    """The person kept: the MP, then one from an official list, then the older."""
    return (not w.mp, w.source == "ballot", w.id)


def _compatible(group: list[Who], county_of: dict[str, str]) -> bool:
    """No two MPs, no shared organisation, no two parties that disagree, and
    one place to live: a councillor sits on one municipal council and, if on
    a county council, on that of the county the municipality is in (an MP
    with a seat in Ypäjä is not Keusote's councillor of the same name)."""
    for i, a in enumerate(group):
        for b in group[i + 1 :]:
            if (a.mp and b.mp) or a.orgs & b.orgs:
                return False
            if a.parties and b.parties and not a.parties & b.parties:
                return False
    counties = set(county_of.values())
    orgs = {o for w in group for o in w.orgs}
    municipalities = {o for o in orgs if o in county_of and o not in counties}
    places = {county_of[m] for m in municipalities} | (orgs & counties)
    return len(municipalities) <= 1 and len(places) <= 1


def find(db: Connection, county_of: dict[str, str] | None = None) -> tuple[list[Twin], list[str]]:
    """(people to merge, names left alone because the people do not fit together)."""
    county_of = county_of_municipality() if county_of is None else county_of
    twins: list[Twin] = []
    ambiguous: list[str] = []
    for _key, ws in sorted(_people(db).items()):
        # Join the pairs that fit into groups: an MP on a county council and
        # on a municipal council is three people that are one.
        parent = {w.id: w.id for w in ws}

        def root(i: int, parent: dict[int, int] = parent) -> int:
            while parent[i] != i:
                i = parent[i]
            return i

        why: dict[int, list[str]] = defaultdict(list)
        for i, a in enumerate(ws):
            for b in ws[i + 1 :]:
                reason = _why(a, b, county_of)
                if reason:
                    parent[root(b.id)] = root(a.id)
                    why[a.id].append(reason)
        groups: dict[int, list[Who]] = defaultdict(list)
        for w in ws:
            groups[root(w.id)].append(w)
        for group in groups.values():
            if len(group) < 2:
                continue
            if not _compatible(group, county_of):
                ambiguous.append(group[0].name)
                continue
            group.sort(key=_rank)
            reasons = sorted({r for w in group for r in why[w.id]})
            twins.append(Twin(group[0], group[1:], reasons))
    return twins, ambiguous


def entries(db: Connection, twins: list[Twin]) -> list[dict]:
    """people.yaml entries (same_as) for the groups, by lasting identity."""
    from .people_links import identity_of

    return [
        {
            "person": identity_of(db, t.keep.id),
            "same_as": [identity_of(db, d.id) for d in t.drop],
            "note": f"just people twins: {'; '.join(t.why)}",
        }
        for t in twins
    ]


def report(twins: list[Twin], ambiguous: list[str]) -> str:
    def side(w: Who) -> str:
        where = " ".join(sorted(w.orgs)) or "-"
        return f"{w.slug} ({'MP, ' if w.mp else ''}{w.source}: {where})"

    lines = [f"{len(twins)} humans recorded as {sum(len(t.drop) + 1 for t in twins)} people:"]
    for t in twins:
        lines.append(f"  {side(t.keep)}   [{'; '.join(t.why)}]")
        lines += [f"    <- {side(d)}" for d in t.drop]
    if ambiguous:
        lines.append(
            f"{len(ambiguous)} names left alone (two MPs, a shared council or two parties):"
        )
        lines += [f"  {n}" for n in ambiguous]
    return "\n".join(lines)
