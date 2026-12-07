# Live checks of the sources: a table of OK/FAIL, nothing stored (needs VAHTI_CONTACT).

set working-directory := ".."
set positional-arguments
set shell := ["bash", "-euo", "pipefail", "-c"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-euo", "pipefail", "-c"]

import "common.just"

# Live check of the sources given, or of every source
[default]
run *args: _contact
    {{ SMOKE }} {{ if args == "" { "--kind all" } else { "" } }} "$@"

# Live check of every county council
counties *args: _contact
    {{ SMOKE }} --kind county "$@"

# Live check of every municipal council and board
municipalities *args: _contact
    {{ SMOKE }} --kind municipality "$@"
