# TODO

- [ ] Regenerate the link preview image with the manatee: `just site og` (static/og/levels.png still shows the bulldog).
- [ ] Decide the site's name: Mandaatti or Manaatti (currently Vahti).
- [ ] Apply the migration `supabase/migrations/20261213150000_region_error_reports.sql` before deploying, or error reports from region pages (kind `region`) are refused by the database.
- [ ] After deploying the uuid/slug addresses, open an old link of each kind (`/kokoukset/12/`, `/edustajat/<slug>/`, `/puolueet/kok/`, `/tampere/`) on the live site and check that it lands on the new page.
