# Vahtija: stack and implementation

This is the target design. For progress and the current, local-first setup see
[docs/plan.md](plan.md).

Goal: a public site showing how each municipal and wellbeing-county representative voted, with links to the source minutes, contact details, and comparison between representatives and parties.

MVP scope: one publication platform (CloudNC or Tweb), 4 to 6 bodies, current council term only.

## 1. Pipeline

```
VPS, cron (daily)
  -> scraper        list meetings, download HTML/PDF
  -> raw store      immutable files in R2, keyed by sha256
  -> queue          one `document` row per new file, extracted_at = null

Home GPU machine, cron (daily, catches up after downtime)
  -> text extract   HTML -> text, PDF -> text, local OCR fallback
  -> split          one record per agenda item (§)
  -> vote filter    keyword pass, drops items with no vote
  -> LLM extract    local model, structured JSON per vote
  -> validate       count check + roster check
  -> escalate       failures only: frontier API, then human
  -> Postgres       validated rows published
  -> site build     static pages regenerated from Postgres
```

Collection never depends on the home machine. If it is off, documents queue up and extraction resumes later.

## 2. Components

| Layer | Choice | Notes |
|---|---|---|
| Language (pipeline) | Python 3.12, managed with uv | httpx, selectolax, pymupdf; `pyproject.toml` + `uv.lock`, run with `uv run` |
| Scraper scheduler | cron on a small VPS | GitHub Actions cron is an acceptable free start |
| Raw store | Cloudflare R2 | Path: `raw/{org}/{sha256}.{ext}`; never overwritten |
| Database | Postgres (Supabase) | Free tier for the prototype, Pro at launch. Schema in `supabase/migrations/`; the pipeline and the site connect with `VAHTI_DATABASE_URL`. A local Postgres (`just db up`) for development; a SQLite file still works offline |
| Extraction host | Home machine, 2 Nvidia GPUs | Pulls unprocessed documents from R2, writes results to Postgres |
| Primary LLM | Open-weights model served locally behind an OpenAI-compatible endpoint | Schema-constrained JSON output; model chosen by benchmark (section 5) |
| Escalation LLM | Frontier model via API (Claude or GPT) | Sees only votes that fail validation, plus eval-set labelling |
| OCR | Local, GPU or tesseract | For scanned vote-list attachments |
| Site | Plain HTML, CSS and TypeScript, managed with npm | A TypeScript build script (run by Node directly) reads the database and writes static HTML per language; browser code is vanilla TypeScript compiled with `tsc`, no framework or bundler; `package-lock.json` committed; hosted on Cloudflare Pages |
| Search | Pagefind index built with the site, Finnish stemming | One record per vote, searched in the browser from static files (`site/src/search.ts`); no API route, so the database stays off the request path. Chosen over Postgres full-text in November 2026 |
| Monitoring | Run log table + email on failure | Alert when a source returns zero new meetings for 30 days |

## 3. Scraper rules

- One adapter per platform, implementing `list_meetings(org)` and `fetch_documents(meeting)`. Adding a municipality on a known platform is a config row, not code.
- Page structure of CloudNC and Tweb is not yet inspected; assume server-rendered HTML and confirm on the first site.
- Respect robots.txt, max 1 request per second per host, identify the bot with a contact address in the User-Agent.
- Idempotent: skip a document if its sha256 already exists.

## 4. Database schema

```sql
organisation (id, name_fi, name_sv, kind,            -- 'municipality' | 'county'
              platform, base_url)
body         (id, organisation_id, name_fi, name_sv,
              kind)                                  -- 'council' | 'board' | 'committee'
term         (id, organisation_id, starts_on, ends_on)
party        (id, name_fi, name_sv, abbreviation)
person       (id, full_name, email, website)
seat         (id, person_id, body_id, term_id, party_id,
              role, starts_on, ends_on)              -- roster; seeded from election results
meeting      (id, body_id, held_on, source_url)
document     (id, meeting_id, kind,                  -- 'agenda' | 'minutes' | 'attachment'
              source_url, r2_key, sha256, fetched_at,
              extracted_at)                          -- null = waiting for the GPU machine
agenda_item  (id, meeting_id, section_no, title, text, document_id)
vote         (id, agenda_item_id, seq, question,
              yes_means, no_means,                   -- the two proposals voted on
              stated_yes, stated_no, stated_blank, stated_absent,
              status,                                -- 'valid' | 'needs_review' | 'rejected'
              extracted_by,                          -- 'local' | 'frontier' | 'human'
              source_page, source_quote)
ballot       (id, vote_id, person_id, choice)        -- 'yes' | 'no' | 'blank' | 'absent'
correction   (id, vote_id, reported_by, message, resolved_at, resolution)
run_log      (id, started_at, source, fetched, parsed, failed, error)
missing_file (id, meeting_id, kind, source_url, title, http_status,  -- 404/410 from the publisher
              first_seen, last_seen, gave_up_at)
```

Only rows with `vote.status = 'valid'` are published.

## 5. Vote extraction

Three tiers of truth:

| Tier | What | Used for |
|---|---|---|
| Gold | About 100 hand-labelled votes in `eval/` | Benchmarking any model |
| Arbiter | Validation rules below, run on every vote | Deciding what is published |
| Escalation | Frontier model via API | Votes that fail validation |

Frontier output is not treated as ground truth. To grow the eval set, run local and frontier models over about 500 votes and hand-check only the disagreements.

Model choice: benchmark two or three open-weights models that fit the available VRAM on the gold set, in Finnish and Swedish. Pick the one with the highest validation pass rate.

Filter: send an agenda item to the LLM only if its text matches `äänest|JAA|EI\b|omröst|röstade`.

LLM output contract, one object per vote found (same for local and frontier):

```json
{
  "question": "string",
  "yes_means": "string",
  "no_means": "string",
  "stated_counts": {"yes": 0, "no": 0, "blank": 0, "absent": 0},
  "ballots": [{"name": "string", "choice": "yes|no|blank|absent"}],
  "source_quote": "verbatim sentence stating the result"
}
```

Validation, applied to every vote:

1. Tallied ballots equal the stated counts.
2. Every name matches exactly one seat in that body on the meeting date (normalised, fuzzy threshold fixed in config).
3. `source_quote` occurs verbatim in the item text.

Any failure sets `needs_review`. Review order: one retry with the frontier model, re-validated by the same rules, then a human.

## 6. Site

| Route | Content |
|---|---|
| `/` | Search by person, municipality or county |
| `/{org}` | Bodies, recent votes |
| `/{org}/{body}/votes/{id}` | Question, result, ballots by party, link to the source document and page |
| `/person/{id}` | Votes, attendance, party-line agreement rate, contact details |
| `/compare?a=&b=` | Agreement between two people or parties on shared votes |
| `/corrections` | How to report an error; writes to `correction` |
| `/api/v1/` | Read-only JSON of the same data, from files and shards ([docs/api.md](api.md)) |

Every vote shown links to the original document on the publisher's site. The UI is in Finnish, Swedish and English (in that order) from the start: Finnish at `/`, Swedish at `/sv/`, English at `/en/`. Finnish is the source language; the other two are translation dictionaries with the same keys.

## 7. Repository layout

```
pyproject.toml  uv.lock   # Python, managed with uv
pipeline/
  adapters/{cloudnc,tweb}.py
  extract_text.py  split_items.py  filter_votes.py  process.py
  llm_extract.py   validate.py     load.py
  config/sources.yaml
db/migrations/
site/                # static site, managed with npm (package.json + package-lock.json)
eval/labelled_votes.jsonl
```

## 8. Build order

The step-by-step plan, with what is done and the decisions made on the way, is in
[docs/plan.md](plan.md).

## 9. Open items before launch

- Legal check on retaining named votes after the source minutes' personal data is taken offline.
- Exact format of the Ministry of Justice election results used to seed `seat`.
- Local model choice, after the benchmark in step 3. If no local model passes, fall back to a hosted model for all extraction.
