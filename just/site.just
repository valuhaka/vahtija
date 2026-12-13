# The site (site/), TypeScript with npm.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# Cloudflare's CLI, pinned and run through npx so it is not a site dependency.
WRANGLER := env("WRANGLER", "npx --yes wrangler@4.163.0")
# The site reads DATA_DIR/vahti.sqlite unless VAHTI_DATABASE_URL is already set
# (for example to a Postgres URL).
SITE_DB := 'VAHTI_DATABASE_URL="${VAHTI_DATABASE_URL:-' + absolute_path(DATA_DIR) + '/vahti.sqlite}"'

[private]
[default]
help:
    @{{ just_executable() }} --list site --unsorted

# Install the site's npm dependencies from package-lock.json
setup:
    npm --prefix site ci

# Build and serve the site on :4321, rebuilding on changes
dev:
    cd site && {{ SITE_DB }} npm run dev

# Build the static site into site/dist
build:
    cd site && {{ SITE_DB }} npm run build

# Build, then serve site/dist on :4321
preview: build
    cd site && npm run serve

# Download the party logos and the About photo thumbnail into site/static/ (commit them)
images:
    cd site && node --disable-warning=ExperimentalWarning scripts/images.ts

# Remake every committed figure: the database diagram (docs/schema.md, data/schema.json), then the seat figures' data (commit them)
figures:
    {{ DBCLI }} schema
    cd site && node --disable-warning=ExperimentalWarning scripts/figures-data.ts

# Refresh Eduskunta's seating and the county map for the Parties page into site/data/ (commit them)
figures-data:
    cd site && node --disable-warning=ExperimentalWarning scripts/figures-data.ts

# Remake the official websites linked at the top of region and party pages into site/data/homepages.json (commit it)
homepages:
    cd site && node --disable-warning=ExperimentalWarning scripts/homepages-data.ts

# Remake the link preview image, site/static/og/levels.png, from the live level pages (commit it)
og origin="":
    cd site && npx playwright install chromium
    cd site && node scripts/og-images.cjs ${1:+"$1"}

# Type-check and test the site, as CI does
check:
    cd site && npm run check && npm test

# Build from the database and deploy to Cloudflare from this machine
deploy:
    cd site && {{ SITE_DB }} VAHTI_REQUIRE_DATA=1 npm run build
    cd site && {{ WRANGLER }} deploy --define "$(node scripts/version.ts --define)" \
      --define "$(node scripts/site.ts --define)" --domain "$(node scripts/site.ts --domain)"

# Rebuild and deploy the live site in GitHub Actions (after a data update)
publish:
    @command -v gh >/dev/null || { echo "Needs the GitHub CLI (brew install gh, then gh auth login),"; \
      echo "or run the deploy workflow from the repository's Actions tab."; exit 1; }
    gh workflow run deploy.yml --ref master
    @echo "Started; follow it with: gh run watch"
