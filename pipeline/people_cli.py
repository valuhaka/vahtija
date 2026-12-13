"""Command line for people: vahti-people {update,eduskunta,list,show,merge}.

    vahti-people update                 link ballots to people, derive seats (offline)
    vahti-people eduskunta [--all]      fetch the MP roster, then update
    vahti-people aluevaalit [--file F]  county councillors and parties from the 2025 election
    vahti-people kuntavaalit [--org O]  municipal councillors from the 2025 election
    vahti-people list [--org pirha] [--q name]
    vahti-people show <uuid | slug | eduskunta:1093>
    vahti-people merge <keep> <drop>    one human recorded as two people
    vahti-people twins [--write]        people split across councils (into people.yaml)
    vahti-people same <who> <other>...  record in people.yaml that they are one human
    vahti-people alias <who> <name>...  record another name (a maiden name, ...)
    vahti-people name <who> <full name> record a person's full name
    vahti-people unlink <who>           let a person's council ballots link again

See pipeline/people.py for how identities are built.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from . import people
from .console import setup_logging
from .raw_store import Index


def _print_stats(label: str, stats: dict) -> None:
    print(
        f"{label}: " + (", ".join(f"{k} {v}" for k, v in sorted(stats.items())) or "nothing to do")
    )


def _list(db, args) -> int:
    sql = (
        "SELECT p.slug, p.display_name, pa.abbreviation_fi, p.source,"
        " (SELECT COUNT(*) FROM ballot b WHERE b.person_id = p.id) AS n"
        " FROM person p LEFT JOIN current_party c ON c.person_id = p.id"
        " LEFT JOIN party pa ON pa.id = c.party_id"
    )
    where, params = [], []
    if args.org:
        where.append(
            "p.id IN (SELECT person_id FROM membership ms JOIN organisation o"
            " ON o.id = ms.organisation_id WHERE o.slug = ?)"
        )
        params.append(args.org)
    rows = db.execute(
        sql + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY p.sort_key", params
    )
    q = people.fold(args.q)
    shown = 0
    for slug, name, party, source, n in rows:
        if q and q not in people.fold(name) and q not in slug.replace("-", " "):
            continue
        print(f"{slug:<40} {name:<32} {party or '':<6} {source:<9} {n:>6} ballots")
        shown += 1
    print(f"{shown} people")
    return 0


def _show(db, ref: str) -> int:
    pid = people.find_person(db, ref)
    if pid is None:
        print(f"No person {ref!r}", file=sys.stderr)
        return 1
    p = db.execute("SELECT * FROM person WHERE id = ?", (pid,)).fetchone()
    for k in p.keys():  # noqa: SIM118  (a row, not a dict)
        if p[k] is not None:
            print(f"{k:>18}: {p[k]}")
    for label, sql in (
        ("identifiers", "SELECT scheme || ':' || value FROM person_identifier WHERE person_id = ?"),
        ("names", "SELECT name || ' (' || kind || ')' FROM person_name WHERE person_id = ?"),
        (
            "parties",
            "SELECT pa.slug || ' ' || COALESCE(pm.starts_on, '?') || '..' ||"
            " COALESCE(pm.ends_on, '') || ' [' || pm.source || ']' FROM party_membership pm"
            " JOIN party pa ON pa.id = pm.party_id WHERE pm.person_id = ? ORDER BY pm.starts_on",
        ),
        (
            "seats",
            "SELECT organisation_fi || ' / ' || body_fi || ' ' || role || ' ' ||"
            " COALESCE(starts_on, '?') || '..' || COALESCE(ends_on, '') || ' [' || source || ']'"
            " FROM membership WHERE person_id = ? ORDER BY starts_on",
        ),
        ("links", "SELECT kind || ' ' || url FROM person_link WHERE person_id = ?"),
        (
            "ballots",
            "SELECT COUNT(*) || ' (' || COALESCE(match, '?') || ')' FROM ballot"
            " WHERE person_id = ? GROUP BY match",
        ),
    ):
        rows = [r[0] for r in db.execute(sql, (pid,))]
        print(f"{label:>18}: " + ("; ".join(rows) if rows else "-"))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vahti-people", description=__doc__.split("\n")[0])
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("update", help="link ballots to people and derive seats (offline)")
    edu = sub.add_parser("eduskunta", help="fetch the Eduskunta MP roster, then update")
    edu.add_argument(
        "--all",
        action="store_true",
        help="every MP since 1907, not only those with ballots in the database",
    )
    edu.add_argument("--contact", default=os.environ.get("VAHTI_CONTACT"))
    av = sub.add_parser(
        "aluevaalit",
        help="county councillors and their parties from the 2025 county election results",
    )
    av.add_argument(
        "--file",
        type=Path,
        help="av-<year>_ehd_maa.csv(.zip) already downloaded; without it the copy in"
        " DATA_DIR/elections/ is used, fetched from vaalit.fi the first time",
    )
    av.add_argument(
        "--year",
        choices=["2022", "2025"],
        default="2025",
        help="which county election: 2025 (sitting councils, default) or 2022 (first term)",
    )
    av.add_argument("--contact", default=os.environ.get("VAHTI_CONTACT"))
    kv = sub.add_parser(
        "kuntavaalit",
        help="municipal councillors and their parties from the 2025 municipal election",
    )
    kv.add_argument(
        "--file",
        type=Path,
        help="councillors CSV (default: docs/municipalities/councillors-2025.csv)",
    )
    kv.add_argument(
        "--org",
        action="append",
        help="only this municipality (slug, e.g. helsinki); repeatable. Default: every"
        " municipality in pipeline/config/municipalities.yaml",
    )
    kv.add_argument(
        "--pilot",
        action="store_true",
        help="only the municipalities marked pilot in municipalities.yaml",
    )
    ls = sub.add_parser("list", help="list people")
    ls.add_argument("--org", help="organisation slug, e.g. pirha or eduskunta")
    ls.add_argument("--q", help="part of a name")
    show = sub.add_parser("show", help="everything stored about one person")
    show.add_argument("ref", help="uuid, slug or identity (eduskunta:1093)")
    twins = sub.add_parser(
        "twins",
        help="list people split between a county and its municipalities, or an MP and a"
        " council (pipeline/people_twins.py)",
    )
    twins.add_argument(
        "--write", action="store_true", help="add them to people.yaml (same_as) and merge"
    )
    same = sub.add_parser("same", help="record in people.yaml that people are one human")
    same.add_argument("who", help="the person kept: slug, uuid or identity")
    same.add_argument("others", nargs="+", help="the people folded into them")
    same.add_argument("--note", help="why, e.g. who told you")
    alias = sub.add_parser("alias", help="record another name of a person in people.yaml")
    alias.add_argument("who")
    alias.add_argument("names", nargs="+", help="e.g. a maiden name: 'Maija Mehiläinen'")
    alias.add_argument("--note")
    rename = sub.add_parser("name", help="record a person's full name in people.yaml")
    rename.add_argument("who")
    rename.add_argument("full_name", help="e.g. 'Tiina Thure-Toivainen'; last word = family name")
    rename.add_argument("--note")
    unlink = sub.add_parser(
        "unlink", help="put a person's council ballots back to unlinked (then: just people update)"
    )
    unlink.add_argument("who")
    merge = sub.add_parser("merge", help="fold one person into another")
    merge.add_argument("keep")
    merge.add_argument("drop")
    args = parser.parse_args(argv)
    setup_logging(args.verbose)

    index = Index.open(args.data_dir)
    db = index.db
    try:
        if args.command == "update":
            _print_stats("people", people.update(db))
        elif args.command == "eduskunta":
            from .http import PoliteClient

            # Link first, so --all is not needed to know who has ballots.
            people.update(db)
            with PoliteClient(args.contact) as client:
                _print_stats(
                    "roster", people.import_eduskunta_members(client, db, only_known=not args.all)
                )
            _print_stats("people", people.update(db))
        elif args.command == "aluevaalit":
            from . import elections

            # The file first, so a download that fails does so before the slow part.
            election = elections.ELECTIONS[args.year]
            if args.file:
                data = elections.read_results(args.file)
            else:
                data = elections.load_results(args.data_dir, args.contact, election)
            elections.parse_results(data)
            # Link first, so councillors match the people their ballots made;
            # only when something is unlinked (just pipeline has just linked).
            unlinked = db.execute(
                "SELECT COUNT(*) FROM roster_member WHERE person_id IS NULL"
            ).fetchone()[0]
            if unlinked:
                print(
                    f"Linking {unlinked} voters to people first"
                    " (a few minutes against Supabase)...",
                    flush=True,
                )
                _print_stats("people", people.update(db))
            print("Importing the county councillors...", flush=True)
            _print_stats("election", elections.import_results(index, data, election))
            print("Linking ballots and deriving seats again...", flush=True)
            _print_stats("people", people.update(db))
        elif args.command == "kuntavaalit":
            from . import kuntavaalit_import as kv

            rows = kv.read_csv(args.file or kv.COUNCILLORS_CSV)
            unlinked = db.execute(
                "SELECT COUNT(*) FROM roster_member WHERE person_id IS NULL"
            ).fetchone()[0]
            if unlinked:
                print(f"Linking {unlinked} voters to people first...", flush=True)
                _print_stats("people", people.update(db))
            print("Importing the municipal councillors...", flush=True)
            only = set(args.org or ()) | (kv.pilot_municipalities() if args.pilot else set())
            stats = kv.import_councillors(index, rows, kv.municipality_slugs(), only=only or None)
            _print_stats("election", stats)
            print("Linking ballots and deriving seats again...", flush=True)
            _print_stats("people", people.update(db))
        elif args.command == "list":
            return _list(db, args)
        elif args.command == "show":
            return _show(db, args.ref)
        elif args.command == "twins":
            from . import people_links, people_twins

            found, ambiguous = people_twins.find(db)
            print(people_twins.report(found, ambiguous))
            if args.write and found:
                people_links.append(people_twins.entries(db, found))
                stats = people.apply_overrides(db)
                db.commit()
                print(
                    f"Added {len(found)} entries to {people.PEOPLE_YAML} and merged"
                    f" {stats.get('merged', 0)} people. Commit the file."
                )
            elif found:
                print("Nothing changed. Run again with --write to add them to people.yaml.")
        elif args.command in ("same", "alias", "name"):
            from . import people_links

            fn, what = {
                "same": (people_links.same, "others"),
                "alias": (people_links.alias, "names"),
                "name": (people_links.name, "full_name"),
            }[args.command]
            try:
                entry = fn(db, args.who, getattr(args, what), note=args.note)
            except LookupError as exc:
                print(exc, file=sys.stderr)
                return 1
            print(f"Added to {people.PEOPLE_YAML} and applied:\n{people_links._entry_yaml(entry)}")
            print("Commit the file, so a rebuilt database does the same.")
        elif args.command == "unlink":
            from . import people_links

            try:
                _print_stats("unlink", people_links.unlink(db, args.who))
            except LookupError as exc:
                print(exc, file=sys.stderr)
                return 1
            print(
                "Take out any people.yaml entry that joined them, then run"
                " just people update to link the ballots again."
            )
        elif args.command == "merge":
            keep, drop = people.find_person(db, args.keep), people.find_person(db, args.drop)
            if keep is None or drop is None:
                print("Both people must exist (uuid, slug or identity).", file=sys.stderr)
                return 1
            people.merge_people(db, keep, drop)
            db.commit()
            print(
                f"Merged {args.drop} into {args.keep}. Use just people same instead to"
                " record it in pipeline/config/people.yaml, so a rebuilt database does the same."
            )
        return 0
    finally:
        index.close()


if __name__ == "__main__":
    sys.exit(main())
