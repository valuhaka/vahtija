"""Command line for parties: vahti-parties {list,show,name,alias,same}.

See pipeline/party_enrichment.py.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import party_enrichment, people
from .console import setup_logging
from .raw_store import Index

_MEMBERS = (
    "(SELECT COUNT(*) FROM current_party x WHERE x.party_id = p.id)",
    "(SELECT COUNT(*) FROM membership x WHERE x.party_id = p.id)",
)


def _list(db, args) -> int:
    rows = db.execute(
        "SELECT p.slug, p.abbreviation_fi, p.name_fi, p.kind, "
        + ", ".join(_MEMBERS)
        + " FROM party p ORDER BY p.slug"
    ).fetchall()
    q = people.fold(args.q)
    shown = lacking = 0
    for slug, abbr, name, kind, members, seats in rows:
        lacks = party_enrichment.unnamed(name, abbr, slug)
        if args.unnamed and not lacks:
            continue
        if q and q not in people.fold(f"{slug} {abbr} {name}"):
            continue
        mark = "?" if lacks else " "
        print(
            f"{mark} {slug:<32} {abbr or '':<8} {name or '':<48} {kind:<6}"
            f" {members:>5} people {seats:>5} seats"
        )
        shown += 1
        lacking += lacks
    print(
        f"{shown} parties" + (f", {lacking} known only by an abbreviation (?)" if lacking else "")
    )
    if lacking:
        print('Name one: just parties name <slug> "<full name>" (--local for a local list)')
    return 0


def _show(book, ref: str) -> int:
    pid = party_enrichment.find(book, ref)
    if pid is None:
        print(f"No party {ref!r}", file=sys.stderr)
        return 1
    db = book.db
    p = db.execute("SELECT * FROM party WHERE id = ?", (pid,)).fetchone()
    for k in p.keys():  # noqa: SIM118  (a row, not a dict)
        if p[k] is not None:
            print(f"{k:>16}: {p[k]}")
    aliases = sorted(a for a, i in book.by_alias.items() if i == pid)
    print(f"{'aliases':>16}: " + (", ".join(aliases) or "-"))
    for label, sql in (
        (
            "people",
            "SELECT p.slug FROM person p JOIN current_party c ON c.person_id = p.id"
            " WHERE c.party_id = ? ORDER BY p.sort_key",
        ),
        (
            "seats",
            "SELECT DISTINCT organisation_fi FROM membership WHERE party_id = ?"
            " ORDER BY organisation_fi",
        ),
    ):
        rows = [r[0] for r in db.execute(sql, (pid,))]
        more = f" … (+{len(rows) - 12})" if len(rows) > 12 else ""
        print(f"{label:>16}: " + ("; ".join(rows[:12]) + more if rows else "-"))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vahti-parties", description=__doc__.split("\n")[0])
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)
    ls = sub.add_parser("list", help="list parties; ? marks one known only by its abbreviation")
    ls.add_argument("--unnamed", action="store_true", help="only those")
    ls.add_argument("--q", help="part of a slug, abbreviation or name")
    show = sub.add_parser("show", help="one party: names, aliases, people, seats")
    show.add_argument("party")
    name = sub.add_parser("name", help="give a party its full name (party_enrichment.yaml)")
    name.add_argument("party", help="slug or abbreviation, e.g. pkpy")
    name.add_argument("full_name", help="e.g. 'Pienten kuntien puolesta yhteislista'")
    name.add_argument("--sv", help="Swedish name")
    name.add_argument("--en", help="English name")
    name.add_argument("--abbreviation", help="abbreviation to show, if not the current one")
    kind = name.add_mutually_exclusive_group()
    kind.add_argument(
        "--local",
        dest="kind",
        action="store_const",
        const="local",
        help="a local list (valitsijayhdistys, yhteislista): shown with the independents",
    )
    kind.add_argument("--party", dest="kind", action="store_const", const="party")
    name.add_argument("--note", help="why, e.g. where the name comes from")
    alias = sub.add_parser("alias", help="other ways sources write a party (party_enrichment.yaml)")
    alias.add_argument("party")
    alias.add_argument("written", nargs="+", help="e.g. 'P.K.P.Y.'")
    alias.add_argument("--note")
    same = sub.add_parser("same", help="join rows that are one party (party_enrichment.yaml)")
    same.add_argument("party", help="the party kept")
    same.add_argument("others", nargs="+", help="the rows folded into it")
    same.add_argument("--note")
    args = parser.parse_args(argv)
    setup_logging(args.verbose)

    index = Index.open(args.data_dir)
    db = index.db
    try:
        if args.command == "list":
            return _list(db, args)
        book = people.PartyBook(db)
        if args.command == "show":
            return _show(book, args.party)
        try:
            if args.command == "name":
                entry = party_enrichment.name(
                    book,
                    args.party,
                    args.full_name,
                    sv=args.sv,
                    en=args.en,
                    abbreviation=args.abbreviation,
                    kind=args.kind,
                    note=args.note,
                )
            elif args.command == "alias":
                entry = party_enrichment.alias(book, args.party, args.written, note=args.note)
            else:
                entry = party_enrichment.same(book, args.party, args.others, note=args.note)
        except LookupError as exc:
            print(exc, file=sys.stderr)
            return 1
        print(f"Added to {party_enrichment.PARTY_ENRICHMENT_YAML} and applied:")
        print(party_enrichment._entry_yaml(entry), end="")
        print("Commit the file, so a rebuilt database does the same.")
        if args.command == "alias":
            print("Run just people update to count ballots written that way.")
        return 0
    finally:
        index.close()


if __name__ == "__main__":
    sys.exit(main())
