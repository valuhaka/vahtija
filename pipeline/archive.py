"""The archive: every county and municipal meeting the sites still list, kept
in Cloudflare R2 before the sites delete them (docs/archive.md).

Collection only. Nothing here extracts text or votes, and nothing touches
the production database: the archive's own index (which meetings and files
it holds) is a SQLite file, kept in the bucket beside the raw files
(``index/vahti.sqlite.gz``) so that a run on your machine and the nightly
run in GitHub Actions carry on from each other. A lock in the bucket
(``index/lock``) keeps two of them from running at once.

    vahti-archive run [source ids] [--jobs 8] [--limit N]
    vahti-archive portraits [personId ...] [--refresh]
    vahti-archive status
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import os
import signal
import socket
import sqlite3
import sys
import tempfile
import threading
from pathlib import Path

from . import backfill
from .raw_store import r2_client

INDEX_KEY = "index/vahti.sqlite.gz"
LOCK_KEY = "index/lock"
# A lock older than this is from a run that died without removing it. The
# Actions job stops itself well before (.github/workflows/archive.yml).
LOCK_STALE = dt.timedelta(hours=7)
# How often a long run saves its index to the bucket, so a run that dies
# (a laptop closed, a job cancelled) loses at most this much of the index.
# The files are in the bucket already; a lost index only costs requests.
SAVE_EVERY = dt.timedelta(minutes=20)
KINDS = "county,municipality"
DEFAULT_DIR = Path("data/archive")


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _missing(exc: Exception) -> bool:
    code = getattr(exc, "response", {}).get("Error", {}).get("Code", "")
    return code in ("NoSuchKey", "404", "NotFound")


def pull_index(client, bucket: str, path: Path) -> bool:
    """Fetch the bucket's index to ``path`` unless one is here already.
    Returns whether it fetched one."""
    if path.exists():
        return False
    try:
        body = client.get_object(Bucket=bucket, Key=INDEX_KEY)["Body"].read()
    except Exception as exc:
        if _missing(exc):
            return False  # the first run
        raise
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_bytes(gzip.decompress(body))
    tmp.replace(path)
    return True


def push_index(client, bucket: str, path: Path) -> int:
    """Save a consistent copy of the index to the bucket, even while the
    backfill writes to it. Returns the compressed size."""
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "vahti.sqlite"
        src = sqlite3.connect(path, timeout=60)
        dst = sqlite3.connect(copy)
        try:
            src.backup(dst)
        finally:
            src.close()
            dst.close()
        body = gzip.compress(copy.read_bytes(), compresslevel=6)
    client.put_object(Bucket=bucket, Key=INDEX_KEY, Body=body)
    return len(body)


def read_lock(client, bucket: str) -> dict | None:
    try:
        return json.loads(client.get_object(Bucket=bucket, Key=LOCK_KEY)["Body"].read())
    except Exception as exc:
        if _missing(exc):
            return None
        raise


def take_lock(client, bucket: str, *, force: bool = False) -> dict:
    held = read_lock(client, bucket)
    if held and not force:
        since = dt.datetime.fromisoformat(held["since"])
        if _now() - since < LOCK_STALE:
            raise SystemExit(
                f"the archive is being collected on {held['host']} since {held['since']}"
                " (index/lock in the bucket); wait for it, or --force if it died"
            )
    lock = {
        "host": os.environ.get("VAHTI_ARCHIVE_HOST") or socket.gethostname(),
        "since": _now().isoformat(timespec="seconds"),
    }
    client.put_object(Bucket=bucket, Key=LOCK_KEY, Body=json.dumps(lock).encode())
    return lock


def drop_lock(client, bucket: str) -> None:
    client.delete_object(Bucket=bucket, Key=LOCK_KEY)


def _saver(client, bucket: str, path: Path, stop: threading.Event) -> None:
    while not stop.wait(SAVE_EVERY.total_seconds()):
        if path.exists():
            try:
                push_index(client, bucket, path)
            except Exception as exc:  # noqa: BLE001 - the final save still runs
                print(f"archive: saving the index failed, carrying on: {exc!r}", file=sys.stderr)


def run(args, extra: list[str]) -> int:
    if os.environ.pop("VAHTI_DATABASE_URL", None):
        print("archive: ignoring VAHTI_DATABASE_URL; the archive keeps its own index")
    client, bucket = r2_client()
    path = args.data_dir / "vahti.sqlite"
    take_lock(client, bucket, force=args.force)
    stop = threading.Event()
    saver = threading.Thread(target=_saver, args=(client, bucket, path, stop), daemon=True)

    def finish_up(signum, frame) -> None:
        # Ctrl-C, or the Actions step's time limit: every job stops after
        # the meeting it is on, then the index is saved and the lock dropped.
        print("archive: stopping after the current meetings", file=sys.stderr, flush=True)
        backfill.stop.set()

    signal.signal(signal.SIGINT, finish_up)
    signal.signal(signal.SIGTERM, finish_up)
    try:
        if pull_index(client, bucket, path):
            print(f"archive: index fetched from the bucket to {path}")
        if not args.sources:
            os.environ["VAHTI_KINDS"] = KINDS
        saver.start()
        argv = [
            "--data-dir",
            str(args.data_dir),
            "--all-years",
            "--oldest-first",
            "--raw",
            "r2",
            "--jobs",
            str(args.jobs),
            *extra,
            *args.sources,
        ]
        if args.limit is not None:
            argv += ["--limit", str(args.limit)]
        code = backfill.main(argv)
    finally:
        stop.set()
        if path.exists():
            size = push_index(client, bucket, path)
            print(f"archive: index saved to the bucket ({size / 1e6:.1f} MB)")
        drop_lock(client, bucket)
    return code


def status(args) -> int:
    client, bucket = r2_client()
    path = args.data_dir / "vahti.sqlite"
    if args.data_dir == DEFAULT_DIR and path.exists():
        path.unlink()  # always the bucket's current index
    pull_index(client, bucket, path)
    held = read_lock(client, bucket)
    if held:
        print(f"Running on {held['host']} since {held['since']}")
    if not path.exists():
        print("The archive is empty: no index in the bucket yet.")
        return 0
    db = sqlite3.connect(path)
    rows = db.execute(
        "SELECT o.kind, count(DISTINCT o.id), count(DISTINCT m.id),"
        " min(m.held_on), max(m.held_on), count(d.id), coalesce(sum(d.bytes), 0)"
        " FROM organisation o JOIN body b ON b.organisation_id = o.id"
        " JOIN meeting m ON m.body_id = b.id LEFT JOIN document d ON d.meeting_id = m.id"
        " GROUP BY o.kind ORDER BY o.kind"
    ).fetchall()
    print(f"{'kind':<14}{'orgs':>6}{'meetings':>10}  {'from':<11}{'to':<11}{'files':>9}{'GB':>8}")
    for kind, orgs, meetings, first, last, files, size in rows:
        print(
            f"{kind:<14}{orgs:>6}{meetings:>10}  {first:<11}{last:<11}{files:>9}{size / 1e9:>8.1f}"
        )
    return 0


def portraits_cmd(args) -> int:
    from . import portraits
    from .console import setup_logging
    from .http import PoliteClient

    setup_logging(False)
    contact = os.environ.get("VAHTI_CONTACT", "")
    s3, bucket = r2_client()
    with PoliteClient(contact) as client:
        stats = portraits.collect(client, s3, bucket, args.ids or None, refresh=args.refresh)
    print(
        f"portraits: {stats['new']} new, {stats['held']} already held,"
        f" {stats['none']} without a photo, {stats['failed']} failed"
    )
    return 1 if stats["failed"] else 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        prog="vahti-archive",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument(
        "--data-dir",
        type=Path,
        default=DEFAULT_DIR,
        help=f"where the index is kept while running (default {DEFAULT_DIR})",
    )
    sub = p.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run", help="collect what the sites list and the archive lacks")
    r.add_argument("sources", nargs="*", help="source ids (default: every county and municipality)")
    r.add_argument("--jobs", type=int, default=8, help="sites at once (default 8)")
    r.add_argument("--limit", type=int, help="at most N meetings per source")
    r.add_argument("--force", action="store_true", help="run even if the bucket says one is")
    sub.add_parser("status", help="what the archive holds")
    pp = sub.add_parser("portraits", help="MPs' official portraits from eduskunta.fi")
    pp.add_argument("ids", nargs="*", help="personIds (default: every MP in the open data)")
    pp.add_argument("--refresh", action="store_true", help="fetch again those already held")
    pl = sub.add_parser("portraits-pull", help="copy the portraits to a local folder (site build)")
    pl.add_argument(
        "--dir",
        type=Path,
        default=Path(os.environ.get("VAHTI_PORTRAITS_DIR", "data/portraits")),
        help="default data/portraits, or VAHTI_PORTRAITS_DIR",
    )
    args, extra = p.parse_known_args(argv)
    if args.command == "portraits-pull" and not extra:
        from . import portraits

        s3, bucket = r2_client()
        stats = portraits.pull(s3, bucket, args.dir)
        print(f"portraits: {stats['fetched']} fetched, {stats['kept']} unchanged, in {args.dir}")
        return 0
    if args.command == "run":
        return run(args, extra)
    if args.command == "portraits" and not extra:
        return portraits_cmd(args)
    if extra:
        p.error(f"unrecognized arguments: {' '.join(extra)}")
    return status(args)


if __name__ == "__main__":
    raise SystemExit(main())
