"""Hand-made links between people, kept in pipeline/config/people.yaml.

Every join of two people (``same_as``) and every other name (``aliases``)
is an entry in people.yaml, so it is reviewed in a diff, has a history in
git, and comes back when the database is rebuilt: ``just people update``
applies the file after linking ballots (people.apply_overrides).

    vahti-people same <who> <other>... [--note TEXT]   one human, two or more people
    vahti-people alias <who> <name>... [--note TEXT]   another name, e.g. a maiden name
    vahti-people twins --write                          the automatic pairs (people_twins)
    vahti-people unlink <who>                           let this person's ballots link again

Entries name people by identity (``eduskunta:1093``, ``kuntavaalit-2025:858:12``,
``ballot:keusote:maija mehilainen``), which a rebuild gives the same person;
slugs can change.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from . import people
from .db import Connection

# Identities a rebuild recreates, most lasting first: an MP's number, then the
# election files, then a name in some organisation's minutes.
_SCHEME_ORDER = ("eduskunta", "aluevaalit-", "kuntavaalit-", "ballot:")


def identity_of(db: Connection, person_id: int) -> str:
    """The most lasting identity of a person, as people.yaml names them
    (falls back to the uuid)."""
    rows = db.execute(
        "SELECT scheme, value FROM person_identifier WHERE person_id = ? AND scheme <> 'slug'",
        (person_id,),
    ).fetchall()

    def rank(row: tuple[str, str]) -> tuple[int, str, str]:
        scheme = row[0]
        order = next(
            (i for i, p in enumerate(_SCHEME_ORDER) if scheme.startswith(p)), len(_SCHEME_ORDER)
        )
        return order, scheme, row[1]

    if rows:
        scheme, value = min((tuple(r) for r in rows), key=rank)
        return f"{scheme}:{value}"
    return db.execute("SELECT uuid FROM person WHERE id = ?", (person_id,)).fetchone()[0]


def resolve(db: Connection, ref: str) -> int:
    pid = people.find_person(db, ref)
    if pid is None:
        raise LookupError(f"No person {ref!r} (give a slug, uuid or identity like eduskunta:1093)")
    return pid


def _entry_yaml(entry: dict) -> str:
    text = yaml.safe_dump([entry], allow_unicode=True, sort_keys=False, width=100)
    return "".join(f"  {line}\n" for line in text.splitlines())


def append(entries: list[dict], path: Path = people.PEOPLE_YAML) -> None:
    """Add entries to the end of people.yaml, keeping its comments."""
    if not entries:
        return
    text = path.read_text(encoding="utf-8") if path.exists() else "people:\n"
    text = re.sub(r"(?m)^people:\s*\[\]\s*$", "people:", text)
    if not re.search(r"(?m)^people:", text):
        text = text.rstrip("\n") + "\n\npeople:\n"
    if not text.endswith("\n"):
        text += "\n"
    path.write_text(text + "".join(_entry_yaml(e) for e in entries), encoding="utf-8")
    yaml.safe_load(path.read_text(encoding="utf-8"))  # still valid


def same(
    db: Connection,
    who: str,
    others: list[str],
    *,
    note: str | None = None,
    path: Path = people.PEOPLE_YAML,
) -> dict:
    """Record that ``others`` are the same human as ``who`` and merge them now."""
    keep = resolve(db, who)
    drop = [resolve(db, o) for o in others]
    entry: dict = {"person": identity_of(db, keep)}
    entry["same_as"] = [identity_of(db, d) for d in drop if d != keep]
    if note:
        entry["note"] = note
    append([entry], path)
    for d in drop:
        people.merge_people(db, keep, d)
    db.commit()
    return entry


def alias(
    db: Connection,
    who: str,
    names: list[str],
    *,
    note: str | None = None,
    path: Path = people.PEOPLE_YAML,
) -> dict:
    """Record other names of a person (a maiden name, a nickname). Ballots not
    linked yet find the person by them; ballots already linked to someone else
    under that name need ``same``."""
    pid = resolve(db, who)
    entry: dict = {"person": identity_of(db, pid), "aliases": list(names)}
    if note:
        entry["note"] = note
    append([entry], path)
    people.add_names(db, pid, [(n, "manual") for n in names])
    db.commit()
    return entry


def name(
    db: Connection,
    who: str,
    full_name: str,
    *,
    note: str | None = None,
    path: Path = people.PEOPLE_YAML,
) -> dict:
    """Record a person's full name ('Tiina Thure-Toivainen') and apply it now."""
    pid = resolve(db, who)
    entry: dict = {"person": identity_of(db, pid), "name": full_name}
    if note:
        entry["note"] = note
    append([entry], path)
    people.rename(db, pid, full_name)
    db.commit()
    return entry


def unlink(db: Connection, who: str) -> dict[str, int]:
    """Undo how a person's council ballots were linked: the ballots go back to
    unlinked and the person forgets the names and identities it took from
    minutes. Run ``just people update`` next, which links them again under
    what people.yaml says now. Seats from the election files stay (run the
    election import again to redo those). Commits."""
    pid = resolve(db, who)
    ballots = db.execute(
        "UPDATE roster_member SET person_id = NULL, match = NULL"
        " WHERE person_id = ? AND person_external_id IS NULL",
        (pid,),
    ).rowcount
    identities = db.execute(
        "DELETE FROM person_identifier WHERE person_id = ? AND scheme LIKE ?", (pid, "ballot:%")
    ).rowcount
    names = db.execute(
        "DELETE FROM person_name WHERE person_id = ? AND kind = 'written'", (pid,)
    ).rowcount
    db.commit()
    return {"ballots_unlinked": ballots, "ballot_identities_dropped": identities,
            "written_names_dropped": names}  # fmt: skip
