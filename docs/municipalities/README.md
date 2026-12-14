# Municipal councils

Finland's municipal councils (kunnanvaltuustot) and boards
(kunnanhallitukset) in Vahti: who sits on them, which meetings to collect,
and where each municipality publishes its minutes. The scouting below (1
December 2026) made the files in this folder; every one is made by a script
that can be run again (`just scout`, or one step: `just scout councillors`).
The pipeline now collects what it found collectable, when asked to.

## Collecting them

[pipeline/config/municipalities.yaml](../../pipeline/config/municipalities.yaml)
has the council and the board of 138 municipalities with 57% of the voters:
137 on Dynasty or CloudNC (45%) and Helsinki (12%). It is made from
[sources-draft.yaml](sources-draft.yaml) by `scripts/municipal_sources.py`,
which leaves out 8 municipalities whose website pointed the scouting at a
neighbour's or a county's site (Enonkoski and Rantasalmi at Savonlinna's,
Eura at Säkylä's, Lapinjärvi at Kouvola's, Marttila at Pöytyä's,
Miehikkälä at Virolahti's, Iitti and Nokia, both on Tweb) and takes the new
term's council in Kaavi and the Finnish one in Pyhtää.

**A pilot by default, the rest when asked.** Together they would take the
database past Supabase's free 500 MB (below, and docs/storage.md), so on 1
December 2026 it was decided to stay on the free plan with a few cities:
Helsinki, Espoo and Tampere (about a fifth of the voters, an estimated 25 MB
to the end of 2026 and 15 MB a year) are marked `pilot: true` and collected
by every run. The councillors of all 292 municipalities are imported
whatever is collected (`just people kuntavaalit`, which `just pipeline`
runs): it is a CSV in the repository, needs no fetching, and gives
the site's municipal map and every municipality a page with its council.
The others are collected only when
`VAHTI_KINDS` names municipalities or they are named on the command line.
To add a city to the pilot, add it to `PILOT` in
`scripts/municipal_sources.py` and run the script again.

```
VAHTI_KINDS=parliament,county,municipality just pipeline   # or put it in .env
just collect municipalities                                 # step 1 only
just collect new helsinki-valtuusto espoo-valtuusto         # some of them
just smoke municipalities                                   # live check, nothing stored
```

In GitHub Actions the repository variable `VAHTI_KINDS` does the same.

| | |
|---|---|
| Councillors | `just people kuntavaalit` imports [councillors-2025.csv](councillors-2025.csv) as council seats (`membership` source `election`, `pipeline/kuntavaalit_import.py`): every elected councillor, and the substitutes already in the database, with their party and their uuid from the CSV. `just pipeline` runs it for every municipality, collected or not (one not in the config gets its organisation and council, marked not collected), after the county import, so councillors who are also county councillors or MPs are one person. A board's reference roster for step 3 includes the council's members, as for the counties. |
| Dynasty and CloudNC | The existing adapters. Swedish-language sites say "Protokoll" and "Föredragningslista"; the adapters now read those. |
| Helsinki | `pipeline/adapters/ahjo.py` reads paatokset.hel.fi: the meeting pages, the minutes PDF and every decision page, which lists each vote's names ("Jaa-äänet: 41" and the names after it). The open Ahjo API (OpenAhjo) was shut down in December 2024 and the API behind paatokset.hel.fi needs a key, so this is a document adapter, not an API importer. Its test pages are hand-written: this cloud cannot reach the site, so the first live run (`just smoke run helsinki-valtuusto`) is its real test. |
| Swedish minutes | Step 2's vote filter and the rules reader know "Omröstningsresultat", "ja-röster / nej-röster / blanka", "röstar ja", "Ja-röster: 7" with the names after it, and roll calls ending in JA, NEJ, BLANK, FRÅNVARANDE. The LLM prompt already reads Finnish and Swedish. Two gym cases (`synthetic-swedish-board-roll-call`, `synthetic-helsinki-two-votes`) cover them. |

**Size.** `uv run python scripts/scale_projection.py` estimates 8,800
meetings and 113,000 agenda items from June 2025 to the end of 2026, about
660 MB in the database and 400 MB a year after that, on top of the counties
and Eduskunta (about 200 MB): about 860 MB, past the free plan's 500 MB.
Supabase Pro (8 GB, $25 a month) holds it for years; until then, the pilot. Check the estimate
against `just prod db size` after the first municipalities: the board
numbers are assumptions.

**Not done yet.** The remaining 43%: Tweb (Vantaa, Oulu...), the 33
Dynasty and CloudNC hosts that refused the cloud, Turku and the other
own-site archives. Committees. Board members from the scouting's
[boards-2025.csv](boards-2025.csv) are not imported: the minutes' attendance
gives them, as for the county boards. Parainen lists two councils
("Kaupunginvaltuusto", id 66, and "Valtuusto", id 35345); the config takes
the first, and the smoke test will show whether it has meetings since June
2025. The site already has a municipalities level; check its pages once
the first municipalities are in.

## Scouting, December 2026

### In short

- **Councillors are ready.** All 8,586 councillors elected on 13 April 2025
  in the 292 mainland municipalities, and their 7,731 substitutes, with
  their party or local list and a Vahti uuid each
  ([councillors-2025.csv](councillors-2025.csv)). 1,486 of them already
  have a page on äänestykset.fi (county councillors and MPs) and keep that uuid.
- **Boards are partly known.** Boards are elected by the councils, so no
  election file lists them. Their websites named the members of 150 boards
  (1,483 members and 889 deputies, [boards-2025.csv](boards-2025.csv)),
  117 of them with a plausible 7 to 15 members; the other 142 municipalities
  have no board page that names their councillors. Collecting the boards' minutes
  fills in the rest, as for the counties: the attendance list of every
  meeting names the members.
- **Two meeting types again, as for the counties:** the council (valtuusto,
  about 10 meetings a year) and the board (hallitus, 20 to 45 a year, where
  most of the contested votes are). Committees (lautakunnat) can wait.
- **150 municipalities, with 47% of the voters, can be collected today**
  with the existing Dynasty and CloudNC adapters, robots.txt allowing it.
  Their draft source rows are in [sources-draft.yaml](sources-draft.yaml),
  and ten picked at random listed their meetings with the existing
  adapters. Helsinki (12% of voters) has an open API and needs a small
  importer of its own, which makes 59%. Most of the rest is on Tweb, whose
  hosts refuse cloud addresses and often disallow crawlers.

### Files

| File | One row per | Made by |
|---|---|---|
| [councils-2025.csv](councils-2025.csv) | municipality: code, slug, names, county, city or not, language, electorate, council size, seats by party | `just scout councillors` |
| [councillors-2025.csv](councillors-2025.csv) | elected councillor (`role` member) or substitute (`deputy`), with uuid, party and list | `just scout councillors` |
| [sources-survey.csv](sources-survey.csv) | municipality: website, meeting platform, platform URL, robots.txt for VahtiBot | `just scout sources` |
| [sources-manual.csv](sources-manual.csv) | municipality the crawl could not place, looked up by hand | by hand |
| [bodies.csv](bodies.csv) | body (toimielin) listed on a Dynasty or CloudNC site, sorted into kinds | `just scout bodies` |
| [sources-draft.yaml](sources-draft.yaml) | council and board, as `pipeline/config/sources.yaml` rows (`enabled: false`) | `just scout bodies` |
| [boards-2025.csv](boards-2025.csv) | board member or deputy found on a municipal website | `just scout boards` |
| [boards-survey.csv](boards-survey.csv) | municipality: the board page found and how many members it named | `just scout boards` |
| [../../pipeline/config/genitives.csv](../../pipeline/config/genitives.csv) | municipality: its name in the genitive ("Tampereen"), for authority names such as "Tampereen kaupunginvaltuusto" (`organisation.genitive_fi`) | by hand |

Åland's 16 municipalities are not here: they hold their own elections (last
in October 2023) and are not in the Ministry of Justice's files.

### Councillors and their ids

The source is the Ministry of Justice's result service for the municipal
elections of 13 April 2025 (tulospalvelu.vaalit.fi/KV-2025), the same
fixed-width files `pipeline/elections.py` reads for the county elections,
read by `pipeline/kuntavaalit.py`: the candidate file (who was elected or is
a substitute, `varalla`), the party file (the full names of local lists) and
the area file (council sizes, language, electorate). The councils took
office on 1 June 2025.

| Party | Seats | | Party | Seats |
|---|---:|---|---|---:|
| Keskusta (kesk) | 2,623 | | RKP (r) | 452 |
| SDP (sd) | 1,699 | | Vihreät (vihr) | 418 |
| Kokoomus (kok) | 1,592 | | KD (kd) | 299 |
| Perussuomalaiset (ps) | 651 | | Local lists and others | 278 |
| Vasemmistoliitto (vas) | 536 | | Liike Nyt, Sininen tulevaisuus | 38 |

`party` is the slug from `pipeline/config/parties.yaml`; a local list
(valitsijayhdistys or yhteislista) has no slug, only `list_abbreviation`
and `list_name`. Councils range from 13 seats to Helsinki's 85 (median 27).

Each row's `uuid` follows `pipeline/people.py`: the uuid5 of the identity
`kuntavaalit-2025:<municipality code>:<candidate number>`, unless Vahti
already has the person (`reused_from`):

- **county**: the county elections were held the same day, so a municipal
  candidate and a county candidate with the same given names, family name,
  sex, age and home municipality are one person (4,741 municipal
  councillors and substitutes also stood for their county council). When
  that person is on äänestykset.fi (made from the county election, or from
  ballots in that county under the same name and party) the row takes
  their uuid; an elected county councillor not there yet takes the uuid
  `just people aluevaalit` will give them. 1,329 rows.
- **eduskunta**: a candidate who is a sitting MP (the file says so), or who
  matched a county councillor the county import folded into an MP, takes
  the MP's uuid when exactly one MP on äänestykset.fi has that name and party.
  157 rows; 10 of the 164 sitting MPs elected to a council were not matched
  (a different form of the name) and have new ids.

The rest, 14,831 rows, are new uuids. Existing people come from
äänestykset.fi's open data dump (`/data/vahti.sqlite.gz`), so the script needs
no database.

### Boards (kunnanhallitus)

A board has 7 to 15 members and a personal deputy for each, elected by the
council for two years at a time (the first half of this term runs to
mid-2027). Members are usually councillors but need not be.

`just scout boards` reads each municipality's website, follows links about
decision-makers, and on the page about the board looks for the names of that
municipality's councillors and substitutes: the first name on a line is a
member (with `chair` or `vice_chair` when the line or the one above says
so), further names on the line or names under a "varajäsenet" heading are
deputies (`deputy_for` names their member when the page pairs them).

Of the 292 municipalities, 150 have a board page naming councillors: 117
with 7 to 15 members (a full board), 18 with 5 or 6 (members who are not
councillors, or names written another way, are missed) and 15 with more
than 15 (usually a page that lists deputies without saying so, or the
council's presidium too). 134 have no such page (the members are only in a
PDF, or on the platform), 7 websites did not answer the cloud, and Luoto's
robots.txt disallows every crawler.

So these are a start, not a roster. The better source is the minutes: like
the county boards, every board meeting's minutes list who attended and as
whose deputy, and `just people update` already turns ballots and attendance
into seats. Once boards are collected, their membership follows from the
meetings, with the election file supplying each person's party.

### What to gather: meeting types

As for the counties (aluevaltuusto and aluehallitus), two kinds of meeting:

| Body | Meetings | Votes | Notes |
|---|---|---|---|
| Council (valtuusto, fullmäktige) | about 10 a year (9 to 18 since June 2025 in the sample below) | budget, plans, appointments; named votes in most meetings with a contested item | elected; every councillor in `councillors-2025.csv` |
| Board (hallitus, styrelse) | 20 to 45 a year (25 to 44 since June 2025 in the sample) | more frequent, smaller votes (7 to 15 voters) | prepares and executes council decisions |
| Committees (lautakunnat, nämnder) | monthly | votes rare | 3 per municipality is the median on Dynasty and CloudNC sites (tekninen, sivistys, hyvinvointi, ympäristö...); [bodies.csv](bodies.csv) lists them |
| Sections (jaostot), advisory councils (vanhus-, vammais-, nuorisovaltuusto), election boards, audit committee, municipal enterprise boards | | no or few votes | not worth collecting |
| Officials' decisions (viranhaltijapäätökset) | daily | none | not votes |

On the Dynasty and CloudNC sites surveyed, 145 municipalities list 1,738
bodies: 155 councils, 145 boards, 594 committees, 199 sections, 139 audit
committees, 134 election boards, 202 advisory councils and 170 others
(enterprise boards, working groups). The site's body names are what
`sources-draft.yaml` uses (`Kunnanvaltuusto`, `Kaupunginhallitus`,
`Valtuusto`...).

Collecting boards as well as councils roughly triples the municipal meeting
count assumed in [docs/storage.md](../storage.md) (10 council meetings a
year): about 10 + 30 meetings a year per municipality.

### Where each municipality publishes

`just scout sources` finds each municipality's website (`<name>.fi`, a few
by hand), reads the front page and up to eight pages about decision-making,
and records every link to a meeting platform. Then it reads robots.txt on
the platform host and tests the paths the collector would fetch. Fourteen
municipalities the crawl could not place were looked up by web search
([sources-manual.csv](sources-manual.csv)).

| Platform | Municipalities | Share of voters | robots.txt for VahtiBot | Adapter |
|---|---:|---:|---|---|
| Dynasty 10 (`*.oncloudos.com`, or the municipality's own host) | 158 | 39% | 125 have none, 5 allow; 28 hosts refused this cloud's address | `dynasty.py` |
| CloudNC (`<name>.cloudnc.fi`) | 25 | 15% | 20 allow (only RSS is disallowed); 5 refused this cloud's address | `cloudnc.py` |
| Tweb (Triplan; `*.tweb.fi`, `*.triplancloud.fi` or own host) | 86 | 26% | 15 disallow every crawler (Oulu, Seinäjoki, Hyvinkää, Riihimäki...), 3 have none (Vantaa, Alajärvi, Isojoki); 68 hosts refused this cloud's address | `tweb.py`, unverified |
| Helsinki's Ahjo (paatokset.hel.fi, open API) | 1 | 12% | allowed | none; an API importer like Eduskunta's |
| M-Files | 2 | 2% | Lappeenranta allows, Imatra disallows | none |
| PDFs on the municipality's own site (Turku's ah.turku.fi, Kotka's archive, small municipalities) | 16 | 5% | mostly not checked; Turku's host refused this cloud's address | none, one per site |
| Not found (Luoto's website disallows all crawlers; Perho, Pieksämäki, Tervo) | 4 | 0.5% | | |

"Refused this cloud's address" is the same thing the county Tweb sites do
(docs/plan.md, cloud dry-run of 23 November 2026): the host resets the TLS
connection from cloud addresses, so its robots.txt could not be read from
here. Run `just scout sources --recheck` from a Finnish home or office
network to fill those in.

Grouped by what it takes:

| | Municipalities | Share of voters |
|---|---:|---:|
| Collectable now: Dynasty or CloudNC, robots.txt allows | 150 | 47% |
| Helsinki: open API, needs an importer | 1 | 12% |
| Dynasty or CloudNC, robots.txt not yet read (host refused the cloud) | 33 | 7% |
| Tweb, robots.txt allows (3) or not yet read (68); adapter unverified | 71 | 18% |
| robots.txt disallows (15 Tweb, Imatra's M-Files) | 16 | 9% |
| A new adapter per site (Lappeenranta's M-Files, own-site PDFs) | 17 | 7% |
| Not found | 4 | 0.5% |

The largest cities: Helsinki (Ahjo API), Espoo (Dynasty), Tampere and
Jyväskylä (CloudNC), Vantaa (Tweb, no robots.txt), Oulu (Tweb, disallowed),
Turku (its own archive), Kuopio, Lahti, Kouvola, Joensuu and Salo (Dynasty),
Pori and Rovaniemi (CloudNC, not reached from here).

### Suggested next steps

1. ~~Import the councillors~~ and ~~collect the collectable ones~~: done,
   above.
2. Run `just scout sources --recheck` from a Finnish network for the 101
   hosts that refused the cloud, and save real Tweb pages into
   `tests/fixtures/tweb/` (the same open item as the county Tweb sites).
3. ~~Write a Helsinki importer~~: done, as a document adapter (above).
