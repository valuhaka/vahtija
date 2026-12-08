# Database storage

## Build time, and when to use R2, 3 December 2026

Production's build took 52 s (50 s of it pages) and 3.3 GB at its peak.
Profiled on the full-size model (`scripts/storage_model.py`, with parties
and people added: 830 meetings, 4,815 votes, 1,865 people) it took 86 s
and 2.2 GB, and the time went to three things:

- **gzip at level 9 for the open data: 19 to 23 s.** Level 6 makes files
  0.7% bigger in a sixth of the time. The dumps are now level 6,
  compressed on libuv's thread pool, every file at once and beside the
  page rendering (`src/dumps.ts`); the About page, which lists them, is
  rendered after they are done. The Pagefind index also builds beside the
  pages now.
- **Rendering the static pages: about 3 GB of HTML.** Every page that is
  too big for the Worker (an Eduskunta session, an MP: over 600 rows) is a
  file in three languages, 1 to 2.5 MB each. Fixed here: a collator and
  a date format made per call instead of once, an escape pass over values
  with nothing to escape, and a meeting that is over 8 MiB in Finnish is
  now built compact in Swedish and English straight away instead of being
  rendered twice. The output is byte for byte the same.
- **Waiting on the disk** for each file in turn: files are now written
  while the next page renders (64 at a time), and Node gets a bigger young
  generation (`--max-semi-space-size=64`), which cut garbage collection.

The model now builds in 52 s at 1.8 GB (from 86 s at 2.2 GB). Expect
production to drop by about the same third.

### What grows with municipalities

Municipal meetings are small: nearly all of them go into the Worker's
shards as JSON, which costs little to write. What grows the build is:

1. **Eduskunta's static pages.** An MP's page lists every ballot since
   2020, so each one grows by about 800 rows a year, and every MP page is
   rendered again on every build. This is already the biggest cost and it
   grows whether or not municipalities come.
2. **The open data**: item text for 138 municipalities is about five
   times today's, so roughly 10 s of compression, now spread over the
   thread pool.
3. **Reading the database**: about 1 GB a build at the goal, which is a
   Supabase egress question (free plan 5 GB a month), not a time one.

### Next steps, in order

1. **Split the big pages by year** (a decision for you, since it changes
   the pages): an MP's page shows the current year and links to
   `/edustajat/<slug>/2024/` and so on; an Eduskunta session stays one
   page. Past years never change, so with step 2 they are never rendered
   again, and the pages people open become a fraction of today's 2 MB,
   which matters on phones.
2. **Incremental rendering**: hash each static page's render input
   together with the renderer's source files, and keep the rendered HTML
   of the last build in a cache directory (the GitHub Actions cache,
   compressed, holds it in about 300 MB). A page whose hash has not changed is
   copied, not rendered. Daily builds then render only the new meetings
   and the pages they touch.
3. **Render the three languages in parallel** with worker threads: about
   2.5 times faster on the 4-core Actions runner, but each worker holds its
   own copy of the data (about 3 times the memory). Worth it only if 1 and
   2 are not enough.

### When to start using R2

R2 does not make the build faster: the time is spent making HTML, not
moving files. Turn it on for one of these, whichever comes first:

- **The raw archive leaves your machine.** Collecting the municipalities
  beyond the pilot in GitHub Actions needs it, because the Actions cache
  keeps only 6 GB of raw files (the projection: 85 GB for 138
  municipalities). This is the likely first reason: free up to 10 GB, then
  $0.015 per GB-month, about $1.10 a month for those 85 GB.
- **Static files near 15,000** (the free plan deploys 20,000; the build
  log prints the count): move the shards (`dist/_pages/`) or the open data
  to R2 and let the Worker read them from there.
- **A single dump part over 25 MiB that should stay whole**, or open data
  that should not count toward the file limit.

None of these applies with the pilot's three cities: start R2 when the
municipalities beyond the pilot are collected.

### Checking the data

`just prod db check` (pipeline/db_check.py) runs read-only integrity
checks on the database: packed ballots that do not fit their roster,
ballots that do not add up to the stated counts, orphans where there is no
foreign key, people linked to the wrong MP id, duplicate people, votes and
meetings, impossible dates, and pipeline leftovers. It runs in one READ
ONLY transaction and exits with 1 when an error-level check finds rows.

## Municipal councils and boards, 1 December 2026

The municipal pipeline is in (docs/municipalities/README.md): the councils
and boards of 138 municipalities, 57% of the voters, from 1 June 2025.
`scripts/scale_projection.py` now prints their size first:

```
Municipal councils and boards in pipeline/config/municipalities.yaml,
1 June 2025 to the end of 2026
  138 municipalities, 276 bodies: 8,778 meetings, 113,192 agenda items, 5,521 named votes
  database: about 662 MB, then 409 MB a year; with the counties and Eduskunta (about 200 MB): 862 MB (free plan 500 MB)
  requests: 365,911 (102 hours at one a second, 13 with 8 jobs); raw files 85 GB; vote candidates for step 3: 7,358
  the pilot (pilot: true, collected by default): 3 municipalities, 228 meetings, about 25 MB, then 15 MB a year
```

Boards are most of it: about 30 meetings a year against the council's 10
(the projection below counted councils only). That does not fit the free
plan beside the counties, so municipalities are collected only when
`VAHTI_KINDS` includes `municipality`; the default stays Eduskunta and the
counties, as decided on 25 November, plus a pilot: **decided 1 December
2026, stay on the free plan with Helsinki, Espoo and Tampere** (`pilot:
true`, collected by default; about 25 MB to the end of 2026 and 15 MB a
year). All of them is the Supabase Pro decision below. The board numbers (12 items, a named vote in
every other meeting) are assumptions: check them with `just prod db size`
after the first municipalities.

## Scaling to every council since 2020, 25 November 2026

The goal: Eduskunta, all 21 wellbeing county councils and all 308
municipal councils, from 1 January 2020 on. This section lists every size
and count limit on the way, with numbers, and what was done about the ones
that block it. Run the numbers again with
`uv run python scripts/scale_projection.py`; the per-row sizes in it are
production's after the repack (`just prod db size`: 17.7 MB of tables,
29.4 MB on disk) and the workload numbers are assumptions written out at
the top of the script:

- Eduskunta: 800 votes a year (production has 2,913 since April 2023) in
  110 sessions; 200 named ballots each.
- County councils (from March 2022): 10 meetings a year, 25 agenda items,
  2 named votes of 79 voters per meeting.
- Municipal councils (valtuusto only, not executive boards): 10 meetings a
  year, 15 items, 1 named vote of 29 voters per meeting.
- 3 documents per agenda item (production's counties have about 3), 250 kB
  per raw file, 6.5% of items sent to step 3 (production: 132 of 2,032).
- 25,000 people: 330 MPs, 2,800 county and 22,000 municipal councillors
  over three council terms, deputies included.

```
Workload, 2020 to the end of 2026
  Eduskunta: 5,600 votes in 770 sessions
  Councils: 22,574 meetings (21,560 municipal), 348,758 agenda items, 1,046,272 documents, 23,589 named votes
  Named ballots: 1,905,499; people: 25,130

Database
  agenda items (text)                   907 MB
  documents and extraction              920 MB
  votes and rosters                     103 MB
  LLM replies and vote-list text        120 MB
  people                                 34 MB
  meetings and the rest                  21 MB
  total                               2,105 MB  (free plan 500 MB)
  growth after the backfill: about 300 MB a year
  read by one site build: about 1,044 MB; daily: 31.3 GB a month (free egress 5 GB)

Site files
  every page a file:   146,542  (free 20,000, paid 100,000)
  with shards:         8,362, plus about 741 a year

Raw files and collection
  raw files: 262 GB (+37 GB a year); page text 12.6 GB
  requests: 1,113,995; at 1 a second: 309 hours, 39 with 8 jobs
  vote candidates for step 3: 22,669

Open data
  item text per year: about 39 MB gzipped (limit 26 MB a file)
  SQLite: about 42 MB gzipped
```

### The limits

Limits as published in November 2026 (Cloudflare Workers limits and pricing,
the September 2025 static assets change, Supabase pricing, GitHub Actions
limits and the November 2025 cache change).

| Limit | Plan | Now | At the goal (2020 to 2026) | Blocks the goal? | Done |
|---|---|---:|---:|---|---|
| Cloudflare static files per deploy | Free 20,000 (Paid 100,000) | about 2,000 | **146,000** if every page is a file | **Yes, on any plan** | Fixed: meeting and person pages rendered on request from 8,400 files |
| Cloudflare file size | 25 MiB | 13 MB (SQLite dump) | item text 39 MB a year, SQLite 42 MB | **Yes** for the open data | Fixed: big dumps split into parts |
| Supabase database size | Free 500 MB (Pro 8 GB) | 29 MB | **2.1 GB**, then about 300 MB a year | **Yes, on the free plan** | Needs Supabase Pro ($25 a month), a decision for you |
| Supabase egress | Free 5 GB a month (Pro 250 GB) | under 1 GB | about 1 GB per site build, **31 GB a month** with daily builds | **Yes, on the free plan** | Same: Pro |
| GitHub Actions cache | 10 GB per repository | under 1 GB | raw files **262 GB** (+37 GB a year), page text 13 GB | **Yes** for the Actions pipeline | Fixed: the Actions copy keeps 30 days, at most 6 GB |
| Collection time | Actions job 6 hours; private repository minutes | minutes | **1.1 million requests**: 309 hours at one a second | **Yes** in one run | Fixed: `--jobs` collects several sites at once (39 hours with 8); run the backfill on your machine |
| Raw file archive | R2 free 10 GB, then $0.015 per GB-month | local and Actions | 262 GB | No (keep it on your machine) | Optional: R2 for about $4 a month, a decision for you |
| Worker requests | Free 100,000 a day; Paid 10 million a month | none | only page views of rendered pages count; static files are free | Not now | Watch it; Workers Paid ($5 a month) when traffic or crawlers near it |
| Worker CPU per request | Free 10 ms | none | about 1 ms per council page (measured); big pages stay static | No | Pages over 600 rows are written as files |
| Site build time and memory | Actions runner 16 GB, deploy timeout 20 minutes | 36 s, 0.9 GB (model) | 8x model: 6 minutes, 5.8 GB | No, with the change | Pages in shards are not rendered at build; the deploy allows Node 12 GB |
| Step 3 (LLM) | Codex on your machine | 132 replies | **22,700** vote candidates | Slow, not blocked | Weeks of runs through Codex, or a paid API; a decision for later |
| Worker script size | 64 MiB | | 77 KiB | No | |
| `ballot` rows | none (packed) | 565,000 | 1.9 million ballots in about 110 MB with rosters | No | Packing (above) already did it |

Not a size limit, but the first thing in the way: municipal councils are
not in `pipeline/config/sources.yaml` yet, and many are on platforms with no
adapter.

**Decided 25 November 2026: stay on the free plan, counties first.**
`sources.yaml` now collects Eduskunta from 1 January 2020 and every county
council from its start on 1 March 2022. By the projection's numbers that
is about 1,000 council meetings and 5,600 Eduskunta votes, roughly 200 MB
in the database with what is there now: inside the 500 MB, with room to
check the real row sizes (`just prod db size`) before municipalities and
Supabase Pro. Collecting it: Eduskunta's extra 2,700 votes are about
8,000 requests (2 to 3 hours); the counties' earlier term about 50,000
(14 hours one at a time, about 4 with four sites at once, spread
over runs as needed: collected meetings are skipped).

### Fixed: pages rendered on request

Every meeting and representative page was a file in three languages: with
every council since 2020 that is about 70,000 meeting files and 75,000
person files, past even the paid plan's 100,000. It would also have meant
rendering and uploading about 7 GB of HTML on every deploy.

Now the build writes small meeting and person pages not as HTML but as
their render input, JSON, into shards under `dist/_pages/`
(`site/src/pages.ts`): meetings 8 consecutive ids to a file, people by a
hash of the slug into 1,024 files. One shard serves all three languages. A
Worker (`site/src/worker.ts`) runs only for addresses that have no file;
for a meeting or person page it reads the shard from the site's own files
and renders the page with the same functions as the build, so the HTML is
the same. Big pages stay static files: an Eduskunta session and an MP have
hundreds or thousands of ballots, too many for the free plan's 10 ms of CPU.
The cut-off is 600 rows (agenda items plus ballots, or a person's ballots).

Measured on the full-size model (830 meetings): rendering a county meeting
page takes 0.5 ms (at most 2.5 ms), an Eduskunta session 4 to 7 ms; parsing
a shard of 8 county meetings (1.2 MB) about 1.5 ms. The model now builds
1,507 files instead of 2,599. At the goal: about 8,400 files, growing by
about 750 a year, so the free plan's 20,000 lasts until well past 2035.

The keyword search index (`site/src/search.ts`, `dist/pagefind/`) adds at
most about 2,100 files: Pagefind bundles its per-vote fragments into shared
files past 2,000 (`maxFragments`). 30,000 synthetic votes built to 2,058
files and 3.7 MB, so the goal comes to about 10,500 files.

A stress test: the storage model at 8 times production's old counts (6,640
meetings, 196,000 agenda items, 6.1 million ballots: more ballots and
Eduskunta sessions than the goal, fewer items) built in 6 minutes with a
peak of 5.8 GB, to 11,322 files (10,900 of them static Eduskunta session
pages, 8 times the real number). The SQLite dump came to 102 MB and was
split into four parts. The deploy workflow now lets Node use 12 GB of the
runner's 16.

`npm run serve` and `npm run dev` use the same Worker code, so local
preview matches production. The build log prints the number of static
pages, pages in shards and files, and warns over 20,000. A shard only
changes when one of its pages does, so a deploy uploads little.

What it costs: the Worker counts against the free plan's 100,000 requests
a day, but only for those pages: files (front page, level and region pages,
assets, Eduskunta sessions, MPs) are free and unlimited. If crawlers or
traffic come near it, Workers Paid ($5 a month) gives 10 million a month.

### Fixed: open data files over 25 MiB

A CSV dump over the limit is now split by rows into parts, each a complete
CSV with its header (`agenda_item_text-2025.part1.csv.gz`, ...), and the
SQLite file is split by bytes (`vahti.sqlite.gz.part1`, ...; `cat` them
together before `gunzip`). `index.json` lists every part with its rows, size
and checksum, and the About page links each one.

### Fixed: the Actions cache and collection time

`pipeline/cache_prune.py` runs before the pipeline workflow saves its
cache: it keeps raw files fetched in the last 30 days, at most 6 GB, and
the page text of those, and deletes the rest. The database already has what
the site and step 3 need, and a collected meeting is skipped by its
database row, so nothing is downloaded again. A complete archive of the
raw files belongs on your own machine (or R2, below).

`vahti-backfill` collects 6 sites at once by default (`--jobs N`,
`VAHTI_JOBS`, or `just collect new --jobs 8` to change it), one thread
per host, each host still at one request a second. Hosts on a vendor's
shared cloud (`*.oncloudos.com` for Dynasty, `*.cloudnc.fi` for CloudNC)
also share a limit of four requests a second for the whole cloud
(`SHARED_CLOUDS` in `pipeline/http.py`), so more jobs never means more
load on one vendor's servers than that. With a SQLite file the jobs take
turns writing to it (write-ahead logging). `just pipeline` and the Actions pipeline
both use the default. Each source's line ends with how long it took, and
the run with the total. The backfill of every
council since 2020 is about 1.1 million requests: 309 hours one at a time,
about 39 hours with 8 jobs. Run it on your own machine
(`just prod collect new --jobs 8`), in chunks if you like
(`--kind municipality`, a list of source ids, or `--limit`); daily
collection after that is a few hundred requests.

### Decisions that cost money (not done)

- **Supabase Pro, $25 a month** (the budget plans it for launch anyway).
  The data since 2020 is about 2.1 GB against the free plan's 500 MB, and a
  daily site build reads about 1 GB, 31 GB a month against 5 GB of free
  egress. Pro includes 8 GB of disk and 250 GB of egress: decades of growth
  at about 300 MB a year. Staying on the free plan would mean leaving most
  of the data out: even without item text and attachment rows the councils
  would not fit.
- **Cloudflare R2 for the raw archive**, about $4 a month for 262 GB (the
  first 10 GB are free), plus about $0.55 a month more each year. Needs R2
  turned on in your Cloudflare account (it asks for a payment method) and an
  `R2RawStore` beside `LocalRawStore`. Only needed if the archive should
  live somewhere other than your machine.
- **Workers Paid, $5 a month**, only if the rendered pages approach 100,000
  requests a day.
- **Step 3 at this volume**: about 22,700 vote candidates. Through Codex on
  your machine that is weeks of runs within its rate limits; a paid API
  would be roughly $0.01 to $0.03 a candidate. Worth deciding once a few
  municipalities show the real candidate rate.

## After packing, 25 November 2026

The changes from the review below are in: named ballots are packed,
extracted page text is out of the database, and agenda item text is
compressed. Measured on the same kind of full-size model (now a script:
`uv run python scripts/storage_model.py <postgres URL>`, which builds the
old layout at production's row counts, applies the migration and
`uv run vahti-db repack`, and prints `vahti-db size` before and after):

| | Before | After |
|---|---:|---:|
| Page text (`document_text`) | 231 MB | 0 (local `data/text.sqlite`) |
| Named ballots (`ballot` / `roster`, `roster_member`, `vote.choices`) | 109 MB | 7 MB |
| Agenda item text and rows (`agenda_item`) | 47 MB | 28 MB |
| Everything else in the model (`document`, `vote`, `extraction`, ...) | 17 MB | 17 MB |
| **Total in the model** | **404 MB** | **53 MB** |

The model has no `llm_cache` (about 8 MB in production) or people tables
(about 1 MB), so production should land at about 60 to 65 MB of the 500 MB
free plan, down from about 375 MB. Check with `just prod db size` after the
steps below.

How each part works:

- **Ballots** (`pipeline/rosters.py`). A vote's voters are a *roster*: one
  ordered list of (name as printed, party, source person id) per body,
  shared by every vote with exactly those voters. Each vote stores its
  roster id and its choices as 2 bits per voter in roster order
  (`vote.choices`: 0 yes, 1 no, 2 blank, 3 absent; a 199-member vote is 50
  bytes). In the model 768,000 ballots became 824 rosters with 70,000
  members; the Eduskunta part is about 90 rosters, since the same members
  vote on everything for weeks at a time. Council votes mostly get a roster
  each (who is present changes), which is fine at their size. Linking to
  people happens once per roster member instead of once per ballot.
  `ballot` is now a **view** with the old columns (less `id`, plus
  `position`), so the site, the pipeline's reads, `psql` and the Supabase
  API see one row per voter per vote as before.
- **Page text** (`pipeline/text_store.py`) lives in `data/text.sqlite`
  next to the raw files, keyed by the raw file's sha256. Only the pipeline
  reads it. It is a cache: a missing page set is extracted again from the
  raw file. The GitHub Actions pipeline caches it beside `data/raw`. One
  part stays in the database: the text of attachments the vote filter
  found vote wording in (`vote_text`, compressed), because step 3 runs on
  your machine, which may not have the raw files of meetings collected in
  Actions.
- **Item text** (`pipeline/item_text.py`) is zlib-compressed into
  `agenda_item.text_z`; `text` is left empty. The site shows the text, so it
  stays in the database the site is built from. Postgres compressed only
  values over about 2 kB itself; zlib takes the model's items to about 47%
  (calibrated on the real Pirha item pages, which zlib takes to 58% at
  their shorter length; longer real items compress better).

### Applying it to production

1. Merge the pull request. Nothing changes in Supabase until the next step.
2. `just prod db migrate` applies
   `supabase/migrations/20261125120000_pack_ballots.sql`. It packs the
   ballots in SQL in one transaction (seconds at this size) and replaces the
   table with the view, so the site keeps building. Any pipeline command
   against production applies it too, as migrations always run on connect.
3. `bash scripts/prod.sh uv run vahti-db repack` copies `document_text` from Supabase into your
   `data/text.sqlite` (about 160 MB to download), keeps the vote-list
   attachments in `vote_text`, drops `document_text`, compresses the item
   text, and runs `VACUUM FULL` so Supabase counts the space as free. Run it
   from the machine you run step 3 on. It is safe to run again.
4. `just prod db size` shows the new numbers.
5. `just site publish` (or wait for the daily deploy) publishes the site
   with the open data files.

The local Postgres needs the same two steps without `prod` (`just db
migrate`, `uv run vahti-db repack`); a local SQLite file is converted the first
time any command opens it. The first Actions pipeline run after step 3 has
no cached text yet, so it extracts the text of every collected document
again from the raw cache once (slower than usual, well inside the time
limit).

Pushing a rebuilt local database instead (`just prod db
push-replace`) also works: run `just db migrate` and `uv run vahti-db repack`
locally first so both sides have the new tables. It empties production
first, so the in-place steps above are the safer route.

### Open data instead of an API

Packed ballots are small but awkward to query, so every site build also
writes the published data unpacked to `/data/` on the site
(`site/src/dumps.ts`), linked from the About page:

- `ballots.csv.gz` (one row per voter per vote), `votes.csv.gz`,
  `meetings.csv.gz`, `agenda_items.csv.gz`, `people.csv.gz`,
  `parties.csv.gz`, `organisations.csv.gz`;
- `vahti.sqlite.gz`: those tables in one SQLite file, for sqlite3, DuckDB
  or Datasette;
- `agenda_item_text-<year>.csv.gz`: item text, the bulk of the bytes, by
  year;
- `index.json`: every file's columns, row count, size and sha256.

In the full-size model they are 13 MB (SQLite), 3 MB (ballots CSV) and
about 3.5 MB per year of item text: 14 files in all, far from the 20,000
file limit, and each under Cloudflare's 25 MiB limit for a static file. A
file that grows past it is split into parts (see "Fixed: open data files
over 25 MiB" above).

SQL users keep the `ballot` view (in `psql`, or through Supabase's REST API
if the Data API is on, docs/deploy.md). A separate API server is not
needed for bulk access; dumps are cheaper to serve and easier to use.

### If every municipality is covered

The first projection, kept for the record; the section at the top of this
file replaces it with production's measured row sizes.

A projection for collecting all 308 municipal councils, on the per-row
costs of the model above. The workload numbers are assumptions, not
measurements: check them against the first few municipalities collected.

Per-row cost after packing: an agenda item about 1.3 kB (1.0 kB of
compressed text, the rest title, terms and keys); a document row 0.5 kB
(half of it indexes and the hex sha256 and storage key); a council voter
on an unshared roster about 95 bytes; an LLM reply about 2 kB.

Assumed per municipality and year, councils (valtuusto) only: 10 meetings
of 15 items and 40 documents, one named (roll-call) vote per meeting with
28 councillors (about 8,700 seats over 308 councils), and the vote filter
flagging one item in ten.

| Per municipality per year | Councils only | Councils and executive boards |
|---|---:|---:|
| Agenda items | 200 kB | 630 kB |
| Document and extraction rows | 240 kB | 560 kB |
| Named ballots and votes | 30 kB | 35 kB |
| LLM replies and vote-list text | 55 kB | 120 kB |
| **Total** | **about 0.5 MB** | **about 1.35 MB** |
| **All 308 municipalities** | **about 160 MB a year** | **about 415 MB a year** |

Executive boards (kunnanhallitus) are assumed at 22 meetings a year of
15 items and 25 documents, with roll-call votes rare.

What that means:

- **Database.** Councils only, from about 65 MB today plus a backfill of
  the current term (since June 2025, about 240 MB), the free plan's
  500 MB lasts until about 2028; with executive boards, the backfill alone
  fills it.
  Supabase Pro, which the budget already plans for launch, includes 8 GB:
  decades at these rates. Ballots stop mattering; item text and document
  rows are now most of the growth.
- **If staying on the free plan matters**, the next levers, largest first:
  keep item text in the database only for items with a vote or vote
  wording and link the rest to the source (about a third of growth); slim
  `document` (store the sha256 as 32 bytes and derive the storage key,
  about a third of that table); move `llm_cache` out like the page text
  (only the pipeline reads it); and a zlib preset dictionary of common
  minutes phrases for item text (perhaps 15 to 25% of item text).
- **Raw files and page text** grow far faster than the database: about
  0.9 MB of page text per county meeting in the model, so several GB a
  year for all municipalities, plus the PDFs. The GitHub Actions cache
  holds 10 GB per repository, so the raw store has to move to R2, as the
  stack doc plans, before collecting municipalities in Actions.
- **Site.** Cloudflare's static assets allow 20,000 files on the free
  plan, and every meeting is a page in three languages: all municipal
  councils add about 9,000 pages a year, executive boards another 20,000.
  That limit comes before the database's. Options: the paid plan's higher
  limit, fewer pages per meeting, or rendering meeting pages on request
  from R2.
- **Open data.** Item text by year would be about 30 MB gzipped per year
  for councils alone, over the 25 MiB file limit: split it by half-year or
  serve the dumps from R2. The ballots and SQLite files stay small.

## Storage and SQL review, 24 November 2026

### Where the storage goes

There was no copy of the production database to measure, so these numbers
come from a **model**: a local Postgres 16 with the current migrations,
filled with generated rows at the real row counts from the audit
(830 meetings, 24,555 agenda items, 4,815 votes, 718,000 ballots, 1,385
people) and realistic value lengths. The ballot, vote, agenda item and
people numbers should be close. The document and text numbers rest on
guesses, because nothing records how many documents and pages the full
backfill stored: about 450 Eduskunta sessions (one `vote_data` document per
vote, no text) and 380 county meetings with about 60 documents and 300 text
pages of about 2,000 characters each.

For the real numbers run `just prod db size` (or `just db size` locally).
It prints the same tables from the database itself and only reads.

#### By table

| Table | Rows | Size | Share | Of which indexes |
|---|---:|---:|---:|---:|
| `document_text` (extracted page text) | 112,000 | 161 MB | 43% | 2% |
| `ballot` (named ballots) | 718,000 | 117 MB | 31% | 50% |
| `agenda_item` (item text) | 24,555 | 60 MB | 16% | 3% |
| `document` (one row per fetched file) | 26,000 | 21 MB | 6% | 51% |
| `llm_cache` (model replies) | 4,000 | 8 MB | 2% | 6% |
| `extraction`, `vote`, `vote_extraction` | 39,000 | 6 MB | 2% | |
| people tables, `meeting`, `organisation`, `body`, `run_log` | | 1 MB | under 1% | |
| **Total** | | **about 375 MB** | 100% | 20% |

#### By kind of data

| Kind | Size | Share |
|---|---:|---:|
| Extracted text of attachments | 98 MB | 26% |
| Item text on agenda items (county items) | 47 MB, plus row overhead | 16% |
| Named ballots: rows | 58 MB | 16% |
| Named ballots: indexes | 59 MB | 16% |
| Extracted text of whole minutes PDFs | 28 MB | 7% |
| Extracted text of item pages | 19 MB | 5% |
| Document metadata (URLs, hashes, keys) and its indexes | 21 MB | 6% |
| LLM reply cache | 8 MB | 2% |
| Per-page row overhead of the text table | 16 MB | 4% |
| Everything else | 7 MB | 2% |

Raw files (PDFs, HTML, the Eduskunta JSON) are not in the database; they
are in the raw store (`data/raw`, the Actions cache, later R2).

What this says: **text is about 60% of the database** and the site reads
none of `document_text`; **ballots are about 30%**, half of it indexes.
Everything that makes up the published votes (meetings, votes, people) is
under 3%.

### Is the SQL smart?

Mostly yes. The schema is normalised where it matters, every published
table has row level security, the site reads with a read-only role, and
since PR 38 the site build reads each table in one grouped pass instead of
one query per meeting. The choices that look odd for Postgres (dates as ISO
text, JSON lists as text, 0/1 flags) are deliberate, to keep one schema for
SQLite and Postgres, and cost little here: the big tables have no dates.

Findings, most useful first.

1. **Two indexes nothing needs (fixed in this change).** `ballot_vote` is
   `ballot(vote_id)`, which the `UNIQUE (vote_id, name)` index already
   covers. `document_url` is `document(source_url)`, but every lookup by
   URL also gives `meeting_id`, which the `UNIQUE (meeting_id, source_url,
   sha256)` index covers, and the `LIKE '%…'` searches cannot use it.
   Dropping both saves about 8 MB in the model (2% of the database, 4% of
   ballots, 30% of `document`'s indexes) and makes every ballot write and
   `just people update` cheaper, since `person_id` updates touch every
   ballot index.
2. **Watch the size limit.** About 375 MB is close to the 500 MB of
   Supabase's free plan, which the budget assumes for the prototype. Text
   grows with every county meeting collected; ballots grow mostly with
   Eduskunta (199 per vote). Check with `just prod db size`.
3. **`document_text` is the biggest table and only the pipeline reads it**
   (vote filter, vote extraction, `explain`). It has to stay while the raw
   files live only in the Actions cache. Once they are in R2, text of
   attachments that never matched a vote term could be dropped and
   re-extracted on demand, which would remove most of the 26% above.
   Storing one row per document instead of per page saves about a fifth
   (tested: 161 MB to 124 MB, because long values get compressed out of
   line), but is not worth the code change on its own.
4. **Item text is stored twice.** `agenda_item.text` is cut from the same
   pages as `document_text`. The site needs it and it is 16%, so keep it;
   just note it when estimating growth.
5. **No CHECK constraints on code columns.** `ballot.choice`,
   `vote.status`, `document.kind` and similar are free text checked only in
   Python. A `CHECK (choice IN ('yes','no','blank','absent'))` costs
   nothing and stops a typo reaching the site. Worth adding after checking
   the production values.
6. **`ballot.person_id` has no foreign key** to `person`. Merges and
   deletes in `people.py` keep it right today, but a constraint
   (`ON DELETE SET NULL`) would make that guaranteed.
7. **Unindexed foreign keys on small tables:** `agenda_item.document_id`,
   `agenda_item.minutes_document_id`, `meeting.body_id`. Only deletes and
   `explain` use them; not needed at this size.
8. **`llm_cache` keeps replies for every prompt version.** Small now (2%),
   but it grows with each prompt change. Old versions can be deleted when a
   new one is settled.
9. **The ballot table's biggest index is `UNIQUE (vote_id, name)`** (28 MB,
   a quarter of the table). It guards against duplicate names in a vote,
   which is worth its cost. A later option is a `(vote_id, ordinal)` key
   in place of `id`, which would drop the 15 MB primary key, but that
   touches every ballot query; not recommended now.

The site HTML (about 850 MB) is not a database question: the build now
reads everything in a few queries, and the size comes from rendering every
ballot on meeting, person and party pages in three languages.
