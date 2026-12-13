# Settings and helpers shared by the justfile and every module in just/.
# Each can be set in the shell or in .env.

# Where raw files, the text store and the SQLite index live.
DATA_DIR := env("DATA_DIR", "data")
# The step 3 backend (codex, claude or rules) and an optional model.
BACKEND := env("BACKEND", "codex")
MODEL := env("MODEL", "")

BACKFILL := 'uv run vahti-backfill --data-dir "' + DATA_DIR + '"'
PROCESS := 'uv run vahti-process --data-dir "' + DATA_DIR + '"'
VOTES := 'uv run vahti-votes --data-dir "' + DATA_DIR + '"'
GYM := 'uv run vahti-gym --data-dir "' + DATA_DIR + '"'
PEOPLE := 'uv run vahti-people --data-dir "' + DATA_DIR + '"'
PARTIES := 'uv run vahti-parties --data-dir "' + DATA_DIR + '"'
ELECTIONS := 'uv run python -m pipeline.election_history --data-dir "' + DATA_DIR + '"'
DBCLI := 'uv run vahti-db'
SMOKE := 'uv run vahti-smoke'
# A --backend or --model given after the command wins over these.
VOTE_BACKEND := '--backend ' + BACKEND + if MODEL != "" { ' --model ' + MODEL } else { '' }

# Local Postgres for development: the same port and credentials as
# `supabase start`, so either one works with LOCAL_DB_URL.
DB_CONTAINER := env("DB_CONTAINER", "vahti-db")
DB_IMAGE := env("DB_IMAGE", "postgres:17")
LOCAL_DB_URL := 'postgresql://postgres:postgres@localhost:54322/postgres'
# `just prod db backup` copies production here, on the same local server.
BACKUP_DB_URL := 'postgresql://postgres:postgres@localhost:54322/vahti_backup'

[private]
_contact:
    @if [ -z "${VAHTI_CONTACT:-}" ]; then \
      echo "Set VAHTI_CONTACT=you@example.org first, in .env or your shell (it goes in the User-Agent)."; exit 1; fi

# Says where the pipeline writes, and warns when that is only the local file.
[private]
_where:
    @uv run --quiet python -c "from pathlib import Path; from pipeline import db; \
      print('Database:', db.describe(Path('{{ DATA_DIR }}'))); \
      db.database_url() or print('  (VAHTI_DATABASE_URL is not set: this stays on this machine, not in Supabase.)')"
