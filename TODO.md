# TODO

- [ ] Fix the family-name-only representatives (LUVN: `blum`, `eksola`, `laakso`, `af-hallstrom`): `just prod people aluevaalit --year 2022`, then `just prod people aluevaalit`, then `just site publish`. If the 2022 file will not download, save https://tulospalvelu.vaalit.fi/AV-2022/av-2022_ehd_maa.csv.zip as `data/elections/av-2022_ehd_maa.csv.zip` first. Then check the four old addresses redirect to full names.
- [ ] Regenerate the link preview image with the manatee: `just site og` (static/og/levels.png still shows the bulldog).
- [ ] Apply the migration `supabase/migrations/20261213150000_region_error_reports.sql` before deploying, or error reports from region pages (kind `region`) are refused by the database.
- [ ] After deploying the uuid/slug addresses, open an old link of each kind (`/kokoukset/12/`, `/edustajat/<slug>/`, `/puolueet/kok/`, `/tampere/`) on the live site and check that it lands on the new page.
- [ ] Move to äänestykset.fi, in this order (docs/deploy.md, "The domain" and "Other domains"):
  - [ ] Register äänestykset.fi (punycode `xn--nestykset-u2aa.fi`), aanestykset.fi and votes.fi at a `.fi` registrar, domain only.
  - [ ] Add `xn--nestykset-u2aa.fi` to Cloudflare, point the registrar's nameservers at it, wait until active, remove any apex A/AAAA/CNAME.
  - [ ] Add `xn--nestykset-u2aa.fi` to the deploy token's Zone Resources (Workers Routes edit, DNS edit).
  - [ ] Merge the domain PR to master and deploy (`just site publish`); turn on Always Use HTTPS for the new zone; optional `www` redirect.
  - [ ] Add aanestykset.fi and votes.fi to Cloudflare and set their 301 redirect rules (votes.fi `/` goes to `/en/`).
  - [ ] Turn havain.org into a 301 redirect (proxied `AAAA @ 100::`, redirect rule); keep it registered for at least a year.
  - [ ] Google Search Console: add the new domain and use Change of address from havain.org.
  - [ ] Decide whether the contact address `luka@havain.org` moves to the new domain (About page, `site/src/i18n/*.ts`).
