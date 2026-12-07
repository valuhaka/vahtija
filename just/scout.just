# Scouting the municipal councils (docs/municipalities/README.md). Each writes
# its CSV files to docs/municipalities/; the surveys resume where they stopped.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# Everything, in order
[default]
all: councillors sources bodies boards

# Councillors and deputies from the 2025 municipal election, with ids
councillors *args: _contact
    uv run python -m pipeline.kuntavaalit --data-dir "{{ DATA_DIR }}" "$@"

# Each municipality's meeting platform and its robots.txt
sources *args:
    uv run python scripts/scout_municipal_sources.py "$@"

# The bodies listed on each Dynasty and CloudNC site, and draft source rows
bodies *args:
    uv run python scripts/scout_municipal_bodies.py "$@"

# Board members named on municipal websites
boards *args:
    uv run python scripts/scout_municipal_boards.py "$@"

# How far back each council's and board's meetings go online (docs/history-depth.md)
history *args:
    uv run python scripts/scout_history_depth.py "$@"
