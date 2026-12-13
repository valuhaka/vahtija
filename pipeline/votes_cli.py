"""Command line for build step 3: vahti-votes {extract,list,check,diagnose}.

    vahti-votes extract [--backend codex|claude|command|rules] [--dry-run] ...
    vahti-votes list [--status needs_review]
    vahti-votes check [--backend codex]
    vahti-votes diagnose [headcount|dissent|...]

Reads and writes DATA_DIR/vahti.sqlite only; the backend is the one thing
that may reach the network (through the agent CLI's own login).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import db as dbmod
from . import diagnostics, extract_votes, filter_votes
from .console import setup_logging
from .explain import explain
from .llm_backends import BACKENDS, make_backend
from .raw_store import Index


def _backend(args):
    return make_backend(
        args.backend,
        model=args.model,
        command=args.command,
        extra_args=args.backend_arg,
        timeout_s=args.timeout,
        allow_api_key=args.allow_api_key,
    )


def _check(args) -> int:
    problems = _backend(args).check()
    for p in problems:
        print(f"{args.backend}: {p}", file=sys.stderr)
    if not problems:
        print(f"{args.backend}: ready")
    return 1 if problems else 0


def _extract(index: Index, args) -> int:
    backend = _backend(args)
    if not args.dry_run:
        problems = backend.check()
        if problems:
            for p in problems:
                print(f"{args.backend}: {p}", file=sys.stderr)
            return 1
    if not args.no_filter:
        # Cheap and offline; keeps the candidates in step with the current filter.
        fstats = filter_votes.run(index.db)
        print(f"filter: {fstats.candidates} of {fstats.items} items may contain a vote")
    stats = extract_votes.run(
        index.db,
        backend,
        redo=args.redo or (),
        force=args.force,
        item_ids=args.item or (),
        limit=args.limit,
        max_chars=args.max_chars,
        dry_run=args.dry_run,
        dump_prompts=args.dump_prompts,
        progress=None if args.quiet else print,
    )
    summary = ", ".join(f"{k} {v}" for k, v in sorted(stats.by_status.items())) or "nothing queued"
    if args.dry_run:
        print(
            f"dry run ({backend.cache_id}): {stats.queued} items queued; {stats.calls} would call"
            f" the backend ({stats.chars_to_send:,} prompt chars, about"
            f" {stats.chars_to_send // 4:,} tokens), {stats.cached} answered from cache"
            f" ({summary}) [prompt {extract_votes.PROMPT_VERSION}]"
        )
    else:
        print(
            f"extract-votes ({backend.cache_id}): {stats.queued} items, {stats.calls} backend"
            f" calls, {stats.cached} from cache, {stats.votes} votes ({summary})"
            f" [prompt {extract_votes.PROMPT_VERSION}]"
        )
    if not stats.queued and not args.item:
        print("nothing queued: " + extract_votes.skipped_report(index.db))
    return 0


def _list(index: Index, args) -> int:
    lines = extract_votes.list_votes(index.db, args.status, args.limit)
    print("\n".join(lines) if lines else "No extracted votes. Run `just votes extract` first.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="vahti-votes",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ex = sub.add_parser("extract", help="extract votes from vote-candidate items")
    p_chk = sub.add_parser("check", help="check that the backend is installed and logged in")
    for p in (p_ex, p_chk):
        p.add_argument("--backend", choices=BACKENDS, default="codex")
        p.add_argument("--model", help="model name passed to the agent CLI (default: its own)")
        p.add_argument(
            "--command",
            help="command backend: template with {schema} and optionally {output};"
            " the prompt goes to stdin",
        )
        p.add_argument(
            "--backend-arg",
            action="append",
            default=[],
            metavar="ARG",
            help="extra argument for the agent CLI, repeatable; write values that start with"
            " a dash as --backend-arg=-c",
        )
        p.add_argument("--timeout", type=float, default=600, help="seconds per call")
        p.add_argument(
            "--allow-api-key",
            action="store_true",
            help="let the CLI use an API key from the environment or its login (metered billing)",
        )
    p_ex.add_argument("--dry-run", action="store_true", help="count calls and cache hits only")
    p_ex.add_argument("--dump-prompts", type=Path, metavar="DIR", help="write each prompt here")
    p_ex.add_argument("--limit", type=int, help="at most this many items")
    p_ex.add_argument("--item", type=int, action="append", help="only this agenda_item id")
    p_ex.add_argument(
        "--redo",
        action="append",
        metavar="STATUS",
        help="also redo items with this status (error, invalid_output, needs_review, no_votes,"
        " ...), or 'all'; repeatable",
    )
    p_ex.add_argument(
        "--force", action="store_true", help="redo every candidate (cache still applies)"
    )
    p_ex.add_argument(
        "--max-chars",
        type=int,
        default=extract_votes.DEFAULT_MAX_CHARS,
        help="split an item's text into several prompts above this size",
    )
    p_ex.add_argument("-q", "--quiet", action="store_true")
    p_ex.add_argument(
        "--no-filter", action="store_true", help="don't re-run the step 2 vote filter first"
    )
    p_why = sub.add_parser("explain", help="show what is stored for one item, to debug a miss")
    p_why.add_argument("ref", help="item page URL, CloudNC content id, or agenda_item id")
    p_dx = sub.add_parser("diagnose", help="run a read-only debugging query (pipeline/sql)")
    p_dx.add_argument("name", nargs="?", choices=diagnostics.names())
    p_ls = sub.add_parser("list", help="list extracted votes, newest first")
    p_ls.add_argument("--status", choices=("valid", "needs_review"))
    p_ls.add_argument("--limit", type=int)

    args = parser.parse_args(argv)
    setup_logging(args.verbose)
    if args.cmd == "check":
        return _check(args)
    if args.cmd == "diagnose" and not args.name:
        for name in diagnostics.names():
            print(f"{name:<12} {diagnostics.summary(name)}")
        return 0
    if not dbmod.exists(args.data_dir):
        print(f"No index at {dbmod.describe(args.data_dir)}. Run `just pipeline` first.",
              file=sys.stderr)  # fmt: skip
        return 1
    index = Index.open(args.data_dir)
    try:
        extract_votes.ensure_schema(index.db)
        if args.cmd == "extract":
            return _extract(index, args)
        if args.cmd == "diagnose":
            print(diagnostics.run(index.db, args.name))
            return 0
        if args.cmd == "explain":
            print(explain(index.db, args.data_dir, args.ref))
            return 0
        return _list(index, args)
    finally:
        index.close()


if __name__ == "__main__":
    sys.exit(main())
