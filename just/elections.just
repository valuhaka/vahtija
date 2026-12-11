# Seats per party in every election of a council (pipeline/election_history.py):
# docs/elections/seats.csv, which the site draws as each council's seat history.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# Load docs/elections/seats.csv into the database (offline; just pipeline runs it)
[default]
import *args:
    {{ ELECTIONS }} import "$@"

# Municipal results 1976- from Statistics Finland into the CSV (the pilot cities); commit it
fetch *args: _contact
    {{ ELECTIONS }} fetch "$@"
