# TODO

Things only the maintainer can do. Delete a line once it is done.

## Rename to Vahtija (December 2026)

The code and the GitHub repository are renamed; these steps are in
dashboards and on your machine. Details for the Cloudflare ones are in
docs/deploy.md, "Moving from havain.org to vahtija.fi".

1. Point your clone at the new repository name (the old one redirects,
   but this keeps it tidy):
   `git remote set-url origin git@github.com:valuhaka/vahtija.git`
2. Add `vahtija.fi` to Cloudflare (free plan) and set the two nameservers
   it shows at the `.fi` registrar. Wait until the zone is active.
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
7. Remake the link preview image once vahtija.fi is live:
   `cd site && NODE_PATH=$(npm root -g) node scripts/og-images.cjs`, and
   commit `site/static/og/`.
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
