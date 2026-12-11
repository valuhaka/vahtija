# Parties: what the sources don't say, such as full names, other spellings
# and which lists are local (shown with the independents).
# Entries go in pipeline/config/party_enrichment.yaml; commit it.

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# List parties, ? = known only by its abbreviation: just parties list --unnamed
[default]
list *args:
    @{{ PARTIES }} list "$@"

# Names, aliases, people and seats of one party: just parties show pkpy
show party:
    @{{ PARTIES }} show "$1"

# A party's full name: just parties name pkpy "Pienten kuntien puolesta yhteislista" --local
name *args:
    @{{ PARTIES }} name "$@"

# Other ways sources write a party: just parties alias kd "KD." "Krist." (then just people update)
alias *args:
    @{{ PARTIES }} alias "$@"

# Rows that are one party: just parties same <keep> <other>... --note "why"
same *args:
    @{{ PARTIES }} same "$@"
