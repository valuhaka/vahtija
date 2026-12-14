# TODO

- [ ] Fix the family-name-only representatives (LUVN: `blum`, `eksola`, `laakso`, `af-hallstrom`): `just prod people aluevaalit --year 2022`, then `just prod people aluevaalit`, then `just site publish`. If the 2022 file will not download, save https://tulospalvelu.vaalit.fi/AV-2022/av-2022_ehd_maa.csv.zip as `data/elections/av-2022_ehd_maa.csv.zip` first. Then check the four old addresses redirect to full names.
- [ ] Regenerate the link preview image with the manatee: `just site og` (static/og/levels.png still shows the bulldog).
- [ ] Apply the migration `supabase/migrations/20261213150000_region_error_reports.sql` before deploying, or error reports from region pages (kind `region`) are refused by the database.
- [ ] After deploying the uuid/slug addresses, open an old link of each kind (`/kokoukset/12/`, `/edustajat/<slug>/`, `/puolueet/kok/`, `/tampere/`) on the live site and check that it lands on the new page.
