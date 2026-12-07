"""How big Vahtija gets with Eduskunta, every wellbeing county and every
municipal council from 2020 on, against each platform limit.

    uv run python scripts/scale_projection.py

No database needed: the per-row sizes are production's (`just prod db size`,
25 November 2026, after the repack), the workload numbers are assumptions
written out below, and the limits are the platforms' published ones
(checked November 2026). docs/storage.md has the output and what was done
about each limit. Change an assumption here and run it again.
"""

from __future__ import annotations

import math

KB, MB, GB = 1e3, 1e6, 1e9

# --- Workload (assumptions; check against the first municipalities) --------
YEARS = 7.0  # 1 January 2020 to the end of 2026
COUNTY_YEARS = 4.83  # the county councils started on 1 March 2022
MUNICIPALITIES = 308
COUNTIES = 21

PARL_VOTES_YEAR = 800  # production: 2,913 votes since April 2023
PARL_SESSIONS_YEAR = 110  # sessions with at least one vote
PARL_ITEMS_PER_VOTE = 0.16  # production: 464 items for 2,913 votes
PARL_SEATS = 200

COUNTY_MEETINGS_YEAR = 10
COUNTY_ITEMS = 25  # per meeting
COUNTY_VOTES = 2  # named votes per meeting
COUNTY_VOTERS = 79

MUNI_MEETINGS_YEAR = 10  # councils (valtuusto) only
MUNI_ITEMS = 15
MUNI_VOTES = 1
MUNI_VOTERS = 29  # about 8,900 seats over 308 councils

DOCS_PER_ITEM = 3.0  # item page, attachments, minutes; production counties ~3
RAW_PER_DOC = 250 * KB  # PDF and HTML average (assumption; not measured)
TEXT_PER_DOC = 12 * KB  # extracted page text in data/text.sqlite (model: 0.9 MB/meeting)
REQUESTS_PER_MEETING_EXTRA = 3  # listing and meeting pages besides the documents
VOTE_CANDIDATES = 0.065  # production: 132 LLM replies for 2,032 county items

PEOPLE = {"MPs": 330, "county councillors": 2_800, "municipal councillors": 22_000}

# --- Per-row sizes in production (bytes, indexes included) -----------------
ITEM_COUNCIL = 2_600  # agenda_item with compressed text (item_page rows)
ITEM_PARL = 300  # agenda_item from the API, no text
DOCUMENT = 775  # document row
EXTRACTION = 100
VOTE = 400
ROSTER_MEMBER = 116  # council rosters are rarely shared
LLM_PER_CANDIDATE = 2_200  # llm_cache and vote_extraction
VOTE_TEXT_PER_ITEM = 200  # vote-list attachments kept for step 3 (vote_text)
PERSON = 1_350  # person and its names, ids, seats, links
MEETING = 400
FIXED = 12 * MB  # catalogs and the like: 29.4 MB on disk for 17.7 MB of tables

# --- Site -------------------------------------------------------------------
LOCALES = 3
STATIC_FIXED_PER_LOCALE = 8  # landing, about, 404, level pages, indexes
PARTIES = 15
ASSETS = 60  # CSS, fonts, scripts, images, open data files
MEETINGS_PER_SHARD = 8
PERSON_SHARDS = 1024

# --- Limits -----------------------------------------------------------------
SUPABASE_FREE_DB = 500 * MB
SUPABASE_FREE_EGRESS = 5 * GB  # a month
SUPABASE_PRO_DISK = 8 * GB
SUPABASE_PRO_EGRESS = 250 * GB
CF_FREE_FILES = 20_000
CF_PAID_FILES = 100_000
CF_MAX_FILE = 25 * 1024**2
ACTIONS_CACHE = 10 * GB
R2_FREE = 10 * GB
ACTIONS_JOB_HOURS = 6


def projection() -> dict[str, float]:
    p: dict[str, float] = {}
    parl_votes = PARL_VOTES_YEAR * YEARS
    parl_sessions = PARL_SESSIONS_YEAR * YEARS
    county_meetings = COUNTIES * COUNTY_MEETINGS_YEAR * COUNTY_YEARS
    muni_meetings = MUNICIPALITIES * MUNI_MEETINGS_YEAR * YEARS
    council_meetings = county_meetings + muni_meetings
    council_items = county_meetings * COUNTY_ITEMS + muni_meetings * MUNI_ITEMS
    council_docs = council_items * DOCS_PER_ITEM
    council_votes = county_meetings * COUNTY_VOTES + muni_meetings * MUNI_VOTES
    council_ballots = (
        county_meetings * COUNTY_VOTES * COUNTY_VOTERS + muni_meetings * MUNI_VOTES * MUNI_VOTERS
    )
    people = sum(PEOPLE.values())
    p.update(
        parl_votes=parl_votes,
        parl_sessions=parl_sessions,
        council_meetings=council_meetings,
        muni_meetings=muni_meetings,
        council_items=council_items,
        council_docs=council_docs,
        council_votes=council_votes,
        ballots=parl_votes * PARL_SEATS + council_ballots,
        people=people,
    )
    # Database
    db = {
        "agenda items (text)": council_items * ITEM_COUNCIL
        + parl_votes * PARL_ITEMS_PER_VOTE * ITEM_PARL,
        "documents and extraction": council_docs * (DOCUMENT + EXTRACTION) + parl_votes * DOCUMENT,
        "votes and rosters": council_votes * VOTE
        + council_ballots * ROSTER_MEMBER
        + parl_votes * (VOTE + 8),
        "LLM replies and vote-list text": council_items
        * (VOTE_CANDIDATES * LLM_PER_CANDIDATE + VOTE_TEXT_PER_ITEM),
        "people": people * PERSON,
        "meetings and the rest": (council_meetings + parl_sessions) * MEETING + FIXED,
    }
    p["db"] = db
    p["db_total"] = sum(db.values())
    per_year = (
        COUNTIES * COUNTY_MEETINGS_YEAR + MUNICIPALITIES * MUNI_MEETINGS_YEAR
    ) / council_meetings
    p["db_year"] = (p["db_total"] - FIXED - people * PERSON) * per_year
    # The site build reads every published table once; item text is most of it.
    p["build_read"] = db["agenda items (text)"] + db["votes and rosters"] + db["people"]
    # Site files
    regions = 1 + COUNTIES + MUNICIPALITIES
    static_pages = LOCALES * (
        STATIC_FIXED_PER_LOCALE + regions + PARTIES + parl_sessions + PEOPLE["MPs"]
    )
    all_static = LOCALES * (
        STATIC_FIXED_PER_LOCALE + regions + PARTIES + parl_sessions + council_meetings + people
    )
    meeting_shards = math.ceil((council_meetings + parl_sessions) / MEETINGS_PER_SHARD)
    p["files_all_static"] = all_static + ASSETS
    p["files_sharded"] = static_pages + meeting_shards + PERSON_SHARDS + ASSETS
    p["files_year_sharded"] = (
        LOCALES * PARL_SESSIONS_YEAR
        + (COUNTIES * COUNTY_MEETINGS_YEAR + MUNICIPALITIES * MUNI_MEETINGS_YEAR)
        / MEETINGS_PER_SHARD
    )
    # Raw files and collection
    p["raw"] = council_docs * RAW_PER_DOC
    p["text"] = council_docs * TEXT_PER_DOC
    p["raw_year"] = p["raw"] / YEARS
    p["requests"] = council_docs + council_meetings * REQUESTS_PER_MEETING_EXTRA
    p["candidates"] = council_items * VOTE_CANDIDATES
    # Open data (gzipped): about 0.75 kB of item text and 6 bytes of ballot per row
    p["dump_text_year"] = (
        COUNTIES * COUNTY_MEETINGS_YEAR * COUNTY_ITEMS
        + MUNICIPALITIES * MUNI_MEETINGS_YEAR * MUNI_ITEMS
    ) * 750
    p["dump_sqlite"] = p["ballots"] * 14 + council_items * 45
    return p


# --- The municipal sources configured now (pipeline/config/municipalities.yaml) --
# Councils and boards from 1 June 2025 (the term's start) to the end of 2026.
PILOT_YEARS = 19 / 12
MUNI_BOARD_MEETINGS_YEAR = 30  # the scouting sample: 25 to 44 since June 2025
MUNI_BOARD_ITEMS = 12
MUNI_BOARD_VOTES = 0.5  # named votes per meeting
MUNI_BOARD_VOTERS = 11
# Helsinki: 85 councillors, about 20 council meetings a year; a board of 15
# meeting about 44 times a year with long agendas.
HELSINKI = {"council": (20, 15, 2, 85), "board": (44, 30, 0.5, 15)}
PILOT_PEOPLE = 10_000  # 8,586 councillors and the substitutes who sit
NOW_COUNTIES_AND_EDUSKUNTA = 200 * MB  # docs/storage.md, decided 25 November 2026


def pilot(only_pilot: bool = False) -> dict[str, float]:
    """Database size of the municipal councils and boards in the config (or
    of those marked pilot)."""
    import pathlib

    import yaml

    cfg = pathlib.Path(__file__).resolve().parent.parent / "pipeline/config/municipalities.yaml"
    rows = yaml.safe_load(cfg.read_text("utf-8"))["sources"]
    if only_pilot:
        rows = [r for r in rows if r.get("pilot")]
    shapes = {
        "council": (MUNI_MEETINGS_YEAR, MUNI_ITEMS, MUNI_VOTES, MUNI_VOTERS),
        "board": (MUNI_BOARD_MEETINGS_YEAR, MUNI_BOARD_ITEMS, MUNI_BOARD_VOTES, MUNI_BOARD_VOTERS),
    }
    meetings = items = votes = ballots = 0.0
    for r in rows:
        shape = HELSINKI if r["org"] == "helsinki" else shapes
        m_year, n_items, n_votes, voters = shape[r["body_kind"]]
        m = m_year * PILOT_YEARS
        meetings += m
        items += m * n_items
        votes += m * n_votes
        ballots += m * n_votes * voters
    docs = items * DOCS_PER_ITEM
    people_n = PILOT_PEOPLE * len({r["org"] for r in rows}) / 138
    db = (
        items * ITEM_COUNCIL
        + docs * (DOCUMENT + EXTRACTION)
        + votes * VOTE
        + ballots * ROSTER_MEMBER
        + items * (VOTE_CANDIDATES * LLM_PER_CANDIDATE + VOTE_TEXT_PER_ITEM)
        + meetings * MEETING
        + people_n * PERSON
    )
    return {
        "municipalities": len({r["org"] for r in rows}),
        "bodies": len(rows),
        "meetings": meetings,
        "items": items,
        "votes": votes,
        "db": db,
        "db_year": (db - people_n * PERSON) / PILOT_YEARS,
        "requests": docs + meetings * REQUESTS_PER_MEETING_EXTRA,
        "raw": docs * RAW_PER_DOC,
        "candidates": items * VOTE_CANDIDATES,
    }


def main() -> None:
    q = pilot()
    print("Municipal councils and boards in pipeline/config/municipalities.yaml,")
    print("1 June 2025 to the end of 2026")
    print(
        f"  {q['municipalities']:,.0f} municipalities, {q['bodies']:,.0f} bodies:"
        f" {q['meetings']:,.0f} meetings, {q['items']:,.0f} agenda items,"
        f" {q['votes']:,.0f} named votes"
    )
    print(
        f"  database: about {q['db'] / MB:,.0f} MB, then {q['db_year'] / MB:,.0f} MB a year;"
        f" with the counties and Eduskunta (about {NOW_COUNTIES_AND_EDUSKUNTA / MB:.0f} MB):"
        f" {(q['db'] + NOW_COUNTIES_AND_EDUSKUNTA) / MB:,.0f} MB"
        f" (free plan {SUPABASE_FREE_DB / MB:.0f} MB)"
    )
    print(
        f"  requests: {q['requests']:,.0f} ({q['requests'] / 3600:,.0f} hours at one a second,"
        f" {q['requests'] / 3600 / 8:,.0f} with 8 jobs); raw files {q['raw'] / GB:,.0f} GB;"
        f" vote candidates for step 3: {q['candidates']:,.0f}"
    )
    q = pilot(only_pilot=True)
    print(
        f"  the pilot (pilot: true, collected by default): {q['municipalities']:,.0f}"
        f" municipalities, {q['meetings']:,.0f} meetings, about {q['db'] / MB:,.0f} MB,"
        f" then {q['db_year'] / MB:,.0f} MB a year"
    )
    print()
    p = projection()
    print("Workload, 2020 to the end of 2026")
    print(f"  Eduskunta: {p['parl_votes']:,.0f} votes in {p['parl_sessions']:,.0f} sessions")
    print(
        f"  Councils: {p['council_meetings']:,.0f} meetings ({p['muni_meetings']:,.0f} municipal),"
        f" {p['council_items']:,.0f} agenda items, {p['council_docs']:,.0f} documents,"
        f" {p['council_votes']:,.0f} named votes"
    )
    print(f"  Named ballots: {p['ballots']:,.0f}; people: {p['people']:,.0f}")
    print("\nDatabase")
    for k, v in p["db"].items():
        print(f"  {k:32} {v / MB:8,.0f} MB")
    print(
        f"  {'total':32} {p['db_total'] / MB:8,.0f} MB  (free plan {SUPABASE_FREE_DB / MB:.0f} MB)"
    )
    print(f"  growth after the backfill: about {p['db_year'] / MB:,.0f} MB a year")
    print(
        f"  read by one site build: about {p['build_read'] / MB:,.0f} MB;"
        f" daily: {30 * p['build_read'] / GB:,.1f} GB a month"
        f" (free egress {SUPABASE_FREE_EGRESS / GB:.0f} GB)"
    )
    print("\nSite files")
    print(
        f"  every page a file:   {p['files_all_static']:,.0f}"
        f"  (free {CF_FREE_FILES:,}, paid {CF_PAID_FILES:,})"
    )
    print(
        f"  with shards:         {p['files_sharded']:,.0f},"
        f" plus about {p['files_year_sharded']:,.0f} a year"
    )
    print("\nRaw files and collection")
    print(
        f"  raw files: {p['raw'] / GB:,.0f} GB (+{p['raw_year'] / GB:,.0f} GB a year);"
        f" page text {p['text'] / GB:,.1f} GB"
    )
    print(
        f"  requests: {p['requests']:,.0f}; at 1 a second: {p['requests'] / 3600:,.0f} hours,"
        f" {p['requests'] / 3600 / 8:,.0f} with 8 jobs"
    )
    print(f"  vote candidates for step 3: {p['candidates']:,.0f}")
    print("\nOpen data")
    print(
        f"  item text per year: about {p['dump_text_year'] / MB:,.0f} MB gzipped"
        f" (limit {CF_MAX_FILE / MB:.0f} MB a file)"
    )
    print(f"  SQLite: about {p['dump_sqlite'] / MB:,.0f} MB gzipped")


if __name__ == "__main__":
    main()
