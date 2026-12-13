# Database: the local Postgres, migrations, and copies to and from Supabase.
# Run against production with `just prod db <command>`.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

LOCAL_DB := 'DB_CONTAINER=' + DB_CONTAINER + ' DB_IMAGE=' + DB_IMAGE + ' NATIVE_DIR="' + DATA_DIR + '/postgres" bash scripts/local-db.sh'

[private]
[default]
help:
    @{{ just_executable() }} --list db --unsorted

# Start a local Postgres in Docker (Desktop, Colima, ...) on :54322 and migrate
up:
    @{{ LOCAL_DB }} docker-up
    @{{ just_executable() }} db _ready

# Same without Docker: Postgres from Homebrew (brew install postgresql@17)
up-native:
    @{{ LOCAL_DB }} native-up
    @{{ just_executable() }} db _ready

# Stop the local Postgres (Docker or native; the data is kept)
down:
    @{{ LOCAL_DB }} down

# Apply supabase/migrations to VAHTI_DATABASE_URL (local or Supabase)
migrate:
    {{ DBCLI }} migrate

# One-off: copy the local Postgres (just db up) into VAHTI_DATABASE_URL (must be empty)
push *args:
    {{ DBCLI }} import {{ LOCAL_DB_URL }} "$@"

# List what VAHTI_DATABASE_URL has that the local Postgres lacks (--examples 50)
push-check *args:
    {{ DBCLI }} import --check {{ LOCAL_DB_URL }} "$@"

# As push, but replaces what is there; stops if that would lose rows (--force)
push-replace *args:
    {{ DBCLI }} import --replace {{ LOCAL_DB_URL }} "$@"

# Copy VAHTI_DATABASE_URL into the local database vahti_backup (just prod db backup)
backup:
    {{ DBCLI }} backup {{ BACKUP_DB_URL }}

# Copy vahti_backup back into VAHTI_DATABASE_URL, replacing it (just prod db restore)
restore:
    @case "${VAHTI_DATABASE_URL:-}" in *@localhost[:/]* | *@127.* | "") \
      echo "just db restore replaces production; run it as: just prod db restore"; exit 1;; esac
    {{ DBCLI }} import --replace --force {{ BACKUP_DB_URL }}

# Replace the local Postgres (LOCAL_DB_URL) with a copy of production: just prod db pull
pull:
    @case "${VAHTI_DATABASE_URL:-}" in *@localhost[:/]* | *@127.* | "") \
      echo "just db pull copies production here; run it as: just prod db pull"; exit 1;; esac
    {{ DBCLI }} backup {{ LOCAL_DB_URL }}

# List the open error reports from the site (just prod db reports); docs/error-reports.md
reports:
    psql "$VAHTI_DATABASE_URL" -c "SELECT id, created_at::date AS day, kind, item, page, left(message, 80) AS message, email IS NOT NULL AS reply FROM feedback.error_report WHERE status = 'new' ORDER BY created_at"

# Open psql on VAHTI_DATABASE_URL
psql:
    psql "$VAHTI_DATABASE_URL"

# Show how storage is split across tables and kinds of text, as shares
size:
    {{ DBCLI }} size

# Draw the tables and their links: docs/schema.md and the About page's site/data/schema.json (offline; commit them; just site figures runs it too)
schema:
    {{ DBCLI }} schema

# Read-only integrity checks: orphans, duplicates, ballots against counts (just prod db check)
check *args:
    {{ DBCLI }} check "$@"

# Create the site build's read-only login; prints its connection string
site-role *args:
    {{ DBCLI }} site-role "$@"

[private]
_ready:
    @VAHTI_DATABASE_URL={{ LOCAL_DB_URL }} {{ DBCLI }} migrate
    @echo "Local Postgres is up. Use it with:"
    @echo "  export VAHTI_DATABASE_URL={{ LOCAL_DB_URL }}"
    @echo "  (or put VAHTI_DATABASE_URL={{ LOCAL_DB_URL }} in .env; just init does that)"
