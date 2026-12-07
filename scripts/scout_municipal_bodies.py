"""List the bodies (toimielimet) each municipality publishes meetings for.

A one-off survey for docs/municipalities/. For every municipality that
docs/municipalities/sources-survey.csv puts on Dynasty or CloudNC (the
platforms Vahtija has adapters for) it reads the platform's list of bodies,
the same page the adapters read to find a body by name (Dynasty
``DREQUEST.PHP?page=meeting_handlers``, CloudNC ``/fi-FI/Toimielimet``), and
sorts each body into a kind: council, board, committee, section, and so on.

Writes docs/municipalities/bodies.csv (one row per body) and
docs/municipalities/sources-draft.yaml: a sources.yaml row for the council
and the board of each, in the shape pipeline/config/sources.yaml uses,
``enabled: false`` until municipalities are collected (docs/storage.md).

Politely, through pipeline.http.PoliteClient (robots.txt respected).

    uv run python scripts/scout_municipal_bodies.py [--workers 16]
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from scout_municipal_sources import DIR, client  # noqa: E402

from pipeline.adapters import cloudnc, dynasty  # noqa: E402
from pipeline.adapters.base import decode_html  # noqa: E402
from pipeline.http import RobotsDisallowed  # noqa: E402

# (kind, pattern on the body's name), first match wins.
KINDS = [
    ("section", re.compile(r"jaost|sektion|jaos\b", re.I)),
    ("council", re.compile(r"valtuusto\b|valtuusto$|fullmäktige$", re.I)),
    ("board", re.compile(r"(kunnan|kaupungin)hallitus|(kommun|stads)styrelse", re.I)),
    ("audit", re.compile(r"tarkastuslautakunta|revisionsnämnd", re.I)),
    ("election", re.compile(r"vaalilautakunta|vaalitoimikunta|valnämnd|centralvalnämnd", re.I)),
    ("committee", re.compile(r"lautakunta|nämnd|valiokunta|utskott", re.I)),
    ("advisory", re.compile(r"neuvosto|råd\b|rådet|nuorisovaltuusto|ungdomsfullmäktige", re.I)),
    ("other", re.compile(r".")),
]
# Councils of young people and the like are advisory, not elected councils.
ADVISORY_FIRST = re.compile(r"nuoriso|ungdoms|vanhus|vammais|äldre|handikapp", re.I)


def kind_of(name: str) -> str:
    if ADVISORY_FIRST.search(name):
        return "advisory"
    return next(k for k, pat in KINDS if pat.search(name))


def handlers_url(platform: str, url: str) -> str:
    parts = urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}"
    if platform == "cloudnc":
        return origin + "/fi-FI/Toimielimet"
    path = parts.path
    m = re.search(r"(?i)^(.*?/cgi/DREQUEST\.PHP)", path)
    if m:
        path = m.group(1)
    else:
        path = re.sub(r"(?i)/kokous/.*$", "", path).rstrip("/") + "/cgi/DREQUEST.PHP"
    return origin + path + "?page=meeting_handlers"


def bodies_of(row: dict) -> dict:
    out = {"code": row["code"], "bodies": [], "error": "", "list_url": ""}
    url = handlers_url(row["platform"], row["platform_url"])
    out["list_url"] = url
    try:
        with client() as c:
            resp = c.get(url)
    except RobotsDisallowed as e:
        out["error"] = f"robots.txt: {e.rule}"
        return out
    except (httpx.HTTPError, ValueError) as e:
        out["error"] = type(e).__name__
        return out
    html = decode_html(resp.content, resp.charset_encoding)
    parse = cloudnc.parse_body_list if row["platform"] == "cloudnc" else dynasty.parse_body_list
    out["bodies"] = [(name, href) for name, href in parse(html, str(resp.url)) if name.strip()]
    if not out["bodies"]:
        out["error"] = "no bodies listed"
    return out


def source_rows(council: dict, row: dict, bodies: list[tuple[str, str]]) -> list[dict]:
    """sources.yaml rows for the council and the board."""
    out = []
    for kind in ("council", "board"):
        found = [(n, u) for n, u in bodies if kind_of(n) == kind]
        if not found:
            continue
        name, url = found[0]
        parts = urlsplit(url)
        body_path = parts.path + ("?" + parts.query if parts.query else "")
        base = f"{parts.scheme}://{parts.netloc}"
        word = "valtuusto" if kind == "council" else "hallitus"
        allowed = row["robots"] in ("allowed", "no robots.txt")
        entry = {
            "id": f"{council['slug']}-{word}",
            "org": council["slug"],
            "org_name_fi": council["name_fi"],
            "org_name_sv": council["name_sv"] if council["name_sv"] != council["name_fi"] else None,
            "org_kind": "municipality",
            "platform": row["platform"],
            "base_url": base,
            "body_name_fi": name,
            "body_kind": kind,
            "body_path": body_path,
            "since": dt.date(2025, 6, 1),
            "enabled": False,
            "note": "municipalities wait for a larger database plan (docs/storage.md)"
            + ("" if allowed else f"; robots.txt on {parts.netloc}: {row['robots']}"),
        }
        out.append({k: v for k, v in entry.items() if v is not None})
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    args = ap.parse_args()
    councils = {r["code"]: r for r in csv.DictReader((DIR / "councils-2025.csv").open())}
    rows = [
        r
        for r in csv.DictReader((DIR / "sources-survey.csv").open())
        if r["platform"] in ("dynasty", "cloudnc") and r["platform_url"]
    ]
    partial = DIR / "bodies.jsonl"
    done = {}
    if partial.exists():
        for line in partial.read_text().splitlines():
            r = json.loads(line)
            done[r["code"]] = r
    todo = [r for r in rows if r["code"] not in done]
    with ThreadPoolExecutor(args.workers) as pool, partial.open("a") as log:
        for fut in as_completed([pool.submit(bodies_of, r) for r in todo]):
            res = fut.result()
            print(res["code"], len(res["bodies"]), res["error"], flush=True)
            log.write(json.dumps(res, ensure_ascii=False) + "\n")
            log.flush()
            done[res["code"]] = res
    body_rows, sources = [], []
    for r in rows:
        res = done.get(r["code"])
        if not res:
            continue
        council = councils[r["code"]]
        for name, url in res["bodies"]:
            body_rows.append(
                {
                    "code": r["code"],
                    "municipality_fi": council["name_fi"],
                    "platform": r["platform"],
                    "body": name,
                    "kind": kind_of(name),
                    "url": url,
                }
            )
        sources += source_rows(council, r, res["bodies"])
    with (DIR / "bodies.csv").open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(body_rows[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(body_rows)
    header = (
        "# Draft sources.yaml rows for municipal councils and boards on platforms Vahtija\n"
        "# has adapters for, made by scripts/scout_municipal_bodies.py from each\n"
        "# platform's list of bodies. Not read by the pipeline: copy rows into\n"
        "# pipeline/config/sources.yaml to collect them. All are enabled: false.\n\n"
    )
    (DIR / "sources-draft.yaml").write_text(
        header + yaml.safe_dump({"sources": sources}, allow_unicode=True, sort_keys=False)
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
