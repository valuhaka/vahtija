# Vahti implementation plan

The build order from [docs/stack.md](stack.md), kept up to date as
steps land. The stack doc describes the target design; this file says what is
built, what was decided on the way, and what comes next.

Last updated: 16 November 2026 (county councils).

## Status

| # | Step | Status |
|---|---|---|
| 1 | Adapter + raw store for one platform; backfill one county council | Done (PRs 1, 3) |
| – | Site skeleton: fi/sv/en landing page reading the same database | Done (PRs 4, 5) |
| – | Site shows step 2 output (meetings, agenda items, possible votes); plain-document style | Done |
| 2 | Text extraction, item splitting, vote filter | Done, waiting for a run on real data |
| – | Multi-source: LUVN (Dynasty adapter) and Eduskunta (votes from open data); shared `vote`/`ballot` tables | Done (PR 14) |
| 3a | Automated vote extraction through an agent CLI (Codex on the ChatGPT plan), with validation, cache and provenance | In review (PR 13, merged into the site-votes PR) |
| – | Site shows extracted votes per meeting and item, with counts and named ballots | In review |
| – | Postgres (Supabase) as the database: migrations, pipeline and site on `VAHTI_DATABASE_URL`, `just db up`, SQLite import | In review |
| 3b | Hand-label 100 votes; benchmark backends and models; measure accuracy and vote density | Gym built (`just gym`); real cases to be read |
| 4 | Go/no-go on vote density and accuracy | |
| 5 | Schema, roster import, loading | |
| 6 | Site pages, corrections channel | |
| – | Hosting: site on Cloudflare (Workers static assets), data on Supabase, deploy from GitHub Actions | In review; going live at havain.org ([docs/deploy.md](deploy.md)) |
| 7 | Add remaining MVP bodies via config | Started: all 21 county councils in the registry, 19 with an adapter (this PR); needs `just smoke counties` on a real machine |
| – | Make commands grouped (`just site dev`), `just doctor`, `just init` and `just pipeline` (collect, process and extract votes in one idempotent run) | In review |

## Decisions so far

These differ from, or narrow down, the target design in the stack doc.

- **Local first.** Everything runs on the person's own machine, with raw
  files under `data/raw/`. The VPS and Cloudflare R2 in the stack doc are
  for later; nothing paid or hosted is set up without asking first.
- **Hosting: Cloudflare and Supabase** (decided 16 November 2026). The
  database is a Supabase project; the site is built from it in GitHub
  Actions and served by Cloudflare as static files. See "Deployment" below
  and the runbook in [deploy.md](deploy.md).
- **Fetches run locally.** The development sandbox cannot reach the
  publication sites, so code is tested against fixtures and the person runs
  `just collect` and the step 2 commands on their machine.
- **The database is Postgres, built for Supabase** (decided 16 November
  2026). `VAHTI_DATABASE_URL=postgresql://...` points the pipeline and the
  site at it: the local one from `just db up`, or the Supabase project.
  Without it, both fall back to the SQLite file `data/vahti.sqlite`, which
  the offline tests use. See "Database" below.
- **Python with uv** (`pyproject.toml` + `uv.lock`), run through the
  justfile. Every new command gets a just recipe.
- **Site: plain HTML, CSS and TypeScript with npm.** No framework, no bundler
  (Astro was tried in PR 4 and replaced in PR 5). Node 22.18+ runs the build
  scripts directly and reads SQLite with `node:sqlite`.
- **Languages: Finnish first, then Swedish and English** (`/`, `/sv/`,
  `/en/`), with sv and en as dictionaries keyed like fi.
- **First source: Pirkanmaa wellbeing-county council**
  (`pirha-aluevaltuusto`, CloudNC), current term from 1 June 2025.
- **Regions: all 21 wellbeing-county councils and Eduskunta** (16 November
  2026). Helsinki and HUS are left out: Helsinki is not a wellbeing county
  (its city council is a municipality body) and HUS's council is appointed,
  not elected. A region is an
  `organisation` row; its `slug` is the site URL segment and its `kind`
  (`county`, `municipality`, `parliament`) the site's grouping.
- **Two kinds of source.** Document platforms (CloudNC, Dynasty) have an
  adapter and go through steps 1 to 3. Structured sources (Eduskunta) have
  an importer that writes `vote` and `ballot` rows directly, with no LLM.
  `backfill.py` picks one by the source's `platform`.
- **Vote records follow Eduskunta's shape.** One `vote` per vote with the
  stated yes/no/blank/absent counts and total, one `ballot` per member with
  name, party and choice normalised to `yes`/`no`/`blank`/`absent`. This is
  the stack doc's schema plus `stated_total`, `external_id`, `ballot.name`,
  `ballot.party` and `ballot.person_external_id` (`person_id` is filled in
  step 5). Step 3's LLM output loads into the same tables (agreed with the
  extraction work on `claude/extraction-votes`, which stages raw model output
  in its own tables first).
- **Site style: plain document**, after luka.ainias.net: default serif face,
  browser link colours, system colours for light and dark mode.
- **Branch names put the head noun first**: `claude/<noun>-<qualifier>`,
  e.g. `claude/extraction-step2`, `claude/site-items`.
- **Vote extraction runs through an agent CLI, not an API key.** The default
  backend is `codex exec` signed in with ChatGPT, so it uses the plan's Codex
  usage. API-key variables are removed from the CLI's environment and an
  API-key login is refused unless `--allow-api-key` is passed. Backends are
  pluggable (`codex`, `claude`, any `command`, and a no-model `rules`
  baseline); a local OpenAI-compatible server can be added as one more.
- **Step 3 writes the shared `vote` and `ballot` tables.** Every vote found
  is saved with `extracted_by` = the backend, `status` `valid` or
  `needs_review`, and the failed checks in `vote.problems`; a re-run replaces
  the item's extracted votes but never rows with `extracted_by = 'source'`.
  Per-item provenance (input hash, model, prompt version, cache key) stays in
  `vote_extraction`. The first version of step 3 had its own
  `extracted_vote`/`extracted_ballot` tables; opening such a database with
  any `vahti-votes` command (`just votes`) moves those rows over and drops
  the old tables.
- **pymupdf is pinned below 2.0.** Version 2 pulls in onnxruntime and numpy
  for layout analysis we don't need.

## Database: Postgres for Supabase (in review)

- **Schema**: `supabase/migrations/<timestamp>_<name>.sql`, the Supabase CLI
  layout. `just db migrate` (`vahti-db migrate`, `pipeline/db.py`) applies
  the files not yet run and records them in
  `supabase_migrations.schema_migrations`, the table the CLI uses, so
  `supabase db push` and `just db migrate` agree. Every pipeline command
  that connects to Postgres applies pending migrations first. A schema
  change is a new migration file plus the same change to the SQLite schema
  in `raw_store.py`; `tests/test_postgres.py` fails if the two differ.
- **Types** stay as in SQLite where code depends on them: dates and times
  are ISO text, JSON lists are text, flags are 0/1, ids are `integer`
  identities (postgres.js reads `bigint` as a string). Converting to `date`,
  `timestamptz` and `jsonb` is a later migration once both stores are no
  longer needed.
- **Supabase API**: row level security is on for every table. The
  published tables (organisation, body, meeting, document, agenda_item,
  vote, ballot) have a read-only policy for `anon` and `authenticated`;
  working tables (text, cache, logs) none. The pipeline and the site build
  connect as a database role, not through the API.
- **Pipeline**: `pipeline/db.py` gives Postgres (psycopg 3) the same
  surface as `sqlite3` (`?` placeholders, rows by name or position), so
  each SQL statement is written once. The few differences (table lists,
  sorting § numbers like `12a`, joining page texts) are helpers there. NUL
  characters from PDFs are dropped, since Postgres text cannot hold them.
  Prepared statements are off, for Supabase's transaction pooler.
- **Local development**: `just db up` starts `postgres:17` in Docker on
  port 54322 (user and password `postgres`, the same as `supabase start`)
  and applies the migrations; `export VAHTI_DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres`.
  `npx supabase start` works too (`supabase/config.toml`). With Colima,
  `just db up` finds the socket itself (`scripts/local-db.sh`: DOCKER_HOST,
  then the docker context, then the known Colima/OrbStack/Rancher paths)
  and says `colima start` when it is down. `just db up-native` needs no
  Docker: it runs a cluster in `data/postgres` from Homebrew's
  `postgresql@17` on the same port and URL.
- **Import**: `vahti-db import` copies `data/vahti.sqlite` into an empty
  database, keeping ids, and moves the identity sequences past them
  (`--replace` empties the tables first). The uploaded file
  of 16 November (12 meetings, 1,095 documents, 6,378 text pages, 200
  items, 9 votes, 711 ballots) imports in under a second; `just status`,
  `just votes`, `just process split && just process filter`, `BACKEND=rules just votes extract`
  and `just site build` then ran against Postgres with the same results.
- **SQLite stays as a fallback** for offline tests and quick local runs.
  It can go once nothing depends on it.
- **Tests**: `tests/test_postgres.py` runs when `VAHTI_TEST_DATABASE_URL`
  is set (CI starts a `postgres:17` service): schema parity, steps 2 and 3
  on Postgres giving the same rows as on SQLite, import, NUL handling.

To connect the Supabase project: in the dashboard, Connect, copy the
session pooler connection string (port 5432; IPv4), then
`export VAHTI_DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'`,
`just db migrate` and `vahti-db import`. The site build can use the same
URL, or a read-only role.

## Step 1: adapter and raw store (done)

CloudNC adapter (`pipeline/adapters/cloudnc.py`), polite HTTP client
(robots.txt, 1 request/second, contact in the User-Agent), sha256-keyed raw
store and the SQLite index (`organisation`, `body`, `meeting`, `document`,
`run_log`). `just collect` collects the meeting page, the whole-minutes PDF,
every § page and every attachment. See the README for running it.

## Step 2: text extraction, item splitting, vote filter (done)

Runs offline on what step 1 collected. `just process` does all three stages;
each also has its own target. All stages are safe to re-run.

1. **Extract** (`pipeline/extract_text.py`, `just process text`). Reads the queue
   (`document.extracted_at IS NULL`) and writes `document_text` (one row per
   page) and `extraction` (status per document: `ok`, `empty`, `needs_ocr`,
   `unsupported`, `error`). HTML becomes one line per block with table cells
   tab-separated, minus navigation and the list of the meeting's other
   items. PDFs use the pymupdf text layer page by page. DOCX and TXT are read
   too; images and spreadsheets are `unsupported` for now.
   Scanned PDFs are marked `needs_ocr`; `just process ocr` retries them with
   a local Tesseract (`fin` and `swe` language data) if one is installed.
2. **Split** (`pipeline/split_items.py`, `just process split`). One `agenda_item`
   per § and meeting. CloudNC already publishes each § as its own page, so
   those pages are used directly. The whole-minutes PDF is split on §
   headings as a fallback for any § without a page, and to record the PDF
   page each § starts on (`minutes_page`) for linking. The splitter ignores
   the table of contents, repeated page headers and law references such as
   "39 § mukaan". Rows are upserted, so ids stay stable.
3. **Filter** (`pipeline/filter_votes.py`, `just process filter`). Sets
   `agenda_item.vote_candidate` when the item text or one of its attachments
   has wording that records a vote actually held: "äänestyksessä annettiin",
   "suoritetussa äänestyksessä", "äänestettiin", "jaa-ääniä", "äänin 52-27",
   "JAA 52", "omröstningen verkställdes", "med 52 röster mot 27", or a
   roll call of at least three lines ending in JAA / EI / TYHJÄ / POISSA.
   The first version matched any form of "äänest…" and a bare capital EI;
   on the real Pirha data that flagged the rules of procedure
   (hallintosääntö, which describes voting at length) and budget tables,
   and 11 of 13 candidates were hundreds of pages long. Matched terms
   (digits shown as N) and attachment ids are stored with the item.
   `just votes candidates` lists the flagged items.

What to check on the first real run:

- `just status` and `just votes candidates`: how many items are flagged per
  meeting. If the count is near zero, the item-page text cut or the filter
  is wrong; if it is near every item, the filter is too loose.
- How many documents end up `needs_ocr`. Vote lists that are signed scans
  will need Tesseract before step 3.
- The fixtures are hand-written, not saved pages. If CloudNC's real markup
  puts the item text somewhere the extractor drops, save one real item page
  into `tests/fixtures/cloudnc/` and adjust.

### Site view of step 2

The site lists every meeting with its agenda-item and possible-vote counts,
and has one page per meeting (`/kokoukset/{id}/`, also under `/sv/` and
`/en/`) with each § linked to its source page and minutes PDF page. Possible
votes are labelled as unchecked keyword matches. Run `just process` then
`just site dev` to see real data.

### Site view of votes (in review)

The site reads `vote` and `ballot`, so step 3 votes and Eduskunta votes show
the same way. Rejected votes are left out; `needs_review` votes are shown
with a "to check" mark and the failed checks.

- **Home, level and region pages**: a votes count in the hero, a votes
  column in the meetings table, and the 30 latest votes (date, body, §,
  question, yes/no/blank/absent) linking to the vote on its meeting page.
- **Meeting page**: a list of the meeting's votes with their counts at the
  top, and under each § a block per vote: what yes and no meant, the counts,
  the result, the quote from the minutes, and the named ballots grouped by
  choice. Counts are as stated in the minutes; a count the minutes omit is
  tallied from the ballots, or shown as a dash if there are none.
- Tested against the database uploaded on 16 November 2026 (12 Pirha
  meetings, 9 votes in two meetings, 711 ballots) after `just votes` moved
  its `extracted_vote` rows into `vote`.

## Multiple sources: LUVN and Eduskunta (done)

**LUVN** (Länsi-Uudenmaan hyvinvointialue) publishes on a Dynasty 10
"tietopalvelu" site, `luhva-d10julk.oncloudos.com`, not CloudNC. The new
adapter (`pipeline/adapters/dynasty.py`, `just collect new luvn-aluevaltuusto`) reads the body page
(`DREQUEST.PHP?page=meetings&id=3`, the Finnish-language Aluevaltuusto), each
meeting page (whole PDF at `/kokous/<id>.PDF` and the item list), each item
page and its attachments (`/kokous/<id>-<n>-<attachment>.PDF`). It skips the
per-item PDF, which repeats the HTML, and the generic appeal instructions.
Item pages carry a `§ N` heading, so step 2 works on them unchanged. Pages
are decoded by their declared charset, since Dynasty sites may not be UTF-8.
The site lists the council's Swedish publications separately
(Välfärdsområdesfullmäktige, body id 11); only the Finnish body is collected.

**Eduskunta** (`pipeline/eduskunta.py`, `just collect new eduskunta-taysistunto`) uses the open data
API: `SaliDBAanestys` (one row per vote and language; `KieliId` 1 = Finnish,
2 = Swedish) and `SaliDBAanestysEdustaja` (one row per member and vote).
Each plenary session is a `meeting` linked to its minutes (PTK n/yyyy vp),
each agenda point with a vote an `agenda_item` with `source = 'api'`, and
each Finnish vote row a `vote` with `extracted_by = 'source'` and
`external_id = 'eduskunta:<AanestysId>'`. The raw API rows of each vote,
Swedish row included, are stored as one JSON file (document kind
`vote_data`) that skips the extraction queue. Votes whose ballots do not add
up to the stated counts become `needs_review`; annulled votes
(`AanestysMitatoity`) `rejected`. Re-runs skip votes already held.
Collection starts at the current term (3 April 2023).

Things learned from the API: every value is a string, numbers and codes are
padded with spaces, and `IstuntoPvm` is midnight Helsinki time written as UTC
(the 20 December session shows as 19 December 22:00), so dates come from the
session start time instead.

What to check on the first real run:

- `just collect one luvn-aluevaltuusto`: that the meeting has item and attachment documents. The
  fixtures are hand-written from a description of the live pages; if the
  § numbers come out as item order numbers, or the item text is cut, save a
  real body, meeting and item page into `tests/fixtures/dynasty/`.
- `just collect one eduskunta-taysistunto`, then `just status`: one vote with 199 ballots and
  status `valid`. If the API caps `perPage` below 100, set a smaller
  `per_page`. `Tyhjää` is the assumed spelling of a blank vote; an unknown
  spelling is logged and the vote becomes `needs_review`.
- The `vote.source_url` (`https://www.eduskunta.fi/aanestystulos/...`) and
  the minutes link come from the API's relative paths; check they open.

Not done yet: Swedish vote titles are kept in the raw JSON but not in
`vote`; MPs are not yet linked to `person`/`seat` (step 5); the Eduskunta
`yes_means`/`no_means` are empty because the vote table doesn't state them
(they are in the minutes text).

## Step 3a: automated vote extraction (in review)

`just votes extract` (`pipeline/extract_votes.py`, CLI `vahti-votes`) takes
every item with `vote_candidate = 1`, joins the item text with the text of the
attachments that matched the filter, and sends one prompt per item to a
backend (`pipeline/llm_backends.py`).

- **Contract.** `pipeline/config/vote_output.schema.json`: `{"votes": [...]}`,
  each vote in the shape of stack doc section 5. The same file is given to the
  CLI (`codex exec --output-schema`, `claude -p --json-schema`) and used to
  validate the reply, so the two cannot drift.
- **Checks** (`pipeline/vote_schema.py`), on every vote: ballots tally to the
  stated counts (rule 1); `source_quote` occurs verbatim in the input,
  ignoring whitespace (rule 3); each name appears once per vote, a stand-in
  for the roster match (rule 2) until step 5. A failure sets the vote to
  `needs_review` with the reasons.
- **Codex invocation.** `codex exec --ephemeral --skip-git-repo-check
  --sandbox read-only --cd <empty temp dir> --output-schema <file>
  --output-last-message <file> -` with the prompt on stdin. Checked against
  codex-cli 0.169.0's `--help`. `just votes check` runs `codex login status`.
- **No double billing.** Every reply that parses is cached in `llm_cache`,
  keyed by backend, model, prompt version, schema and prompt. An item is
  skipped when its input hash and prompt version are unchanged; `--redo
  STATUS` or `--force` re-run it, and the cache still answers if nothing
  changed. Bad replies and errors are not cached.
- **Long items are cut, not skipped.** A document over 8,000 characters is
  reduced to its opening lines plus about 2,500 characters before and 3,000
  after each vote match, with `[…]` for the gaps. If that is still over
  40,000 characters (`--max-chars`) it goes out as several prompts and the
  votes are combined. The first version skipped anything over 60,000
  characters as `too_long`; changing the prompt version to `votes-v2`
  queues those items again automatically.
- **Dry run.** `just votes dry` counts calls, cache hits and prompt
  size; `--dump-prompts DIR` after the command writes each prompt out for reading.
- **Provenance.** `vote_extraction` records, per item, the input hash, the
  documents sent, backend, model, prompt version and cache key; each
  `vote` row carries the backend in `extracted_by`,
  and links to the item, whose `document_id` is the source page.
- **Tested offline** with the step 2 fixtures, the `rules` backend and
  stand-in `codex` and `claude` executables. Not yet run against the real
  Codex CLI.

What to check on the first real run:

- `just process filter` first, so the stricter filter decides the candidates, then
  `just votes extract --limit 5`, `just votes` and
  `just votes review`: are the counts and quotes right against the source
  links? How long is one call, and how much of the Codex allowance did five
  use?
- If many replies are `invalid_output`, look at `vote_extraction.error`; the
  reply is kept there.
- Whether reasoning effort can be lowered without losing accuracy
  (`--backend-arg=-c --backend-arg=model_reasoning_effort=low`).

### First real run (16 November 2026)

On the Pirha backfill (12 meetings, 200 items) nothing reached Codex. Three
bugs, found with the database the person uploaded:

- **Item text was the wrong part of the page.** CloudNC prints the heading
  as "§" and "33" on separate lines, so `item_body` missed it and cut from
  the "Käsitellyt asiat" list of the meeting's other items at the foot of the
  page, which repeats "§ 33 …". Many items were just that list, which is
  also what the site showed. Fixed: the heading may span lines, and the
  list is cut off. Re-run `just process split --all`.
- **The filter flagged the wrong items** (see step 2). With the item text
  fixed, 30 of 200 items are candidates, 29 of them with CloudNC's
  "Äänestystulokset" block.
- **Board votes.** A council item page starts with the board's earlier
  handling ("Aikaisempi käsittely"), often with its own vote. That part is
  now left out of the prompt (`current_handling`), and the prompt names
  the body and date.

Also fixed: item links with a `#fragment` were collected as separate items
(440 of 682 item downloads). The extra rows already stored are ignored by
the splitter; new backfills fetch each page once.

With these fixes the `rules` backend alone reads 42 votes in 25 items, all
with ballots that tally to the stated counts and a verbatim quote. Codex
adds the question and what yes and no meant. A Codex dry run is 30 calls,
about 200,000 prompt characters (about 50,000 tokens).

## Step 3b: labelling and benchmark (gym built; real cases next)

The validation gym (`pipeline/gym.py`, CLI `vahti-gym`, `just gym`) is in
place; how to use it and how to label a case is in
[eval/gym/README.md](../eval/gym/README.md).

- **Cases** are directories in `eval/gym/cases/`: the item text and
  vote-list attachments as text files, and `case.json` with the votes a
  person read from the original, in the output contract. Only cases with
  `label.status = verified` are scored by default.
- **Run.** Each case goes through the same `current_handling`, cutting,
  prompt and checks as `just votes extract` (shared through
  `extract_votes.segments`, `make_prompts` and `combine`), so the score is
  the pipeline's, not a stand-in's. The step 2 filter is not applied: every
  case is sent. Replies are cached in `data/gym-cache/`.
- **Scores.** Votes found (precision, recall), all four stated counts
  exact, ballots (name and choice, ignoring case and word order), what yes
  and no meant, cases fully right, and the validation outcome: **wrong but
  passed** (would be published) and right but flagged.
- `just gym stored` scores what the database already holds, without calls,
  so the published data can be checked against the labels.
- `just gym export --sample 20` writes draft cases from the database, spread over
  councils and prefilled with the stored votes, for a person to correct.
- Eight synthetic cases (fictional names, known answers) test the gym and
  some traps. The rules baseline gets 5 of 8 right and has 2 wrong votes
  that pass validation: it drops blank and absent counts from "äänin
  50–29, 3 tyhjää, 7 poissa" and from "JAA 6 ääntä, EI 5 ääntä, poissa 2",
  which no check can see without ballots.

Next:

- Export and read about 100 real votes (`just gym export --sample 60`; some items
  have none or several), Finnish and Swedish, over the councils.
- Compare backends on them: Codex, the `rules` baseline, and if wanted a
  local open-weights model behind an OpenAI-compatible server (llama.cpp or
  vLLM) added as a backend.
- Add a validation rule for each kind of "wrong but passed" the gym finds.
- Measure votes per representative per year from the candidate counts.

### Representatives (people)

Built: member identities and the representatives browser. Code in
`pipeline/people.py` (`just people update`, `just people eduskunta`), tables
in `pipeline/raw_store.py` and `supabase/migrations/20261122220000_people.sql`,
pages in `site/src/render/person.ts`.

| Table | What |
|---|---|
| `person` | One human: `uuid` (stable, uuid5 of the first identity), `slug`, `given_names` (all, official order), `calling_name`, `family_name`, `display_name`, birth date and place, home municipality, profession, `source` (`eduskunta` roster or `ballot`); the current party is the `current_party` view over `party_membership` |
| `person_name` | Every spelling seen, by an order- and diacritic-insensitive key; used to match names in minutes |
| `person_identifier` | `eduskunta:<henkilönumero>`, `ballot:<org>:<name key>`, `wikidata:...` |
| `party`, `party_membership` | Parties (`pipeline/config/parties.yaml`, with every alias sources use) and each person's party history with dates |
| `membership` | Seats and roles: Eduskunta terms with constituency, committees, ministries, council seats; `organisation_id` when Vahti collects the organisation |
| `person_link` | Email, website, official profile, social, Wikipedia, each with its source and `checked_on` |
| `ballot.person_id`, `ballot.match` | Linked person and how: `identifier`, `roster` (picked by step 3 from the body's members list, `people.reference_roster`), `exact`, `alias`, `family`, `new` |

Matching rules: Eduskunta ballots link by person number, never by name.
Council ballots link by name only within the same organisation: same key
(word order, case and ä/a ignored), else the only person whose name is a
subset or superset ("Matti Virtanen" / "Matti Juhani Virtanen"), else the
only person with that family name when the minutes give a family name alone;
otherwise a new person. The given-name end of a council name is guessed from
`pipeline/config/given_names.txt` and the roster. Names are not matched
across organisations automatically; `pipeline/config/people.yaml`
(`same_as`) joins an MP and a councillor who are one person, and adds
aliases, ids and links.

Seats and party history come from the Eduskunta roster (`MemberOfParliament`
XML) when fetched; otherwise they are derived from ballots (first and last
vote seen, party as printed). The site's browser (`/edustajat/`) searches all
spellings, filters by party, area and constituency, hides former members by
default and reads `?q=`, `?party=`, `?area=`, `?district=` from the URL.

Not done: the roster importer was written against the documented XML
element names and a made-up fixture; the sandbox could not reach
avoindata.eduskunta.fi, so check it once with `just people eduskunta`.
Council members come only from ballots until election results seed a roster
(step 5), so deputies and members who never voted are missing.

## Wellbeing-county councils (in review)

All 21 councils are rows in `pipeline/config/sources.yaml`, one per
county, `since: 2025-06-01`. The site lists a county as soon as it has
data. Platforms were found in November 2026 from search results and the
counties' own sites; the sandbox cannot reach the publication sites, and
the web reader used for research was refused on every Tweb, M-Files and
most CloudNC hosts, so nothing below except the Dynasty body ids and the
Kainuu meeting list was seen directly.

| Platform | Counties | State |
|---|---|---|
| CloudNC | Itä-Uusimaa, Keski-Uusimaa, Vantaa-Kerava, Satakunta, Pirkanmaa, Pohjois-Pohjanmaa, Kainuu | Existing adapter; body path `/fi-FI/Toimielimet/Aluevaltuusto` on every site (Kainuu checked) |
| Dynasty 10 | Länsi-Uusimaa, Kanta-Häme (id 9), Etelä-Savo (3), Pohjois-Savo (1), Pohjois-Karjala (550, under `/VateJulk/`, https), Keski-Suomi (7), Pohjanmaa (11), Keski-Pohjanmaa (9314) | Existing adapter; ids read from each site's body list |
| Tweb (Triplan) | Varsinais-Suomi, Kymenlaakso, Etelä-Pohjanmaa, Lappi, Päijät-Häme (phhyky-julkaisu.tweb.fi) | New adapter `pipeline/adapters/tweb.py`, written from Tweb's URL scheme with hand-written fixtures. **Unverified** |
| M-Files | Etelä-Karjala (mfiles.ekhva.fi) | `enabled: false`; robots.txt has `Disallow: /` for every crawler (seen 30 November 2026), so no adapter is written |

- **Body lookup by name.** A Dynasty `body_path` without `page=meetings&id=`,
  an empty CloudNC `body_path` and any Tweb source without one make the
  adapter find the body on the site's list of bodies by `body_name_fi`
  (exact, then as a prefix, then as the last word, as in "Keski-Pohjanmaan
  aluevaltuusto"). Explicit ids are still preferred, since a list can
  change; the log prints the id found.
- **Tweb** lists minutes (`pk_kokl_tweb.htm?+bid=N`) and agendas
  (`epj_kokl_tweb.htm`) and keeps the minutes when a meeting has both, so
  current agendas are collected until the minutes appear, as on the other
  platforms. Item documents come from `ktproxy2.dll?...&docid=`.
- **`enabled: false`** keeps a county in the registry without an adapter;
  `note` says what is missing. The backfill skips it and refuses it by
  name, and the smoke test reports it as TODO.
- **Smoke test**: `just smoke counties` (`vahti-smoke`, `pipeline/smoke.py`)
  lists each council's meetings and fetches the newest meeting's page and
  three documents, writing nothing. It prints one row per county (OK,
  EMPTY, FAIL with the error, TODO) and exits 1 if any failed.
  `just collect counties` then collects every enabled county.

Things to check on the first run:

- Itä-Uusimaa's CloudNC council page showed meetings only up to 11.3.2025;
  if the smoke test says EMPTY, it has moved to another system.
- Lappi moved to `lapinhva-julkaisu.triplancloud.fi` for 2026; its older
  minutes are on `lapha-julkaisu.tweb.fi`. The row uses the new host.
- The Tweb adapter will likely need its patterns adjusted once real pages
  are saved into `tests/fixtures/tweb/`.
- Whether these hosts' robots.txt allow Vahti's User-Agent. The research
  tool was refused on most of them, which may be its own policy rather than
  the sites'; `just smoke counties` shows `RobotsDisallowed` if a site
  disallows us.

Cloud dry-run, 23 November 2026 (`just smoke counties` from the cloud
sandbox, with the council hosts allowed in its network policy): 14 of 21
OK (every CloudNC and Dynasty council), Etelä-Karjala TODO (M-Files), and
every Tweb council failed because the hosts' firewall rejects the cloud
address: Varsinais-Suomi, Kymenlaakso and Etelä-Pohjanmaa reset the TLS
connection, and Lappi answers with an F5 "Request Rejected" page, which the
adapter now reports as such instead of "no body named Aluevaltuusto".
Pohjois-Karjala failed only because the cloud proxy carries https, not
http; its site answers over https, so the row now uses that. Päijät-Häme
was found to publish on Tweb at phhyky-julkaisu.tweb.fi (linked from its
council page) and is now enabled. The Tweb councils still need a run
from a Finnish home or office network (`just smoke counties`).

Next: run the Tweb councils from a local machine and save real pages into
`tests/fixtures/tweb/`. Etelä-Karjala's M-Files site disallows every crawler in
robots.txt, so it waits until Ekhva allows VahtiBot.

### Regional boards (aluehallitus), 27 November 2026

The councils meet about ten times a year; the regional board (aluehallitus)
meets every two to three weeks and votes more often. Every county's board
is now a row beside its council (`<county>-aluehallitus`, `body_kind:
board`), on the same site and from the same date, and off where the council
is off for the same reason (robots.txt on the five Tweb sites and on
Etelä-Karjala's M-Files site). No adapter changed: the board is one more body on the
council's CloudNC or Dynasty site. Body ids were read from each site's
list of bodies.

Checked on the live sites (26 November 2026): about 930 board meetings are
listed across the 15 sites, 20 to 30 a year per county (some sites keep
only 2024 on). In the eight newest minutes of each board about 45% of the
meetings had a vote, in the same wording the council minutes use (named
ballots in most; Kainuu's electronic votes give only the counts, as its
council's do). Estimated cost: about 130 MB in the database for the
backfill and 45 MB a year after (free plan: 500 MB), about 150 more site
files, and about 75,000 requests (5 hours with `--jobs 4`).

- **People.** The board is elected from the council's members and
  deputies, so `people.reference_roster` offers the council's members for
  a board vote until the board's own seats are known from its ballots, and
  names link within the county as before; a board member's party comes
  from the 2025 election like a councillor's. Board seats are derived from
  ballots (`source = 'ballots'`).
- **Site.** Every list of votes or meetings names the body that voted
  (Aluevaltuusto / Aluehallitus; Välfärdsområdesfullmäktige /
  Välfärdsområdesstyrelsen; Regional council / Regional board); the party
  page's votes add the county under the body; a councillor's seat line
  reads "Pirkanmaan aluehallitus". A party's members and their figures
  (votes, attendance, with the majority) stay those of the council, so
  they compare like with like; a member who also sits on the board gets
  "(aluehallitus)" after the name. The council figure on a county's page
  leaves board seats out. The About page's sources table has a row per
  body, and the open data's votes and meetings have `body_kind`.
- **Committees (lautakunnat)** are not collected: 5 to 15 per county, few
  votes, and many members who were not elected, so no party.

## Municipal councils (scouting, 1 December 2026)

Nothing collected yet; [municipalities/README.md](municipalities/README.md)
has the findings and `just scout` remakes them. The 8,586 councillors and
7,731 substitutes of the 2025 municipal elections have uuids (reusing the
county councillors' and MPs'); 150 of the 292 mainland municipalities
(47% of voters) publish on Dynasty or CloudNC with robots.txt allowing
VahtiBot, and their council and board rows are drafted in
`docs/municipalities/sources-draft.yaml`. Helsinki needs an Ahjo API
importer; most of the rest is on Tweb.

## Deployment: Cloudflare and Supabase (in review)

The person's steps (accounts, keys, domain) are in [deploy.md](deploy.md).

- **Site hosting: Cloudflare Workers static assets**, not Pages. Cloudflare
  points new projects there, and it needs no Worker code:
  `site/wrangler.jsonc` serves `site/dist` with `auto-trailing-slash` and
  the nearest `404.html` for unknown paths (one per language, new in the
  build). Wrangler is pinned (4.163.0) and run through `npx` (locally and
  in the deploy workflow), so it is not a site dependency.
- **Build in GitHub Actions, not Cloudflare's builder**, so the database
  string stays a GitHub secret and the build is the same `npm run build`
  as locally. `.github/workflows/deploy.yml` runs on site changes to
  `master`, after a successful pipeline run, daily at 04:40 UTC, and by
  hand (`just site publish` = `gh workflow run deploy.yml`). Without its
  three secrets it skips with a notice. `just site deploy` builds and
  deploys from the person's machine instead.
- **Strict build for publishing**: `VAHTI_REQUIRE_DATA=1` makes the build
  fail when the database is unreachable or has no meetings, instead of
  writing the empty state that local development wants.
- **Read-only role**: migration `20261116210000_site_reader.sql` adds the
  `vahti_reader` role (no login) with SELECT and an RLS policy on the
  published tables only. `just db site-role` (`vahti-db site-role`) creates
  the login `vahti_site` as its member with a generated password and
  prints the connection string, with the Supabase pooler's
  `vahti_site.<ref>` user name. A table added to the published set later
  needs the same grant and policy in its migration.
- **Scheduled collection (optional)**: `.github/workflows/pipeline.yml`
  runs `vahti-backfill` for every enabled source and `just process`
  against Supabase, daily once the repository variable
  `VAHTI_PIPELINE_SCHEDULE` is `on`, or by hand. Codex extraction stays
  local. Raw files persist only in the Actions cache; R2 is the lasting
  home when needed.
- **Domain: havain.org** (19 November 2026), a Workers custom domain in
  `site/wrangler.jsonc`; `www` redirects to it with a Cloudflare rule.
- **Domain: äänestykset.fi** (14 December 2026; punycode
  `xn--nestykset-u2aa.fi`), set in `pyproject.toml`. `aanestykset.fi`,
  `votes.fi` and `havain.org` 301 to it with redirect rules in their own
  zones (docs/deploy.md).
- **Moving data to Supabase**: `vahti-db import` copies the SQLite file and
  `just db push` the local Postgres (`vahti-db import <postgresql URL>`),
  both into an empty database with ids kept.
- **Not done**: no
  preview deploys for branches; no R2 for raw files.

## Steps 4 to 7

- **4. Go/no-go.** Decide on vote density and accuracy from step 3.
- **5. Schema, roster, loading.** `party`, `person`, `term`, `seat`, `vote`,
  `ballot`, `correction`; seed `seat` from Ministry of Justice election
  results; link ballots to people.
- **6. Site.** The routes in stack doc section 6, built from the same
  database, plus the corrections form.
- **7. More bodies.** New rows in `pipeline/config/sources.yaml`; the
  county councils are in (see above). Municipal councils next.

## Open items

- Legal check on keeping named votes after the source minutes' personal data
  is taken offline.
- Exact format of the Ministry of Justice election results used to seed `seat`.
- Whether Codex on the ChatGPT plan has enough allowance for a full backfill,
  or whether part of it should run on a local model. Metered API use is a
  paid service; ask first.
- Scheduled collection: GitHub Actions is ready (`pipeline.yml`, off by
  default). Whether it is enough, or a VPS is needed for OCR and raw file
  storage, is decided after a few runs.
