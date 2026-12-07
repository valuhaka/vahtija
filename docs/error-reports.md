# Error reports

Vote, meeting, representative and party pages have an "Ilmoita virheestä"
("Report an error") link in a thin outlined box in their top right corner,
and each vote on a meeting page has a smaller one in its corner.
It opens a short form at `/virheilmoitus/?sivu=<page>` (and `/sv/…`,
`/en/…`): what is wrong (with a ghost text naming the page), and an
optional email for a reply. The footer of every page links to the same form
with no page, stored as kind `general`. The
Worker renders the form filled in from the address, so it works without
JavaScript, and takes its POST (`site/src/report.ts`,
`site/src/report-worker.ts`).

## Where reports go

Into Supabase, table `feedback.error_report`
(`supabase/migrations/20261203130000_error_reports.sql`). The Worker calls
the database function `submit_error_report()` through Supabase's API with
the project's publishable (anon) key. That key can do nothing else with the
reports: the table is in a schema the API does not expose, and the function
is the only thing the anon role may run on it.

Why Supabase and not GitHub issues: the repository is public, so an issue
would publish the reporter's email and whatever personal detail a message
holds, and any spam would land in public under the project's name. A GitHub
token in the Worker would also be a write credential to the code. A table
is private, costs nothing, and is triaged in the dashboard you already use.

## Setting it up (once)

1. Apply the migration: `just prod db migrate`.
2. In Supabase, **Project Settings > API Keys**, copy the project URL
   (`https://<ref>.supabase.co`) and the **publishable** key
   (`sb_publishable_…`; a legacy `anon` key works too). Never the secret
   or service_role key.
3. Add them as repository secrets `REPORTS_URL` and `REPORTS_KEY`
   (GitHub, **Settings > Secrets and variables > Actions**, next to the
   Cloudflare ones), then run the deploy workflow. Each deploy hands them
   to the Worker. Or set them on the Worker directly, from `site/`:

   ```sh
   npx wrangler secret put REPORTS_URL
   npx wrangler secret put REPORTS_KEY
   ```

   Secrets stay across deploys. Until they are set, the form says it
   cannot save the report and shows the contact email instead.

## When the form says it cannot save

The answer has a header, `x-report-store`, that says why (the browser's
network tab shows it after sending the form). `unconfigured`: the two secrets are not set on the Worker. `refused`:
Supabase said no; `npx wrangler tail` from `site/` shows its answer. A
`PGRST202` there means `submit_error_report` does not exist yet, so run
`just prod db migrate`; a 401 means the key is wrong.

Locally, `npm run serve` / `just site dev` store reports when `REPORTS_URL`
and `REPORTS_KEY` are in the environment; otherwise they are only logged.

## Triage

`just prod db reports` lists the open reports. In the Supabase dashboard:
**Table editor**, schema `feedback`, table `error_report`. Set `status` to
`fixed`, `wontfix` or `spam`, add a `note` if useful, and clear `email`
once you have replied (the form promises that).

## Spam and abuse

- A hidden honeypot field, and a form sent within 3 seconds of being shown,
  are dropped as spam; one left open over a day is asked to be sent again.
- At most 5 reports a minute from one address (Cloudflare's rate limiting
  binding, `ratelimits` in `site/wrangler.jsonc`), and at most 200 a day in
  all (in the database function).
- A POST from another site is refused, the body is capped at 16 KB, the
  message at 2,000 characters, and more than 3 links reads as spam.
- What a report is about comes from the page path, which must be a vote,
  meeting, person or party page of this site.

## Personal data

Stored: the page, what it is about, the language, the message, and the
email only if given. Not stored: IP address, user agent, cookies. The rate
limit counts addresses in Cloudflare's memory and keeps nothing. The form
asks people not to write others' contact details in the message.
