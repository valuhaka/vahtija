# Running the pipeline

The long version of the README's quick start: what `just init`, `just
pipeline` and `just doctor` do, then each step on its own, the tables it
writes and the database.

## Setup in detail

On Windows, install [Git for Windows](https://git-scm.com/download/win):
the recipes run in its bash, from PowerShell or Git Bash. Plain `bash` in
PowerShell is WSL's launcher, so the justfiles name
`C:/Program Files/Git/bin/bash.exe` instead. If Git is installed elsewhere,
pass your bash to just, e.g. with a function in your PowerShell profile
(`notepad $PROFILE`):

```powershell
function vjust { just --shell "D:/Tools/Git/bin/bash.exe" --shell-arg -euo --shell-arg pipefail --shell-arg -c @args }
```

`just pipeline` is the exception: it is one bash script, so run it from Git Bash.

`just pipeline` is the one command that brings the database up to date. It
collects every meeting of every enabled source that is not stored yet,
extracts the text, splits it into agenda items, flags possible votes, sends
the new candidates to the step 3 backend (Codex by default), links the
ballots to people (fetching the Eduskunta roster) and prints `just status`.
Each stage skips what is already done, so running it again
only does the new work. It writes to `VAHTI_DATABASE_URL`: Supabase when
that is the Supabase connection string, the local Postgres after
`just init`, or `data/vahti.sqlite` when it is unset. Source ids after it
collect only those (`just pipeline pirha-aluevaltuusto`), and the
environment sets the rest: `SKIP_VOTES=1 just pipeline` leaves out step 3,
`BACKEND=rules` runs step 3 without a model, and `PUBLISH=1` redeploys the
site afterwards (`just site publish`).

`just init` is safe to run again. It installs the Python and site
dependencies, starts a local Postgres on :54322 (Docker, Colima and the
like, or Homebrew's binaries without Docker) unless `VAHTI_DATABASE_URL`
already points elsewhere, applies the migrations, and writes
`VAHTI_DATABASE_URL` and `VAHTI_CONTACT` (the address that goes in the
User-Agent; it asks) to `.env`.

`.env` is read by every `just` command. It holds `KEY=value` lines without
quotes; a variable already set in your shell wins. Keep it local: put the
Supabase session pooler string in the git-ignored `.env.supabase` (copy
`.env.supabase.example`) and run a command against production with
`just prod <command>`, e.g. `just prod db push` or `just prod pipeline`. It
reads that file for that command only, refuses to run without it, and can
take a 1Password `op://` reference instead of the password (see
[docs/deploy.md](deploy.md)).

`just doctor` checks uv and the Python dependencies, `VAHTI_CONTACT`, the
database (reachable, migrations applied), Docker (including a Colima socket
at `~/.colima/default/docker.sock` that `DOCKER_HOST` does not point to),
the step 3 backend (`codex login`), the site's npm dependencies, and the
optional tools. It exits 1 if `just pipeline` would fail.

## Collect step by step

`just pipeline` does all of this; the single steps are for trying a source
or redoing one stage.

```sh
just collect one pirha-aluevaltuusto    # one meeting first
just collect new pirha-aluevaltuusto    # everything since March 2022
just status                             # what was collected
just collect one luvn-aluevaltuusto     # LUVN council documents
just collect new eduskunta-taysistunto  # Eduskunta votes since April 2023
just collect                            # every enabled source in one go
```

All 21 wellbeing-county councils are in `pipeline/config/sources.yaml`.
Check which ones the adapters can read before a full run:

```sh
just smoke counties                     # newest meeting of each council, a table of OK/FAIL
just smoke run varha-aluevaltuusto      # one council, with the error in full
just collect counties                   # then collect every council that passed
```

Without just, the same thing is
`uv sync` then `uv run vahti-backfill pirha-aluevaltuusto [--limit 1]`;
in PowerShell set the contact with `$env:VAHTI_CONTACT="you@example.org"`.

What it does: reads the council's meeting list, then for each meeting since
the councils started (1 March 2022) downloads the meeting page, the
whole minutes PDF, every agenda item (§) page, and every attachment. It waits
one second between requests and follows robots.txt, so the first run takes
roughly 5 to 15 minutes depending on how many attachments there are.

Useful options (with just, put them after the command, e.g. `just collect new pirha-aluevaltuusto --since 2024-01-01`):

| Option | Effect |
|---|---|
| `--limit 1` | Only one meeting; good for a first try |
| `--all-years` | Every meeting the site lists, ignoring `since` |
| `--since 2024-01-01` | Custom start date |
| `--data-dir PATH` | Output somewhere other than `./data` |
| `--refresh` | Download everything again, even finished meetings |
| `-v` | Debug logging |

Running it again is safe and fast: meetings with approved minutes that were
already collected are skipped, and files are never rewritten. Unchecked
minutes ("tarkastamaton") are checked again on each run until the approved
version appears; both versions are kept.

### Where the output lands

```
data/                       git-ignored, like every database file
  raw/pirha/<sha256>.pdf    minutes and attachments
  raw/pirha/<sha256>.html   meeting pages and agenda-item (§) pages
  text.sqlite               extracted page text (step 2), rebuilt from raw/
  vahti.sqlite              the database, when VAHTI_DATABASE_URL is unset
```

The database (Postgres, or `vahti.sqlite`) has the `organisation`, `body`, `meeting`, `document`,
`run_log` and `missing_file` tables from the stack doc's schema ([docs/stack.md](stack.md)). Each `document` row points at
its file through `r2_key` (the path under `data/`) and has `extracted_at` set
to NULL, which is the queue for step 2. To look inside:

```sh
sqlite3 data/vahti.sqlite \
  "select m.held_on, d.kind, d.section_no, d.title, d.r2_key
   from document d join meeting m on m.id = d.meeting_id
   order by m.held_on desc, d.id limit 30;"
```

The command exits with status 1 if any meeting failed; failed meetings are
retried on the next run and the error is in `run_log.error`.

A file the publisher's server says does not exist (404 or 410) does not fail
the meeting: the rest is kept and the file goes in `missing_file`. A meeting
under 60 days old is looked at again on later runs, in case the file is
published late; after that the row stays with `gave_up_at` set, as a
known gap. `just status` counts them per organisation, `just collect
missing` lists each file, the Actions run summary shows the newest 50, and
the meeting's page on the site says how many of its files were not available.

## Eduskunta votes

`just collect new eduskunta-taysistunto` reads the open data API at avoindata.eduskunta.fi
(`SaliDBAanestys` for votes, `SaliDBAanestysEdustaja` for each member's
choice) and writes the votes and their named ballots straight into `vote`, no
documents or LLM involved. Each plenary session becomes a `meeting` linked to
its minutes, each agenda point with a vote an `agenda_item`, and the raw API
rows of every vote are kept under `data/raw/eduskunta/` for reference. It
makes about three requests per vote (the member rows come 100 at a time) at
one per second, so everything since 2020, about 5,500 votes, takes
several hours the first time; `--since 2026-09-01` starts with a
shorter slice. After that each run only fetches new votes. Stop it any time and rerun: held votes are
skipped.

```sh
sqlite3 data/vahti.sqlite \
  "select m.held_on, v.question, v.stated_yes, v.stated_no, v.status
   from vote v join agenda_item ai on ai.id = v.agenda_item_id
   join meeting m on m.id = ai.meeting_id order by m.held_on desc limit 20;"
```

A vote whose ballots don't add up to the stated counts is stored as
`needs_review`; an annulled vote as `rejected`. Only `valid` votes are shown.

## Find the agenda items with votes (step 2)

After a backfill, this works only on the files in `data/` and needs no network:

```sh
just process            # extract text, split into § items, flag possible votes
just status             # now also shows extraction results and item counts
just votes candidates   # the flagged items, newest first, with source links
```

`just process` prints one line per stage, e.g.
`extract: 412 documents (needs_ocr 6, ok 398, unsupported 8)`,
`split: 230 items in 12 meetings (...)`, `filter: 41 of 230 items may contain a vote`.
Run it again after each backfill; it only extracts new documents, and only
splits and filters the meetings with newly extracted text (`just process
--all` redoes every meeting). A meeting whose text is not on this machine
(collected and extracted elsewhere, as for GitHub Actions working on what you
collected locally) is left as it is, never overwritten with empty text. Without just:
`uv run vahti-process all` (or `extract`, `split`, `filter`, `candidates`).

To browse the result, `just site setup` once, then `just site dev` and open
http://localhost:4321: the front page lists the meetings, and each meeting has
a page with its agenda items, links to the sources and the possible votes.

Scanned PDFs (no text layer) are marked `needs_ocr`. To read them, install
Tesseract with the Finnish and Swedish language data (e.g.
`sudo apt install tesseract-ocr tesseract-ocr-fin tesseract-ocr-swe` or
`brew install tesseract tesseract-lang`) and run `just process ocr`, then
`just process split && just process filter`.

The extracted text of each document, one row per page, goes to
`data/text.sqlite` next to the raw files (`pipeline/text_store.py`), not to
the database: only the pipeline reads it, and it was most of the database.
It is keyed by the raw file's sha256 and can always be made again from the
raw files, which happens on its own when it is missing.

New tables in the database:

| Table | Content |
|---|---|
| `extraction` | Per document: `ok`, `empty`, `needs_ocr`, `unsupported` or `error` |
| `agenda_item` | One row per § and meeting: title, text (zlib-compressed in `text_z`, `pipeline/item_text.py`), source document, PDF page, `vote_candidate` and the matched terms |

```sh
sqlite3 data/vahti.sqlite \
  "select section_no, title, vote_terms from agenda_item where vote_candidate = 1;"
```

## Extract the votes (step 3)

Step 3 sends each flagged item, with its vote-list attachments, to an agent CLI
and stores what comes back as structured votes. The default backend is OpenAI's
Codex CLI, signed in with your ChatGPT account, so the calls count against the
plan's Codex usage instead of a metered API key.

```sh
npm install -g @openai/codex       # the Codex CLI (developed against 0.169)
codex login                        # choose "Sign in with ChatGPT"
just votes check                   # checks codex is installed and not on an API key
just votes dry                     # how many calls a run would make; nothing is sent
just votes extract --limit 5       # try a few first
just votes                         # what was found
just votes review                  # votes that failed a check
just votes extract                 # the rest
```

`just votes extract` re-runs the step 2 filter first, and says why when
nothing is queued. If a page you know has a vote is missing, run
`just votes explain "<the page's URL>"`: it shows whether the page was
collected, what text was extracted (and whether the raw HTML had vote
wording the text lost), the attachments and whether they need OCR, the
filter result, and the extraction status.

Each reply is cached in the database (`llm_cache`), and an item whose text hasn't changed
is skipped, so a re-run only sends new or changed items. Failed calls are
retried with `--redo error --redo invalid_output`; `--force`
re-runs everything (cached replies are still reused). Long items such as
budgets are cut to the parts around the vote wording and, if still long,
split over several calls.

Other backends: `BACKEND=claude` (Claude Code's `claude -p`, on your Claude
login), `BACKEND=rules` (no model: a regex reader for `JAA 52, EI 27`-style
lines, useful as a baseline), and `BACKEND=command` with
`--command "my-tool --schema {schema}"` for any other CLI that reads the
prompt on stdin and prints JSON. `MODEL=<name>` passes `--model` to the CLI; without it the CLI's own default
is used.

| Table | Content |
|---|---|
| `vote_extraction` | Per item: status (`ok`, `needs_review`, `no_votes`, `invalid_output`, `error`), input hash, documents sent, backend, model, prompt version |
| `vote` | One row per vote (shared with Eduskunta): question, what yes and no meant, stated counts, source quote, `valid` or `needs_review` with the failed checks in `problems`, `extracted_by` = the backend |
| `roster`, `roster_member` | Who voted: one list of voters shared by every vote of a body with the same voters, linked to `person` (`pipeline/rosters.py`) |
| `ballot` | A view: named ballots unpacked, one row per voter per vote (`vote.choices` holds 2 bits per voter) |
| `llm_cache` | Every reply that parsed, so the same prompt is never sent twice |

The site shows these votes: `just site dev`, then the front page lists the
latest votes and each meeting page shows its votes under their § with the
counts and named ballots. A database from the first version of this step
(tables `extracted_vote`/`extracted_ballot`) is moved into `vote` by
any `vahti-votes` command, e.g. `just votes`.

## Database

The pipeline and the site use Postgres when `VAHTI_DATABASE_URL` is a
`postgresql://` URL, and the SQLite file `data/vahti.sqlite` otherwise. The
schema is in `supabase/migrations/`, ready for a Supabase project.

```sh
just db up                      # local Postgres 17 in Docker on :54322, migrated
                                # (or: just db up-native, no Docker; just init does either)
export VAHTI_DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres
                                # or put that line, without export, in .env
just status                     # every target now reads and writes Postgres
just site dev
```

For the Supabase project, put its session pooler connection string
(dashboard, Connect) in `.env.supabase` and run `just prod db migrate` and,
once, `just prod db push`. A database still in `data/vahti.sqlite` copies
over with `uv run vahti-db import data/vahti.sqlite`. `just db psql` opens psql on the database. `just db down`
stops the local one; its data stays in the `vahti-db` Docker volume (or in
`data/postgres` for the native one).

`just db up` works with Docker Desktop, Colima, OrbStack and the like. If
`docker info` fails with the current `DOCKER_HOST` (or none, as in a shell
or editor that did not load `~/.zshrc`), it tries the active
`docker context` and the usual sockets (`~/.colima/default/docker.sock`
and others) by itself. If none answers it says so; with Colima, run
`colima start` first. Without Docker, `brew install postgresql@17` and
`just db up-native` run the same database from Homebrew's binaries, on the
same port and URL, with its files in `data/postgres`.
