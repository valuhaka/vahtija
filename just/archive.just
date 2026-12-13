# The archive: every county and municipal meeting the sites still list,
# raw files only, into Cloudflare R2 before the sites delete them
# (docs/archive.md). Needs VAHTI_CONTACT and the VAHTI_R2_* variables.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]

import "common.just"

# Collect what the sites list and the archive lacks, oldest first (source ids, --jobs N, --limit N)
[default]
run *args: _contact
    uv run vahti-archive run "$@"

# Start the catch-up in GitHub Actions, which chains runs until done (source ids; needs gh)
actions *sources:
    gh workflow run archive.yml --ref master -f sources="$*"
    @echo "Started; follow it with: gh run list --workflow archive.yml"

# What the archive holds, per kind of organisation
status:
    uv run vahti-archive status

# MPs' official portraits from eduskunta.fi (personIds, or every MP; --refresh)
portraits *args: _contact
    uv run vahti-archive portraits "$@"

# Copy the bucket's portraits to data/portraits/ (or VAHTI_PORTRAITS_DIR) for the site build
portraits-pull *args:
    uv run vahti-archive portraits-pull "$@"
