# People (representatives). Words after a command go to vahti-people.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]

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

# County councillors and parties from the 2025 county election (just pipeline runs it)
aluevaalit *args: _contact
    {{ PEOPLE }} aluevaalit "$@"

# Municipal councillors from the 2025 municipal election (offline; --org helsinki for one)
kuntavaalit *args:
    {{ PEOPLE }} kuntavaalit "$@"

# People split between a county and its municipalities, or an MP and a council (--apply merges)
twins *args:
    {{ PEOPLE }} twins "$@"

# Everything stored about one person: just people show <slug, uuid or eduskunta:1093>
show who:
    @{{ PEOPLE }} show "$1"
