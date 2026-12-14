# Public JSON API

Read-only JSON at `https://äänestykset.fi/api/v1/`, made by every site build from
the same data as the pages. Code: `site/src/api.ts`, served by the Worker in
`site/src/worker.ts`. Decided 3 December 2026: JSON from the existing shards,
not a live database API.

## Endpoints

Every address ends in `.json`, or `.csv` for the tables a page's share box
offers. `/api/v1/` redirects to the index.

| Address | What | Served as |
|---|---|---|
| `/api/v1/index.json` | Every list below, the build time and the license | File |
| `/api/v1/regions.json` | Eduskunta, wellbeing counties, municipalities | File |
| `/api/v1/parties.json` | Parties | File |
| `/api/v1/people.json` | Everyone: slug, uuid, name, party, ballot count, API address | File |
| `/api/v1/meetings.json` | Every meeting, with item and vote counts and its API address | File |
| `/api/v1/votes/{year}.json` | Every vote held that year, with counts, outcome and source | File |
| `/api/v1/meetings/{id}.json` | A meeting: agenda items with text, votes, named ballots with parties | Worker, from the meeting's shard; a file for big meetings |
| `/api/v1/people/{slug}.json` | A person: seats, party history, links, every ballot | Worker, from the person's shard; a file for MPs and other big pages |
| `/api/v1/people/{slug}.csv` | The same person's ballots, one row per vote | Worker, from the person's shard; a file for big pages |
| `/api/v1/parties/{slug}.json` | A party: its groups of members, its former members, and each vote with its members' counts, majority and dissent | File |
| `/api/v1/parties/{slug}.csv` | The same votes: the whole vote's counts, then the party's | File |
| `/api/v1/regions/{slug}.json` | A council (`eduskunta` too): its seats now, its meetings and votes | File |
| `/api/v1/regions/{slug}.csv` | The same votes, one row per vote | File |
| `/api/v1/votes/{uuid}.json` | A vote: its meeting, sides, parties and named ballots | Worker, from the vote's shard |

A meeting or person record is the input of its page (`MeetingData`,
`PersonData`), with `api` and `page` (the Finnish page's address) added. In a
meeting, each named ballot names its party by `party_slug`, and the party
rows are given once, in `parties`.

The CSV files are UTF-8 with a byte order mark, comma-separated, with
English column names and the codes the JSON uses (`yes`, `no`, `blank`,
`absent`), so a spreadsheet opens them as they are.

A meeting too big for one file (over 25 MiB, an Eduskunta budget session)
has its ballots in parts: `ballots` is empty and `ballot_parts` lists
`/api/v1/meetings/{id}/ballots-{n}.json`, each holding whole votes. If it
is still too big, the agenda items go the same way (`item_parts`,
`items-{n}.json`).
Field meanings are the types in `site/src/db/types.ts`. Unknown records get
a JSON 404. Every answer has `Access-Control-Allow-Origin: *`, so browsers
can call it from any site.

Within v1, fields may be added. Removing or renaming a field, or changing
what it means, makes a v2 at `/api/v2/`, with v1 kept for a while.

For bulk work, the CSV and SQLite downloads at `/data/` (`site/src/dumps.ts`)
are the better fit: one file instead of thousands of calls.

## Cost and limits

Nothing on the request path touches Supabase.

- Files (the lists and the big records) are Cloudflare static assets:
  free, unlimited requests and bandwidth.
- Meeting and person records from shards run the Worker. They count against
  the free plan's 100,000 Worker requests a day, shared with page views of
  rendered pages. Past that, Workers Paid is $5 a month for 10 million
  requests a month. Each answer parses one shard (cached per Worker
  instance) and serialises one record: well inside 10 ms of CPU.
- File count: the lists add about 10 files, the big records one file each
  (about 1,100 at the goal in docs/storage.md: Eduskunta sessions and MPs).
  The 20,000-file limit still holds.
- File size: a list file must stay under 25 MiB (the build fails otherwise).
  At the goal, `meetings.json` is about 11 MB and a year of votes about
  6 MB. If one grows past it, split it by year as votes already are.

Should the shards move to R2, the Worker reads them from there and the
addresses stay the same.
