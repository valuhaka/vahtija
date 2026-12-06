# Gym: score vote extraction against human-read cases in eval/gym/cases.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# Score a backend on the verified cases: the free rules baseline, or --backend codex|claude
[default]
run *args:
    {{ GYM }} run --backend rules {{ if MODEL != "" { "--model " + MODEL } else { "" } }} "$@"

# Score the votes already in the database for each case's item; no calls
stored *args:
    {{ GYM }} run --stored "$@"

# List the cases: who read them, verified or draft
list:
    @{{ GYM }} list

# Check that every case file is well formed
check:
    {{ GYM }} check

# Draft cases from the database for a person to read: --sample 20, or an item id or URL
export *args:
    {{ GYM }} export "$@"

# Label cases in the browser: a local page at http://127.0.0.1:8765 (--port ...)
label *args:
    {{ GYM }} label "$@"
