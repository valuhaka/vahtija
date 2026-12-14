/**
 * "Report an error": a flag on vote, meeting, person, party and region
 * (council) pages to a
 * short form at /virheilmoitus/?sivu=<page> (and under /sv/, /en/), and a
 * link in every page's footer to the same form with no page. The
 * Worker renders the form, so it is filled in from the address without
 * JavaScript, and takes the form's POST: it checks it, rate-limits it and
 * stores it in Supabase (feedback.error_report, through the
 * submit_error_report() function: supabase/migrations/*_error_reports.sql).
 *
 * What a report is about comes from the page's path, never from the form,
 * so a report can only name a page of the site. No IP address or browser
 * detail is stored; the rate limit counts per address in Cloudflare's
 * memory and keeps nothing.
 *
 * This module imports nothing from src/render/ so layout.ts can use it; the
 * segments it matches are checked against SEGMENT in tests/report.test.ts.
 */
import type { Locale } from './i18n/index.ts';

/** The form's address segment, the same in every language. */
export const REPORT_SEGMENT = 'virheilmoitus';

/** The form's query parameter: the page the report is about. */
export const PAGE_PARAM = 'sivu';

/** `general`: from the footer's link, about no page in particular. */
export type ReportKind = 'vote' | 'person' | 'party' | 'meeting' | 'region' | 'general';

/** What a report is about: the kind of page and its key; a vote on a meeting page is a vote. */
export interface ReportSubject {
  kind: ReportKind;
  item: string;
  /** The page path, with #v<id> for a vote on a meeting page. */
  page: string;
}

const SUBJECT = new RegExp(
  '^/(?:(?:sv|en)/)?(kokoukset|edustajat|puolueet|aanestykset|alueet)/([a-z0-9-]{1,100})/(?:([a-z0-9-]{1,120})/)?(?:#v([0-9]{1,12}))?$',
);
/** A region's page, /pirha/, or Eduskunta's, /eduskunta/: one segment, not one of NOT_REGION. */
const REGION = /^\/(?:(?:sv|en)\/)?([a-z0-9-]{1,100})\/$/;

/**
 * One-segment paths that are not regions: the site's other pages and
 * folders, the languages and the level pages (but Eduskunta's, which is its
 * region page too). The same as RESERVED_SEGMENTS in src/render/layout.ts
 * less `eduskunta`, which tests/report.test.ts checks; kept here so this
 * module imports nothing from src/render/.
 */
export const NOT_REGION: ReadonlySet<string> = new Set([
  'api', 'assets', 'data', 'pagefind',
  'kokoukset', 'edustajat', 'puolueet', 'tietoa', 'haku',
  'aanestykset', 'upota', 'alueet',
  'meetings', 'person', 'party', 'about', 'search',
  'fi', 'sv', 'en',
  'hyvinvointialueet', 'kunnat',
  'parliament', 'wellbeing-counties', 'municipalities',
  REPORT_SEGMENT,
]);

const KIND_OF: Record<string, ReportKind> = {
  kokoukset: 'meeting',
  edustajat: 'person',
  puolueet: 'party',
  aanestykset: 'vote',
  alueet: 'region',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The subject of a page that can be reported, or null: a meeting
 * (/kokoukset/<uuid>/<slug>/, or one of its votes, .../#v34), a person
 * (/edustajat/<uuid>/<slug>/), a party (/puolueet/<uuid>/<slug>/), a vote's
 * own page (/aanestykset/<uuid>/<slug>/) or a region (/alueet/<uuid>/<slug>/,
 * /eduskunta/). The item is a vote's or meeting's uuid, else the slug. The
 * older addresses (/kokoukset/12/, /edustajat/<slug>/, /pirha/) still count.
 */
export function reportSubjectOf(page: string): ReportSubject | null {
  if (page.length > 300) return null;
  const region = REGION.exec(page);
  if (region) return NOT_REGION.has(region[1]!) ? null : { kind: 'region', item: region[1]!, page };
  const m = SUBJECT.exec(page);
  if (!m) return null;
  const kind = KIND_OF[m[1]!]!;
  const [, , first, slug, voteId] = m;
  if (slug && !UUID.test(first!)) return null;
  if (voteId) return kind === 'meeting' ? { kind: 'vote', item: voteId, page } : null;
  if (kind === 'meeting' && !/^[0-9]+$/.test(first!) && !UUID.test(first!)) return null;
  if (kind === 'region' && !slug) return null;
  return { kind, item: kind === 'vote' || kind === 'meeting' ? first! : (slug ?? first!), page };
}

/** A report from the footer's link, about no page in particular. */
export const GENERAL_SUBJECT: ReportSubject = { kind: 'general', item: '-', page: '/' };

/** The form's path in a language: with no page, the general form. */
export function reportFormPath(locale: Locale): string {
  return `${locale === 'fi' ? '' : `/${locale}`}/${REPORT_SEGMENT}/`;
}

/** The link to the form about a page (a path, with #v<id> for a vote on a meeting page). */
export function reportHref(locale: Locale, page: string): string {
  return `${reportFormPath(locale)}?${PAGE_PARAM}=${encodeURIComponent(page)}`;
}

/** The language of a form address, or null when the address is not the form. */
export function reportLocaleOf(pathname: string): Locale | null {
  const m = new RegExp(`^/(?:(sv|en)/)?${REPORT_SEGMENT}/?$`).exec(pathname);
  return m ? ((m[1] ?? 'fi') as Locale) : null;
}

export const LIMITS = {
  message: 2000,
  email: 254,
  /** A person reads the form before sending it; a bot posts at once. */
  minSeconds: 3,
  /** A form left open longer than this is sent again with a fresh time. */
  maxSeconds: 24 * 3600,
  /** More links than this in the message reads as spam. */
  links: 3,
} as const;

/** The form's fields as posted. `website` is a honeypot: hidden, and left empty by people. */
export interface ReportForm {
  page: string;
  message: string;
  email: string;
  website: string;
  /** When the form was rendered, ms since the epoch. */
  shownAt: number;
}

export type ReportProblem = 'page' | 'message' | 'long' | 'email' | 'spam' | 'stale';

export interface ReportInput {
  subject: ReportSubject;
  locale: Locale;
  message: string;
  email: string | null;
}

const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

/** Check a posted form: the report to store, or what is wrong with it. */
export function checkReport(form: ReportForm, locale: Locale, now = Date.now()): ReportInput | ReportProblem {
  const subject = form.page === '' ? GENERAL_SUBJECT : reportSubjectOf(form.page);
  if (!subject) return 'page';
  const message = form.message.replace(/\r\n?/g, '\n').trim();
  const email = form.email.trim();
  if (form.website !== '') return 'spam';
  const age = (now - form.shownAt) / 1000;
  if (!Number.isFinite(age) || age < LIMITS.minSeconds) return 'spam';
  if (age > LIMITS.maxSeconds) return 'stale';
  if (message.length < 3) return 'message';
  if (message.length > LIMITS.message) return 'long';
  if ((message.match(/https?:\/\//gi) ?? []).length > LIMITS.links) return 'spam';
  if (email !== '' && (email.length > LIMITS.email || !EMAIL.test(email))) return 'email';
  return { subject, locale, message, email: email === '' ? null : email };
}

/** Where reports go: Supabase's API, set as Worker secrets (docs/deploy.md). */
export interface ReportStore {
  /** The project URL, https://<ref>.supabase.co. */
  REPORTS_URL?: string;
  /** The project's publishable (anon) key; it may only call submit_error_report(). */
  REPORTS_KEY?: string;
}

export function reportsConfigured(env: ReportStore): boolean {
  return Boolean(env.REPORTS_URL && env.REPORTS_KEY);
}

/** Store a report; true when Supabase took it. */
export async function storeReport(env: ReportStore, report: ReportInput, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!reportsConfigured(env)) return false;
  const key = env.REPORTS_KEY!;
  const res = await fetcher(`${env.REPORTS_URL!.replace(/\/+$/, '')}/rest/v1/rpc/submit_error_report`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: key,
      // A legacy anon key is a JWT and goes in Authorization too; a publishable key does not.
      ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      p_page: report.subject.page,
      p_kind: report.subject.kind,
      p_item: report.subject.item,
      p_locale: report.locale,
      p_message: report.message,
      p_email: report.email,
    }),
  });
  if (!res.ok) {
    // Visible in `npx wrangler tail`: PostgREST says why (a missing
    // function means the migration has not run; 401 a wrong key).
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    console.error(`error report not stored: Supabase answered ${res.status}`, detail);
  }
  return res.ok;
}
