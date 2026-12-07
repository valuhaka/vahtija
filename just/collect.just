# Step 1: collect meetings (needs VAHTI_CONTACT). Words after a command are
# sources and vahtija-backfill flags: just collect new pirha-aluevaltuusto --limit 5

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# New meetings of the sources given, or of every enabled source
[default]
new *args: _contact
    {{ BACKFILL }} "$@"

# One meeting per source (or of the sources given), as a smoke test
one *args: _contact
    {{ BACKFILL }} --limit 1 "$@"

# Every meeting the sites list, all years, not just this term
history *args: _contact
    {{ BACKFILL }} --all-years "$@"

# Every wellbeing-county council that has an adapter
counties *args: _contact
    {{ BACKFILL }} --kind county "$@"

# Every municipal council and board (pipeline/config/municipalities.yaml)
municipalities *args: _contact
    {{ BACKFILL }} --kind municipality "$@"

# Files the publishers' servers did not have (404/410): still looked for, or given up
missing *args:
    @uv run python -m pipeline.status "{{ DATA_DIR }}/vahti.sqlite" --missing "$@"

# Which documents' raw files or extracted text are on this machine, per organisation
here:
    @uv run python -m pipeline.status "{{ DATA_DIR }}/vahti.sqlite" --here
