"""Command line for build step 2: vahtija-process {extract,split,filter,sizes,all,candidates}.

Works only on files already in the raw store, so it needs no network.
``all`` and ``split`` touch only the meetings with newly extracted text;
``--all`` redoes every meeting. ``filter`` alone marks every item.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import db as dbmod
from . import doc_sizes, extract_text, filter_votes, split_items
from .console import setup_logging
from .raw_store import Index


def _extract(index: Index, args) -> None:
    stats = extract_text.run(
        index.db, args.data_dir, ocr=args.ocr, redo=args.redo or (), limit=args.limit
    )
    summary = ", ".join(f"{k} {v}" for k, v in sorted(stats.by_status.items())) or "nothing queued"
    print(f"extract: {stats.done} documents ({summary})")


def _split(index: Index, args) -> list[int] | None:
    """Split; return the meetings split, or None when every meeting was."""
    everything = getattr(args, "all", False)
    stats = split_items.run(index.db, everything=everything)
    print(
        f"split: {stats.from_item_pages + stats.from_minutes_pdf} items in {stats.meetings}"
        f" meetings ({stats.from_item_pages} from item pages,"
        f" {stats.from_minutes_pdf} from minutes PDFs)"
        + ("" if everything else ", only meetings with new text")
    )
    if stats.no_text:
        print(
            f"split: {stats.no_text} meetings left as they were: their text is not on this"
            " machine (collected elsewhere; split them where the raw files are)"
        )
    return None if everything else stats.meeting_ids


def _filter(index: Index, args, meeting_ids: list[int] | None = None) -> None:
    stats = filter_votes.run(index.db, meeting_ids)
    print(f"filter: {stats.candidates} of {stats.items} items may contain a vote")
    if stats.no_text:
        print(f"filter: {stats.no_text} items left as they were: attachment text not here")


def _sizes(index: Index, args) -> None:
    stats = doc_sizes.run(index.db, args.data_dir)
    if stats.filled or stats.not_here:
        print(
            f"sizes: {stats.filled} file sizes recorded"
            + (f", {stats.not_here} files not on this machine" if stats.not_here else "")
        )


def candidates(db, limit: int | None = None) -> list[str]:
    sql = (
        "SELECT m.held_on, ai.section_no, ai.title, ai.vote_terms, ai.minutes_page,"
        " d.source_url"
        " FROM agenda_item ai JOIN meeting m ON m.id = ai.meeting_id"
        " JOIN document d ON d.id = ai.document_id"
        " WHERE ai.vote_candidate = 1"
        f" ORDER BY m.held_on DESC, {dbmod.section_number(db, 'ai.section_no')}"
    )
    if limit:
        sql += f" LIMIT {int(limit)}"
    out = []
    for held_on, no, title, terms, page, url in db.execute(sql):
        page_txt = f" p.{page}" if page else ""
        out.append(f"{held_on} § {no:<5} {title[:70]:<70} {terms}{page_txt}\n    {url}")
    return out


def _candidates(index: Index, args) -> None:
    lines = candidates(index.db, args.limit)
    print("\n".join(lines) if lines else "No vote candidates. Run `just process` first.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vahtija-process", description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ex = sub.add_parser("extract", help="text from queued documents")
    p_all = sub.add_parser("all", help="extract, split, filter and record file sizes")
    for p in (p_ex, p_all):
        p.add_argument("--ocr", action="store_true", help="OCR scanned pages with tesseract")
        p.add_argument(
            "--redo",
            action="append",
            metavar="STATUS",
            help="also redo documents with this status (needs_ocr, error, ...); repeatable",
        )
        p.add_argument("--limit", type=int, help="at most this many documents")
    p_split = sub.add_parser(
        "split", help="agenda items (§) of the meetings with newly extracted text"
    )
    for p in (p_split, p_all):
        p.add_argument(
            "--all",
            action="store_true",
            help="split every meeting (after a change to the splitting), and filter every item",
        )
    sub.add_parser("filter", help="mark every item that may contain a vote")
    sub.add_parser("sizes", help="record the size of stored files that have none yet")
    p_c = sub.add_parser("candidates", help="list items marked as possible votes")
    p_c.add_argument("--limit", type=int)

    args = parser.parse_args(argv)
    setup_logging(args.verbose)
    if not dbmod.exists(args.data_dir):
        print(f"No index at {dbmod.describe(args.data_dir)}. Run `just pipeline` first.",
              file=sys.stderr)  # fmt: skip
        return 1
    index = Index.open(args.data_dir)
    try:
        if args.cmd in ("extract", "all"):
            _extract(index, args)
        if args.cmd == "split":
            _split(index, args)
        if args.cmd == "all":
            # Filter the meetings just split (and unmarked items), not all of them.
            _filter(index, args, _split(index, args))
        if args.cmd == "filter":
            _filter(index, args)
        if args.cmd in ("sizes", "all"):
            _sizes(index, args)
        if args.cmd == "candidates":
            _candidates(index, args)
    finally:
        index.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
