# People (representatives). Words after a command go to vahti-people.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# List people: just people list --org pirha --q virtanen
[default]
list *args:
    @{{ PEOPLE }} list "$@"

# Link ballots to people and derive seats and parties (offline)
update:
    {{ PEOPLE }} update

# Fetch the Eduskunta roster for MPs with ballots, then update
eduskunta *args: _contact
    {{ PEOPLE }} eduskunta "$@"

# County councillors and parties from the 2025 county election (--year 2022 for the first term; just pipeline runs both)
aluevaalit *args: _contact
    {{ PEOPLE }} aluevaalit "$@"

# Municipal councillors from the 2025 municipal election (offline; --org helsinki for one)
kuntavaalit *args:
    {{ PEOPLE }} kuntavaalit "$@"

# People split between a county and its municipalities, or an MP and a council (--write records them)
twins *args:
    {{ PEOPLE }} twins "$@"

# One human recorded as several people: just people same <who> <other>... --note "why"
same *args:
    {{ PEOPLE }} same "$@"

# Another name for a person: just people alias <who> "Maija Mehiläinen" --note "maiden name"
alias *args:
    {{ PEOPLE }} alias "$@"

# A person's full name, when minutes printed it wrong: just people name thure-toivanen "Tiina Thure-Toivainen"
name *args:
    {{ PEOPLE }} name "$@"

# Put a person's council ballots back to unlinked; then just people update links them again
unlink who:
    {{ PEOPLE }} unlink "$1"

# Everything stored about one person: just people show <slug, uuid or eduskunta:1093>
show who:
    @{{ PEOPLE }} show "$1"
