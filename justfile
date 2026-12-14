# äänestykset.fi developer commands. Run `just` for the list.
#
# Start with `just doctor` (what is missing), `just init` (first-time setup)
# and `just pipeline` (collect what is new and process it into the database).
#
# Commands are grouped in modules under just/: `just site dev`, `just db up`,
# `just votes extract`. `just --list site` lists one group. Extra words after
# a command are passed on to the CLI it runs: `just collect new
# pirha-aluevaltuusto --limit 5`, `just votes extract --limit 5`.
#
# Python is managed with uv; every Python recipe goes through `uv run`.
# The site (site/) is TypeScript managed with npm.
#
# Database: Postgres (Supabase) when VAHTI_DATABASE_URL is a postgresql:// URL,
# else DATA_DIR/vahti.sqlite. Every pipeline recipe and the site follow it.
# Municipal councils: a pilot of three cities always, the rest only when
# VAHTI_KINDS names them (parliament,county,municipality); see
# docs/municipalities/README.md.
# VAHTI_DATABASE_URL, VAHTI_CONTACT, VAHTI_KINDS, DATA_DIR and BACKEND can go in .env
# (KEY=value, no quotes); a variable already set in your shell wins over .env.
# Keep the Supabase string out of both: put it in .env.supabase and use
# `just prod <command>`.

# Needs just 1.43 or newer (for [default] in the modules).

set dotenv-load
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import 'just/common.just'

mod collect 'just/collect.just'
mod smoke 'just/smoke.just'
mod process 'just/process.just'
mod votes 'just/votes.just'
mod people 'just/people.just'
mod parties 'just/parties.just'
mod elections 'just/elections.just'
mod gym 'just/gym.just'
mod db 'just/db.just'
mod site 'just/site.just'
mod scout 'just/scout.just'
mod archive 'just/archive.just'

[private]
default:
    @{{ just_executable() }} --list --list-submodules --unsorted

# Check tools, logins, Docker and the database; says what to fix
[group('start here')]
doctor:
    @command -v uv >/dev/null \
      || { echo "  FAIL  uv is not installed: brew install uv (or see docs.astral.sh/uv)"; exit 1; }
    @uv run --quiet python -m pipeline.doctor --data-dir "{{ DATA_DIR }}" --backend "{{ BACKEND }}" \
      {{ if env("SKIP_VOTES", "") != "" { "--skip-votes" } else { "" } }}

# First-time setup: dependencies, local Postgres, migrations, .env; safe to rerun
[group('start here')]
init:
    @LOCAL_DB_URL={{ LOCAL_DB_URL }} DB_CONTAINER={{ DB_CONTAINER }} DB_IMAGE={{ DB_IMAGE }} \
      NATIVE_DIR="{{ DATA_DIR }}/postgres" DATA_DIR="{{ DATA_DIR }}" bash scripts/init.sh
    @echo
    @echo "== Doctor"
    @{{ just_executable() }} doctor || true

# Words after it go to step 1 (sources, --limit N). SKIP_VOTES=1 leaves out
# step 3, PUBLISH=1 redeploys the site afterwards.
[doc("Get up to date: collect new meetings, process, extract votes, into the database")]
[group('start here')]
pipeline *args: _contact _where
    #!/usr/bin/env bash
    set -uo pipefail
    failed=""; elections=""
    echo "== 1/3 Collect new meetings ($([ $# -gt 0 ] && echo "$*" || echo "every enabled source of: ${VAHTI_KINDS:-parliament, county}"))"
    {{ BACKFILL }} "$@" || failed="collect"
    echo; echo "== 2/3 Process: text, agenda items, vote filter"
    {{ PROCESS }} all || exit 1
    echo; echo "== Members: Eduskunta roster and the county councils of both terms, for step 3"
    {{ PEOPLE }} eduskunta || { echo "(Eduskunta roster not fetched; linking offline)"; {{ PEOPLE }} update || exit 1; }
    {{ PEOPLE }} aluevaalit --year 2022 || elections="failed"
    {{ PEOPLE }} aluevaalit || elections="failed"
    echo "== Members: the 2025 municipal councils (offline, from docs/municipalities/)"
    {{ PEOPLE }} kuntavaalit || exit 1
    echo "== Election results: seats per party, every election (docs/elections/seats.csv)"
    {{ ELECTIONS }} import || exit 1
    echo
    if [ -n "${SKIP_VOTES:-}" ]; then echo "== 3/3 Votes: skipped (SKIP_VOTES)"
    else echo "== 3/3 Extract votes ({{ BACKEND }})"; {{ VOTES }} extract {{ VOTE_BACKEND }} || exit 1; fi
    echo; echo "== People: link the new ballots to representatives"
    {{ PEOPLE }} update || exit 1
    echo; {{ just_executable() }} status
    if [ -n "${PUBLISH:-}" ]; then echo; {{ just_executable() }} site publish || exit 1; fi
    if [ -n "$elections" ]; then
      echo; echo "!! County election results were NOT imported: county councillors have no party,"
      echo "!! so party pages count only Eduskunta. Download, for YEAR 2022 and 2025,"
      echo "!!   https://tulospalvelu.vaalit.fi/AV-YEAR/av-YEAR_ehd_maa.csv.zip"
      echo "!! in a browser, save it as $(realpath -m "{{ DATA_DIR }}")/elections/av-YEAR_ehd_maa.csv.zip"
      echo "!! and run this again (or only: just prod people aluevaalit --year YEAR; just site publish)."; exit 1
    fi
    if [ -n "$failed" ]; then
      echo; echo "Some sources or meetings failed to collect (see above); the next run retries them."; exit 1
    fi

# What is in the database: meetings, documents, items, votes, recent runs
[group('start here')]
status:
    @uv run python -m pipeline.status "{{ DATA_DIR }}/vahti.sqlite"

# List configured sources
[group('start here')]
sources:
    @uv run python -c "from pipeline.backfill import load_sources; \
      [print(f'{k:<28} {s.platform:<10} {s.org_name_fi} / {s.body_name_fi}' + ('' if s.enabled else '  (not collected yet)')) for k, s in load_sources().items()]"

# Run one command on Supabase with .env.supabase: just prod db push
[group('start here')]
prod +command:
    @bash scripts/prod.sh {{ just_executable() }} "$@"

# Show the release number, or set it: just version 0.3.0 (pyproject.toml is the only place it is kept)
[group('development')]
version *new:
    @if [ $# -eq 0 ]; then uv version --short; else uv version "$1"; fi

# Install Python and dependencies from uv.lock, dev tools (pytest, ruff) included
[group('development')]
setup:
    uv sync --dev

# Run the offline test suite; words after it go to pytest
[group('development')]
test *args:
    uv run --dev pytest -q "$@"

# Check style and common bugs (ruff)
[group('development')]
lint:
    uv run --dev ruff check .
    uv run --dev ruff format --check .

# Fix formatting and auto-fixable lint findings
[group('development')]
format:
    uv run --dev ruff format .
    uv run --dev ruff check --fix .

# Lint and test, as CI does
[group('development')]
check: lint test

# Remove caches and build leftovers (keeps data)
[group('development')]
clean:
    rm -rf .pytest_cache .ruff_cache build *.egg-info site/dist
    find . -path ./.venv -prune -o -name __pycache__ -type d -prune -exec rm -rf {} +

# Delete DATA_DIR (downloaded files and index); asks first
[group('development')]
[confirm("Delete DATA_DIR and everything collected in it? [y/N]")]
clean-data:
    rm -rf "{{ DATA_DIR }}"
