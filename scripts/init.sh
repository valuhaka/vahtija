#!/usr/bin/env bash
# First-time setup, run by `just init`. Safe to run again: every step checks
# what is already there.
#
#   1. Python dependencies (uv sync) and, when npm is installed, the site's.
#   2. A database: VAHTI_DATABASE_URL if it is set (migrated), else a local
#      Postgres (Docker, then Homebrew's binaries), else the SQLite file.
#   3. .env: writes VAHTI_DATABASE_URL for the local Postgres and asks for
#      VAHTI_CONTACT, so later `just` commands pick them up without exports.
#
# Settings (environment, from the justfile): LOCAL_DB_URL, DB_CONTAINER,
# DB_IMAGE, NATIVE_DIR, DATA_DIR, ENV_FILE.
set -euo pipefail

ENV_FILE=${ENV_FILE:-.env}
LOCAL_DB_URL=${LOCAL_DB_URL:-postgresql://postgres:postgres@localhost:54322/postgres}

step() { printf '\n== %s\n' "$*"; }

# Whether ENV_FILE already sets KEY.
in_env_file() { [ -f "$ENV_FILE" ] && grep -Eq "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$ENV_FILE"; }

add_to_env_file() {
  if [ ! -f "$ENV_FILE" ]; then
    printf '# Read by just (see the justfile). KEY=value, no quotes.\n' >"$ENV_FILE"
  fi
  printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
  echo "Wrote $1 to $ENV_FILE."
}

step "Python dependencies"
uv sync

step "Site dependencies"
if command -v npm >/dev/null 2>&1; then
  if [ -d site/node_modules ]; then
    echo "site/node_modules exists; 'just site setup' reinstalls from package-lock.json."
  else
    npm --prefix site ci
  fi
else
  echo "npm is not installed: skipping (install Node, then 'just site setup')."
fi

step "Database"
url=${VAHTI_DATABASE_URL:-}
if [ -n "$url" ] && [ "$url" != "$LOCAL_DB_URL" ]; then
  echo "VAHTI_DATABASE_URL is set; applying migrations."
  uv run vahtija-db migrate
else
  started=""
  if VAHTI_DATABASE_URL=$LOCAL_DB_URL uv run --quiet python -c \
    "import psycopg; psycopg.connect('$LOCAL_DB_URL', connect_timeout=3).close()" 2>/dev/null; then
    echo "The local Postgres on :54322 is already running."
    started=running
  elif bash scripts/local-db.sh docker-up; then
    started=docker
  else
    echo "Docker did not work; trying Postgres from Homebrew instead."
    if bash scripts/local-db.sh native-up; then
      started=native
    fi
  fi
  if [ -n "$started" ]; then
    VAHTI_DATABASE_URL=$LOCAL_DB_URL uv run vahtija-db migrate
    if [ -z "$url" ]; then
      if in_env_file VAHTI_DATABASE_URL; then
        echo "$ENV_FILE already sets VAHTI_DATABASE_URL; left as it is."
      else
        add_to_env_file VAHTI_DATABASE_URL "$LOCAL_DB_URL"
      fi
    fi
    if [ -f "${DATA_DIR:-data}/vahti.sqlite" ]; then
      echo "Found ${DATA_DIR:-data}/vahti.sqlite: copy it over once with 'uv run vahtija-db import ${DATA_DIR:-data}/vahti.sqlite'."
    fi
  elif [ -n "$url" ]; then
    echo "VAHTI_DATABASE_URL points at the local Postgres, but it could not be started."
    echo "Run 'just doctor' for why, then 'just init' again."
    exit 1
  else
    echo "No local Postgres: the pipeline will use ${DATA_DIR:-data}/vahti.sqlite."
    echo "For Supabase, put its connection string in $ENV_FILE as VAHTI_DATABASE_URL"
    echo "(docs/deploy.md) and run 'just init' again."
  fi
fi

step "Contact address"
if [ -n "${VAHTI_CONTACT:-}" ]; then
  echo "VAHTI_CONTACT=$VAHTI_CONTACT"
elif [ -t 0 ]; then
  printf 'Email for the User-Agent when collecting (blank to skip): '
  read -r contact
  if [ -n "$contact" ]; then
    add_to_env_file VAHTI_CONTACT "$contact"
  fi
else
  echo "Set VAHTI_CONTACT=you@example.org in $ENV_FILE before 'just pipeline'."
fi
