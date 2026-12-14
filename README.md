# äänestykset.fi

How do your representatives vote? äänestykset.fi collects the votes of Finland's
elected bodies and publishes them at **[äänestykset.fi](https://äänestykset.fi)** in
Finnish, Swedish and English: every vote with its counts and named ballots,
linked to the source minutes, with pages per representative and per party,
a search over every vote, and open data to download.

<a href="https://äänestykset.fi/">
  <img alt="äänestykset.fi: Eduskunta's seats by party, and the largest party of each municipality on a map" src="site/static/og/levels.png">
</a>

| Level | Bodies | Where the votes come from |
|---|---|---|
| [Eduskunta](https://äänestykset.fi/eduskunta/) | Plenary sessions | Eduskunta's open data API, named ballots as published |
| [Wellbeing counties](https://äänestykset.fi/hyvinvointialueet/) | The councils and regional boards of 15 of the 21 counties (the other six sites refuse crawlers) | Minutes on CloudNC and Dynasty 10 sites, read by an LLM agent |
| [Municipalities](https://äänestykset.fi/kunnat/) | Every municipal council's members; the votes of a pilot (Helsinki, Espoo, Tampere), more on request | The same, plus Helsinki's decision pages ([docs/municipalities/](docs/municipalities/README.md)) |

The pipeline (Python, `pipeline/`) downloads the meeting documents, extracts
their text, finds the agenda items with votes, reads the votes out with an
LLM agent CLI and links every ballot to a person. The site (TypeScript,
`site/`) is built from the database into static pages and a Cloudflare
Worker; the database is Postgres on Supabase.

## Quick start

Needs [uv](https://docs.astral.sh/uv/getting-started/installation/),
[just](https://just.systems) 1.43 or newer, and Node with npm for the site
and for step 3.

```sh
git clone https://github.com/valuhaka/vahtija && cd vahtija
just doctor      # what is installed, logged in and reachable; says what to fix
just init        # first time: dependencies, a local Postgres, migrations, .env
just pipeline    # collect what is new, process it, extract votes, into the database
just site dev    # the site on http://localhost:4321, rebuilt on changes
```

`just pipeline` is the one command that brings the database up to date, and
each stage skips what is already done. `SKIP_VOTES=1` leaves out the LLM
step, `BACKEND=rules` runs it without a model, and `PUBLISH=1` redeploys the
site afterwards. `just prod <command>` runs any command against Supabase
with `.env.supabase`. Windows, the settings in `.env`, and every step on its
own are in [docs/pipeline.md](docs/pipeline.md).

## Commands

`just` lists them. They are grouped by the word that comes first, one
module per group under `just/`: `just collect one`, `just process ocr`,
`just votes extract`, `just db up`, `just site dev`. `just site` or `just db`
alone lists that group. Words after a command go to the CLI it runs:
`just collect new pirha-aluevaltuusto --limit 5`,
`just votes extract --limit 5`, `just people list --org pirha --q virtanen`.

| Command | What it does |
|---|---|
| `just doctor` / `just init` / `just pipeline` | Check, set up, bring the database up to date (above) |
| `just status` | What is in the database: meetings, documents, extraction, items, recent runs |
| `just sources` | List configured sources |
| `just collect` / `just collect new <id>...` | Step 1: new meetings of every enabled source, or of the sources given |
| `just collect one` | One meeting per source (or of the sources given), as a smoke test |
| `just collect history` | Every meeting the sites list, all years, ignoring `since` |
| `just collect counties` | Every wellbeing-county council with an adapter |
| `just smoke` / `just smoke run <id>` / `just smoke counties` | Live check of every source / of the sources given / of every council: list the meetings and fetch a few documents of the newest; prints a table and exits 1 if any failed (nothing is stored) |
| `just people` | List representatives (`just people list --org pirha --q virtanen`); `just people update` links ballots to people offline, `just people eduskunta` fetches the MP roster (`just pipeline` runs it; `--all` for every MP since 1907), `just people aluevaalit` takes county councillors and their parties from the 2025 county election results (minutes seldom print a party; `just pipeline` runs it before step 3, so the vote extractor gets each council's members with their ids, and merges MPs who also sit on a county council), `just people show <slug>` prints everything stored about one person, `just people twins` lists people split between a county and its municipalities or an MP and a council, and people made from a family name alone who have one full-name match on their council (`--write` records them in `pipeline/config/people.yaml`), `just people same <who> <other>` and `just people alias <who> "<name>"` record a join or another name there, `just people unlink <who>` lets a person's ballots link again |
| `just parties` | Parties, with `?` on those minutes or election files name only by an abbreviation (`--unnamed` for only those); `just parties name pkpy "Pienten kuntien puolesta yhteislista" --local` gives one its full name (`--sv`, `--en`; `--local` for a local list), `just parties alias <party> "<written>"` adds another way sources write it, `just parties same <keep> <other>` joins two rows that are one party, `just parties show <party>` prints one. Each fix goes in `pipeline/config/party_enrichment.yaml`; commit it |
| `just process` | Step 2: extract, split and filter, offline |
| `just process text` | Text from new documents only (`--redo error` retries failures) |
| `just process ocr` | Retry `needs_ocr` documents with local Tesseract |
| `just process split` / `just process filter` | Re-run one stage: `split` does the meetings with newly extracted text (`--all` for every meeting, after a change to the splitting); `filter` marks every item |
| `just votes candidates` | List items that may contain a vote (`--limit 20`) |
| `just votes check` | Check the step 3 backend (`BACKEND`, default `codex`) is installed and logged in |
| `just votes dry` | Step 3 dry run: calls a run would make, cache hits; sends nothing |
| `just votes extract` | Step 3: extract votes from flagged items (`--limit 5`) |
| `just votes explain <url>` | Everything stored for one item, to find where a vote was lost |
| `just votes` / `just votes review` | List extracted votes / only those that failed a check |
| `just gym` / `just gym stored` / `list` / `check` / `export --sample 20` | Score vote extraction against human-read cases / score what the database holds / list the cases / check the case files / write draft cases to read; see [eval/gym/README.md](eval/gym/README.md) |
| `just db up` / `just db up-native` / `just db down` | Local Postgres in Docker / from Homebrew / stop it |
| `just db migrate` / `just db push` / `just db push-check` / `just db push-replace` / `just db backup` / `just db restore` / `just db pull` / `just db psql` / `just db site-role` | See [docs/pipeline.md](docs/pipeline.md#database) and [docs/deploy.md](docs/deploy.md) |
| `just site figures` | Remake the committed figures: the database diagram ([docs/schema.md](docs/schema.md) and the About page), then the seat figures' data (`just db schema` for the diagram alone) |
| `just db size` | How storage splits across tables (see [docs/storage.md](docs/storage.md)) |
| `just prod <command>` | Run one command against Supabase with `.env.supabase`: `just prod db migrate`, `just prod pipeline`, `just prod db size` |
| `just site setup` / `dev` / `build` / `preview` / `check` | The site: install, serve with rebuilds, build, serve the build, type-check and test |
| `just site images` | Download the party logos and the About photo thumbnail into `site/static/` |
| `just site deploy` / `just site publish` | Deploy the site from this machine / rebuild and deploy it in GitHub Actions |
| `just setup` / `just test` / `just lint` / `just format` / `just check` | uv sync; offline tests; ruff; ruff fixes; lint and test as CI does |
| `just clean` / `just clean-data` | Remove caches (keeps data) / delete `DATA_DIR` after asking |

Settings, from the shell or `.env`: `DATA_DIR` (default `data`), and
`BACKEND` and `MODEL` for step 3 (a `--backend` or `--model` after the
command wins over them).

## Hosting

The public site is built from the Supabase database in GitHub Actions and
served by Cloudflare: `just site publish` rebuilds and deploys it,
`just site deploy` does the same from your own machine.
[docs/deploy.md](docs/deploy.md) has the setup.

## Docs

| | |
|---|---|
| [docs/pipeline.md](docs/pipeline.md) | Each pipeline step, its tables, and the database |
| [site/README.md](site/README.md) | How the site builds |
| [docs/api.md](docs/api.md) | The public JSON API |
| [docs/plan.md](docs/plan.md) | Progress and decisions |
| [docs/deploy.md](docs/deploy.md) | Hosting on Supabase and Cloudflare |
| [docs/schema.md](docs/schema.md) | Every table and column, with a diagram of how they link (generated) |
| [docs/storage.md](docs/storage.md) | How the database is kept small |
| [docs/municipalities/](docs/municipalities/README.md) | The municipal councils |
| [eval/gym/](eval/gym/README.md) | Scoring the vote extraction |

## Layout

```
justfile, just/         the developer commands (`just` lists them)
pipeline/
  adapters/base.py      Source, Meeting, DocumentRef types; Adapter protocol
  adapters/cloudnc.py   CloudNC adapter (e.g. Pirha)
  adapters/dynasty.py   Dynasty 10 "tietopalvelu" adapter (e.g. LUVN)
  adapters/tweb.py      Tweb (Triplan) adapter (e.g. Etelä-Pohjanmaa); unverified
  smoke.py              vahti-smoke: live check of each source, no writes
  doctor.py, status.py  just doctor (what is missing) and just status
  eduskunta.py          Eduskunta open data import (votes, no documents)
  votes.py              vote and ballot records shared by every source
  http.py               robots.txt, 1 request/second per host, User-Agent
  raw_store.py          sha256-keyed file store + the Index (database writes)
  db.py                 Postgres or SQLite connection, migrations, dialect helpers
  db_cli.py             vahti-db: migrate, import, push, size, repack, site-role
  backfill.py           command line entry point (step 1)
  extract_text.py       HTML/PDF/DOCX -> text per page (step 2)
  text_store.py         page text in data/text.sqlite, outside the database
  item_text.py          zlib-compressed agenda item text
  split_items.py        one agenda_item per § (step 2)
  filter_votes.py       keyword filter for votes (step 2)
  process.py            vahti-process command for step 2
  extract_votes.py      prompt, queue, cache and storage for step 3
  llm_backends.py       codex / claude / command / rules backends (step 3)
  vote_schema.py        output contract checks: counts, names, verbatim quote
  votes_cli.py          vahti-votes command for step 3
  explain.py            just votes explain: everything stored for one item
  rosters.py            named ballots packed as a roster + 2 bits per voter
  people.py, people_cli.py  vahti-people: one identity per representative
  elections.py          county councillors' parties from the 2025 election
  gym.py, gym_cli.py    vahti-gym: score extraction against eval/gym/cases
  config/vote_output.schema.json  JSON schema the model must answer in
  config/sources.yaml   one row per body
supabase/migrations/    Postgres schema (Supabase CLI layout)
scripts/                init.sh, local-db.sh and prod.sh behind just; storage_model.py
tests/                  offline tests with fixtures; test_postgres.py needs a server
eval/gym/               human-read vote extraction cases
site/                   the static site (see site/README.md)
docs/                   pipeline, plan, deploy, storage, stack, budget, audits
.github/workflows/      tests, site check, daily pipeline, deploy
```

Nothing collected goes in git: `data/`, database files, `.env*` (except
`.env.supabase.example`), `site/dist` and `node_modules` are ignored.

Adding another body on a CloudNC, Dynasty or Tweb site is a new row in
`pipeline/config/sources.yaml`. If you don't know the body's id, leave it
out and the adapter finds the body by name on the site's list of bodies.

## License

The code is under the [GNU AGPL 3.0 or later](LICENSE). The data äänestykset.fi
publishes, including the open data files on
[äänestykset.fi/data/](https://äänestykset.fi/data/), is under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): credit "äänestykset.fi". Party logos, the font and the author's photo keep their own
terms. [NOTICE.md](NOTICE.md) has the details and the sources' licenses,
and [CONTRIBUTING.md](CONTRIBUTING.md) the terms for contributions.
