"""A full-size model of the production database, to measure storage offline.

    uv run python scripts/storage_model.py postgresql://postgres:postgres@localhost:54322/model

Creates the database named in the URL (dropping it first if it exists),
applies the migrations from before the November 2026 slimming, fills them
with generated rows at production's row counts (docs/storage.md: 830
meetings, 24,555 agenda items, 4,815 votes, 718,000 ballots, ...), prints
`vahtija-db size`, then applies the packing migration and `repack` and prints
it again. --scale multiplies every count, for projections.

Values have realistic lengths. Text is drawn from a vocabulary with a long
tail of rare words, tuned so that zlib compresses a 800-character item
about as well as it compresses the real Pirha item pages in
tests/fixtures (to about 58%); real minutes may compress somewhat better.
The Eduskunta rosters change as they do in reality: the same ~200 members
vote on everything, with a substitution every few sessions. Nothing here
reads production; for real numbers run `just prod db size`.
"""

from __future__ import annotations

import argparse
import random
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from pipeline import db as dbmod  # noqa: E402
from pipeline.db_cli import repack, size_report  # noqa: E402

PACKING = "20261125120000"

_COMMON_TEXT = (
    "ja on että ei se hyvinvointialueen aluevaltuusto päättää esitys päätösehdotus "
    "aluehallitus valtuusto kokous pöytäkirja liite kohta asia käsittely "
    "hyväksyi esittelijä lisätietoja talousarvio investointi sosiaali terveys "
    "palvelut alueen vuonna 2025 2026 euroa milj. mukaan sekä tai kuin myös "
    "jonka joka tämän perusteella osalta vuoden kunnan kuntien henkilöstö "
    "sopimus hankinta strategia äänestys jaa ei tyhjä poissa ehdotus kannatettu "
    "muutosesitys pohjaesitys"
)
COMMON = _COMMON_TEXT.split()


class Words:
    """Finnish-looking words: a common core and a long tail of rare ones."""

    def __init__(self, rng: random.Random) -> None:
        self.rng = rng
        letters = "aaaaeeiiiittnnssllkkoouuääömrvpyhjd"
        self.tail = [
            "".join(rng.choice(letters) for _ in range(rng.randint(4, 13))) for _ in range(40_000)
        ]

    def text(self, n_chars: int) -> str:
        out: list[str] = []
        size = 0
        rng = self.rng
        while size < n_chars:
            r = rng.random()
            if r < 0.35:
                w = rng.choice(COMMON)
            else:
                w = self.tail[min(int(rng.paretovariate(0.9)) - 1, len(self.tail) - 1)
                              if r < 0.6 else rng.randrange(len(self.tail))]  # fmt: skip
            out.append(w)
            size += len(w) + 1
            if rng.random() < 0.08:
                out[-1] += ".\n" if rng.random() < 0.3 else "."
        return " ".join(out)[:n_chars]


def _db_url(url: str, name: str) -> str:
    return urlunsplit(urlsplit(url)._replace(path=f"/{name}"))


def build(url: str, scale: float, seed: int = 1) -> None:
    rng = random.Random(seed)
    words = Words(rng)
    name = urlsplit(url).path.lstrip("/")
    with psycopg.connect(_db_url(url, "postgres"), autocommit=True) as admin:
        admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        admin.execute(f'CREATE DATABASE "{name}"')
    old = Path(tempfile.mkdtemp()) / "migrations"
    old.mkdir()
    for p in dbmod.migration_files():
        if p.name < PACKING:
            (old / p.name).write_text(p.read_text())
    pg = dbmod.connect_postgres(url, migrate=False)
    dbmod.apply_migrations(pg, old)
    pg.close()

    def n(x: float) -> int:
        return max(1, round(x * scale))

    conn = psycopg.connect(url)
    copy = lambda table, cols, rows: _copy(conn, table, cols, rows)  # noqa: E731
    t0 = time.time()

    # Organisations: Parliament and 21 counties; one body each.
    orgs = [(1, "eduskunta", "Eduskunta", "parliament")] + [
        (i, f"county{i}", f"Hyvinvointialue {i}", "county") for i in range(2, 23)
    ]
    copy("organisation", ["id", "slug", "name_fi", "kind", "platform", "base_url"],
         [(i, s, f, k, "x", "https://example.org") for i, s, f, k in orgs])  # fmt: skip
    copy("body", ["id", "organisation_id", "name_fi", "kind"],
         [(i, i, "Täysistunto" if i == 1 else "Aluevaltuusto", "council")
          for i, *_ in orgs])  # fmt: skip

    # Meetings: ~450 Eduskunta sessions, ~380 county meetings.
    n_edu_meet, n_cty_meet = n(450), n(380)
    meetings = []
    for m in range(1, n_edu_meet + n_cty_meet + 1):
        body = 1 if m <= n_edu_meet else rng.randint(2, 22)
        day = f"20{rng.randint(22, 26)}-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}"
        meetings.append((m, body, day, f"https://example.org/meeting/{m}", "minutes"))
    copy("meeting", ["id", "body_id", "held_on", "source_url", "listed_status"], meetings)

    # Documents: one vote_data per Eduskunta vote, ~60 per county meeting.
    docs, doc_id, meeting_docs = [], 0, {}
    n_edu_votes = n(3600)
    for v in range(n_edu_votes):
        doc_id += 1
        m = 1 + v % n_edu_meet
        meeting_docs.setdefault(m, []).append(doc_id)
        docs.append((doc_id, m, "vote_data", f"https://avoindata.eduskunta.fi/x/{doc_id}"))
    for m in range(n_edu_meet + 1, n_edu_meet + n_cty_meet + 1):
        for k in range(60):
            doc_id += 1
            meeting_docs.setdefault(m, []).append(doc_id)
            kind = "minutes" if k == 0 else ("item" if k < 25 else "attachment")
            docs.append((doc_id, m, kind, f"https://example.org/doc/{doc_id}/liite.pdf"))
    copy(
        "document",
        ["id", "meeting_id", "kind", "source_url", "title", "r2_key", "sha256", "fetched_at",
         "extracted_at"],
        ((d, m, k, u, words.text(40), f"raw/x/{rng.getrandbits(256):064x}.pdf",
          f"{rng.getrandbits(256):064x}", "2026-11-01T00:00:00+00:00",
          "2026-11-01T00:00:00+00:00") for d, m, k, u in docs),
    )  # fmt: skip

    # Extracted page text: ~300 pages of ~2,000 characters per county meeting.
    county_docs = [d for d, m, k, _ in docs if k != "vote_data"]
    pages = n(112_000)
    copy("document_text", ["document_id", "page_no", "text"],
         ((county_docs[i % len(county_docs)], 1 + i // len(county_docs),
           words.text(rng.randint(800, 3200))) for i in range(pages)))  # fmt: skip
    copy("extraction", ["document_id", "status", "method", "pages", "chars", "extracted_at"],
         ((d, "ok", "pdf", 5, 9000, "2026-11-01") for d in county_docs))  # fmt: skip

    # Agenda items: one per Eduskunta vote (short text), the rest county items.
    n_items = n(24_555)
    items, edu_items = [], []
    for i in range(1, n_items + 1):
        if i <= n_edu_votes:
            m = 1 + (i - 1) % n_edu_meet
            text, src = words.text(rng.randint(150, 600)), "api"
            edu_items.append(i)
        else:
            m = rng.randint(n_edu_meet + 1, n_edu_meet + n_cty_meet)
            text, src = words.text(int(rng.lognormvariate(7.4, 0.7))), "item_page"
        items.append((i, m, str(i), words.text(70), text, meeting_docs[m][0], src))
    copy("agenda_item", ["id", "meeting_id", "section_no", "title", "text", "document_id",
                         "source", "vote_candidate", "vote_terms", "updated_at"],
         ((i, m, s, t, x, d, src, 0, "[]", "2026-11-01")
          for i, m, s, t, x, d, src in items))  # fmt: skip

    # Votes and ballots. Eduskunta: 199 voters from a membership that changes
    # by one substitute every ~40 votes, and a party switch now and then.
    mps = [(f"{words.text(9).title()} {words.text(7).title()}", rng.choice(
        ["kok", "ps", "sd", "kesk", "vihr", "vas", "r", "kd", "liik"]), str(1000 + i))
        for i in range(199)]  # fmt: skip
    next_mp = 1199
    votes, ballots = [], []
    vid = 0
    for k, item in enumerate(edu_items):
        if k and k % 40 == 0:
            j = rng.randrange(len(mps))
            mps[j] = (f"{words.text(9).title()} {words.text(7).title()}", mps[j][1], str(next_mp))
            next_mp += 1
        if k and k % 400 == 0:
            j = rng.randrange(len(mps))
            mps[j] = (mps[j][0], "liik", mps[j][2])
        vid += 1
        votes.append((vid, item, 1, f"eduskunta:{vid}"))
        for name, party, ext in mps:
            choice = rng.choices(["yes", "no", "blank", "absent"], [50, 35, 2, 13])[0]
            ballots.append((vid, name, party, ext, choice))
    county_items = [i for i, *_ in items[n_edu_votes:]]
    n_cty_votes = n(4815) - len(votes)
    councils: dict[int, list[str]] = {}
    seqs: dict[int, int] = {}
    for _ in range(max(0, n_cty_votes)):
        vid += 1
        item = rng.choice(county_items)
        seqs[item] = seqs.get(item, 0) + 1
        votes.append((vid, item, seqs[item], None))
        if rng.random() < 0.6:  # named ballots for about 60% of county votes
            body = rng.randint(2, 22)
            members = councils.setdefault(body, [words.text(16).title() for _ in range(79)])
            present = [mb for mb in members if rng.random() < 0.9]
            ballots += [(vid, mb, None, None, rng.choice(["yes", "no", "blank"])) for mb in present]
    copy("vote", ["id", "agenda_item_id", "seq", "question", "status", "problems", "extracted_by",
                  "external_id", "source_quote", "created_at", "updated_at", "stated_yes",
                  "stated_no"],
         ((v, i, s, words.text(120), "valid", "[]", "source" if e else "codex", e,
           None if e else words.text(200), "2026-11-01", "2026-11-01", 100, 80)
          for v, i, s, e in votes))  # fmt: skip
    # Unique (vote_id, name): the generator can repeat a county name.
    seen: set[tuple[int, str]] = set()
    unique = [b for b in ballots if (b[0], b[1]) not in seen and not seen.add((b[0], b[1]))]
    copy("ballot", ["vote_id", "name", "party", "person_external_id", "choice"], unique)

    conn.commit()
    print(f"generated in {time.time() - t0:.0f} s: {len(votes):,} votes, {len(unique):,} ballots,"
          f" {n_items:,} items, {pages:,} pages", file=sys.stderr)  # fmt: skip
    with conn.cursor() as cur:
        cur.execute("ANALYZE")
    conn.commit()
    conn.close()


def _copy(conn, table, cols, rows) -> None:
    with conn.cursor() as cur, cur.copy(f"COPY {table} ({', '.join(cols)}) FROM STDIN") as cp:
        for r in rows:
            cp.write_row(r)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("url", help="a Postgres URL; its database is dropped and created")
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--data-dir", type=Path, default=Path(tempfile.mkdtemp()))
    args = parser.parse_args(argv)
    build(args.url, args.scale)

    pg = dbmod.connect_postgres(args.url, migrate=False)
    print("== Before (migrations up to November 24, 2026)\n")
    print(size_report(pg))
    t0 = time.time()
    dbmod.apply_migrations(pg)
    t1 = time.time()
    pg.data_dir = args.data_dir
    stats = repack(pg, args.data_dir)
    t2 = time.time()
    print(
        f"\n== After the packing migration ({t1 - t0:.0f} s)"
        f" and repack ({t2 - t1:.0f} s): {stats}\n"
    )
    print(size_report(pg))
    store = args.data_dir / "text.sqlite"
    print(f"\nLocal text store: {store.stat().st_size / 1024 / 1024:,.1f} MB at {store}")
    pg.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
