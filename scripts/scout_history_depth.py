"""How far back each council's and board's meetings go online.

A one-off survey for docs/history-depth.md. For every council and board in
pipeline/config/sources.yaml and municipalities.yaml (counties, Eduskunta
aside, and municipalities) it reads the body's list of meetings with no
`since` limit, the same page the adapter reads, and records the earliest
and latest meeting listed, how many, and the earliest with minutes rather
than an agenda only. Dynasty, CloudNC and Tweb list every meeting on one
page; Helsinki's Ahjo is probed for the first meeting of each year.

Politely, through pipeline.http.PoliteClient (robots.txt respected, one
request a second per host). Writes docs/municipalities/history-depth.csv.

    just scout history [--only helsinki-valtuusto,...] [--workers 16]
"""

from __future__ import annotations

import argparse
import csv
import dataclasses
import datetime as dt
import json
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from scout_municipal_sources import DIR, client  # noqa: E402

from pipeline.adapters import (  # noqa: E402
    ADAPTERS,
    Source,
    ahjo,  # noqa: E402
)
from pipeline.backfill import load_sources  # noqa: E402

FIELDS = [
    "id",
    "org",
    "org_kind",
    "body_kind",
    "platform",
    "earliest",
    "earliest_minutes",
    "latest",
    "meetings",
    "per_year",
    "error",
]


def ahjo_depth(adapter, source: Source, first_year: int = 1990) -> list:
    """Helsinki: the first meeting of each year, newest year first, until
    three years in a row have none."""
    found = []
    empty = 0
    for year in range(dt.date.today().year, first_year - 1, -1):
        meeting = None
        for number in (1, 2, 3):
            meeting = adapter._meeting(source, ahjo.meeting_url(source, year, number))
            if meeting:
                break
        if meeting is None:
            empty += 1
            if empty >= 3:
                break
            continue
        empty = 0
        found.append(meeting)
    return found


def depth(sid: str, source: Source) -> dict:
    row = {f: "" for f in FIELDS}
    row.update(
        id=sid,
        org=source.org,
        org_kind=source.org_kind,
        body_kind=source.body_kind,
        platform=source.platform,
    )
    started = time.monotonic()
    try:
        with client() as c:
            adapter = ADAPTERS[source.platform](c)
            open_source = dataclasses.replace(source, since=None)
            if source.platform == "ahjo":
                meetings = ahjo_depth(adapter, open_source)
            else:
                meetings = list(adapter.list_meetings(open_source))
    except Exception as e:  # noqa: BLE001 - a survey records every failure and goes on
        row["error"] = f"{type(e).__name__}: {e}"[:200]
        return row
    if not meetings:
        row["error"] = "no meetings listed"
        return row
    days = sorted(m.held_on for m in meetings)
    minutes = sorted(m.held_on for m in meetings if m.status.startswith("minutes"))
    years = Counter(d.year for d in days)
    row.update(
        earliest=days[0].isoformat(),
        earliest_minutes=minutes[0].isoformat() if minutes else "",
        latest=days[-1].isoformat(),
        meetings=len(days) if source.platform != "ahjo" else "",
        per_year=" ".join(f"{y}:{n}" for y, n in sorted(years.items())),
    )
    print(
        f"{sid:<40} {row['earliest']} {len(days):>4}  {time.monotonic() - started:.0f}s", flush=True
    )
    return row


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="source ids, comma-separated")
    ap.add_argument("--workers", type=int, default=16)
    args = ap.parse_args()
    sources = {
        sid: s
        for sid, s in load_sources().items()
        if s.org_kind in ("county", "municipality")
        and s.body_kind in ("council", "board")
        and s.platform in ADAPTERS
    }
    if args.only:
        keep = set(args.only.split(","))
        sources = {k: v for k, v in sources.items() if k in keep}
    partial = DIR / "history-depth.jsonl"
    done = {}
    if partial.exists():
        for line in partial.read_text().splitlines():
            r = json.loads(line)
            done[r["id"]] = r
    todo = {k: v for k, v in sources.items() if k not in done}
    # One worker per host at a time would be politest; the client already
    # keeps to one request a second per host, so a host shared by many
    # municipalities (oncloudos.com is one host per municipality) is fine.
    with ThreadPoolExecutor(args.workers) as pool, partial.open("a") as log:
        futures = [pool.submit(depth, sid, s) for sid, s in todo.items()]
        for fut in as_completed(futures):
            r = fut.result()
            if r["error"]:
                print(f"{r['id']:<40} ERROR {r['error']}", flush=True)
            log.write(json.dumps(r, ensure_ascii=False) + "\n")
            log.flush()
            done[r["id"]] = r
    rows = [done[k] for k in sorted(done) if k in sources or not args.only]
    with (DIR / "history-depth.csv").open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
