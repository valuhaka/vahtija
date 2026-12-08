# TODO

Things only the maintainer can do. Delete a line once it is done.

## Before Thursday 10 December

### 1. Merge the open PRs into dev

In any order:

- #135: rename to Vahtija (the steps it needs are under "Rename to
  Vahtija" below).
- #137: simpler vote pages and the new README.
- #143: full names in people.yaml and the -nen/-inen spelling check.
  After merging:
  `just prod people same thure-toivainen thure-toivanen`, then
  `just prod people name thure-toivainen "Tiina Thure-Toivainen"`

### 2. Release dev to master

Merging dev into master redeploys the site, including the redirect fix
from #136. Untick "Delete branch" when merging, so dev stays.

### 3. After the release

1. `just prod people update` (for the name cleaning in #138).
2. `just prod people aluevaalit --year 2022` (the 2022 county election,
   #140).
3. `just prod people twins`, check the list, then
   `just prod people twins --write`.
4. Join the two pairs the twins check can't:
   `just prod people same mikko-laakso m-laakso` and
   `just prod people same ville-laakso v-laakso`.
5. Re-extract the vote behind `1-poissa`.

### 4. Paste two query results into the people thread

The "Merge duplicate people across levels" thread needs these to fix the
duplicate meetings in body 30 and the votes missing their "no" ballots.
Install psql first if it is missing: `brew install libpq`.

```
just prod db psql <<'SQL'
SELECT m.id, o.slug, b.name_fi, m.held_on, m.listed_status, m.source_url FROM meeting m JOIN body b ON b.id = m.body_id JOIN organisation o ON o.id = b.organisation_id WHERE m.id IN (3021, 3457, 3022, 3458, 12177, 12190) ORDER BY m.held_on, m.id;
SELECT v.id, o.slug, m.held_on, ai.section_no, d.source_url FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id JOIN meeting m ON m.id = ai.meeting_id JOIN body b ON b.id = m.body_id JOIN organisation o ON o.id = b.organisation_id LEFT JOIN document d ON d.id = ai.document_id WHERE v.id IN (6158, 6331, 6421, 6501, 6704, 6713) ORDER BY v.id;
SQL
```

### 5. Start the municipal archive

Sooner is better: municipalities take old minutes down, and each week lost
is gone for good. Details in docs/archive.md.

1. Create the R2 bucket and its token, and put the `VAHTI_R2_*` values in
   `.env`.
2. Test run: `just archive run --limit 1 helsinki-valtuusto`, then
   `just archive status`.
3. `just archive portraits`.
4. `just archive run` (about a day and a half; Ctrl-C and rerun is safe).
5. Add the `VAHTI_R2_*` secrets and variable in GitHub, then set
   `VAHTI_ARCHIVE_SCHEDULE` to `on`.

### 6. Local setup after pulling

- `just site setup`, then `just site og` to remake the link preview
  images.
- If `just check` fails, look at `env | grep UV_` for a stray setting.

### 7. Test the feedback form

Once the release is deployed, send a test report through the form on the
live site.

## Rename to Vahtija

The code and the GitHub repository are renamed; these steps are in
dashboards and on your machine. Details for the Cloudflare ones are in
docs/deploy.md, "Moving from havain.org to vahtija.fi".

1. Point your clone at the new repository name (the old one redirects,
   but this keeps it tidy):
   `git remote set-url origin git@github.com:valuhaka/vahtija.git`
2. Add `vahtija.fi` to Cloudflare (free plan) and set the two nameservers
   it shows at the `.fi` registrar. Wait until the zone is active. Delete
   the A, AAAA and CNAME records Zoner left in the zone.
3. Edit the Cloudflare deploy token: add `vahtija.fi` to its Zone
   Resources, next to `havain.org`.
4. Merge dev into master and deploy (`just site publish`). Check that
   https://vahtija.fi/ answers, then turn on Always Use HTTPS for the
   new zone (and the www redirect, if wanted).
5. In the `havain.org` zone: a 301 Redirect Rule to
   `concat("https://vahtija.fi", http.request.uri.path)`, query string
   kept. Check with `curl -sI https://havain.org/en/people/?q=x`. Then
   remove `havain.org` from the Worker's Domains & Routes if it is still
   listed.
6. Google Search Console, if used: add `vahtija.fi` and use Change of
   address from `havain.org`. Keep `havain.org` registered for a year.
7. Remake the link preview image once vahtija.fi is live
   (`just site og`), and commit `site/static/og/`.
8. On your machine: `uv sync` (the CLI commands are now `vahtija-*`;
   `just` recipes are unchanged), and rename the folder if you like:
   `mv ~/path/to/vahti ~/path/to/vahtija` (`data/` and `.env` move with
   it; the local Postgres container keeps its name `vahti-db`).
9. Optional: move the contact address on the About page
   (`luka [at] havain [dot] org`) if you set up mail on vahtija.fi.

Nothing to change in GitHub Actions: secrets and variables keep their
`VAHTI_` names (`VAHTI_DATABASE_URL`, `VAHTI_SITE_DATABASE_URL`,
`VAHTI_CONTACT`, `VAHTI_KINDS`, `VAHTI_PIPELINE_SCHEDULE`), as do `.env`
and `.env.supabase`.

## Later

- Friday 11 December: the trial of model-written vote summaries (a
  reminder is set).
