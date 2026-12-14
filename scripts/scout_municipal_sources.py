"""Find where each municipality publishes its meeting documents.

A one-off survey for docs/municipalities/: for every council in
docs/municipalities/councils-2025.csv it finds the municipality's website,
reads the front page and the pages about decision-making it links to
(pöytäkirjat, esityslistat, päätöksenteko, protokoll ...), and records
every link to a known meeting-document platform. Then it reads each platform
host's robots.txt and says whether VahtiBot may fetch the meeting pages.

Politely, through pipeline.http.PoliteClient: robots.txt is respected for
every page read here too, one request a second per host. Writes
docs/municipalities/sources-survey.csv.

    uv run python scripts/scout_municipal_sources.py [--only 837,091] [--workers 16]
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import json
import logging
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from pipeline.http import (  # noqa: E402
    USER_AGENT_TEMPLATE,
    PoliteClient,
    Robots,
    RobotsDisallowed,
)
from pipeline.people import fold  # noqa: E402

DIR = Path("docs/municipalities")
# VahtiBot with VAHTI_CONTACT, as the collectors identify themselves; without
# it, the project's address.
USER_AGENT = (
    USER_AGENT_TEMPLATE.format(contact=os.environ["VAHTI_CONTACT"])
    if os.environ.get("VAHTI_CONTACT")
    else "VahtiBot/0.1 (+https://xn--nestykset-u2aa.fi/)"
)

# Words in a link's address or text that point to decision-making pages.
TOPIC = re.compile(
    r"p[aä][aä]t[oö]ks|p[oö]yt[aä]kirj|esityslist|kokousasiakirj|kokoukset|valtuusto"
    r"|protokoll|beslutsfattande|f[oö]redragningslist|m[oö]teshandling|fullm[aä]ktige"
    r"|dynasty|cloudnc|tweb|asiakirj",
    re.I,
)

# Words that point straight at meeting documents: such links are read first.
STRONG = re.compile(
    r"p[oö]yt[aä]kirj|esityslist|kokousasiakirj|kokoukset|viranhaltijap|p[aä][aä]t[oö]kset"
    r"|protokoll|f[oö]redragningslist|m[oö]teshandling|beslut",
    re.I,
)


def priority(href: str, text: str) -> int:
    return 0 if STRONG.search(text) else 1 if STRONG.search(href) else 2


# (platform, pattern on a link) in order of preference.
PLATFORMS = [
    ("cloudnc", re.compile(r"//[^/]*\.cloudnc\.fi", re.I)),
    ("dynasty", re.compile(r"oncloudos\.com|DREQUEST\.PHP|dynasty|d10julk", re.I)),
    ("tweb", re.compile(r"ktwebbin|ktwebscr|\.tweb\.fi|triplancloud\.fi|/tweb/", re.I)),
    ("ahjo", re.compile(r"paatokset\.hel\.fi|//ahjo\.|/ahjo/", re.I)),
    ("mfiles", re.compile(r"m-?files", re.I)),
    ("kuntaportaali", re.compile(r"/kokous/|/meetings?/", re.I)),
]

# A path on each platform that the collector would fetch, to test robots.txt on.
PROBE_PATH = {
    "cloudnc": "/fi-FI/Toimielimet",
    "dynasty": "/cgi/DREQUEST.PHP?page=meeting_handlers",
    "tweb": "/ktwebbin/dbisa.dll/ktwebscr/pk_tek_tweb.htm",
    "ahjo": "/fi/paattajat",
    "mfiles": "/",
    "kuntaportaali": "/",
}


class Links(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[tuple[str, str]] = []
        self._href: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "a" and a.get("href"):
            self._href, self._text = a["href"], []
        elif tag in ("iframe", "frame") and a.get("src"):
            self.links.append((a["src"], "iframe"))

    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            self.links.append((self._href, " ".join("".join(self._text).split())))
            self._href = None


def client() -> PoliteClient:
    c = PoliteClient("survey@localhost", timeout=15.0, max_retries=0, robots_timeout=10.0)
    c.user_agent = USER_AGENT
    c._client.headers["User-Agent"] = USER_AGENT
    return c


# Websites not at <name>.fi.
KNOWN_SITES = {
    "564": "www.ouka.fi",
    "091": "www.hel.fi",
    "536": "www.nokiankaupunki.fi",
    "284": "www.koski.fi",
}


def domains(name_fi: str, name_sv: str, code: str = "") -> list[str]:
    out: list[str] = [KNOWN_SITES[code]] if code in KNOWN_SITES else []
    for name in (name_fi, name_sv):
        base = fold(name)
        for d in (base.replace(" ", ""), base.replace(" ", "-")):
            for host in (f"www.{d}.fi", f"{d}.fi"):
                if host not in out:
                    out.append(host)
    return out


def check_robots(platform: str, url: str) -> tuple[str, str]:
    """('allowed' | 'disallowed' | 'no robots.txt' | 'unreachable', blocking rule)
    for VahtiBot on the platform's meeting pages at ``url``'s host."""
    parts = urlsplit(url)
    origin = f"{parts.scheme or 'https'}://{parts.netloc}"
    text = None
    with httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=20.0) as c:
        for _ in range(2):
            try:
                resp = c.get(origin + "/robots.txt", follow_redirects=True)
            except httpx.HTTPError:
                time.sleep(2)
                continue
            if resp.status_code >= 500:
                time.sleep(2)
                continue
            text = "" if resp.status_code >= 400 else resp.text
            break
    if text is None:
        return "unreachable", ""
    if not text.strip():
        return "no robots.txt", ""
    r = Robots(text, USER_AGENT)
    paths = [PROBE_PATH[platform], parts.path + ("?" + parts.query if parts.query else "")]
    rules = [r.blocking_rule(p or "/") for p in paths]
    rule = next((x for x in rules if x), "")
    return ("disallowed", rule) if rule else ("allowed", "")


def links_of(c: PoliteClient, url: str) -> tuple[str, list[tuple[str, str]]]:
    resp = c.get(url)
    if "html" not in resp.headers.get("content-type", "html"):
        return str(resp.url), []
    p = Links()
    with contextlib.suppress(Exception):  # a broken page still gives its links
        p.feed(resp.text)
    return str(resp.url), [(urljoin(str(resp.url), h), t) for h, t in p.links]


def survey(row: dict, max_pages: int = 8) -> dict:
    out = {
        "code": row["code"],
        "name_fi": row["name_fi"],
        "website": "",
        "platform": "",
        "platform_url": "",
        "other_platforms": "",
        "robots": "",
        "robots_rule": "",
        "decision_pages": "",
        "error": "",
    }
    with client() as c:
        home = None
        for host in domains(row["name_fi"], row["name_sv"], row["code"]):
            try:
                home, links = links_of(c, f"https://{host}/")
                break
            except RobotsDisallowed as e:
                out["error"] = f"website robots.txt: {e.rule}"
                out["website"] = f"https://{host}/"
                return out
            except (httpx.HTTPError, ValueError):
                continue
        if home is None:
            out["error"] = "website not found"
            return out
        out["website"] = home
        site = urlsplit(home).netloc.removeprefix("www.")
        seen = {home}
        found: list[tuple[str, str]] = []
        queue = [(priority(h, t), h) for h, t in links if TOPIC.search(h) or TOPIC.search(t)]
        pages = []
        all_links = list(links)
        deadline = time.monotonic() + 120
        while queue and len(pages) < max_pages and time.monotonic() < deadline:
            queue.sort(key=lambda q: q[0])
            url = queue.pop(0)[1].split("#")[0]
            if url in seen or not url.startswith("http"):
                continue
            seen.add(url)
            if any(p.search(url) for _, p in PLATFORMS[:5]):
                continue  # a platform link: recorded, not crawled here
            if urlsplit(url).netloc.removeprefix("www.") != site:
                continue
            if re.search(r"\.(pdf|docx?|xlsx?|jpg|png)$", url, re.I):
                continue
            try:
                _, more = links_of(c, url)
            except (RobotsDisallowed, httpx.HTTPError, ValueError):
                continue
            pages.append(url)
            all_links += more
            queue += [(priority(h, t), h) for h, t in more if TOPIC.search(h) or TOPIC.search(t)]
        out["decision_pages"] = " ".join(pages[:3])
        for href, _ in all_links:
            for name, pat in PLATFORMS[:5]:
                if pat.search(href):
                    found.append((name, href))
                    break
        if not found:
            out["platform"] = "own-site" if pages else "unknown"
            return out
        # The platform linked most often, its most common host.
        counts: dict[str, int] = {}
        for name, _ in found:
            counts[name] = counts.get(name, 0) + 1
        best = max(counts, key=lambda k: (counts[k], -[p for p, _ in PLATFORMS].index(k)))
        hrefs = [h for n, h in found if n == best]
        hosts: dict[str, int] = {}
        for h in hrefs:
            hosts[urlsplit(h).netloc] = hosts.get(urlsplit(h).netloc, 0) + 1
        host = max(hosts, key=hosts.get)
        out["platform"] = best
        out["platform_url"] = next(h for h in hrefs if urlsplit(h).netloc == host)
        out["other_platforms"] = " ".join(sorted({n for n, _ in found} - {best}))
        out["robots"], out["robots_rule"] = check_robots(best, out["platform_url"])
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="municipality codes, comma-separated")
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument(
        "--recheck",
        action="store_true",
        help="survey again the municipalities with no platform found, and re-read robots.txt"
        " of every platform host",
    )
    ap.add_argument("--out", type=Path, default=DIR / "sources-survey.csv")
    args = ap.parse_args()
    logging.basicConfig(level=logging.WARNING)
    rows = list(csv.DictReader((DIR / "councils-2025.csv").open()))
    if args.only:
        keep = set(args.only.split(","))
        rows = [r for r in rows if r["code"] in keep]
    # Results go to a JSON-lines file as they come, so a run that stops can resume.
    partial = args.out.with_suffix(".jsonl")
    done = {}
    if partial.exists():
        for line in partial.read_text().splitlines():
            r = json.loads(line)
            done[r["code"]] = r
    if args.recheck:
        for code, r in list(done.items()):
            if r["platform"] in ("", "unknown", "own-site") or r["error"]:
                del done[code]
        with ThreadPoolExecutor(args.workers) as pool:
            checked = pool.map(
                lambda r: check_robots(r["platform"], r["platform_url"]), done.values()
            )
            for r, (status, rule) in zip(list(done.values()), checked, strict=True):
                r["robots"], r["robots_rule"] = status, rule
        partial.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in done.values()))
    todo = [r for r in rows if r["code"] not in done]
    with ThreadPoolExecutor(args.workers) as pool, partial.open("a") as log:
        for fut in as_completed([pool.submit(survey, r) for r in todo]):
            res = fut.result()
            print(
                f"{res['code']} {res['name_fi']:<20} {res['platform']:<10} {res['robots']:<10} "
                f"{res['platform_url'][:70]} {res['error']}",
                flush=True,
            )
            log.write(json.dumps(res, ensure_ascii=False) + "\n")
            log.flush()
            done[res["code"]] = res
    # Municipalities the crawl could not place, looked up by hand (web search).
    manual = {r["code"]: r for r in csv.DictReader((DIR / "sources-manual.csv").open())}
    results = []
    for row in rows:
        if row["code"] not in done:
            continue
        r = {**done[row["code"]], "found_by": "crawl"}
        m = manual.get(row["code"])
        if m:
            r.update(
                website=m["website"],
                platform=m["platform"],
                platform_url=m["platform_url"],
                error=m["note"],
                found_by="web search",
                robots="",
                robots_rule="",
            )
            if m["platform_url"] and m["platform"] in PROBE_PATH:
                r["robots"], r["robots_rule"] = check_robots(m["platform"], m["platform_url"])
            elif m["platform_url"]:
                r["robots"], r["robots_rule"] = check_robots("mfiles", m["platform_url"])
        results.append(r)
    with args.out.open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(results[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(results)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
