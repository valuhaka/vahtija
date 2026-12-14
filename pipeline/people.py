"""People: one identity per representative, across every source.

A person (table ``person``) is one human. Sources name people in different
ways, so identity is built from what each source offers:

- **Eduskunta** gives every MP a permanent person number (henkilönumero),
  on every ballot (``ballot.person_external_id``, stored on the vote's
  roster, see pipeline/rosters.py) and in the member roster
  (``MemberOfParliament``). Ballots link by that number
  (``person_identifier`` scheme ``eduskunta``), never by name.
- **Council minutes** give only a name as printed, sometimes with a party.
  Finns have one or more given names, one of which is the calling name
  (kutsumanimi); minutes may print the calling name, another given name, all
  of them, or the family name first ("Virtanen Matti"). Names are compared
  as *keys*: folded to lowercase ASCII, punctuation dropped, tokens sorted,
  so word order and ä/a spelling do not matter. A person has a key for every
  form seen (``person_name``). Within one organisation a name links to the
  person with the same key, else to the only person whose name is a subset
  or superset of it ("Matti Virtanen" and "Matti Juhani Virtanen"), else to
  the only person with that family name when the minutes give a family name
  alone. Otherwise a new person is created, identified by
  ``ballot:<organisation slug>`` and the key. Names are never matched across
  organisations automatically: the same name in two councils is often two
  people. ``pipeline/config/people.yaml`` joins identities that are one
  person (``same_as``), and adds aliases and links.

Every person gets a ``uuid``: uuid5 of the identity it was first created
from (``eduskunta:1093``, ``ballot:pirha:matti virtanen``), so a database
rebuilt from the same sources gives the same ids. ``slug`` is the URL
segment, the ASCII display name, with part of the uuid appended when two
people share a name.

Seats and roles (``membership``) and party history (``party_membership``)
come from the Eduskunta roster where there is one (source ``eduskunta``);
otherwise they are derived from the ballots (source ``ballots``): one row
per body the person voted in, from the first to the last vote seen, and one
row per party the person voted under. County councillors' seats and parties
come from the 2025 county election results where they have been imported
(source ``election``, pipeline/elections.py), since minutes seldom print a
party.

Entry points: ``update(db)`` (offline: link ballots, derive seats, apply
people.yaml) and ``import_eduskunta_members(client, db)`` (fetches the
roster). ``vahti-people`` (pipeline/people_cli.py) runs them.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import re
import unicodedata
import uuid
import xml.etree.ElementTree as ET
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlencode

import yaml

from . import rosters
from .db import Connection
from .votes import clean_ballot_name, is_name

log = logging.getLogger(__name__)

CONFIG = Path(__file__).resolve().parent / "config"
PARTIES_YAML = CONFIG / "parties.yaml"
PEOPLE_YAML = CONFIG / "people.yaml"
GIVEN_NAMES = CONFIG / "given_names.txt"

# uuid5 namespace for person ids. Never change it: ids are public.
NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/valuhaka/vahti/person")

EDUSKUNTA_API = "https://avoindata.eduskunta.fi"
EDUSKUNTA_WEB = "https://www.eduskunta.fi"


def _now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


# --- names ----------------------------------------------------------------------


def fold(text: str | None) -> str:
    """Lowercase ASCII words: 'Häkkinen-Ström, A.' -> 'hakkinen strom a'.

    Parenthesised parts ('(kok)') are dropped; hyphens, dots and commas
    separate words."""
    if not text:
        return ""
    text = re.sub(r"\([^)]*\)", " ", text)
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(text.split())


def name_key(text: str | None) -> str:
    """Order-insensitive key: 'Virtanen Matti' and 'Matti Virtanen' -> 'matti virtanen'."""
    return " ".join(sorted(fold(text).split()))


def slugify(text: str) -> str:
    return "-".join(fold(text).split()) or "person"


# Lowercase words that belong to the family name after them: 'af Hällström',
# 'von Bonsdorff', 'van der Meer'.
_PARTICLES = {"af", "von", "van", "der", "den", "de", "di", "da", "du", "la", "le", "zu"}


def split_written_name(name: str) -> tuple[str | None, str]:
    """(given names, family name) of a name as printed, by the last word.

    Minutes write either order; without other evidence the last word is
    taken as the family name. 'Virtanen' alone gives (None, 'Virtanen').
    A particle stays with its family name: 'Mikael af Hällström' and
    'af Hällström Mikael' give ('Mikael', 'af Hällström')."""
    words = re.sub(r"\([^)]*\)", " ", name).split()
    if not words:
        return None, name.strip()
    if words[0] in _PARTICLES and len(words) > 1:
        n = 1
        while n < len(words) - 1 and words[n] in _PARTICLES:
            n += 1
        return " ".join(words[n + 1 :]) or None, " ".join(words[: n + 1])
    n = len(words) - 1
    while n > 0 and words[n - 1] in _PARTICLES:
        n -= 1
    return " ".join(words[:n]) or None, " ".join(words[n:])


def name_variants(
    given_names: str | None, calling_name: str | None, family_name: str
) -> list[tuple[str, str]]:
    """Every (name, kind) a source may print for this person."""
    out: list[tuple[str, str]] = []
    given = (given_names or "").split()
    if given:
        out.append((f"{' '.join(given)} {family_name}", "official"))
    if calling_name:
        out.append((f"{calling_name} {family_name}", "calling"))
    for g in given:
        out.append((f"{g} {family_name}", "given"))
    if not given and not calling_name:
        out.append((family_name, "written"))
    return out


def iso_date(value: str | None) -> str | None:
    """'03.11.1969', '1969-11-03', '1969-11-03T00:00:00' -> '1969-11-03'; else None."""
    text = (value or "").strip()
    if not text:
        return None
    m = re.match(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})$", text)
    if m:
        d, mth, y = (int(g) for g in m.groups())
        try:
            return dt.date(y, mth, d).isoformat()
        except ValueError:
            return None
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", text)
    if m:
        return m.group(0)
    return None


# --- parties --------------------------------------------------------------------


def party_alias(text: str | None) -> str:
    """'Kok.' -> 'kok', 'kok01' -> 'kok', 'SDP ' -> 'sdp'."""
    return re.sub(r"\s*\d+$", "", fold(text)).strip()


class PartyBook:
    """party rows by every alias in parties.yaml. ``resolve`` adds a party
    that is written in a way it does not know; ``resolve_group`` (Eduskunta
    parliamentary groups, in any language) never does."""

    def __init__(
        self, db: Connection, path: Path = PARTIES_YAML, enrichment: Path | None = None
    ) -> None:
        self.db = db
        self.by_alias: dict[str, int] = {}
        # (folded words, party id): names that identify a party inside a longer
        # text, e.g. 'kokoomuksen' in 'Kansallisen kokoomuksen eduskuntaryhmä'.
        self.keywords: list[tuple[str, int]] = []
        self.known_slugs: set[str] = set()
        config = yaml.safe_load(path.read_text()) or {}
        for p in config.get("parties", []):
            self.known_slugs.add(p["slug"])
            pid = self._upsert(
                p["slug"],
                p["name_fi"],
                p.get("name_sv"),
                p.get("name_en"),
                p.get("abbreviation_fi"),
                p.get("abbreviation_sv"),
            )
            for alias in [
                p["slug"],
                p.get("abbreviation_fi"),
                p.get("abbreviation_sv"),
                p["name_fi"],
                p.get("name_sv"),
                *p.get("aliases", []),
            ]:
                if alias:
                    self.by_alias.setdefault(party_alias(alias), pid)
            for word in [
                p["name_fi"],
                p.get("name_sv"),
                p.get("name_en"),
                *p.get("aliases", []),
                *p.get("group_words", []),
            ]:
                folded = fold(word)
                if len(folded) >= 4:
                    self.keywords.append((folded, pid))
        self.keywords.sort(key=lambda kw: -len(kw[0]))
        for row in db.execute("SELECT id, slug FROM party WHERE kind <> 'local'"):
            self.by_alias.setdefault(party_alias(row[1]), row[0])
        # Enrichment last, so its names and aliases win
        # (pipeline/config/party_enrichment.yaml, just parties).
        from . import party_enrichment

        self.enrichment = party_enrichment.apply(
            self, enrichment or party_enrichment.PARTY_ENRICHMENT_YAML
        )

    def _upsert(self, slug, name_fi, name_sv, name_en, abbr_fi, abbr_sv) -> int:
        return self.db.execute(
            "INSERT INTO party (slug, name_fi, name_sv, name_en, abbreviation_fi, abbreviation_sv)"
            " VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(slug) DO UPDATE SET name_fi=excluded.name_fi, name_sv=excluded.name_sv,"
            " name_en=excluded.name_en, abbreviation_fi=excluded.abbreviation_fi,"
            " abbreviation_sv=excluded.abbreviation_sv RETURNING id",
            (slug, name_fi, name_sv, name_en, abbr_fi, abbr_sv),
        ).fetchone()[0]

    def known(self, written: str | None) -> int | None:
        """A party from parties.yaml: by alias, else by a party's name inside
        the text ('Parliamentary Group of the National Coalition Party')."""
        alias = party_alias(written)
        if not alias:
            return None
        if alias in self.by_alias:
            return self.by_alias[alias]
        return self._by_keyword(written)

    def _by_keyword(self, written: str | None) -> int | None:
        text = f" {fold(written)} "
        for words, pid in self.keywords:
            if f" {words} " in text:
                return pid
        return None

    def resolve_group(self, *texts: str | None) -> int | None:
        """The party of an Eduskunta parliamentary group, from its code or its
        name in any language. Never adds a party: a group name is not one."""
        for text in texts:
            pid = self.known(text)
            if pid is not None:
                return pid
        return None

    def fold_unknown(self) -> int:
        """Move people off parties that were added from text naming a known
        party (an older import added English group names as parties), and
        delete those rows. Returns how many were folded."""
        rows = self.db.execute(
            "SELECT id, slug, name_fi FROM party WHERE kind <> 'local'"
        ).fetchall()
        folded = 0
        for pid, slug, name in rows:
            if slug in self.known_slugs:
                continue
            target = self._by_keyword(name)
            if target is None or target == pid:
                continue
            for table in ("party_membership", "membership"):
                self.db.execute(
                    f"UPDATE {table} SET party_id = ? WHERE party_id = ?", (target, pid)
                )
            self.db.execute("DELETE FROM party WHERE id = ?", (pid,))
            self.by_alias = {a: (target if p == pid else p) for a, p in self.by_alias.items()}
            folded += 1
        return folded

    def local_list(self, org: str, abbreviation: str, name: str | None) -> int:
        """A municipal local list (valitsijayhdistys, yhteislista: no party in
        the election file) as a group of its own, slug '<municipality>-<list>'.
        Never matched from text: two towns' lists can share an abbreviation."""
        slug = f"{org}-{slugify(abbreviation)}"
        return self.db.execute(
            "INSERT INTO party (slug, name_fi, abbreviation_fi, kind) VALUES (?, ?, ?, 'local')"
            " ON CONFLICT(slug) DO UPDATE SET name_fi=excluded.name_fi,"
            " abbreviation_fi=excluded.abbreviation_fi, kind='local' RETURNING id",
            (slug, (name or abbreviation).strip(), abbreviation.strip()),
        ).fetchone()[0]

    def drop_unused(self) -> dict[str, int]:
        """Delete parties added from text or an election file that nobody
        belongs to any more (a county list imported as a party before local
        lists were, 'USKUY'). Parties in parties.yaml stay."""
        unused = [
            (pid, slug)
            for pid, slug in self.db.execute(
                "SELECT id, slug FROM party p WHERE"
                " NOT EXISTS (SELECT 1 FROM party_membership x WHERE x.party_id = p.id)"
                " AND NOT EXISTS (SELECT 1 FROM membership x WHERE x.party_id = p.id)"
            ).fetchall()
            if slug not in self.known_slugs
        ]
        for pid, _ in unused:
            self.db.execute("DELETE FROM party WHERE id = ?", (pid,))
        self.by_alias = {a: p for a, p in self.by_alias.items() if p not in {i for i, _ in unused}}
        return {"parties_dropped": len(unused)} if unused else {}

    def list_or_party(self, org: str, abbreviation: str, name: str | None = None) -> int | None:
        """A registered party the election file's list abbreviation names,
        else that list as a local list of ``org`` (an yhteislista such as
        'USKUY', Uudenmaan sitoutumattomien Keski-Uudenmaan yhteislista)."""
        if not (abbreviation or "").strip():
            return None
        pid = self.known(abbreviation)
        if pid is not None:
            row = self.db.execute("SELECT slug FROM party WHERE id = ?", (pid,)).fetchone()
            if row and row[0] in self.known_slugs:
                return pid
        return self.local_list(org, abbreviation, name)

    def resolve(self, written: str | None) -> int | None:
        alias = party_alias(written)
        if not alias:
            return None
        known = self.known(written)
        if known is not None:
            return known
        slug = slugify(alias)
        name = (written or "").strip()
        row = self.db.execute("SELECT id FROM party WHERE slug = ?", (slug,)).fetchone()
        pid = row[0] if row else self._upsert(slug, name, None, None, name.upper(), None)
        log.info("New party %r (slug %s); add it to parties.yaml if it is a known one", name, slug)
        self.by_alias[alias] = pid
        return pid


# --- people ---------------------------------------------------------------------


def person_uuid(identity: str) -> str:
    return str(uuid.uuid5(NAMESPACE, identity))


def _free_slug(db: Connection, base: str, uid: str) -> str:
    slug = slugify(base)
    taken = db.execute(
        "SELECT 1 FROM person WHERE slug = ? UNION ALL"
        " SELECT 1 FROM person_identifier WHERE scheme = 'slug' AND value = ?",
        (slug, slug),
    ).fetchone()
    if not taken:
        return slug
    return f"{slug}-{uid[:8]}"


def find_by_identifier(db: Connection, scheme: str, value: str) -> int | None:
    row = db.execute(
        "SELECT person_id FROM person_identifier WHERE scheme = ? AND value = ?", (scheme, value)
    ).fetchone()
    return row[0] if row else None


def add_identifier(db: Connection, person_id: int, scheme: str, value: str) -> None:
    db.execute(
        "INSERT INTO person_identifier (person_id, scheme, value) VALUES (?, ?, ?)"
        " ON CONFLICT(scheme, value) DO NOTHING",
        (person_id, scheme, value),
    )


def add_names(db: Connection, person_id: int, names: Iterable[tuple[str, str]]) -> None:
    for name, kind in names:
        key = name_key(name)
        if key:
            db.execute(
                "INSERT INTO person_name (person_id, name_key, name, kind) VALUES (?, ?, ?, ?)"
                " ON CONFLICT(person_id, name_key) DO NOTHING",
                (person_id, key, name.strip(), kind),
            )


def create_person(
    db: Connection,
    identity: tuple[str, str],
    *,
    family_name: str,
    given_names: str | None = None,
    calling_name: str | None = None,
    source: str,
) -> int:
    """A new person identified by ``identity`` (scheme, value). Does not commit."""
    scheme, value = identity
    uid = person_uuid(f"{scheme}:{value}")
    display = " ".join(p for p in (calling_name or given_names, family_name) if p)
    now = _now()
    pid = db.execute(
        "INSERT INTO person (uuid, slug, given_names, calling_name, family_name, display_name,"
        " sort_key, source, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        (
            uid,
            _free_slug(db, display, uid),
            given_names,
            calling_name,
            family_name,
            display,
            fold(f"{family_name} {calling_name or given_names or ''}"),
            source,
            now,
            now,
        ),
    ).fetchone()[0]
    add_identifier(db, pid, scheme, value)
    add_names(db, pid, name_variants(given_names, calling_name, family_name))
    return pid


# --- matching names in one organisation -------------------------------------------


@dataclass
class Candidate:
    person_id: int
    family: str
    keys: set[str] = field(default_factory=set)


@dataclass
class Scope:
    """The people already known in one organisation, for name matching."""

    candidates: dict[int, Candidate] = field(default_factory=dict)

    def add(self, person_id: int, family: str, key: str) -> None:
        c = self.candidates.setdefault(person_id, Candidate(person_id, fold(family)))
        if key:
            c.keys.add(key)

    def match(self, written: str) -> tuple[int, str] | None:
        """(person id, how) for a name as printed, or None when no single
        person fits."""
        key = name_key(written)
        if not key:
            return None
        exact = [c for c in self.candidates.values() if key in c.keys]
        if len(exact) == 1:
            return exact[0].person_id, "exact"
        if len(exact) > 1:
            return None
        words = set(key.split())
        if len(words) == 1:
            (word,) = words
            same = [c for c in self.candidates.values() if c.family == word]
            return (same[0].person_id, "family") if len(same) == 1 else None
        near = [
            c
            for c in self.candidates.values()
            if any(
                len(k.split()) > 1 and (words <= set(k.split()) or set(k.split()) <= words)
                for k in c.keys
            )
        ]
        return (near[0].person_id, "alias") if len(near) == 1 else None

    def family_only(self, family: str) -> int | None:
        """The one person here known only by ``family`` ('Blum', 'af Hällström':
        minutes that print no given name), or None. The caller makes sure
        the full name it has is the only one of that family it is placing."""
        fam = fold(family)
        size = len(fam.split())
        found = [
            c
            for c in self.candidates.values()
            if c.family == fam and c.keys and all(len(k.split()) <= size for k in c.keys)
        ]
        return found[0].person_id if len(found) == 1 else None


def load_scope(db: Connection, organisation_id: int, slug: str) -> Scope:
    scope = Scope()
    rows = db.execute(
        "SELECT p.id, p.family_name, n.name_key FROM person p"
        " JOIN person_name n ON n.person_id = p.id"
        " WHERE p.id IN (SELECT person_id FROM person_identifier WHERE scheme = ?)"
        " OR p.id IN (SELECT person_id FROM membership WHERE organisation_id = ?)",
        (f"ballot:{slug}", organisation_id),
    )
    for r in rows:
        scope.add(r[0], r[1], r[2])
    return scope


# --- the reference roster for vote extraction ---------------------------------------


@dataclass(frozen=True)
class RosterEntry:
    """One person who held a seat in a body on a day, as the vote extractor sees them."""

    uuid: str
    person_id: int
    name: str  # 'Virtanen, Matti Juhani (Matti)': family name first, as minutes often print
    party: str | None  # abbreviation, e.g. 'kok'
    role: str  # 'member' | 'deputy' | 'chair' | ...

    def line(self) -> str:
        return " | ".join([self.uuid, self.name, self.party or "-", self.role])


def reference_roster(db: Connection, body_id: int, held_on: str) -> list[RosterEntry]:
    """Everyone with a seat in the body on ``held_on``: council members and
    deputies from the election results (pipeline/elections.py), and anyone
    seen voting in it before (seats derived from ballots), so step 3 can
    name the person behind each ballot instead of leaving it to name
    matching. Sorted by family name. Empty when nobody is known yet.

    A board (aluehallitus) is elected by its council from among the
    councillors and their deputies, so a board's roster also holds the
    council's members on the day: the board's own seats are only known once
    its ballots have been linked. A board seat outranks a council one."""
    kind = db.execute("SELECT kind FROM body WHERE id = ?", (body_id,)).fetchone()
    bodies = [body_id]
    if kind and kind[0] == "board":
        bodies += [
            r[0]
            for r in db.execute(
                "SELECT c.id FROM body c JOIN body b ON b.organisation_id = c.organisation_id"
                " WHERE b.id = ? AND c.kind = 'council'",
                (body_id,),
            )
        ]
    marks = ", ".join("?" for _ in bodies)
    rows = db.execute(
        "SELECT p.id, p.uuid, p.family_name, p.given_names, p.calling_name, p.display_name,"
        " pa.abbreviation_fi, pa.slug, ms.role, b.id FROM membership ms"
        " JOIN body b ON b.organisation_id = ms.organisation_id AND b.name_fi = ms.body_fi"
        " JOIN person p ON p.id = ms.person_id"
        " LEFT JOIN current_party cp ON cp.person_id = p.id"
        " LEFT JOIN party pa ON pa.id = COALESCE(ms.party_id, cp.party_id)"
        f" WHERE b.id IN ({marks}) AND (ms.starts_on IS NULL OR ms.starts_on <= ?)"
        " AND (ms.ends_on IS NULL OR ms.ends_on >= ?)"
        " ORDER BY p.sort_key, p.id",
        (*bodies, held_on, held_on),
    ).fetchall()
    rank = {"chair": 0, "vice_chair": 1, "member": 2, "deputy": 3}
    best: dict[int, RosterEntry] = {}
    own: set[int] = set()  # people with a seat in the body itself
    for pid, uid, family, given, calling, display, abbr, slug, role, seat_body in rows:
        first = given or (display[: -len(family)].strip() if display.endswith(family) else "")
        name = f"{family}, {first}".strip(", ") if first else family
        if calling and given and calling not in given.split():
            name += f" ({calling})"
        entry = RosterEntry(uid, pid, name, (abbr or slug or "").lower() or None, role)
        held = best.get(pid)
        mine = seat_body == body_id
        if (
            held is None
            or (mine and pid not in own)
            or ((mine or pid not in own) and rank.get(role, 2) < rank.get(held.role, 2))
        ):
            best[pid] = entry
        if mine:
            own.add(pid)
    return list(best.values())


# --- linking ballots ----------------------------------------------------------------


def link_eduskunta_ballots(db: Connection, parties: PartyBook) -> dict[str, int]:
    """Give every Eduskunta ballot its person, by henkilönumero."""
    # Roster members, not ballots: one row stands for every vote that shares
    # the roster. A roster holds one body's votes, so an Eduskunta roster's
    # votes all come from the Eduskunta import.
    eduskunta_rosters = (
        "SELECT v.roster_id FROM vote v WHERE v.roster_id IS NOT NULL AND v.external_id LIKE ?"
    )
    rows = db.execute(
        "SELECT rm.person_external_id, MAX(rm.name),"
        " (SELECT COUNT(*) FROM vote v JOIN roster_member x ON x.roster_id = v.roster_id"
        "  WHERE x.person_external_id = rm.person_external_id AND x.person_id IS NULL)"
        " FROM roster_member rm"
        " WHERE rm.person_id IS NULL AND rm.person_external_id IS NOT NULL"
        f" AND rm.roster_id IN ({eduskunta_rosters})"
        " GROUP BY rm.person_external_id",
        ("eduskunta:%",),
    ).fetchall()
    created = linked = 0
    for external_id, name, n in rows:
        pid = find_by_identifier(db, "eduskunta", external_id)
        if pid is None:
            given, family = split_written_name(name)
            pid = create_person(
                db,
                ("eduskunta", external_id),
                family_name=family,
                given_names=given,
                calling_name=given,
                source="ballot",
            )
            created += 1
        add_names(db, pid, [(name, "written")])
        db.execute(
            "UPDATE roster_member SET person_id = ?, match = 'identifier'"
            " WHERE person_external_id = ? AND person_id IS NULL"
            f" AND roster_id IN ({eduskunta_rosters})",
            (pid, external_id, "eduskunta:%"),
        )
        linked += n
    return {"people_created": created, "ballots_linked": linked}


def known_given_names(db: Connection) -> set[str]:
    """Folded common given names (config/given_names.txt) and those of every
    person with a roster entry, to tell which end of a council name is the
    given name."""
    rows = db.execute(
        "SELECT given_names, calling_name FROM person WHERE id IN"
        " (SELECT person_id FROM person_identifier WHERE scheme = 'eduskunta')"
    )
    common = {
        w
        for line in GIVEN_NAMES.read_text().splitlines()
        if not line.startswith("#")
        for w in line.split()
    }
    return common | {w for r in rows for text in r for w in fold(text).split()}


def written_order(name: str, givens: set[str]) -> str:
    """The name in 'given family' order. Minutes print either 'Matti
    Virtanen' or 'Virtanen Matti'; when the last word is a known given name
    and the first is not, the name is turned around."""
    words = re.sub(r"\([^)]*\)", " ", name).split()
    if len(words) < 2:
        return name.strip()
    first, last = fold(words[0]), fold(words[-1])
    if last in givens and first not in givens:
        return " ".join([*words[1:], words[0]])
    return " ".join(words)


def _best_form(forms: dict[str, list], givens: set[str]) -> str:
    """Of the spellings of one name key, the one to show: with ä/ö/å when
    some have them (an ASCII spelling is usually a degraded one), else the
    most used, preferring 'given family' order."""

    def score(name: str) -> tuple:
        natural = written_order(name, givens) == " ".join(name.split())
        return (any(ord(c) > 127 for c in name), natural, len(forms[name]), name)

    return written_order(max(forms, key=score), givens)


def link_council_ballots(db: Connection, parties: PartyBook) -> dict[str, int]:
    """Give every council ballot its person, by name within the organisation."""
    # One row per unlinked roster member and vote that uses the roster (so
    # spellings and parties weigh by how often they were voted under, as
    # when each ballot was a row), in the order the votes were taken.
    rows = db.execute(
        "SELECT rm.roster_id, rm.position, rm.name, rm.party, o.id, o.slug FROM roster_member rm"
        " JOIN vote v ON v.roster_id = rm.roster_id"
        " JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN body bo ON bo.id = m.body_id"
        " JOIN organisation o ON o.id = bo.organisation_id"
        " WHERE rm.person_id IS NULL AND rm.person_external_id IS NULL"
        " AND v.status <> 'rejected'"
        " ORDER BY o.id, m.held_on, v.id, rm.position"
    ).fetchall()
    # organisation -> name key -> spelling -> [((roster id, position), party)]
    by_org: dict[tuple[int, str], dict[str, dict[str, list]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(list))
    )
    for roster_id, position, name, party, org_id, slug in rows:
        if not name_key(name):  # "-": no person to find or make
            continue
        by_org[(org_id, slug)][name_key(name)][name].append(((roster_id, position), party))
    givens = known_given_names(db) if by_org else set()
    counts: dict[str, int] = defaultdict(int)
    for (org_id, slug), keys in by_org.items():
        scope = load_scope(db, org_id, slug)
        # Longer names first, so "Matti Juhani Virtanen" exists before a bare "Virtanen".
        for key in sorted(keys, key=lambda k: (-len(k.split()), k)):
            forms = keys[key]
            ballots = [b for f in forms.values() for b in f]
            shown = _best_form(forms, givens)
            found = scope.match(shown)
            known = find_by_identifier(db, f"ballot:{slug}", key)
            if found:
                pid, how = found
            elif known is not None:  # two people share the name; keep the one first seen with it
                pid, how = known, "exact"
            else:
                given, family = split_written_name(shown)
                party = next((p for _, p in reversed(ballots) if p), None)
                pid = create_person(
                    db,
                    (f"ballot:{slug}", key),
                    family_name=family,
                    given_names=given,
                    source="ballot",
                )
                how = "new"
                counts["people_created"] += 1
            add_names(db, pid, [(f, "written") for f in forms])
            family = db.execute("SELECT family_name FROM person WHERE id = ?", (pid,)).fetchone()[0]
            scope.add(pid, family, key)
            db.executemany(
                "UPDATE roster_member SET person_id = ?, match = ?"
                " WHERE roster_id = ? AND position = ?",
                sorted({(pid, how, *member) for member, _ in ballots}),
            )
            counts["ballots_linked"] += len(ballots)
            counts[f"match_{how}"] += len(ballots)
    return dict(counts)


def learn_picked_names(db: Connection) -> dict[str, int]:
    """Names as printed for voters that vote extraction picked from the
    reference roster (match 'roster'), so a later ballot that was not picked
    still finds the person by name."""
    rows = db.execute(
        "SELECT DISTINCT person_id, name FROM roster_member"
        " WHERE match = 'roster' AND person_id IS NOT NULL"
    ).fetchall()
    for pid, name in rows:
        add_names(db, pid, [(name, "written")])
    n = db.execute("SELECT COUNT(*) FROM roster_member WHERE match = 'roster'").fetchone()[0]
    return {"voters_picked": n} if n else {}


# --- seats and parties from ballots ----------------------------------------------------


def derive_from_ballots(db: Connection, parties: PartyBook) -> dict[str, int]:
    """Rebuild the ``ballots`` rows of membership and party_membership.

    People with an Eduskunta roster entry keep its parliament seats and party
    history; ballots only add bodies the roster does not cover.

    A seat is current when the person voted in the body's latest named vote
    and that vote falls in the sitting term. A board whose last named vote
    was in the previous term has no current members from ballots: its
    voters then were the old board, not the one sitting now."""
    from .elections import TERM_STARTS as county_term
    from .kuntavaalit_import import TERM_STARTS as municipal_term

    term_starts = {"county": county_term, "municipality": municipal_term}
    db.execute("DELETE FROM membership WHERE source = 'ballots'")
    db.execute("DELETE FROM party_membership WHERE source = 'ballots'")
    roster_parliament = {
        r[0]
        for r in db.execute(
            "SELECT DISTINCT person_id FROM membership"
            " WHERE source = 'eduskunta' AND organisation_kind = 'parliament'"
        )
    }
    roster_party = {
        r[0]
        for r in db.execute(
            "SELECT DISTINCT person_id FROM party_membership WHERE source = 'eduskunta'"
        )
    }
    # Council seats from election results (pipeline/elections.py) carry the
    # party; ballots add no second seat in the same body.
    elected = {
        (r[0], r[1], r[2])
        for r in db.execute(
            "SELECT person_id, organisation_id, body_fi FROM membership WHERE source = 'election'"
        )
    }
    last_vote = {
        r[0]: r[1]
        for r in db.execute(
            "SELECT m.body_id, MAX(m.held_on) FROM meeting m"
            " JOIN agenda_item ai ON ai.meeting_id = m.id"
            " JOIN vote v ON v.agenda_item_id = ai.id"
            " WHERE v.status <> 'rejected' GROUP BY m.body_id"
        )
    }
    seats = db.execute(
        "SELECT b.person_id, bo.id, o.id, o.kind, o.name_fi, o.name_sv, bo.name_fi, bo.name_sv,"
        " MIN(m.held_on), MAX(m.held_on)"
        " FROM ballot b JOIN vote v ON v.id = b.vote_id"
        " JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN body bo ON bo.id = m.body_id"
        " JOIN organisation o ON o.id = bo.organisation_id"
        " WHERE b.person_id IS NOT NULL AND v.status <> 'rejected'"
        " GROUP BY b.person_id, bo.id, o.id, o.kind, o.name_fi, o.name_sv, bo.name_fi, bo.name_sv"
    ).fetchall()
    # The party a person last voted under, per body and overall.
    spans = db.execute(
        "SELECT b.person_id, m.body_id, b.party, MIN(m.held_on), MAX(m.held_on)"
        " FROM ballot b JOIN vote v ON v.id = b.vote_id"
        " JOIN agenda_item ai ON ai.id = v.agenda_item_id"
        " JOIN meeting m ON m.id = ai.meeting_id"
        " WHERE b.person_id IS NOT NULL AND b.party IS NOT NULL AND v.status <> 'rejected'"
        " GROUP BY b.person_id, m.body_id, b.party"
    ).fetchall()
    body_party: dict[tuple[int, int], tuple[str, int | None]] = {}
    person_spans: dict[int, dict[int, list[str]]] = defaultdict(dict)
    for person_id, body_id, party, first, last in spans:
        party_id = parties.resolve(party)
        if party_id is None:
            continue
        key = (person_id, body_id)
        if key not in body_party or last > body_party[key][0]:
            body_party[key] = (last, party_id)
        span = person_spans[person_id].get(party_id)
        if span is None:
            person_spans[person_id][party_id] = [first, last]
        else:
            span[0], span[1] = min(span[0], first), max(span[1], last)

    n_seats = 0
    for person_id, body_id, org_id, kind, org_fi, org_sv, body_fi, body_sv, first, last in seats:
        if kind == "parliament" and person_id in roster_parliament:
            continue
        if (person_id, org_id, body_fi) in elected:
            continue
        party_id = body_party.get((person_id, body_id), (None, None))[1]
        db.execute(
            "INSERT INTO membership (person_id, organisation_id, organisation_kind,"
            " organisation_fi, organisation_sv, body_fi, body_sv, role, party_id, starts_on,"
            " ends_on, source)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, 'member', ?, ?, ?, 'ballots')",
            (
                person_id,
                org_id,
                kind,
                org_fi,
                org_sv,
                body_fi,
                body_sv,
                party_id,
                first,
                None
                if last >= last_vote.get(body_id, last) and last >= term_starts.get(kind, last)
                else last,
            ),
        )
        n_seats += 1

    n_parties = 0
    for person_id, by_party in person_spans.items():
        if person_id in roster_party:
            continue
        ordered = sorted(by_party.items(), key=lambda kv: (kv[1][1], kv[1][0]))
        for i, (party_id, (first, last)) in enumerate(ordered):
            current = i == len(ordered) - 1
            db.execute(
                "INSERT INTO party_membership (person_id, party_id, starts_on, ends_on, source)"
                " VALUES (?, ?, ?, ?, 'ballots')",
                (person_id, party_id, first, None if current else last),
            )
            n_parties += 1
    return {"seats": n_seats, "party_spans": n_parties}


# --- merging and people.yaml -----------------------------------------------------------


def merge_people(db: Connection, keep: int, drop: int) -> None:
    """Fold person ``drop`` into ``keep``: ballots, names, identifiers, links,
    seats and party history move; ``drop`` is deleted. Does not commit."""
    if keep == drop:
        return
    db.execute("UPDATE roster_member SET person_id = ? WHERE person_id = ?", (keep, drop))
    db.execute(
        "INSERT INTO person_name (person_id, name_key, name, kind)"
        " SELECT ?, name_key, name, kind FROM person_name WHERE person_id = ?"
        " ON CONFLICT(person_id, name_key) DO NOTHING",
        (keep, drop),
    )
    db.execute("UPDATE person_identifier SET person_id = ? WHERE person_id = ?", (keep, drop))
    db.execute(
        "INSERT INTO person_link (person_id, kind, url, label, source, checked_on)"
        " SELECT ?, kind, url, label, source, checked_on FROM person_link WHERE person_id = ?"
        " ON CONFLICT(person_id, url) DO NOTHING",
        (keep, drop),
    )
    for table in ("membership", "party_membership"):
        db.execute(f"UPDATE {table} SET person_id = ? WHERE person_id = ?", (keep, drop))
    slugs = db.execute(
        "SELECT (SELECT slug FROM person WHERE id = ?), (SELECT slug FROM person WHERE id = ?)",
        (keep, drop),
    ).fetchone()
    for table in ("person_name", "person_link"):
        db.execute(f"DELETE FROM {table} WHERE person_id = ?", (drop,))
    db.execute("DELETE FROM person WHERE id = ?", (drop,))
    # The kept person takes the plainer slug ("matti-virtanen" over
    # "matti-virtanen-0b716388"), so the page keeps the address people know.
    if slugs[1] and slugs[0].startswith(slugs[1] + "-"):
        db.execute("UPDATE person SET slug = ? WHERE id = ?", (slugs[1], keep))
    # The address that went away redirects to the page that stays (site build: _redirects).
    for old in slugs:
        add_identifier(db, keep, "slug", old)
    db.execute(
        "DELETE FROM person_identifier WHERE scheme = 'slug' AND person_id = ?"
        " AND value = (SELECT slug FROM person WHERE id = ?)",
        (keep, keep),
    )


def _identity(text: str) -> tuple[str, str]:
    """'eduskunta:1093' -> ('eduskunta', '1093'); 'ballot:pirha:Matti Virtanen'
    -> ('ballot:pirha', 'matti virtanen'); 'kuntavaalit-2025:858:12' ->
    ('kuntavaalit-2025', '858:12')."""
    text = str(text)
    if text.startswith("ballot:"):
        scheme, _, value = text.rpartition(":")
        return scheme, name_key(value)
    # 'kuntavaalit-2025:858:12': the value holds the colon.
    scheme, _, value = text.partition(":")
    if not value:
        raise ValueError(f"identity {text!r} needs a scheme, e.g. eduskunta:1093")
    return scheme, value.strip()


def find_person(db: Connection, ref: str) -> int | None:
    """A person by uuid, slug or identity ('eduskunta:1093')."""
    row = db.execute("SELECT id FROM person WHERE uuid = ? OR slug = ?", (ref, ref)).fetchone()
    if row:
        return row[0]
    if ":" in ref:
        return find_by_identifier(db, *_identity(ref))
    return None


def _remember_addresses(db: Connection, pid: int, others: list[str]) -> None:
    """Record the addresses the people joined by a same_as entry may have had
    (name, or name plus the first 8 characters of a uuid), for merges made
    before merge_people kept them; the site redirects them here. An address
    that never existed only adds a redirect nobody follows."""
    slug, uid, display = db.execute(
        "SELECT slug, uuid, display_name FROM person WHERE id = ?", (pid,)
    ).fetchone()
    base = slugify(display)
    uuids = [uid]
    for ref in others:
        try:
            scheme, value = _identity(ref)
        except ValueError:
            continue
        uuids.append(person_uuid(f"{scheme}:{value}"))
    for old in [base, *(f"{base}-{u[:8]}" for u in uuids)]:
        if old != slug and not db.execute("SELECT 1 FROM person WHERE slug = ?", (old,)).fetchone():
            add_identifier(db, pid, "slug", old)


def rename(db: Connection, pid: int, name: str) -> bool:
    """Give a person their full name ('Tiina Thure-Toivainen' for someone the
    minutes printed as 'Thure-Toivanen'): the last word is the family name,
    the first given name the calling name. The page moves to the new address
    and the old one redirects. People from the Eduskunta roster keep the
    roster's name. Returns whether anything changed. Does not commit."""
    row = db.execute(
        "SELECT slug, uuid, display_name, source FROM person WHERE id = ?", (pid,)
    ).fetchone()
    given, family = split_written_name(name)
    display = " ".join(p for p in (given, family) if p)
    if row is None or row[3] == "eduskunta" or row[2] == display:
        return False
    slug, uid = row[0], row[1]
    calling = given.split()[0] if given else None
    db.execute(
        "UPDATE person SET given_names = ?, calling_name = ?, family_name = ?, display_name = ?,"
        " sort_key = ?, updated_at = ? WHERE id = ?",
        (given, calling, family, display, fold(f"{family} {calling or ''}"), _now(), pid),
    )
    add_names(db, pid, [(display, "manual")])
    new = slugify(display)
    mine = db.execute(
        "SELECT 1 FROM person_identifier WHERE scheme = 'slug' AND value = ? AND person_id = ?",
        (new, pid),
    ).fetchone()
    if not mine:
        new = _free_slug(db, display, uid)
    if new != slug:
        db.execute("UPDATE person SET slug = ? WHERE id = ?", (new, pid))
        db.execute("DELETE FROM person_identifier WHERE scheme = 'slug' AND value = ?", (new,))
        add_identifier(db, pid, "slug", slug)
    return True


def complete_name(db: Connection, pid: int, full_name: str) -> bool:
    """Give a person made from minutes that printed no given name ('Blum',
    'af Hällström') the full name from an election file. Does not commit."""
    row = db.execute("SELECT display_name, source FROM person WHERE id = ?", (pid,)).fetchone()
    if row is None or row[1] != "ballot" or split_written_name(row[0])[0] is not None:
        return False
    return rename(db, pid, full_name)


def ballots_between(
    db: Connection, pid: int, first: str | None = None, last: str | None = None
) -> list[tuple[int, int]]:
    """(roster id, position) of the council ballots of ``pid`` whose every
    vote was taken from ``first`` to ``last`` (ISO days, inclusive; None is
    open). Votes with the same voters share a roster, so a roster used on
    both sides of ``first`` belongs to neither."""
    rows = db.execute(
        "SELECT rm.roster_id, rm.position, MIN(m.held_on), MAX(m.held_on) FROM roster_member rm"
        " JOIN vote v ON v.roster_id = rm.roster_id"
        " JOIN agenda_item ai ON ai.id = v.agenda_item_id JOIN meeting m ON m.id = ai.meeting_id"
        " WHERE rm.person_id = ? AND rm.person_external_id IS NULL"
        " GROUP BY rm.roster_id, rm.position",
        (pid,),
    ).fetchall()
    return sorted(
        (r[0], r[1])
        for r in rows
        if (first is None or r[2] >= first) and (last is None or r[3] <= last)
    )


def move_ballots(db: Connection, ballots: Iterable[tuple[int, int]], pid: int) -> None:
    """Give ``ballots`` ((roster id, position)) to ``pid``; a person left
    with none is removed by ``drop_unused``. Does not commit."""
    db.executemany(
        "UPDATE roster_member SET person_id = ?, match = 'family'"
        " WHERE roster_id = ? AND position = ?",
        [(pid, r, p) for r, p in ballots],
    )


def apply_overrides(db: Connection, path: Path = PEOPLE_YAML) -> dict[str, int]:
    """people.yaml: join identities (same_as), set the name, add aliases,
    identifiers, links."""
    if not path.exists():
        return {}
    config = yaml.safe_load(path.read_text()) or {}
    counts: dict[str, int] = defaultdict(int)
    for entry in config.get("people") or []:
        ref = str(entry.get("person", ""))
        pid = find_person(db, ref)
        if pid is None:
            log.info("people.yaml: %s is not in the database yet", ref)
            counts["not_found"] += 1
            continue
        for other in entry.get("same_as") or []:
            oid = find_person(db, str(other))
            if oid is not None and oid != pid:
                merge_people(db, pid, oid)
                counts["merged"] += 1
        if entry.get("same_as"):
            _remember_addresses(db, pid, [str(o) for o in entry["same_as"]])
        if entry.get("name") and rename(db, pid, str(entry["name"])):
            counts["renamed"] += 1
        add_names(db, pid, [(a, "manual") for a in entry.get("aliases") or []])
        for scheme, value in (entry.get("identifiers") or {}).items():
            add_identifier(db, pid, scheme, str(value))
        for link in entry.get("links") or []:
            db.execute(
                "INSERT INTO person_link (person_id, kind, url, label, source, checked_on)"
                " VALUES (?, ?, ?, ?, 'manual', ?) ON CONFLICT(person_id, url) DO UPDATE"
                " SET kind=excluded.kind, label=excluded.label, checked_on=excluded.checked_on",
                (pid, link["kind"], link["url"], link.get("label"), link.get("checked_on")),
            )
        counts["applied"] += 1
    return dict(counts)


def clean_role_names(db: Connection) -> dict[str, int]:
    """Take a printed role out of stored council ballot names ("puheenjohtaja
    Laiho" -> "Laiho", see ``votes.clean_ballot_name``) and unlink those
    ballots, so linking finds or makes the right person. Votes stored before
    names were cleaned at extraction need this once; afterwards it finds
    nothing. A cleaned name that another ballot of the same vote already has
    is left as it is (the vote is flagged for its duplicate anyway)."""
    rows = db.execute(
        "SELECT roster_id, position, name FROM roster_member WHERE person_external_id IS NULL"
    ).fetchall()
    fixed = 0
    for roster_id, position, name in rows:
        clean = clean_ballot_name(name)
        if clean == name:
            continue
        taken = db.execute(
            "SELECT 1 FROM roster_member WHERE roster_id = ? AND name = ?", (roster_id, clean)
        ).fetchone()
        if taken:
            continue
        db.execute(
            "UPDATE roster_member SET name = ?, person_id = NULL, match = NULL"
            " WHERE roster_id = ? AND position = ?",
            (clean, roster_id, position),
        )
        fixed += 1
    # A person made from such a name would take the cleaned ballots back by
    # family name; unlink it so drop_unused removes it and linking starts over.
    for pid, shown in db.execute(
        "SELECT id, display_name FROM person WHERE source = 'ballot'"
    ).fetchall():
        if clean_ballot_name(shown) != shown:
            db.execute(
                "UPDATE roster_member SET person_id = NULL, match = NULL WHERE person_id = ?",
                (pid,),
            )
            db.execute("DELETE FROM person_name WHERE person_id = ?", (pid,))
            db.execute("DELETE FROM person_identifier WHERE person_id = ?", (pid,))
    return {"ballot_names_cleaned": fixed} if fixed else {}


_TALLY_PROBLEM = ("count_mismatch:", "empty_name")


def drop_nameless_ballots(db: Connection) -> dict[str, int]:
    """Take out council ballots whose printed name has no letters ("-", which
    CloudNC prints under an empty choice group) and recheck the counts of
    their votes. Votes stored before extraction skipped such names need this
    once; afterwards it finds nothing. The person made from "-" is then
    unused and ``drop_unused`` deletes it. Does not commit."""
    bad = sorted(
        {
            r[0]
            for r in db.execute(
                "SELECT roster_id, name FROM roster_member WHERE person_external_id IS NULL"
            ).fetchall()
            if not is_name(r[1])
        }
    )
    if not bad:
        return {}
    marks = ",".join("?" * len(bad))
    votes = db.execute(f"SELECT id FROM vote WHERE roster_id IN ({marks})", bad).fetchall()
    fixed = 0
    for (vote_id,) in votes:
        ballots = db.execute(
            "SELECT name, party, person_external_id, choice, person_id, match FROM ballot"
            " WHERE vote_id = ? ORDER BY position",
            (vote_id,),
        ).fetchall()
        # A person picked at extraction is part of the roster; one linked by
        # name is linked again by link_council_ballots.
        kept = [
            (b[0], b[1], b[2], b[3], b[4] if b[5] == "roster" else None)
            for b in ballots
            if is_name(b[0])
        ]
        if len(kept) == len(ballots):
            continue
        rosters.save_ballots(db, vote_id, kept)
        fixed += 1
        status, raw, *stated = db.execute(
            "SELECT status, problems, stated_yes, stated_no, stated_blank, stated_absent"
            " FROM vote WHERE id = ?",
            (vote_id,),
        ).fetchone()
        problems = [p for p in json.loads(raw or "[]") if not p.startswith(_TALLY_PROBLEM)]
        if kept:
            tally = dict.fromkeys(rosters.CHOICES, 0)
            for b in kept:
                tally[b[3]] += 1
            problems += [
                f"count_mismatch: {c} stated {n}, ballots tally {tally[c]}"
                for c, n in zip(rosters.CHOICES, stated, strict=True)
                if n is not None and n != tally[c]
            ]
        if status == "needs_review" and not problems:
            status = "valid"
        db.execute(
            "UPDATE vote SET status = ?, problems = ? WHERE id = ?",
            (status, json.dumps(problems, ensure_ascii=False), vote_id),
        )
    if not fixed:
        return {}
    pruned = rosters.prune(db)
    return {"nameless_ballots_votes": fixed, "rosters_pruned": pruned}


def drop_unused(db: Connection) -> dict[str, int]:
    """Delete people first seen in minutes (source 'ballot') that no ballot
    points to any more, e.g. "puheenjohtaja Laiho" after the role was taken
    out of the ballot name and the ballot linked to Laiho. People from the
    Eduskunta roster or people.yaml stay."""
    ids = [
        r[0]
        for r in db.execute(
            "SELECT p.id FROM person p WHERE p.source = 'ballot'"
            " AND NOT EXISTS (SELECT 1 FROM roster_member rm WHERE rm.person_id = p.id)"
        ).fetchall()
    ]
    for pid in ids:
        for table in (
            "person_name", "person_identifier", "membership", "party_membership", "person_link"
        ):  # fmt: skip
            db.execute(f"DELETE FROM {table} WHERE person_id = ?", (pid,))
        db.execute("DELETE FROM person WHERE id = ?", (pid,))
    return {"people_dropped": len(ids)} if ids else {}


def update(db: Connection) -> dict[str, int]:
    """Link every unlinked ballot to a person and rebuild what is derived
    from ballots. Offline and idempotent. Commits."""
    parties = PartyBook(db)
    stats: dict[str, int] = {}
    folded = parties.fold_unknown()
    if folded:
        stats["parties_folded"] = folded
    pruned = rosters.prune(db)
    if pruned:
        stats["rosters_pruned"] = pruned
    for part in (
        clean_role_names(db),
        drop_nameless_ballots(db),
        link_eduskunta_ballots(db, parties),
        learn_picked_names(db),
        link_council_ballots(db, parties),
        # After linking, so same_as can join a person first seen in this run.
        apply_overrides(db),
        drop_unused(db),
        derive_from_ballots(db, parties),
        parties.drop_unused(),
    ):
        for k, v in part.items():
            stats[k] = stats.get(k, 0) + v
    db.commit()
    return stats


# --- Eduskunta member roster ---------------------------------------------------------------

CONSTITUENCY_SV = {
    "helsingin vaalipiiri": "Helsingfors valkrets",
    "uudenmaan vaalipiiri": "Nylands valkrets",
    "varsinais suomen vaalipiiri": "Egentliga Finlands valkrets",
    "satakunnan vaalipiiri": "Satakunta valkrets",
    "ahvenanmaan maakunnan vaalipiiri": "Ålands valkrets",
    "ahvenanmaan vaalipiiri": "Ålands valkrets",
    "hameen vaalipiiri": "Tavastlands valkrets",
    "pirkanmaan vaalipiiri": "Birkalands valkrets",
    "kaakkois suomen vaalipiiri": "Sydöstra Finlands valkrets",
    "savo karjalan vaalipiiri": "Savolax-Karelens valkrets",
    "vaasan vaalipiiri": "Vasa valkrets",
    "keski suomen vaalipiiri": "Mellersta Finlands valkrets",
    "oulun vaalipiiri": "Uleåborgs valkrets",
    "lapin vaalipiiri": "Lapplands valkrets",
}


def role_code(text: str | None) -> str:
    word = fold(text)
    if "varapuheenjohtaja" in word:
        return "vice_chair"
    if word == "puheenjohtaja":
        return "chair"
    if word.startswith("varajasen"):
        return "deputy"
    if word in ("paaministeri", "statsminister"):
        return "prime_minister"
    if "ministeri" in word or "minister" in word:
        return "minister"
    if word == "puhemies" or word == "talman":
        return "speaker"
    return "member"


@dataclass
class Span:
    name: str | None
    starts_on: str | None
    ends_on: str | None
    code: str | None = None
    role: str | None = None
    current: bool = False
    # The same span in the Swedish and English documents, when read.
    name_sv: str | None = None
    name_en: str | None = None
    role_sv: str | None = None
    role_en: str | None = None


@dataclass
class Member:
    """One MP from MemberOfParliament (the XmlDataFi column)."""

    number: str
    family_name: str
    given_names: str | None = None
    calling_name: str | None = None
    birth_date: str | None = None
    birth_place: str | None = None
    home_municipality: str | None = None
    profession: str | None = None
    terms: list[Span] = field(default_factory=list)
    constituencies: list[Span] = field(default_factory=list)
    groups: list[Span] = field(default_factory=list)
    committees: list[Span] = field(default_factory=list)
    government: list[Span] = field(default_factory=list)
    emails: list[str] = field(default_factory=list)
    urls: list[str] = field(default_factory=list)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _child_text(el: ET.Element, *names: str) -> str | None:
    for child in el:
        if _local(child.tag) in names and child.text and child.text.strip():
            return child.text.strip()
    return None


def _find(root: ET.Element, *names: str) -> Iterator[ET.Element]:
    for el in root.iter():
        if _local(el.tag) in names:
            yield el


def _first_text(root: ET.Element, *names: str) -> str | None:
    for el in _find(root, *names):
        if el.text and el.text.strip():
            return el.text.strip()
    return None


def _spans(el: ET.Element, name: str | None, **extra) -> list[Span]:
    """Date ranges of an element: its own AlkuPvm/LoppuPvm, or one per
    Jasenyys child."""
    own = Span(name, iso_date(_child_text(el, "AlkuPvm")), iso_date(_child_text(el, "LoppuPvm")))
    jas = [j for j in el if _local(j.tag) == "Jasenyys"]
    if not jas:
        return [Span(**{**own.__dict__, **extra})]
    out = []
    for j in jas:
        out.append(
            Span(
                name,
                iso_date(_child_text(j, "AlkuPvm")) or own.starts_on,
                iso_date(_child_text(j, "LoppuPvm")),
                role=_child_text(j, "Rooli"),
                **{k: v for k, v in extra.items() if k != "role"},
            )
        )
    return out


def _span_of(spans: list[Span]) -> Span:
    """One span from the first start to the last end of ``spans``; open
    (no end) while any of them is, and wholly unknown with none."""
    starts = [s.starts_on for s in spans if s.starts_on]
    ends = [s.ends_on for s in spans if s.ends_on]
    still = any(s.ends_on is None for s in spans)
    return Span(None, min(starts) if starts else None, None if still or not ends else max(ends))


EMAIL = re.compile(r"^[\w.+-]+@[\w-]+(\.[\w-]+)+$")


def parse_member_xml(xml: str) -> Member | None:
    """The fields Vahti uses from a MemberOfParliament XmlDataFi document.

    Read by element name wherever it sits, so a changed nesting does not
    break the import; a missing element leaves its field empty."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        log.warning("Unreadable member XML: %s", exc)
        return None
    number = _first_text(root, "HenkiloNro")
    family = _first_text(root, "Sukunimi")
    if not number or not family:
        return None
    m = Member(
        number=number,
        family_name=family,
        given_names=_first_text(root, "Etunimet", "Etunimi"),
        calling_name=_first_text(root, "KutsumaNimi", "Kutsumanimi"),
        birth_date=iso_date(_first_text(root, "SyntymaPvm")),
        birth_place=_first_text(root, "SyntymaPaikka"),
        home_municipality=_first_text(root, "Kotikunta"),
        profession=_first_text(root, "Ammatti"),
    )
    for el in _find(root, "Edustajatoimi"):
        m.terms += _spans(el, None)
    for el in _find(root, "NykyinenVaalipiiri", "VaaliPiiri", "Vaalipiiri"):
        name = _child_text(el, "Nimi")
        if name:
            m.constituencies += _spans(
                el,
                name,
                code=_child_text(el, "Tunnus"),
                current=_local(el.tag) == "NykyinenVaalipiiri",
            )
    for el in _find(root, "NykyinenEduskuntaryhma", "Eduskuntaryhma"):
        name = _child_text(el, "Nimi")
        if name:
            m.groups += _spans(
                el,
                name,
                code=_child_text(el, "Tunnus"),
                current=_local(el.tag) == "NykyinenEduskuntaryhma",
            )
    for el in _find(root, "Toimielin"):
        name = _child_text(el, "Nimi")
        if name:
            m.committees += _spans(el, name)
    for el in _find(root, "Jasenyys"):
        title = _child_text(el, "Ministeriys")
        if title:
            m.government.append(
                Span(
                    _child_text(el, "Nimi"),
                    iso_date(_child_text(el, "AlkuPvm")),
                    iso_date(_child_text(el, "LoppuPvm")),
                    role=title,
                )
            )
    for el in root.iter():
        text = (el.text or "").strip()
        if EMAIL.match(text) and text not in m.emails:
            m.emails.append(text)
        elif re.match(r"^https?://\S+$", text) and text not in m.urls:
            m.urls.append(text)
    # A current span with no end and the current-marker; fill missing current flags.
    for spans in (m.constituencies, m.groups):
        for s in spans:
            s.current = s.current and s.ends_on is None
    return m


def link_kind(url: str) -> str:
    host = re.sub(r"^https?://(www\.)?", "", url).split("/", 1)[0].lower()
    if "wikipedia.org" in host:
        return "wikipedia"
    social = (
        "facebook.",
        "twitter.",
        "x.com",
        "instagram.",
        "linkedin.",
        "tiktok.",
        "bsky.",
        "threads.",
        "youtube.",
        "mastodon",
    )
    if any(s in host for s in social):
        return "social"
    if host.endswith("eduskunta.fi"):
        return "official"
    return "website"


def _overlaps(span: Span, on: str | None) -> bool:
    if on is None:
        return span.ends_on is None
    return (span.starts_on or "") <= on and (span.ends_on is None or on <= span.ends_on)


def save_member(db: Connection, m: Member, parties: PartyBook, today: str | None = None) -> int:
    """Insert or update one MP and replace their Eduskunta-sourced rows."""
    today = today or dt.date.today().isoformat()
    pid = find_by_identifier(db, "eduskunta", m.number)
    group_party = [
        (g, parties.resolve_group(g.code, g.name, g.name_sv, g.name_en)) for g in m.groups
    ]
    current_party = next(
        (
            p
            for g, p in sorted(group_party, key=lambda gp: gp[0].starts_on or "", reverse=True)
            if p and (g.current or g.ends_on is None)
        ),
        None,
    )
    if pid is None:
        pid = create_person(
            db,
            ("eduskunta", m.number),
            family_name=m.family_name,
            given_names=m.given_names,
            calling_name=m.calling_name,
            source="eduskunta",
        )
    calling = m.calling_name or (m.given_names or "").split(" ")[0] or None
    display = " ".join(p for p in (calling, m.family_name) if p)
    db.execute(
        "UPDATE person SET given_names = ?, calling_name = ?, family_name = ?, display_name = ?,"
        " sort_key = ?, birth_date = ?, birth_place = ?, home_municipality = ?, profession = ?,"
        " source = 'eduskunta', updated_at = ? WHERE id = ?",
        (
            m.given_names,
            calling,
            m.family_name,
            display,
            fold(f"{m.family_name} {calling or ''}"),
            m.birth_date,
            m.birth_place,
            m.home_municipality,
            m.profession,
            _now(),
            pid,
        ),
    )
    add_names(db, pid, name_variants(m.given_names, calling, m.family_name))

    for table in ("membership", "party_membership", "person_link"):
        db.execute(f"DELETE FROM {table} WHERE person_id = ? AND source = 'eduskunta'", (pid,))
    for g, party_id in group_party:
        if party_id:
            db.execute(
                "INSERT INTO party_membership (person_id, party_id, group_name, group_name_sv,"
                " group_name_en, starts_on, ends_on, source)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, 'eduskunta')",
                (pid, party_id, g.name, g.name_sv, g.name_en, g.starts_on, g.ends_on),
            )

    def party_on(day: str | None) -> int | None:
        for g, p in group_party:
            if p and _overlaps(g, day):
                return p
        return current_party if day is None else None

    org = db.execute(
        "SELECT id, name_fi, name_sv FROM organisation WHERE slug = 'eduskunta'"
    ).fetchone()
    org_id, org_fi, org_sv = (org[0], org[1], org[2]) if org else (None, "Eduskunta", "Riksdagen")

    def insert(kind, org_id, o_fi, o_sv, b_fi, b_sv, role, title, district, party, start, end):
        db.execute(
            "INSERT INTO membership (person_id, organisation_id, organisation_kind,"
            " organisation_fi, organisation_sv, body_fi, body_sv, role, title, constituency_fi,"
            " constituency_sv,"
            " party_id, starts_on, ends_on, source)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'eduskunta')",
            (
                pid,
                org_id,
                kind,
                o_fi,
                o_sv,
                b_fi,
                b_sv,
                role,
                title,
                district,
                CONSTITUENCY_SV.get(fold(district)) if district else None,
                party,
                start,
                end,
            ),
        )

    # A member whose document lists no term: the seat spans their constituency
    # and group memberships, so it still has dates where the source has any.
    terms = m.terms or [_span_of(m.constituencies + m.groups)]
    for t in terms:
        on = t.starts_on if t.ends_on else None
        district = next((c.name for c in m.constituencies if _overlaps(c, on)), None)
        if district is None and t.ends_on is None:
            district = next((c.name for c in m.constituencies if c.current), None)
        insert(
            "parliament",
            org_id,
            org_fi,
            org_sv,
            "Eduskunta",
            "Riksdagen",
            "member",
            None,
            district,
            party_on(on),
            t.starts_on,
            t.ends_on,
        )
    for c in m.committees:
        if not (c.name or c.name_sv or c.name_en):
            continue
        insert(
            "parliament",
            org_id,
            org_fi,
            org_sv,
            c.name or c.name_sv or c.name_en,
            c.name_sv,
            role_code(c.role),
            c.role,
            None,
            party_on(c.starts_on if c.ends_on else None),
            c.starts_on,
            c.ends_on,
        )
    for g in m.government:
        insert(
            "government",
            None,
            "Valtioneuvosto",
            "Statsrådet",
            g.role or g.role_sv or g.role_en or "Valtioneuvosto",
            g.role_sv,
            role_code(g.role or g.role_sv or g.role_en),
            g.name,
            None,
            party_on(g.starts_on if g.ends_on else None),
            g.starts_on,
            g.ends_on,
        )

    profile = f"{EDUSKUNTA_WEB}/kansanedustajat-ja-toimielimet/kansanedustajat/{m.number}"
    links = [(profile, "official", "eduskunta.fi")]
    links += [(f"mailto:{e}", "email", e) for e in m.emails]
    links += [(u, link_kind(u), re.sub(r"^https?://(www\.)?", "", u).rstrip("/")) for u in m.urls]
    for url, kind, label in links:
        db.execute(
            "INSERT INTO person_link (person_id, kind, url, label, source, checked_on)"
            " VALUES (?, ?, ?, ?, 'eduskunta', ?) ON CONFLICT(person_id, url) DO NOTHING",
            (pid, kind, url, label, today),
        )
    return pid


def member_rows(client, base_url: str = EDUSKUNTA_API, per_page: int = 100) -> Iterator[dict]:
    """Every MemberOfParliament row (current and former MPs)."""
    page = 0
    while True:
        query = urlencode({"perPage": per_page, "page": page})
        payload = client.get(f"{base_url}/api/v1/tables/MemberOfParliament/rows?{query}").json()
        cols = payload.get("columnNames") or []
        for r in payload.get("rowData") or []:
            yield dict(zip(cols, r, strict=False))
        if not payload.get("hasMore"):
            return
        page += 1


LANGUAGE_MARKERS = {
    "fi": ("eduskuntaryhma", "vaalipiiri", "valiokunta"),
    "sv": ("riksdagsgrupp", "valkrets", "utskott"),
    "en": ("parliamentary group", "electoral district", "committee", "constituency"),
}


def xml_language(member: Member) -> str | None:
    """'fi', 'sv' or 'en' from the words in a member's group, constituency
    and committee names; None when they say nothing."""
    text = " ".join(
        fold(s.name) for s in (*member.groups, *member.constituencies, *member.committees) if s.name
    )
    scores = {lang: sum(text.count(w) for w in words) for lang, words in LANGUAGE_MARKERS.items()}
    best = max(scores, key=lambda lang: scores[lang])
    return best if scores[best] > 0 else None


def _align(base: list[Span], other: list[Span], lang: str) -> None:
    """Copy names from the same spans in another language's document: the
    documents list them in the same order."""
    if len(base) != len(other):
        return
    for b, o in zip(base, other, strict=True):
        setattr(b, f"name_{lang}", o.name)
        setattr(b, f"role_{lang}", o.role)


def member_from_row(row: dict) -> Member | None:
    """A Member from a MemberOfParliament row: the XML documents when
    readable (Finnish first, with Swedish and English names alongside),
    else the plain columns (personId, firstname, lastname, party).

    Each document's language is read from its words rather than trusted
    from the column name, so a Finnish name is never taken from an English
    document. Names only found in another language leave the Finnish one
    empty."""
    columns = {str(k).lower(): v for k, v in row.items()}
    parsed: dict[str, Member] = {}
    for column in ("xmldatafi", "xmldata", "xmldatasv", "xmldataen"):
        xml = columns.get(column)
        member = parse_member_xml(xml) if xml else None
        if member is None:
            continue
        lang = xml_language(member) or {"xmldatasv": "sv", "xmldataen": "en"}.get(column, "fi")
        parsed.setdefault(lang, member)
    base = parsed.get("fi") or parsed.get("sv") or parsed.get("en")
    if base is not None:
        for lang in ("sv", "en"):
            other = parsed.get(lang)
            if other is None:
                continue
            for field_name in ("groups", "constituencies", "committees", "government"):
                _align(getattr(base, field_name), getattr(other, field_name), lang)
        if "fi" not in parsed:
            # Structure from another language; keep its names only as translations.
            lang = "sv" if base is parsed.get("sv") else "en"
            for field_name in ("groups", "constituencies", "committees", "government"):
                for s in getattr(base, field_name):
                    setattr(s, f"name_{lang}", s.name)
                    setattr(s, f"role_{lang}", s.role)
                    s.name = None
                    if field_name == "government":
                        s.role = None
        return base
    number = str(columns.get("personid") or "").strip()
    family = str(columns.get("lastname") or "").strip()
    if not number or not family:
        return None
    first = str(columns.get("firstname") or "").strip() or None
    party = str(columns.get("party") or "").strip() or None
    return Member(
        number=number,
        family_name=family,
        given_names=first,
        calling_name=first,
        # The party column's language is not known: keep it as a code only.
        groups=[Span(None, None, None, code=party, current=True)] if party else [],
    )


def import_eduskunta_members(
    client, db: Connection, *, base_url: str = EDUSKUNTA_API, only_known: bool = False
) -> dict[str, int]:
    """Fetch the MP roster and save every MP (or, with ``only_known``, only
    those who already have ballots). Commits."""
    parties = PartyBook(db)
    known = {
        r[0] for r in db.execute("SELECT value FROM person_identifier WHERE scheme = 'eduskunta'")
    }
    stats = {"members": 0, "skipped": 0, "unreadable": 0}
    for row in member_rows(client, base_url):
        member = member_from_row(row)
        if member is None:
            stats["unreadable"] += 1
            continue
        if only_known and member.number not in known:
            stats["skipped"] += 1
            continue
        save_member(db, member, parties)
        stats["members"] += 1
        if stats["members"] % 100 == 0:
            db.commit()
    db.commit()
    return stats
