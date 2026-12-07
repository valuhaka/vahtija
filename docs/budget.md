# Vahtija: budget

All figures are estimates made before the prototype exists. Only the Supabase price was checked against current pricing ($25 a month, converted at roughly €23). Revise after build step 3, when real document volumes and model costs are known.

## 1. Money (excluding man-hours)

### Recurring

| Item | Prototype (€/month) | After launch (€/month) | Notes |
|---|---|---|---|
| Supabase | 0 | 23 | Free tier pauses idle projects; Pro at launch |
| VPS for scraper and cron | 5 | 5 | 0 if GitHub Actions is enough |
| Cloudflare R2 (raw files) | 0 | 0–1 | Free allowance should cover the MVP |
| Cloudflare Pages (site) | 0 | 0 | |
| Frontier LLM API, escalation only | 1–5 | 1–5 | Only votes that fail validation |
| Electricity, home GPU machine | 2–8 | 2–8 | Higher while experimenting; hardware already owned |
| AI coding tool subscription | 20 | 20 | Depends on plan |
| Project email | 0 | 0–5 | |
| **Total per month** | **28–38** | **51–67** | |

### One-time

| Item | € | Notes |
|---|---|---|
| Frontier API for eval-set labelling and backfill escalations | 5–15 | Backfill itself runs locally |
| .fi domain, first year | 10–20 | Recurs yearly |
| Legal consultation (GDPR, publicity of minutes) | 0–400 | 0 if pro bono |
| Registering an association or company | 0–150 | Only if a funder requires it; check the current fee |
| **Total one-time** | **15–585** | |

### First six months

Assuming two months of prototype and four months live:

| | € |
|---|---|
| Recurring | 260–344 |
| One-time | 15–585 |
| **Total** | **about 275–930** |

If no local model passes the benchmark and extraction moves to a hosted model, add €5–20 a month and €20–50 for the backfill.

## 2. Time

### To launch

| Task | Hours |
|---|---|
| Scraper adapter and raw file store | 10–15 |
| Text extraction (HTML, PDF, OCR fallback) | 5–10 |
| Vote extraction and validation checks | 15–25 |
| Local inference server, constrained JSON output, benchmarking 2–3 models | 6–12 |
| Roster import and name matching | 8–12 |
| Schema and loading | 5–8 |
| Website | 15–20 |
| Hand-labelling and checking a sample | 8–10 |
| **Build subtotal** | **72–112** |
| Marketing and contacting media, funders, municipalities | 20–40 |
| Legal check and admin | 4–8 |
| **Total to launch** | **96–160** |

### After launch

| Task | Hours per month |
|---|---|
| Maintenance per platform (layout changes, failed runs, odd documents) | 4–8 |
| Review queue and corrections from representatives | 1–3 |
| Local model and GPU machine upkeep | 0.5–1 |
| **Total per month, one platform** | **5.5–12** |

### Later, not in the MVP

| Task | Hours |
|---|---|
| Second platform adapter | 10–15 |
| Swedish UI | 4–6 |
| Each additional body on a known platform | 0.5–1 |
