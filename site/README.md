# äänestykset.fi: the site

Plain HTML, CSS and TypeScript, managed with npm. No framework and no
bundler. Needs Node 22.18 or newer: Node runs the TypeScript build scripts
directly (type stripping) and reads SQLite with the built-in `node:sqlite`.

```sh
just site setup     # npm ci
just site dev       # build, serve http://localhost:4321, rebuild on changes
just site build     # static pages in site/dist
just site check     # tsc + node --test
```

Runtime dependency: `postgres` (only loaded when `VAHTI_DATABASE_URL` is a
Postgres URL). Dev dependencies: `typescript`, `@types/node`, and `pagefind`,
which builds the search index (a native binary from npm; only the build runs it).

## Addresses

Every vote, meeting, representative, party and region page lives at
`/<segment>/<uuid>/<slug>/` (src/ids.ts). Votes and people have their
uuid in the database; meetings get a uuid5 of their source address, parties
and regions of their slug. The uuid alone, the slug alone, an old slug and a
meeting's old numeric id all redirect there (the Worker, from the alias files
in `_pages/aliases/`); a region's old address, `/tampere/`, by `_redirects`.

## How it builds

`scripts/build.ts` opens the database once, renders the pages for each language
with plain template functions, and writes:

```
dist/
  index.html          Finnish
  tietoa/             About: how the data is fetched, and the county sources table
  sv/index.html       Swedish
  en/index.html       English
  eduskunta/, hyvinvointialueet/, kunnat/
                      each with votes-rest.html: the votes past the page's top 200, fetched when its table's card opens
  _redirects          the old English addresses (/meetings/12/, /party/, /parliament/, ...) to the Finnish ones
                      one page per level (and under sv/, en/)
  alueet/{uuid}/{slug}/  one page per region, e.g. alueet/<uuid>/pirha/ (and under sv/, en/)
  kokoukset/{uuid}/{slug}/  the big meetings' pages; the rest are rendered from _pages/ shards
  edustajat/          representatives index, and edustajat/{uuid}/{slug}/ per person
  puolueet/           parties index, and puolueet/{uuid}/{slug}/ per party
  _pages/             shards, aliases (every other name of a page) and manifest.json (src/pages.ts)
  haku/               the search page (and under sv/, en/)
  assets/site-index/  the header search's pages, parties and representatives, one JSON per language
  pagefind/           the search index of every vote (src/search.ts), searched in the browser
  assets/style.css    copied from static/
  assets/*.js         compiled from src/client/ by tsc
```

Every page has Open Graph and Twitter card tags (`socialMeta` in
`src/render/layout.ts`), with absolute URLs on the site's address (`[tool.vahti] site` in the
repository's `pyproject.toml`, read by `src/origin.ts`), so links
shared on WhatsApp, LinkedIn, X and the like show a preview. The image,
`static/og/levels.png` (1200×630), is the site's mascot with two of the site's own
figures, taken from the live level pages: Eduskunta's hall and the
municipalities' map. They carry no words, so one image
serves every language (WhatsApp skips images over about 300 KB). Make it
again after the councils change with `just site og`, which installs
Playwright's Chromium on first use.

For search engines, kept plain: each page has its own title and meta
description (the `seo` strings in `src/i18n/`), a canonical URL, hreflang
links to its Finnish, Swedish and English versions (Finnish as
`x-default`), and schema.org JSON-LD where it says something true and
useful (the site and its search box on the front page, a person on their
page, breadcrumbs). The build writes `robots.txt` and a sitemap index at
`/sitemap.xml` listing every page in each language (`src/sitemap.ts`). The
404 page is `noindex`.

With no database the pages still build and say that no results are
available.

```
scripts/
  build.ts      the build
  serve.ts      local static server for dist/ (not used in production)
  dev.ts        build + serve; `npm run dev` restarts it on changes
src/
  render/       html.ts (escaping tagged template), layout.ts, landing.ts (front page), home.ts (level and region pages), about.ts, meeting.ts, search.ts (the front page's search box), search-page.ts (/haku/: the search page), card-table.ts (long tables: folded, opened in a card with a pager)
  client/       browser code, vanilla TypeScript (table-sort.ts, item-filter.ts, peek.ts: table cards and paging, menu.ts: the narrow-screen menu, ballots.ts: a vote's ballots by party, site-search.ts: the header's search over src/site-index.ts, vote-search.ts: the vote search shared by the front page's card and the search page, combo-select.ts: every drop-down, its default choice as ghost text)
  i18n/         dictionaries
  db/           SQL data layer
static/         CSS and other files copied as-is
data/           Eduskunta's seating, the county map and the municipal map (kunnat.json:
                Statistics Finland's 2026 boundaries, CC BY 4.0) for the seat figures and
                the region maps (src/seat-figures.ts); refresh with `just site figures-data`
tests/          node --test
```

Build-time code runs straight under Node, so it may only use TypeScript
syntax that can be erased (no enums, namespaces or constructor parameter
properties); `tsc` enforces this with `erasableSyntaxOnly`. Imports use the
`.ts` extension.

## Addresses

Every address is Finnish and the same in every language: `/puolueet/kok/`,
`/sv/puolueet/kok/`, `/en/puolueet/kok/` (segments in `SEGMENT` in
`src/render/layout.ts` and `LEVEL_SEGMENT` in `src/levels.ts`). The English
addresses the site had before (`/meetings/`, `/person/`, `/party/`,
`/about/`, `/parliament/`) are shared, so they redirect with 301 to the new
ones, keeping the rest of the path (and the browser keeps a `#v34`): through
`dist/_redirects`, and in the Worker for any that get past it
(`redirectOf`).

## Languages

Finnish, Swedish, English, in that order. Finnish is served at `/`, Swedish
at `/sv/`, English at `/en/`.

```
src/i18n/
  locales.ts   locale list and order, names, Intl tags
  fi.ts        Finnish strings: the source of truth
  sv.ts        Swedish, same keys as fi.ts
  en.ts        English, same keys as fi.ts
  index.ts     getDictionary(), localisedName(), date and number formatting
```

To add a string, add it to `fi.ts` under the section it belongs to, then to
`sv.ts` and `en.ts`. The other dictionaries are typed from `fi.ts`, so a
missing or extra key fails `npm run check`, and `tests/i18n.test.ts` checks
the same at runtime.

Names stored in the database (`name_fi`, `name_sv`) are picked with
`localisedName()`: Swedish where present, otherwise Finnish. The schema has
no English names, so English shows the Finnish name.

## Data

`src/db/` is a read-only data layer over the pipeline's store:

```
client.ts    SqlClient interface; openDatabase() picks a driver from VAHTI_DATABASE_URL
sqlite.ts    node:sqlite, read-only
postgres.ts  postgres.js, for Supabase
queries.ts   every query the site runs
types.ts     row types
```

`VAHTI_DATABASE_URL` is either a SQLite path (optionally `sqlite:`-prefixed)
or a `postgres://` URL. Unset, it is `../data/vahti.sqlite`, where the
backfill writes. Queries use `?` placeholders and SQL both engines accept;
the Postgres driver rewrites the placeholders. Tables the pipeline has not
created yet are skipped, so the site builds at every stage.

## Pages

| Path (fi; sv and en under `/sv/`, `/en/`) | Content |
|---|---|
| `/` | The front page: the question and five cards, no data, in the middle of the window. Eduskunta, Hyvinvointialueet and Kunnat on the first row, Puolueet and Edustajat on the second (`src/render/landing.ts`). Each card is its title over a picture: Lucide's landmark and hospital icons and Tabler's building-community (ISC and MIT licences) for the three levels, Eduskunta's seats by party, the Parties page's hall figure written by the build as `assets/lander/eduskunta.svg`, and the parties in Eduskunta in seating order (logos from `static/party-logos/<slug>.svg`, else a tile in the party's colour) |
| `/tietoa/` | Three parts with a contents box top left: the author, the data (first a coverage timeline: years along the bottom, one row per level, and the regional boards once collected, elections as dotted vertical lines, a row solid where every region of the level has data and dashed where only some do, worked out at build time from each body's first and last meeting in `src/coverage.ts` and drawn in `src/render/coverage.ts`; election days are listed in `ELECTIONS` there. Then how it is fetched and checked, then a table of the wellbeing counties' sources (county, system, link, since, meetings stored, whether it is collected). The table is read from `../pipeline/config/sources.yaml` at build time (`src/sources.ts`), so it follows the config; a disabled source shows robots.txt or "not supported yet" from its note and whether `pipeline/adapters/<platform>.py` exists. The deploy workflow also runs when that file changes), and the ranking (how interestingness is worked out) |
| `/eduskunta/`, `/hyvinvointialueet/`, `/kunnat/` | One level (Eduskunta, Hyvinvointialueet, Kunnat): a heading with its meeting and vote counts on one line and a region drop-down, then its votes (the 200 most interesting, by interestingness) and every meeting, each table showing its top and fading out, with "Näytä kaikki" under it (`src/client/peek.ts`). A level with no regions yet says its data is coming. `/eduskunta/` is also the Eduskunta organisation's region page, with the hall figure beside its heading. `/hyvinvointialueet/` is only the county map (the Parties page's figure, top right and sized to the window, each county linking to its page, with the county as its tooltip) and the counties as buttons under the heading (`src/client/county-map.ts` picks out a button's county on the map and back); a county's page adds, under its heading, the map with the county picked out and its council, a square per councillor |
| `/alueet/{uuid}/{slug}/` | The same page for one region (organisation), e.g. `/pirha/` |
| `/edustajat/`, `/edustajat/{uuid}/{slug}/` | Representatives. For now a mock-up: one sample profile (Petteri Orpo) from `src/sample/people.ts`, with party, contact links, roles, figures (votes, attendance, agreement with the party majority) and a filterable votes list that is empty until votes are loaded. The data it needs is listed in docs/plan.md, "Representative page" |
| `/puolueet/`, `/puolueet/{uuid}/{slug}/` | Parties. The index is one sortable table (parties and Eduskunta's one-MP groups together, no headings), beside Eduskunta's hall (four sectors, as Wikipedia draws it; the whole figure links to `/eduskunta/`) and the county council map (each county links to its page): party, and how many representatives it has in Eduskunta, in the hyvinvointialue councils and in the municipal councils (current seats; councillors' parties from the 2025 county election import). A party's page has its name and abbreviation, those three counts, its votes and cohesion (share of present ballots that went with the party's majority), its people in one table (name, level, body, how many votes they took part in, attendance, and how often they voted with the party majority; Eduskunta first, then each council), then its votes (date, body, item, how many of its members voted each way with the majority in bold, the result; filterable, with "only where the party split"). Members come from current seats in the people tables; names on the organisation's latest roll call that are not linked to anyone fill in the rest. Every party row gets a page, so profile links never break; the index lists those with members or votes |
| `/kokoukset/{uuid}/{slug}/` | Breadcrumbs (level, region), the meeting's votes as cards, then its agenda items (§) in order, each with a link to its page on the publisher's site and to the page of the minutes PDF where it starts, its votes (what yes and no meant, counts, result, quote from the minutes, a table of how each party voted, and every named ballot in a sortable table of member, party, vote and "against party"; votes that failed a check are marked "to check"), the item text, and a "possible vote" flag with the matched keywords when no vote was found |

The meeting pages come from build step 2 (`just process` in the repo root).
Before that has run, the meetings are listed with zero items. Possible votes
are keyword matches, not checked results, and the pages say so. "Show only
possible votes" on a meeting page is a small progressive enhancement
(`src/client/item-filter.ts`).

A vote card gives the date and body, the agenda item (linking to the vote
on its meeting page), the result in words, a bar with one segment per
choice, and the yes / no / blank / absent counts. Votes that failed a
check are listed too, marked "to check".

## Parties

`src/parties.ts` works out each named ballot's party at build time. Ballots
print it in many ways (`kok`, `KOK`, `Kok.`, `SAML`, `kok01`); `partyKey`
folds them as `party_alias` in pipeline/people.py does, and `PartyBook`
matches them against each party's slug, abbreviations and names. A ballot
with no party printed (most council minutes) takes the party of the person
it is linked to: their seat in that organisation on the day, else their
party membership on the day, else their current party. A printed party
that matches no row is shown as printed, without a link. The party's
majority in a vote is its most common choice, absent left out; a ballot
that differs from it is marked "against party".

## Interestingness

`src/interest.ts` gives every vote a score from 0 to 100, the default
order of the votes table on the level and region pages:
`100 × (0.45 × close + 0.25 × split + 0.30 × new)`. *close* is
1 − |yes − no| / (yes + no); *split* is the share of present ballots against
their party's majority, ×5 and capped at 1; *new* halves every 90 days back
from the newest vote and is divided by √k when one agenda item had k votes.
The About page explains it in words (section `#ranking`); the column's name
links there. Change the two together.

## Regions

Each row of `organisation` is a region: it gets a page at its `slug` and an
entry in the drop-down, so a new municipality or county appears once the
pipeline has collected it, with no site change. The drop-down
opens the chosen page with a few lines of `src/client/region-select.ts`;
without JavaScript the same choices are shown as links. The build stops if
a slug clashes with another path (`kokoukset`, `assets`, `sv`, `en`, `fi`, the old English segments), except a region whose slug is its own level's segment (`eduskunta`), whose page is the level page.

## Levels

The site covers three levels, in this order: Eduskunta, hyvinvointialueet
(wellbeing services counties) and kunnat (municipalities). `src/levels.ts`
maps `organisation.kind` to a level: `parliament`, `county` and
`municipality`. The levels are entries of the main menu, between the front
page and the representatives; a level page, its region pages and its
meetings mark their level as current. On the front page each level also
has a card.

A level or region page has a drop-down of that level's regions, with
"All <level>" first. A level with one region has no drop-down. Level URL segments are reserved, so no region slug can
take them.

## Search

The front page opens with a search box over every published vote, a level
menu (Eduskunta, wellbeing counties, municipalities: the levels that have
votes) and three example searches under it. While a search is open its
results take the place of the front page's cards; clearing the box brings
them back. The URL keeps the search, so `/?q=ukraina&level=parliament`
can be linked. Without JavaScript the box is not shown.

The build adds one record per vote to a [Pagefind](https://pagefind.app/)
index in `dist/pagefind/` (`src/search.ts`): the item title, the question,
what yes and no meant, the body and the organisation, stemmed as Finnish.
The browser (`src/client/search.ts`, from the box in `src/render/search.ts`)
loads Pagefind when the box gets focus, then only the index chunks for the
words typed and the fragments of the results it shows; no server is involved.

Meeting pages are mostly rendered by the Worker, so the records are added
through Pagefind's Node API rather than by crawling HTML. Pagefind writes a
fragment file per record; `SEARCH_MAX_FRAGMENTS` makes it bundle them past
2,000, so the index stays at about 2,100 files whatever the number of votes
(Cloudflare's free plan deploys at most 20,000).

The text is Finnish, so the Swedish and English front pages search the same
index, and their box says so. Finnish compounds are found by their first
part ("talousarvio" finds "talousarviosta", "koulu" finds "koulumatkatuki"),
not by a later one.

## Error reports

Vote, meeting, person and party pages have a "Report an error" box in the
top right corner, in the breadcrumb row (added by `layout()` for any page
whose path is one of those, `src/render/report-flag.ts`), and each vote on a
meeting page has one in its corner; the footer links to the same form with no
page. It opens a form the Worker renders at
`/virheilmoitus/?sivu=<page>`, which works without JavaScript, and the
Worker stores what is sent in Supabase (`src/report.ts`,
`src/report-worker.ts`, `src/render/report.ts`). Setup, triage and spam
protection: [docs/error-reports.md](../docs/error-reports.md).

## Style

Quiet and plain, with the type and colours of suomi.fi: Source Sans 3
(self-hosted in `static/fonts/`, SIL Open Font License) in light weights
(300 for text, 400 for headings, 500 for emphasis), near-black text, one
grey for secondary text and the suomi.fi blue for links only. The page is
white; things are separated by space and thin rules, never by boxes,
shadows or tinted panels. The header is one line: the name (which links
home), the menu (the three levels, representatives, parties, About), the
language links and a moon / sun button for night mode.

A page shows few things at once. Headings stand alone, with no subtitle or
intro under them. A vote in a list is its item, linked, and one line with
the date, the body and the yes / no tally, the winning side in bold. On a
representative's page the votes and roles come first; personal details,
party history and identifiers sit behind one "Tiedot" disclosure. Colours
are tokens at the top of `static/style.css`; night mode redefines them.

Night mode is the `night-mode` class on `<html>`. A small inline script in
the head sets it before the first paint from the saved choice or the system
setting, and `src/client/theme.ts` wires the toggle and remembers the choice.
Without JavaScript the toggle stays hidden and the page follows the system
setting.
