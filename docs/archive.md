# The archive

Most municipalities and counties keep only one to two years of meetings
online and then delete them from their servers (docs/history-depth.md). The
archive collects every meeting the sites still list, of every county and
every municipality in `pipeline/config/municipalities.yaml`, before it goes,
and keeps the raw files (meeting pages, minutes, agendas, attachments) in a
Cloudflare R2 bucket.

It only collects. Nothing is extracted (no text, agenda items or votes), and
the production database is not touched, so the site and the Supabase free
plan stay as they are. Processing the municipalities beyond the pilot is a
later decision; the files will be there for it.

- **Oldest first.** Each source's oldest listed meeting is collected first:
  those are the next to be deleted.
- **Polite as the pipeline.** robots.txt, one request a second per site, four
  per vendor cloud (`pipeline/http.py`), the contact address in the
  User-Agent.
- **Its own index.** Which meetings and files the archive holds is a SQLite
  file kept in the bucket (`index/vahti.sqlite.gz`) and saved every 20
  minutes, so a run on your machine and the nightly run carry on from each
  other. A lock in the bucket (`index/lock`) stops two runs at once.
- **Files** are at the same keys as everywhere else: `raw/{org}/{sha256}.{ext}`,
  written once, never overwritten.

## Size and cost

About 110 GB for the two years the sites list now (the 1 December projection
was 85 GB for 18 months of 138 municipalities, docs/storage.md), then about
40 GB a year. R2 is free up to 10 GB, then $0.015 per GB-month, so about
$1.50 a month now. Downloads from R2 are free.

The first run is about 480,000 requests. Most sites are on Dynasty's shared
cloud, which gets at most four requests a second from us, so it takes about
a day and a half however many jobs run. After that a night is a few
thousand requests, a few minutes.

## Setting it up

1. **Bucket.** Cloudflare dashboard > R2 Object Storage > Create bucket,
   for example `vahti-archive`. Location: Automatic, or the EU jurisdiction.
   Keep it private (no public access).
2. **Token.** R2 Object Storage > Manage API tokens > Create API token:
   permission **Object Read & Write**, applied to that bucket only. Note the
   Access Key ID, the Secret Access Key and your Account ID (shown on the R2
   overview page).
3. **On your machine**, in `.env` beside `VAHTI_CONTACT`:

   ```
   VAHTI_R2_ACCOUNT_ID=...
   VAHTI_R2_ACCESS_KEY_ID=...
   VAHTI_R2_SECRET_ACCESS_KEY=...
   VAHTI_R2_BUCKET=vahti-archive
   ```

4. **In GitHub**, Settings > Secrets and variables > Actions: secrets
   `VAHTI_R2_ACCOUNT_ID`, `VAHTI_R2_ACCESS_KEY_ID`,
   `VAHTI_R2_SECRET_ACCESS_KEY` (`VAHTI_CONTACT` is there already), and the
   variable `VAHTI_R2_BUCKET`.

### Or Backblaze B2

The same code works with any S3-compatible store; B2 is about half R2's
price for storage ($6.95 a TB-month, first 10 GB free, downloads free up to
three times what is stored) and has spending caps and alerts in its account
settings.

1. **Bucket.** B2 Cloud Storage > Buckets > Create a Bucket, private, for
   example `vahti-archive`. Note its **Endpoint**, such as
   `s3.eu-central-003.backblazeb2.com` (choose the EU region when you make
   the account).
2. **Key.** Application Keys > Add a New Application Key: access to that
   bucket only, Read and Write. Note the keyID and the applicationKey.
3. **On your machine**, in `.env`:

   ```
   VAHTI_R2_ENDPOINT=https://s3.eu-central-003.backblazeb2.com
   VAHTI_R2_ACCESS_KEY_ID=<keyID>
   VAHTI_R2_SECRET_ACCESS_KEY=<applicationKey>
   VAHTI_R2_BUCKET=vahti-archive
   ```

   The region is read from the endpoint; `VAHTI_R2_REGION` overrides it.
4. **In GitHub**: the two key secrets as above, and the variables
   `VAHTI_R2_BUCKET` and `VAHTI_R2_ENDPOINT`. `VAHTI_R2_ACCOUNT_ID` is not
   needed.

The variables keep their R2 names so nothing else changes.

## The first run, on your machine

```
just archive run --limit 1 helsinki-valtuusto
just archive status
just archive run
```

The first line is a smoke test. The last runs for about a day and a half with
nothing stored on your disk but the index (a few hundred MB). Stop it any
time with Ctrl-C: the jobs finish the meeting they are on, the index is
saved and the lock dropped. `just archive run` again carries on.

## Or in GitHub Actions

The first run can be done in Actions instead, with nothing on your machine:
after the secrets above are set, Actions > archive > Run workflow (or
`just archive actions`). A run stops itself after five hours, saves the
index, drops the lock and starts the next run, up to `rounds` (12) in a row,
so the catch-up takes about a day and a half of back-to-back runs. The
repository is public, so the minutes are free. Runs are one at a time on
purpose: the vendor clouds' rate limits set the pace, and the lock in the
bucket lets only one run in.

## Then nightly, in GitHub Actions

When the first run is done, set the repository variable
`VAHTI_ARCHIVE_SCHEDULE` to `on`. `.github/workflows/archive.yml` then runs
at 00:45 UTC, before the pipeline, collecting what is new; the run summary
shows `just archive status`.

## Portraits

`just archive portraits` keeps every MP's official portrait from
eduskunta.fi in the same bucket, so the site can show its own copy instead
of linking to eduskunta.fi. Each MP in the open data's `MemberOfParliament`
table (about 2,700 since 1907) is asked for at
`https://www.eduskunta.fi/api/memberImages/{personId}/jpg`, where the MP's
own eduskunta.fi page loads its photo from (590 by 866 pixels, about 360 KB,
for the current MPs; `{}` for an MP without one). Each photo is stored as
it is published:

- `portraits/eduskunta/{personId}.jpg`, where `personId` is Eduskunta's
  HenkiloNro, the votes' `EdustajaHenkiloNumero` and our
  `person_external_id` for MPs.
- `portraits/eduskunta/manifest.json` lists who has one, with each file's
  key, sha256, width, height, size, source URL and fetch time, and the
  credit line to show (`credit`). Anyone without an entry has no photo.
  Pages without one are looked at again after 90 days.

`just archive portraits-pull` copies them to `data/portraits/` (or
`VAHTI_PORTRAITS_DIR`) for the site build, fetching only files that are
new or changed.

The first run is about 2,700 requests (one for each MP, one a second),
about 45 minutes. The nightly archive run then fetches
only new MPs' photos.

Terms (eduskunta.fi/medialle, read 7 December 2026): "Kansanedustajien
kuvia saa käyttää uutisia ja muuta tiedonvälitystä palvelevissa
tarkoituksissa. Kuvaa julkaistaessa on ilmoitettava lähteenä Eduskunta."
Hence the credit "Kuva: Eduskunta" beside each photo.

## What it does not cover

- The 86 municipalities on Tweb and the 16 on their own sites are not in
  `municipalities.yaml` yet, so the archive does not see them. The Tweb
  hosts refuse cloud addresses (docs/history-depth.md); adding them is
  scouting from a Finnish connection first.
- The pilot cities' and counties' text and votes still come from the
  pipeline as before; the archive only adds their raw files.
