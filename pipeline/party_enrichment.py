"""What we know about parties beyond the sources, kept in pipeline/config/party_enrichment.yaml.

Minutes and election files often name a small party or a list only by its
abbreviation ('PKPY'), so it gets a row named 'PKPY'. An entry gives it a full
name, folds another way of writing it into it, or joins two rows that are one
party. Like people.yaml, everything is an entry in a reviewed file, and
PartyBook applies the file whenever it loads, so a rebuilt database comes
back the same.

    vahti-parties list [--unnamed] [--q TEXT]       parties, members, and which lack a name
    vahti-parties show <party>                      one party: names, aliases, members
    vahti-parties name <party> <full name> [--sv TEXT] [--en TEXT] [--abbreviation TEXT]
                       [--local | --party] [--note TEXT]
    vahti-parties alias <party> <written>... [--note TEXT]
    vahti-parties same <keep> <other>... [--note TEXT]

<party> is a slug ('pkpy', 'kuopio-pkpy') or a way of writing a party that
parties.yaml or an earlier entry knows ('KOK', 'Kok.').
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import TYPE_CHECKING

import yaml

from .db import Connection

if TYPE_CHECKING:
    from .people import PartyBook

CONFIG = Path(__file__).resolve().parent / "config"
PARTY_ENRICHMENT_YAML = CONFIG / "party_enrichment.yaml"

# Every table that points at a party.
_REFERENCES = ("person", "party_membership", "membership")
_FIELDS = ("name_fi", "name_sv", "name_en", "abbreviation_fi", "abbreviation_sv")


def load(path: Path = PARTY_ENRICHMENT_YAML) -> list[dict]:
    if not path.exists():
        return []
    return list((yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("parties") or [])


def find(book: PartyBook, ref: str) -> int | None:
    """A party by slug, else by a way of writing it that the book knows."""
    from .people import party_alias

    ref = str(ref).strip()
    row = book.db.execute("SELECT id FROM party WHERE slug = ?", (ref,)).fetchone()
    if row:
        return row[0]
    return book.by_alias.get(party_alias(ref))


def merge(db: Connection, keep: int, drop: int) -> None:
    """Point everything at party ``drop`` to ``keep`` and delete ``drop``.
    Does not commit."""
    if keep == drop:
        return
    for table in _REFERENCES:
        db.execute(f"UPDATE {table} SET party_id = ? WHERE party_id = ?", (keep, drop))
    db.execute("DELETE FROM party WHERE id = ?", (drop,))


def apply(book: PartyBook, path: Path = PARTY_ENRICHMENT_YAML) -> dict[str, int]:
    """Apply party_enrichment.yaml to the database and to ``book``'s aliases.
    Idempotent; does not commit."""
    from .people import party_alias, slugify

    db = book.db
    counts: dict[str, int] = {}

    def count(key: str) -> None:
        counts[key] = counts.get(key, 0) + 1

    for entry in load(path):
        ref = str(entry.get("party", "")).strip()
        if not ref:
            continue
        pid = find(book, ref)
        if pid is None and entry.get("name_fi"):
            slug = slugify(ref)
            pid = db.execute(
                "INSERT INTO party (slug, name_fi, abbreviation_fi) VALUES (?, ?, ?)"
                " ON CONFLICT(slug) DO UPDATE SET slug = excluded.slug RETURNING id",
                (slug, entry["name_fi"], entry.get("abbreviation_fi") or ref.upper()),
            ).fetchone()[0]
            count("created")
        if pid is None:
            count("not_found")
            continue
        slug = db.execute("SELECT slug FROM party WHERE id = ?", (pid,)).fetchone()[0]
        book.known_slugs.add(slug)
        for other in entry.get("same_as") or []:
            oid = find(book, str(other))
            if oid is not None and oid != pid:
                merge(db, pid, oid)
                book.by_alias = {a: (pid if p == oid else p) for a, p in book.by_alias.items()}
                count("merged")
            book.by_alias[party_alias(str(other))] = pid
        sets = {k: entry[k] for k in _FIELDS if entry.get(k)}
        if entry.get("kind") in ("party", "local"):
            sets["kind"] = entry["kind"]
        if sets:
            db.execute(
                "UPDATE party SET " + ", ".join(f"{k} = ?" for k in sets) + " WHERE id = ?",
                (*sets.values(), pid),
            )
        for alias in entry.get("aliases") or []:
            book.by_alias[party_alias(str(alias))] = pid
        book.by_alias[party_alias(slug)] = pid
        count("applied")
    return counts


# --- writing entries ------------------------------------------------------------------


def _entry_yaml(entry: dict) -> str:
    text = yaml.safe_dump([entry], allow_unicode=True, sort_keys=False, width=100)
    return "".join(f"  {line}\n" for line in text.splitlines())


def append(entries: list[dict], path: Path = PARTY_ENRICHMENT_YAML) -> None:
    """Add entries to the end of party_enrichment.yaml, keeping its comments."""
    if not entries:
        return
    text = path.read_text(encoding="utf-8") if path.exists() else "parties:\n"
    text = re.sub(r"(?m)^parties:\s*\[\]\s*$", "parties:", text)
    if not re.search(r"(?m)^parties:", text):
        text = text.rstrip("\n") + "\n\nparties:\n"
    if not text.endswith("\n"):
        text += "\n"
    path.write_text(text + "".join(_entry_yaml(e) for e in entries), encoding="utf-8")
    yaml.safe_load(path.read_text(encoding="utf-8"))


def _resolve(book: PartyBook, ref: str) -> tuple[int, str]:
    pid = find(book, ref)
    if pid is None:
        raise LookupError(f"No party {ref!r} (give a slug from just parties, or an abbreviation)")
    slug = book.db.execute("SELECT slug FROM party WHERE id = ?", (pid,)).fetchone()[0]
    return pid, slug


def _record(book: PartyBook, entry: dict, note: str | None, path: Path) -> dict:
    if note:
        entry["note"] = note
    append([entry], path)
    apply(book, path)
    book.db.commit()
    return entry


def name(
    book: PartyBook,
    ref: str,
    full_name: str,
    *,
    sv: str | None = None,
    en: str | None = None,
    abbreviation: str | None = None,
    kind: str | None = None,
    note: str | None = None,
    path: Path = PARTY_ENRICHMENT_YAML,
) -> dict:
    """Give a party its full name (and optionally Swedish and English names,
    an abbreviation, a kind)."""
    _, slug = _resolve(book, ref)
    entry: dict = {"party": slug, "name_fi": full_name}
    if sv:
        entry["name_sv"] = sv
    if en:
        entry["name_en"] = en
    if abbreviation:
        entry["abbreviation_fi"] = abbreviation
    if kind:
        entry["kind"] = kind
    return _record(book, entry, note, path)


def alias(
    book: PartyBook,
    ref: str,
    written: list[str],
    *,
    note: str | None = None,
    path: Path = PARTY_ENRICHMENT_YAML,
) -> dict:
    """Other ways sources write a party: ballots written so count for it
    from the next just people update. A row already made from such a
    spelling needs ``same`` instead."""
    _, slug = _resolve(book, ref)
    return _record(book, {"party": slug, "aliases": list(written)}, note, path)


def same(
    book: PartyBook,
    ref: str,
    others: list[str],
    *,
    note: str | None = None,
    path: Path = PARTY_ENRICHMENT_YAML,
) -> dict:
    """Join rows that are one party: their people, seats and party history
    move to ``ref`` and the rows are deleted; their spellings become aliases."""
    keep, slug = _resolve(book, ref)
    same_as = []
    for other in others:
        oid, oslug = _resolve(book, other)
        if oid != keep:
            same_as.append(oslug)
    if not same_as:
        raise LookupError("Nothing to join: give at least one other party")
    return _record(book, {"party": slug, "same_as": same_as}, note, path)


def unnamed(name_fi: str | None, abbreviation: str | None, slug: str) -> bool:
    """A party known only by its abbreviation: its name is the abbreviation
    or the slug ('PKPY', 'pkpy')."""
    from .people import fold

    n = fold(name_fi)
    return (
        not n
        or n in (fold(abbreviation), fold(slug.replace("-", " ")))
        or (" " not in n and (name_fi or "").isupper())
    )
