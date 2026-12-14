# Licenses and third-party material

Copyright 2026 Luka Ainias and the äänestykset.fi contributors.

## Code: AGPL-3.0-or-later

The source code in this repository (the pipeline, the site, scripts, tests
and configuration) is free software under the GNU Affero General Public
License, version 3 or (at your option) any later version. The full text is
in [LICENSE](LICENSE).

In short: you may use, change and share the code, but if you run a changed
copy as a public website or service, you must offer its users the source of
that changed copy under the same license.

## Data: CC BY 4.0

The data äänestykset.fi publishes is under the
[Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)
license (CC BY 4.0). That covers the open data files on
[äänestykset.fi/data/](https://äänestykset.fi/data/), the site's figure data in
`site/data/`, the survey tables in `docs/municipalities/` and the
extraction cases in `eval/`. Credit it as "äänestykset.fi", and for
Parliament's votes also as "Eduskunta".

Where the data comes from, and on what terms:

| Source | What | Terms |
|---|---|---|
| Eduskunta, [avoindata.eduskunta.fi](https://avoindata.eduskunta.fi) | Plenary votes, named ballots, MPs, seating | CC BY 4.0, credit Eduskunta |
| Statistics Finland (Tilastokeskus), geo.stat.fi | Municipal and wellbeing-county boundaries | CC BY 4.0, credit Tilastokeskus |
| Ministry of Justice, [tulospalvelu.vaalit.fi](https://tulospalvelu.vaalit.fi) | 2025 county and municipal election results | Published open data |
| Wellbeing counties and municipalities | Minutes, agendas and decisions | Official documents and decisions are not protected by copyright (Tekijänoikeuslaki 9 §) |

äänestykset.fi reads the votes out of the minutes, partly with a language model, and
links them to people. Mistakes in that work are äänestykset.fi's, not the
publishers'; every vote links to the source where it can be checked.

## Not covered by these licenses

These files are in the repository so the site can be built, but they are not
äänestykset.fi's to license. They keep their own terms:

- **Party logos** (`site/static/party-logos/`): the logos and trademarks of
  their parties, shown to identify each party. All rights stay with the
  parties. Liike Nyt's logo (`liik.png`) is the party's
  `Logo_pysty_fuksia@2x.png` from the Finnish Wikipedia; its license there
  has not been confirmed.
- **Source Sans 3** (`site/static/fonts/`): Adobe, under the SIL Open Font
  License 1.1, in [site/static/fonts/OFL.txt](site/static/fonts/OFL.txt).
- **The author's photo** (`site/static/about/author-240.jpg`): all rights
  reserved.

Forks that publish their own site should replace the author's photo and check
the party logos' terms for their use.
