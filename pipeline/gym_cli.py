"""Command line for the vote extraction gym: vahtija-gym {run,list,check,export}.

    vahtija-gym run [--backend rules|codex|claude|command] [--case ID] [--json FILE]
    vahtija-gym run --stored          score what the database already holds (no calls)
    vahtija-gym list                  every case, its label status and expected votes
    vahtija-gym check                 check that every case file is well formed
    vahtija-gym export --sample 20    draft cases from the database, for a person to read
    vahtija-gym export ITEM ...       the same for given items (id, page URL, content id)
    vahtija-gym label [--port 8765]   a local web page for reading and correcting cases

See eval/gym/README.md for how to label a case.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from . import db as dbmod
from . import extract_votes, gym
from .llm_backends import BACKENDS, make_backend


def _backend(args):
    return make_backend(
        args.backend,
        model=args.model,
        command=args.command,
        extra_args=args.backend_arg,
        timeout_s=args.timeout,
        allow_api_key=args.allow_api_key,
    )


def _open_db(data_dir: Path):
    if not dbmod.exists(data_dir):
        print(f"No index at {dbmod.describe(data_dir)}. Run `just pipeline` first.",
              file=sys.stderr)  # fmt: skip
        return None
    db = dbmod.connect(data_dir)
    extract_votes.ensure_schema(db)
    return db


def _run(args) -> int:
    cases, problems = gym.load_cases(args.cases, drafts=args.drafts, only=args.case)
    for p in problems:
        print(f"skipped: {p}", file=sys.stderr)
    if args.kind:
        cases = [c for c in cases if c.kind == args.kind]
    if not cases:
        hint = " (drafts are left out; --drafts includes them)" if not args.drafts else ""
        print(f"No cases to score in {args.cases}{hint}.", file=sys.stderr)
        return 1
    if args.stored:
        db = _open_db(args.data_dir)
        if db is None:
            return 1
        try:
            report = gym.run_stored(db, cases)
        finally:
            db.close()
    else:
        backend = _backend(args)
        problems = backend.check()
        if problems:
            for p in problems:
                print(f"{args.backend}: {p}", file=sys.stderr)
            return 1
        cache = gym.ReplyCache(None if args.no_cache else args.cache_dir)
        report = gym.run(
            cases,
            backend,
            cache=cache,
            max_chars=args.max_chars,
            progress=None if args.quiet else lambda m: print(m, file=sys.stderr),
        )
    print(gym.format_report(report))
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(report.to_json(), ensure_ascii=False, indent=2) + "\n")
        print(f"\nReport written to {args.json}")
    if args.fail_under is not None:
        acc = report.summary()["case_accuracy"] or 0.0
        if acc * 100 < args.fail_under:
            print(f"case accuracy {acc:.0%} is under --fail-under {args.fail_under:g}%",
                  file=sys.stderr)  # fmt: skip
            return 1
    return 0


def _list(args) -> int:
    cases, problems = gym.load_cases(args.cases, drafts=True)
    if not cases and not problems:
        print(f"No cases in {args.cases}.")
    for c in cases:
        by = c.label.get("by") or "-"
        print(
            f"{c.id:<44} {c.kind:<9} {c.label['status']:<8} by {by:<12}"
            f" {len(c.expected)} vote(s)  {c.title[:50]}"
        )
    for p in problems:
        print(f"BROKEN {p}")
    verified = sum(1 for c in cases if c.verified)
    print(f"\n{len(cases)} cases: {verified} verified, {len(cases) - verified} draft"
          + (f", {len(problems)} broken" if problems else ""))  # fmt: skip
    return 1 if problems else 0


def _check(args) -> int:
    cases, problems = gym.load_cases(args.cases, drafts=True)
    for p in problems:
        print(p, file=sys.stderr)
    for c in cases:
        if c.verified and not c.label.get("by"):
            problems.append(f"{c.id}: verified but label.by is empty")
            print(problems[-1], file=sys.stderr)
        # Minutes can be wrong themselves (a total that does not match the names),
        # so this is a warning: the expected votes are what the document says.
        for n, failed in enumerate(gym.expected_problems(c), 1):
            if failed:
                print(f"warning: {c.id}: expected vote {n} fails a check: {'; '.join(failed)}",
                      file=sys.stderr)  # fmt: skip
    print(f"{len(cases)} cases read, {len(problems)} problems")
    return 1 if problems else 0


def _export(args) -> int:
    db = _open_db(args.data_dir)
    if db is None:
        return 1
    try:
        ids = gym.resolve_items(db, args.items) if args.items else []
        if args.sample:
            ids += [i for i in gym.sample_items(db, args.sample, args.seed) if i not in ids]
        if not ids:
            print("Nothing to export: give item ids/URLs or --sample N.", file=sys.stderr)
            return 1
        prefill = _backend(args) if args.prefill else None
        written = 0
        for item_id in ids:
            try:
                path = gym.export_item(
                    db, item_id, args.cases, prefill=prefill, overwrite=args.overwrite
                )
            except gym.CaseError as e:
                print(f"skipped: {e}", file=sys.stderr)
                continue
            written += 1
            print(f"wrote {path}")
    finally:
        db.close()
    print(
        f"\n{written} draft case(s). Read each against its source.url, correct"
        " expected.votes, and set label.status to verified (see eval/gym/README.md)."
    )
    return 0 if written else 1


def _label(args) -> int:
    from . import gym_label

    gym_label.serve(
        args.cases,
        args.data_dir,
        host=args.host,
        port=args.port,
        open_browser=not args.no_open,
        use_db=not args.no_db,
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="vahtija-gym",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--cases", type=Path, default=gym.DEFAULT_CASES, help="case directory")
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run", help="score a backend on the cases")
    p_exp = sub.add_parser("export", help="write draft cases from the database")
    for p in (p_run, p_exp):
        p.add_argument("--backend", choices=BACKENDS, default="rules")
        p.add_argument("--model", help="model name passed to the agent CLI")
        p.add_argument("--command", help="command backend: template with {schema}/{output}")
        p.add_argument("--backend-arg", action="append", default=[], metavar="ARG")
        p.add_argument("--timeout", type=float, default=600, help="seconds per call")
        p.add_argument("--allow-api-key", action="store_true")
    p_run.add_argument(
        "--stored",
        action="store_true",
        help="score the votes already in the database for each case's item",
    )
    p_run.add_argument("--case", action="append", help="only cases whose id contains this")
    p_run.add_argument("--kind", choices=("real", "synthetic"), help="only this kind of case")
    p_run.add_argument("--drafts", action="store_true", help="also score unverified cases")
    p_run.add_argument("--json", type=Path, metavar="FILE", help="write the full report here")
    p_run.add_argument("--cache-dir", type=Path, default=gym.DEFAULT_CACHE)
    p_run.add_argument("--no-cache", action="store_true", help="always call the backend")
    p_run.add_argument("--max-chars", type=int, default=extract_votes.DEFAULT_MAX_CHARS)
    p_run.add_argument(
        "--fail-under",
        type=float,
        metavar="PCT",
        help="exit 1 if fewer than PCT%% of cases are fully right",
    )
    p_run.add_argument("-q", "--quiet", action="store_true")
    p_exp.add_argument("items", nargs="*", help="agenda_item id, item page URL or content id")
    p_exp.add_argument("--sample", type=int, metavar="N", help="N random vote-candidate items")
    p_exp.add_argument("--seed", type=int, default=0)
    p_exp.add_argument(
        "--prefill",
        action="store_true",
        help="prefill items that have no stored votes with --backend instead of rules",
    )
    p_exp.add_argument("--overwrite", action="store_true", help="replace existing cases")
    p_lab = sub.add_parser("label", help="a local web page for labelling cases")
    p_lab.add_argument("--host", default="127.0.0.1", help="address to listen on")
    p_lab.add_argument("--port", type=int, default=8765)
    p_lab.add_argument("--no-open", action="store_true", help="do not open a browser")
    p_lab.add_argument("--no-db", action="store_true", help="do not match ballots to people")
    sub.add_parser("list", help="list the cases")
    sub.add_parser("check", help="check every case file")

    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(levelname)s %(name)s: %(message)s",
    )
    commands = {"run": _run, "list": _list, "check": _check, "export": _export, "label": _label}
    return commands[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
