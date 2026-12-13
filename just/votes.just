# Step 3: votes. BACKEND=codex by default (from the shell or .env); --backend rules
# after a command needs no model. Words after a command go to vahti-votes.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# List extracted votes, newest first
[default]
list *args:
    @{{ VOTES }} list "$@"

# Agenda items that may contain a vote, newest first
candidates *args:
    @{{ PROCESS }} candidates "$@"

# Extract votes from candidate items; --limit 5 to try a few
extract *args:
    {{ VOTES }} extract {{ VOTE_BACKEND }} "$@"

# Dry run: how many calls extract would make; nothing sent
dry *args:
    {{ VOTES }} extract --dry-run {{ VOTE_BACKEND }} "$@"

# Extracted votes that failed a validation check
review *args:
    @{{ VOTES }} list --status needs_review "$@"

# Check that the backend is installed and logged in (Codex: with ChatGPT)
check *args:
    {{ VOTES }} check {{ VOTE_BACKEND }} "$@"

# Everything stored for one item: just votes explain "<page URL or content id>"
explain item:
    @{{ VOTES }} explain "$1"

# Debugging queries, read-only: just votes debug lists them; just prod votes debug headcount
[group('debug')]
debug *args:
    @{{ VOTES }} diagnose "$@"

# Council votes in this term by total, against each council's seats
[group('debug')]
headcount:
    @{{ VOTES }} diagnose headcount

# Members who vote most often against their party's plurality
[group('debug')]
dissent:
    @{{ VOTES }} diagnose dissent
