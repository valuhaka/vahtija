"""Collect meetings and documents for configured sources into the raw store.

Usage:
    python -m pipeline.backfill --contact you@example.org pirha-aluevaltuusto

Each source names a platform in config/sources.yaml. Document platforms
(CloudNC, Dynasty) go through an adapter and the raw store; structured
sources (Eduskunta) go through an importer that writes votes directly.

Running it again is safe: files are keyed by sha256 and never rewritten, and
meetings whose final minutes were already collected are skipped. Unchecked
minutes ("tarkastamaton") and agendas are fetched again on every run until the
approved minutes appear. A file the site answers 404 for (an attachment that
was withdrawn or is not published yet) is skipped with a warning and the rest
of the meeting kept; the meeting is fetched again on later runs until the file
appears or the meeting is RETRY_MISSING_DAYS old. A file collected earlier
whose raw file is gone and whose text was never extracted (a run stopped
before it kept its files) is fetched again, even for a complete meeting.

Each fetched meeting is logged with what it is and why it is fetched:
"minutes, first time" (new, or just brought into range by an earlier
``since``), "agenda again, checking for changes", "minutes, was agenda" and
so on.
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from importlib import resources
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import yaml

from . import db as dbmod
from .adapters import ADAPTERS, Source
from .console import setup_logging
from .eduskunta import EduskuntaImporter
from .http import SHARED_CLOUDS, Pacer, PoliteClient, RobotsDisallowed
from .raw_store import Index, LocalRawStore, R2RawStore, guess_ext

log = logging.getLogger("vahti.backfill")

FINAL_STATUS = "minutes"

# How long after a meeting a file that 404s is looked for again. Past this the
# file is taken to be withdrawn for good and the meeting counts as complete.
RETRY_MISSING_DAYS = 60

# After this many meetings in a row fail because the site is down or
# overloaded (5xx after retries, timeouts), the rest of the source waits for
# the next run instead of each meeting going through its own retries.
SITE_DOWN_AFTER = 3

# Sources with structured data, imported without documents or an LLM.
IMPORTERS = {"eduskunta": EduskuntaImporter}
PLATFORMS = set(ADAPTERS) | set(IMPORTERS)


# The config files read when no path is given: the national and county
# sources, then the municipal ones (made by scripts/municipal_sources.py).
CONFIG_FILES = ("config/sources.yaml", "config/municipalities.yaml")

# The organisation kinds collected when no source is named. Municipalities
# are left out unless VAHTI_KINDS adds them: they would outgrow Supabase's
# free plan (docs/storage.md). Sources marked ``pilot`` (a few cities) are
# collected anyway.
DEFAULT_KINDS = ("parliament", "county")
KINDS = ("parliament", "county", "municipality")


def collected_kinds(value: str | None = None) -> tuple[str, ...]:
    """The kinds named in VAHTI_KINDS (comma or space separated), else the default."""
    value = os.environ.get("VAHTI_KINDS", "") if value is None else value
    kinds = tuple(k for k in value.replace(",", " ").split() if k)
    unknown = [k for k in kinds if k not in KINDS]
    if unknown:
        raise ValueError(f"VAHTI_KINDS: unknown kind(s) {', '.join(unknown)}; known: {KINDS}")
    return kinds or DEFAULT_KINDS


def load_sources(path: Path | None = None) -> dict[str, Source]:
    if path is None:
        texts = [resources.files("pipeline").joinpath(f).read_text("utf-8") for f in CONFIG_FILES]
    else:
        texts = [Path(path).read_text("utf-8")]
    rows = [row for text in texts for row in yaml.safe_load(text)["sources"]]
    out: dict[str, Source] = {}
    for row in rows:
        row = dict(row)
        sid = row.pop("id")
        since = row.pop("since", None)
        if isinstance(since, str):
            since = dt.date.fromisoformat(since)
        if sid in out:
            raise ValueError(f"source {sid} is configured twice")
        source = Source(since=since, **row)
        if source.enabled and source.platform not in PLATFORMS:
            raise ValueError(
                f"source {sid}: unknown platform {source.platform!r};"
                f" known: {', '.join(sorted(PLATFORMS))}"
            )
        out[sid] = source
    return out


_STATUS_WORDS = {"minutes_unchecked": "unchecked minutes"}


def _status_words(status: str | None) -> str:
    return _STATUS_WORDS.get(status or "", status or "unknown")


def _why(row, status: str, refresh: bool) -> str:
    """What a meeting is and why it is fetched this run, for the log line: a
    meeting never collected before (new, or just brought into range by an
    earlier ``since``) reads differently from one fetched again."""
    now = _status_words(status)
    if refresh:
        return f"{now}, fetched again (--refresh)"
    if row["collected_at"] is None:
        return f"{now}, first time"
    if row["collected_status"] is None:
        return f"{now}, looking again for files that were missing"
    if row["collected_status"] == status:
        return f"{now} again, checking for changes"
    return f"{now}, was {_status_words(row['collected_status'])}"


def site_trouble(exc: BaseException) -> str | None:
    """A short reason when ``exc`` means the site is down or overloaded, else None."""
    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code >= 500:
        r = exc.response
        return f"{r.status_code} {r.reason_phrase} from {r.request.url.host}"
    if isinstance(exc, httpx.TransportError):
        try:
            host = exc.request.url.host
        except RuntimeError:  # raised without a request
            host = "the site"
        return f"{type(exc).__name__} from {host}"
    return None


def backfill_source(
    source_id: str,
    source: Source,
    adapter,
    store: LocalRawStore | R2RawStore,
    index: Index,
    *,
    refresh: bool = False,
    limit: int | None = None,
    today: dt.date | None = None,
    oldest_first: bool = False,
) -> dict:
    stats = {
        "meetings": 0,
        "skipped": 0,
        "documents_new": 0,
        "files_new": 0,
        "failed": 0,
        "missing": 0,
        "refetched": 0,
        "listed": 0,
        "stopped": 0,
    }
    today = today or dt.date.today()
    run_id = index.start_run(source_id)
    body_id = index.body_id(source)
    error: str | None = None
    try:
        meetings = list(adapter.list_meetings(source))
        if oldest_first:
            # The archive: the oldest meetings are the next to leave the site.
            meetings.sort(key=lambda m: m.held_on)
        stats["listed"] = len(meetings)
        log.debug("%s: %d meetings listed", source_id, len(meetings))
        down = 0  # meetings in a row that failed because the site is in trouble
        for n, meeting in enumerate(meetings):
            if stop.is_set():
                stats["stopped"] = len(meetings) - n
                log.warning(
                    "%s: stopping; %d meeting(s) left for the next run", source_id, stats["stopped"]
                )
                break
            if down >= SITE_DOWN_AFTER:
                stats["stopped"] = len(meetings) - n
                log.error(
                    "%s: the site failed %d meetings in a row; leaving the other %d"
                    " listed meeting(s) for the next run",
                    source_id,
                    down,
                    stats["stopped"],
                )
                break
            if limit is not None and stats["meetings"] >= limit:
                break
            row = index.upsert_meeting(body_id, meeting)
            # Files collected before whose raw file and text are both gone
            # (a run stopped before keeping them): fetched again, even for a
            # meeting that is otherwise complete.
            lost = index.textless_urls(row["id"], store)
            if (
                not refresh
                and not lost
                and row["collected_status"] == FINAL_STATUS
                and meeting.status == FINAL_STATUS
            ):
                stats["skipped"] += 1
                continue
            stats["meetings"] += 1
            why = _why(row, meeting.status, refresh)
            if lost and not refresh:
                why += f", {_n(len(lost), 'lost file')} to fetch again"
                stats["refetched"] += len(lost)
            log.info("%s %s: %s", source_id, meeting.held_on, why)
            try:
                # Skip files we already hold for this meeting, unless the
                # meeting's status changed (e.g. unchecked -> approved minutes),
                # in which case the same URL may now serve a new file.
                same_status = row["collected_status"] in (None, meeting.status)
                check_held = same_status and not refresh
                mid = row["id"]

                def skip(
                    url: str, mid: int = mid, check_held: bool = check_held, lost: set = lost
                ) -> bool:
                    return check_held and url not in lost and index.has_url(mid, url)

                missing: list = []

                def on_missing(ref, status: int, missing: list = missing) -> None:
                    missing.append((ref, status))

                for doc in adapter.fetch_documents(meeting, skip=skip, on_missing=on_missing):
                    ext = guess_ext(doc.content, doc.content_type, doc.filename)
                    key, sha, written = store.put(source.org, doc.content, ext)
                    stats["files_new"] += int(written)
                    stats["documents_new"] += int(index.add_document(row["id"], doc, key, sha))
                index.requeue_lost(mid, lost, store)
                stats["missing"] += len(missing)
                retry = missing and (today - meeting.held_on).days <= RETRY_MISSING_DAYS
                index.record_missing(mid, missing, gave_up=bool(missing) and not retry)
                if retry:
                    # No collected status: the meeting is not skipped next
                    # run, and the files we now hold are not fetched again.
                    log.warning(
                        "%s %s: %d file(s) not found, will look again next run",
                        source_id,
                        meeting.held_on,
                        len(missing),
                    )
                    index.mark_collected(row["id"], None)
                else:
                    if missing:
                        log.warning(
                            "%s %s: %d file(s) still not found after %d days, giving up",
                            source_id,
                            meeting.held_on,
                            len(missing),
                            RETRY_MISSING_DAYS,
                        )
                    index.mark_collected(row["id"], meeting.status)
                if lost:
                    # Not brought back and not reported missing: no longer linked.
                    gone = {ref.source_url for ref, _ in missing}
                    index.give_up_lost(mid, (index.textless_urls(mid, store) & lost) - gone)
                down = 0
            except Exception as exc:  # keep going; the meeting is retried next run
                stats["failed"] += 1
                error = f"{meeting.source_url}: {exc!r}"
                trouble = site_trouble(exc)
                if trouble:
                    down += 1
                    log.error(
                        "%s %s: failed, %s; retried next run (%s)",
                        source_id,
                        meeting.held_on,
                        trouble,
                        meeting.source_url,
                        exc_info=exc,
                        extra={"brief": True},
                    )
                else:
                    down = 0
                    log.exception(
                        "%s %s: failed (%s)", source_id, meeting.held_on, meeting.source_url
                    )
    except Exception as exc:
        error = repr(exc)
        raise
    finally:
        index.finish_run(
            run_id,
            fetched=stats["documents_new"],
            parsed=stats["meetings"],
            failed=stats["failed"],
            error=error,
        )
    return stats


# Set to stop every job after the meeting it is on (pipeline/archive.py
# sets it on SIGINT, so a run cut short still saves what it has).
stop = threading.Event()


# Sites collected at once by default. Each host still gets one request a
# second and each shared cloud its own limit (pipeline/http.py), so more jobs
# only means more different sites at the same time.
DEFAULT_JOBS = 6


def _took(seconds: float) -> str:
    seconds = round(seconds)
    if seconds < 60:
        return f"{seconds} s"
    minutes, seconds = divmod(seconds, 60)
    if minutes < 60:
        return f"{minutes} min {seconds} s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes} min"


def by_host(selected: list[tuple[str, Source]]) -> list[list[tuple[str, Source]]]:
    """Sources grouped by the host they are fetched from, in their original order.
    Two jobs never share a host: a council and its board, on the same site, are
    collected one after the other. The shared ``Pacer`` holds the per-host and
    shared-cloud limits in any case."""
    groups: dict[str, list[tuple[str, Source]]] = {}
    for sid, source in selected:
        groups.setdefault(urlsplit(source.base_url).netloc.lower(), []).append((sid, source))
    return list(groups.values())


def _n(count: int, one: str, many: str | None = None) -> str:
    return f"{count} {one if count == 1 else (many or one + 's')}"


def source_summary(sid: str, stats: dict, took: str) -> str:
    """One line per source, e.g. ``= luvn-aluehallitus: 1 meeting collected,
    71 new documents (37 files); 75 already complete; 25 s``."""
    parts = []
    if stats["meetings"]:
        part = f"{_n(stats['meetings'], 'meeting')} collected"
        if stats["documents_new"]:
            part += f", {_n(stats['documents_new'], 'new document')}"
            part += f" ({_n(stats['files_new'], 'file')})"
        parts.append(part)
    if stats.get("refetched"):
        parts.append(f"{_n(stats['refetched'], 'lost file')} fetched again")
    if stats["skipped"]:
        parts.append(f"{stats['skipped']} already complete")
    if not stats["meetings"]:
        parts.insert(0, "nothing new")
    if stats["missing"]:
        parts.append(f"{_n(stats['missing'], 'file')} not found")
    if stats["failed"]:
        parts.append(f"!! {stats['failed']} failed")
    if stats.get("stopped"):
        parts.append(f"!! {stats['stopped']} left for the next run")
    return f"= {sid}: {'; '.join(parts)}; {took}"


def _collect_one(sid: str, source: Source, client, store, index, args) -> int:
    """Collect one source; return its number of failed meetings or votes."""
    started = time.monotonic()
    if source.platform in IMPORTERS:
        importer = IMPORTERS[source.platform](client)
        stats = importer.import_source(
            sid, source, store, index, refresh=args.refresh, limit=args.limit
        )
        parts = [
            f"{_n(stats['votes'], 'vote')} imported in {_n(stats['meetings'], 'session')}",
            f"{stats['skipped']} already held",
        ]
        if stats["needs_review"]:
            parts.append(f"{stats['needs_review']} marked for review")
        if stats["rejected"]:
            parts.append(f"{stats['rejected']} annulled")
        if stats["failed"]:
            parts.append(f"!! {stats['failed']} failed")
        print(f"= {sid}: {'; '.join(parts)}; {_took(time.monotonic() - started)}", flush=True)
        return stats["failed"]
    adapter = ADAPTERS[source.platform](client)
    stats = backfill_source(
        sid,
        source,
        adapter,
        store,
        index,
        refresh=args.refresh,
        limit=args.limit,
        oldest_first=args.oldest_first,
    )
    print(source_summary(sid, stats, _took(time.monotonic() - started)), flush=True)
    return stats["failed"] + int(bool(stats["stopped"]))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("sources", nargs="*", help="source ids from config/sources.yaml (default: all)")
    p.add_argument(
        "--contact",
        default=os.environ.get("VAHTI_CONTACT"),
        help="contact email for the User-Agent (or set VAHTI_CONTACT)",
    )
    p.add_argument(
        "--data-dir",
        type=Path,
        default=Path(os.environ.get("VAHTI_DATA_DIR", "data")),
        help="where raw/ and vahti.sqlite go (default: ./data)",
    )
    p.add_argument("--config", type=Path, help="alternative sources.yaml")
    p.add_argument(
        "--kind",
        choices=list(KINDS),
        help="with no source ids: only sources of this org_kind (default: the kinds in"
        " VAHTI_KINDS, else parliament and county)",
    )
    p.add_argument(
        "--since", type=dt.date.fromisoformat, help="override the earliest meeting date, YYYY-MM-DD"
    )
    p.add_argument(
        "--all-years", action="store_true", help="ignore 'since' and collect every listed meeting"
    )
    p.add_argument(
        "--limit", type=int, help="process at most N meetings (or Eduskunta votes) per source"
    )
    p.add_argument(
        "--refresh", action="store_true", help="re-download everything, even completed meetings"
    )
    p.add_argument(
        "--jobs",
        type=int,
        default=int(os.environ.get("VAHTI_JOBS", str(DEFAULT_JOBS))),
        help=f"collect up to N sites at once (default {DEFAULT_JOBS}, or VAHTI_JOBS); each site"
        " (host) still gets at most one request a second, and each shared cloud ("
        + ", ".join(f"*.{c} {n:g}" for c, n in SHARED_CLOUDS.items())
        + ") at most that many a second",
    )
    p.add_argument(
        "--oldest-first",
        action="store_true",
        help="collect each source's oldest listed meeting first (the archive)",
    )
    p.add_argument(
        "--raw",
        choices=("local", "r2"),
        default="local",
        help="where raw files go: <data dir>/raw (default) or the R2 bucket in VAHTI_R2_*"
        " (docs/archive.md)",
    )
    p.add_argument("-v", "--verbose", action="store_true")
    args = p.parse_args(argv)

    setup_logging(args.verbose)

    sources = load_sources(args.config)
    kinds = (args.kind,) if args.kind else collected_kinds()
    wanted = args.sources or [
        sid
        for sid, s in sources.items()
        if s.enabled and (s.org_kind in kinds or (s.pilot and not args.kind))
    ]
    unknown = [s for s in wanted if s not in sources]
    if unknown:
        p.error(f"unknown source(s): {', '.join(unknown)}; known: {', '.join(sources)}")
    disabled = [s for s in wanted if not sources[s].enabled]
    if disabled:
        p.error(
            "not collected yet: "
            + "; ".join(f"{s} ({sources[s].note or 'disabled'})" for s in disabled)
        )
    if not args.contact:
        p.error("set a contact email with --contact or VAHTI_CONTACT")

    store = R2RawStore() if args.raw == "r2" else LocalRawStore(args.data_dir)
    selected = []
    for sid in wanted:
        source = sources[sid]
        if args.all_years:
            source = replace(source, since=None)
        elif args.since:
            source = replace(source, since=args.since)
        selected.append((sid, source))

    pacer = Pacer()  # shared by the jobs: per-host and shared-cloud limits hold across them
    started = time.monotonic()

    def collect_group(group: list[tuple[str, Source]]) -> tuple[int, list[str]]:
        """Collect sources one after another, with this thread's own client and connection."""
        failed, failed_sources = 0, []
        index = Index.open(args.data_dir)
        try:
            with PoliteClient(args.contact, pacer=pacer) as client:
                for sid, source in group:
                    if stop.is_set():
                        break
                    try:
                        failed += _collect_one(sid, source, client, store, index, args)
                    except RobotsDisallowed as exc:  # the site's choice, not a bug
                        failed += 1
                        failed_sources.append(f"{sid} (robots.txt)")
                        log.warning(
                            "%s: skipped, robots.txt on %s disallows VahtiBot%s",
                            sid,
                            urlsplit(exc.url).netloc,
                            f" ({exc.rule})" if exc.rule else "",
                        )
                    except Exception as exc:  # one broken source must not stop the rest
                        failed += 1
                        failed_sources.append(f"{sid} ({site_trouble(exc) or type(exc).__name__})")
                        log.error(
                            "%s: collect failed, skipping it: %s: %s",
                            sid,
                            type(exc).__name__,
                            exc,
                            exc_info=args.verbose,
                        )
        finally:
            index.close()
        return failed, failed_sources

    jobs = max(1, args.jobs)
    sqlite_jobs = jobs > 1 and not dbmod.is_postgres_url(dbmod.database_url())
    if sqlite_jobs:
        # Several writers on one SQLite file: write-ahead logging lets them
        # take turns (connect_sqlite waits up to a minute for the lock),
        # folded back into the one file at the end.
        db = dbmod.connect(args.data_dir)
        db.execute("PRAGMA journal_mode=WAL")
        db.close()
    groups = by_host(selected)
    failed = 0
    failed_sources: list[str] = []
    if jobs == 1:
        results = [collect_group(selected)]
    else:
        log.info("collecting %d sites with %d jobs", len(groups), jobs)
        Index.open(args.data_dir).close()  # applies any pending migration once, before the threads
        with ThreadPoolExecutor(max_workers=jobs) as pool:
            results = list(pool.map(collect_group, groups))
    for n, names in results:
        failed += n
        failed_sources += names
    if sqlite_jobs:
        db = dbmod.connect(args.data_dir)
        db.execute("PRAGMA journal_mode=DELETE")
        db.close()
    print(
        f"Collected {len(selected)} sources in {_took(time.monotonic() - started)}, {jobs} at once"
    )
    if failed_sources:
        print(
            "Sources that failed to collect (why: grep the log for 'collect failed'): "
            + ", ".join(failed_sources)
        )
    print(f"Output: {args.data_dir.resolve()}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
