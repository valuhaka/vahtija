import {
  DATA_IN_FINNISH,
  DATA_NOT_TRANSLATED,
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_NAMES,
  LOCALE_TAGS,
  PAGE_IN_FINNISH,
  dataLocale,
  getDictionary,
  hasData,
  type Locale,
} from '../i18n/index.ts';
import { LEVELS, LANDING_LEVELS, LEVEL_SEGMENT, OLD_LEVEL_SEGMENT, type Level } from '../levels.ts';
import type { Party } from '../db/types.ts';
import { INDEPENDENTS } from '../party-colours.ts';

/**
 * URL segments of the pages other than the levels and regions, in Finnish and
 * the same in every language (/kokoukset/12/, /sv/kokoukset/12/), like the
 * level segments in src/levels.ts.
 */
export const SEGMENT = {
  meetings: 'kokoukset',
  people: 'edustajat',
  parties: 'puolueet',
  about: 'tietoa',
  search: 'haku',
} as const;

/**
 * The segment of a vote's own page, /aanestykset/<uuid>/. Kept apart from
 * SEGMENT because it never had an older name to redirect from: a vote's
 * address is its uuid (pipeline/votes.py, vote_uuid) and stays the same
 * whatever else on the site changes.
 */
export const VOTE_SEGMENT = 'aanestykset';
/** The segment before a vote's address for its embed page, /upota/aanestykset/<uuid>/ (src/render/share.ts). */
export const EMBED_SEGMENT = 'upota';
/**
 * The segment of a place's page (a wellbeing services county or a
 * municipality), /alueet/<uuid>/<slug>/. Places had their slug at the top
 * (/tampere/); dist/_redirects sends those on (placeRedirects).
 */
export const PLACE_SEGMENT = 'alueet';

/**
 * The English segments these pages had before. Links to them are shared, so
 * scripts/build.ts redirects them (dist/_redirects) and so does the Worker.
 */
export const OLD_SEGMENT: Record<keyof typeof SEGMENT, string> = {
  meetings: 'meetings',
  people: 'person',
  parties: 'party',
  about: 'about',
  search: 'search',
};
import { html, raw, type SafeHtml } from './html.ts';
import { VERSION } from '../version.ts';
import { SITE_ORIGIN } from '../origin.ts';
import { REPORT_SEGMENT, reportFormPath, reportHref, reportSubjectOf } from '../report.ts';
import { reportFlag } from './report-flag.ts';
import { meetingSlug, organisationUuid, partyUuid, voteSlug, type MeetingKey, type VoteKey } from '../ids.ts';

/** A page's address segments after its kind: /<uuid>/<slug>/ (src/ids.ts). */
function idSegments(uuid: string, slug: string): string {
  return `${uuid}/${slug}/`;
}

/** Where a page's file goes, relative to dist/, from its address. */
function fileOf(path: string): string {
  return `${path.slice(1)}index.html`;
}

/** URL path of a locale's root: Finnish at /, the others under /sv/ and /en/. */
export function localePath(locale: Locale): string {
  return locale === 'fi' ? '/' : `/${locale}/`;
}

/** Where the built file for a locale's page goes, relative to dist/. */
export function localeFile(locale: Locale): string {
  return locale === 'fi' ? 'index.html' : `${locale}/index.html`;
}

/** URL path of a meeting page in a locale, e.g. /kokoukset/<uuid>/tampere-kaupunginvaltuusto-2026-03-02/. */
export function meetingPath(locale: Locale, meeting: MeetingKey): string {
  return `${localePath(dataLocale(locale))}${SEGMENT.meetings}/${idSegments(meeting.uuid, meetingSlug(meeting))}`;
}

/** The meeting a vote or ballot row belongs to, for meetingPath. */
export function meetingOf(row: { meeting_uuid: string; organisation_slug: string; body_fi: string; held_on: string }): MeetingKey {
  return { uuid: row.meeting_uuid, organisation_slug: row.organisation_slug, body_fi: row.body_fi, held_on: row.held_on };
}

/** URL path of a vote's own page, e.g. /sv/aanestykset/7fb0bca1-ebfd-57c4-ab26-57e57a57c18e/talousarvio-2027/. */
export function votePath(locale: Locale, vote: VoteKey): string {
  return `${localePath(locale)}${VOTE_SEGMENT}/${idSegments(vote.uuid, voteSlug(vote))}`;
}

/** URL path of a vote's embed page, e.g. /upota/aanestykset/7fb0bca1-ebfd-57c4-ab26-57e57a57c18e/talousarvio-2027/. */
export function voteEmbedPath(locale: Locale, vote: VoteKey): string {
  return embedPathOf(votePath(locale, vote));
}

/** URL path of the search's embed page, e.g. /sv/upota/haku/?q=sote (src/render/search-embed.ts). */
export function searchEmbedPath(locale: Locale, query?: string): string {
  return `${localePath(locale)}${EMBED_SEGMENT}/${SEGMENT.search}/${query ? `?q=${encodeURIComponent(query)}` : ''}`;
}

/** Where the search's embed page goes, relative to dist/. */
export function searchEmbedFile(locale: Locale): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${EMBED_SEGMENT}/${SEGMENT.search}/index.html`;
}

/**
 * The embed page of a representative, a party or a council: the page's own
 * address with /upota/ before it, e.g. /upota/edustajat/sanna-marin/,
 * /upota/puolueet/kok/, /upota/tampere/ (src/render/embed.ts).
 */
export function embedPathOf(pagePath: string): string {
  const m = /^\/((?:sv|en)\/)?(.*)$/.exec(pagePath)!;
  return `/${m[1] ?? ''}${EMBED_SEGMENT}/${m[2]}`;
}

/** Where an embed page goes, relative to dist/: its address, without the leading /, and index.html. */
export function embedFileOf(pagePath: string): string {
  return `${embedPathOf(pagePath).slice(1)}index.html`;
}

/**
 * Where to link a vote: its own page when it has a uuid, else (a database
 * from before votes had one) the vote on its meeting page.
 */
export function voteHref(
  locale: Locale,
  vote: { uuid?: string | null; item_title?: string | null; question: string; id: number; meeting_uuid: string; organisation_slug: string; body_fi: string; held_on: string },
): string {
  return vote.uuid ? votePath(locale, { ...vote, uuid: vote.uuid }) : `${meetingPath(locale, meetingOf(vote))}#v${vote.id}`;
}

/** Where a meeting page goes, relative to dist/. */
export function meetingFile(locale: Locale, meeting: MeetingKey): string {
  return fileOf(meetingPath(locale, meeting));
}

/**
 * URL path of a place's page, e.g. /alueet/<uuid>/pirha/. Eduskunta's page
 * is its level page, /eduskunta/.
 */
export function regionPath(locale: Locale, slug: string): string {
  if (slug === LEVEL_SEGMENT.parliament) return levelPath(locale, 'parliament');
  return `${localePath(dataLocale(locale))}${PLACE_SEGMENT}/${idSegments(organisationUuid(slug), slug)}`;
}

/** Where a region page goes, relative to dist/. */
export function regionFile(locale: Locale, slug: string): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${PLACE_SEGMENT}/${organisationUuid(slug)}/${slug}/index.html`;
}

/**
 * dist/_redirects lines from the places' old addresses, /tampere/, to their
 * pages (/alueet/<uuid>/tampere/), with and without the slash. The old
 * embeds, /upota/tampere/, go through the Worker (src/worker.ts).
 */
export function placeRedirects(slugs: readonly string[]): string[] {
  return slugs
    .filter((slug) => slug !== LEVEL_SEGMENT.parliament)
    .flatMap((slug) => [`/${slug} ${regionPath('fi', slug)} 301`, `/${slug}/ ${regionPath('fi', slug)} 301`]);
}

/** URL path of a level page, e.g. /hyvinvointialueet/ or /sv/kunnat/. */
export function levelPath(locale: Locale, level: Level): string {
  // The counties and municipalities are tabs of the front page (/#kunnat), which every language has.
  if (LANDING_LEVELS.includes(level)) return `${localePath(locale)}#${LEVEL_SEGMENT[level]}`;
  return `${localePath(dataLocale(locale))}${LEVEL_SEGMENT[level]}/`;
}

/** Where a level page goes, relative to dist/. */
export function levelFile(locale: Locale, level: Level): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${LEVEL_SEGMENT[level]}/index.html`;
}

/** URL path of the representatives index, e.g. /sv/edustajat/. */
export function peoplePath(locale: Locale): string {
  return `${localePath(dataLocale(locale))}${SEGMENT.people}/`;
}

/** What a representative's address is made of. */
export interface PersonKey {
  uuid: string;
  slug: string;
}

/** URL path of a representative's page, e.g. /edustajat/<uuid>/petteri-orpo/. */
export function personPath(locale: Locale, person: PersonKey): string {
  return `${peoplePath(locale)}${idSegments(person.uuid, person.slug)}`;
}

/**
 * The whole dist/_redirects file: static rules first, then those with a
 * splat or a placeholder. Cloudflare takes 2,000 static rules but only 100
 * dynamic ones, and counts every rule after the first dynamic one as
 * dynamic too (a static rule there cannot be matched ahead of it), so the
 * order decides whether the file deploys. The two kinds never match the
 * same address here, so the order does not change where anything goes.
 */
export function redirectsFile(lines: readonly string[]): string {
  const dynamic = (line: string) => /[*:]/.test(line.split(/\s+/)[0] ?? '');
  const ordered = [...lines.filter((l) => !dynamic(l)), ...lines.filter(dynamic)];
  return `${ordered.join('\n')}\n`;
}

/** Where the representatives index (null) or a representative's page goes, relative to dist/. */
export function personFile(locale: Locale, person: PersonKey | null): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${SEGMENT.people}/${person === null ? '' : idSegments(person.uuid, person.slug)}index.html`;
}

/** URL path of the parties index, e.g. /sv/puolueet/. */
export function partiesPath(locale: Locale): string {
  return `${localePath(dataLocale(locale))}${SEGMENT.parties}/`;
}

/**
 * URL path of a party's page, e.g. /puolueet/kok/. A local list has no page
 * of its own: it links to the independents' page (party-colours.ts).
 */
export function partyPath(locale: Locale, party: string | Pick<Party, 'slug' | 'kind'>): string {
  const slug = typeof party === 'string' ? party : party.kind === 'local' ? INDEPENDENTS : party.slug;
  return `${partiesPath(locale)}${idSegments(partyUuid(slug), slug)}`;
}

/** Where the parties index (slug null) or a party's page goes, relative to dist/. */
export function partyFile(locale: Locale, slug: string | null): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${SEGMENT.parties}/${slug === null ? '' : idSegments(partyUuid(slug), slug)}index.html`;
}

/** URL path of the About page, e.g. /sv/tietoa/. */
export function aboutPath(locale: Locale): string {
  return `${localePath(locale)}${SEGMENT.about}/`;
}

/** URL path of the search page, e.g. /sv/haku/; with a query, /haku/?q=sote. In every language, like the front page. */
export function searchPath(locale: Locale, query?: string): string {
  return `${localePath(locale)}${SEGMENT.search}/${query ? `?q=${encodeURIComponent(query)}` : ''}`;
}

/**
 * The header search's list of pages, parties and representatives in a
 * language (src/site-index.ts), e.g. /assets/site-index/fi.json.
 */
export function siteIndexPath(locale: Locale): string {
  return `/assets/site-index/${locale}.json`;
}

/** Where the search page goes, relative to dist/. */
export function searchFile(locale: Locale): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${SEGMENT.search}/index.html`;
}

/** Where the About page goes, relative to dist/. */
export function aboutFile(locale: Locale): string {
  return `${locale === 'fi' ? '' : `${locale}/`}${SEGMENT.about}/index.html`;
}

/**
 * The old addresses' redirects, as dist/_redirects lines: each old level
 * segment to its level page, and each old page segment to the same address
 * under the new segment (/meetings/12/ to /kokoukset/12/; the browser keeps
 * a #fragment such as #v34 across the redirect). In every language.
 */
export function redirectRules(): string[] {
  return LOCALES.flatMap((locale) => {
    const p = localePath(locale);
    const levels = LEVELS.filter((l) => OLD_LEVEL_SEGMENT[l] !== LEVEL_SEGMENT[l]).flatMap((l) => [
      `${p}${OLD_LEVEL_SEGMENT[l]} ${levelPath(locale, l)} 301`,
      `${p}${OLD_LEVEL_SEGMENT[l]}/* ${levelPath(locale, l)} 301`,
    ]);
    // The counties' and municipalities' pages became tabs of the front page.
    const tabs = LANDING_LEVELS.flatMap((l) => [
      `${p}${LEVEL_SEGMENT[l]} ${levelPath(locale, l)} 301`,
      `${p}${LEVEL_SEGMENT[l]}/* ${levelPath(locale, l)} 301`,
    ]);
    const pages = (Object.keys(SEGMENT) as (keyof typeof SEGMENT)[]).flatMap((k) => [
      `${p}${OLD_SEGMENT[k]} ${p}${SEGMENT[k]}/ 301`,
      `${p}${OLD_SEGMENT[k]}/* ${p}${SEGMENT[k]}/:splat 301`,
    ]);
    return [...levels, ...tabs, ...pages];
  });
}

/**
 * Where an old address now lives, by the same rules as redirectRules, or
 * null for any other address. The Worker uses it for addresses that reach
 * it without a redirect, and `npm run serve` through the Worker.
 */
export function redirectOf(pathname: string): string | null {
  const m = /^\/(?:(sv|en)\/)?([a-z-]+)(?:\/(.*))?$/.exec(pathname);
  if (!m) return null;
  const locale = (m[1] ?? 'fi') as Locale;
  const p = localePath(locale);
  const level = LEVELS.find((l) => OLD_LEVEL_SEGMENT[l] !== LEVEL_SEGMENT[l] && OLD_LEVEL_SEGMENT[l] === m[2]);
  if (level) return levelPath(locale, level);
  const tab = LANDING_LEVELS.find((l) => LEVEL_SEGMENT[l] === m[2]);
  if (tab) return levelPath(locale, tab);
  const page = (Object.keys(SEGMENT) as (keyof typeof SEGMENT)[]).find((k) => OLD_SEGMENT[k] === m[2]);
  if (page) return `${p}${SEGMENT[page]}/${m[3] ?? ''}`;
  return null;
}

/**
 * Where a data page of a language without data pages (DATA_LOCALES) went:
 * the same page in Finnish, /sv/kokoukset/12/ to /kokoukset/12/, with
 * ?lang=sv so the page says why (src/client/language-note.ts). Null for any
 * other address, the language's front page and About included. The Worker
 * sends it as a temporary redirect, so the language can come back.
 */
export function pausedRedirectOf(pathname: string): string | null {
  const m = /^\/(sv|en)(\/.*)?$/.exec(pathname);
  if (!m || hasData(m[1] as Locale)) return null;
  const rest = m[2] ?? '/';
  const segment = rest.split('/')[1] ?? '';
  if (segment === '' || segment === SEGMENT.about || segment === OLD_SEGMENT.about || segment === SEGMENT.search || segment.endsWith('.html')) return null;
  // The counties and municipalities are tabs of the language's own front page (redirectOf).
  if (LANDING_LEVELS.some((l) => LEVEL_SEGMENT[l] === segment)) return null;
  return `${rest}?lang=${m[1]}`;
}

/** Path segments other pages use; a region slug must not be one of these. */
export const RESERVED_SEGMENTS: readonly string[] = [
  'api',
  'assets',
  'data',
  'pagefind',
  ...Object.values(SEGMENT),
  VOTE_SEGMENT,
  EMBED_SEGMENT,
  PLACE_SEGMENT,
  ...Object.values(OLD_SEGMENT),
  ...LOCALES,
  ...Object.values(LEVEL_SEGMENT),
  ...Object.values(OLD_LEVEL_SEGMENT),
  REPORT_SEGMENT,
];

/** One step of the breadcrumb trail; the last one is the current page and is not linked. */
export interface Crumb {
  href: string;
  label: string;
}

/** Which main menu entry a page belongs to. */
export type Section = 'home' | Level | 'people' | 'parties' | 'about' | 'search';

export interface LayoutProps {
  locale: Locale;
  title: string;
  body: SafeHtml;
  /** Compiled browser modules from src/client, by file name without extension. */
  scripts?: readonly string[];
  /** This page's path in any locale, for the language switcher; defaults to the home page. */
  pathFor?: (locale: Locale) => string;
  /**
   * The trail above the page content, without the front page (it is added).
   * The last crumb is the page itself. Leave it out on the front page.
   */
  breadcrumbs?: readonly Crumb[];
  /**
   * A line that takes the breadcrumbs' place (a vote or meeting page: its
   * organisation, meeting and date, linked). The breadcrumbs then go only to
   * search engines, and "Report an error" is left to the page, which puts it
   * at its end.
   */
  context?: SafeHtml | null;
  /** The menu entry to mark as current; by default worked out from the page's path. */
  section?: Section;
  /** The page's own summary for search engines and link previews; by default the site's tagline. */
  description?: string;
  /** Keep the page out of search engines (the 404 page). */
  noindex?: boolean;
  /** schema.org objects describing the page, written as JSON-LD; breadcrumbs add their own. */
  structuredData?: readonly Record<string, unknown>[];
  /** One line under the header, e.g. what data a level page has (src/render/home.ts coverageBanner). */
  banner?: string | null;
  /**
   * A content page (src/render/content-page.ts): no breadcrumbs or report
   * box on top; the page ends in its own share and report buttons.
   * 'wide' also widens the column for two columns of tables.
   */
  content?: 'narrow' | 'wide';
}

/** An absolute address on the site. */
export const absolute = (path: string): string => `${SITE_ORIGIN}${path}`;

/**
 * schema.org JSON-LD, with '<' escaped so no string in it can end the
 * script element.
 */
function jsonLd(data: Record<string, unknown>): SafeHtml {
  return raw(`<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data }).replace(/</g, '\\u003c')}</script>\n`);
}

/** The breadcrumb trail as a schema.org BreadcrumbList; the last crumb is the page itself. */
function breadcrumbData(locale: Locale, crumbs: readonly Crumb[], self: string): Record<string, unknown> {
  const all = [{ href: localePath(locale), label: getDictionary(locale).nav.home }, ...crumbs];
  return {
    '@type': 'BreadcrumbList',
    itemListElement: all.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.label,
      item: absolute(i === all.length - 1 ? self : c.href),
    })),
  };
}

/**
 * Applies the saved or system theme before the first paint, so night mode
 * does not flash white, and marks the page as having JavaScript (the `js`
 * class), so what scripts fold is folded from the start. The toggle button is wired by src/client/theme.ts.
 */
export const THEME_BOOT = raw(`<script>
document.documentElement.classList.add('js');
try {
  var t = localStorage.getItem('vahti-theme');
  if (t === 'night' || (t === null && matchMedia('(prefers-color-scheme: dark)').matches))
    document.documentElement.classList.add('night-mode');
} catch (e) {}
</script>`);

/** The source code, linked from the footer and the About page. */
export const REPOSITORY = 'https://github.com/valuhaka/vahti';

/** Where the site is served: [tool.vahti] site in pyproject.toml (src/origin.ts). */
export { SITE_ORIGIN };

/**
 * Strict-Transport-Security, a year: a browser that has had one https page
 * asks for https itself from then on. Sent as dist/_headers for the static
 * files (scripts/build.ts) and by the Worker for its pages (src/worker.ts).
 */
export const HSTS = 'max-age=31536000';

/**
 * The link preview image: 1200×630, the mascot and two of the levels' figures
 * with the mascot (Eduskunta's hall and the municipalities). They carry no
 * words, so every language shares it. Kept small (well under WhatsApp's
 * ~300 KB) in static/og/; see the site README for how to make it again.
 */
export const PREVIEW_IMAGE = `${SITE_ORIGIN}/assets/og/levels.png`;

/** Open Graph locales (language_TERRITORY). */
const OG_LOCALES: Record<Locale, string> = { fi: 'fi_FI', sv: 'sv_FI', en: 'en_GB' };

/**
 * Open Graph and Twitter card tags, so a shared link shows the page's title,
 * the site's tagline and a picture of the mascot and the levels.
 */
function socialMeta(locale: Locale, title: string, path: string, description: string): SafeHtml {
  const t = getDictionary(locale).site;
  const image = PREVIEW_IMAGE;
  return html`<meta property="og:type" content="website">
<meta property="og:site_name" content="${t.name}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${SITE_ORIGIN}${path}">
<meta property="og:locale" content="${OG_LOCALES[locale]}">
${LOCALES.filter((l) => l !== locale).map((l) => html`<meta property="og:locale:alternate" content="${OG_LOCALES[l]}">\n`)}<meta property="og:image" content="${image}">
<meta property="og:image:secure_url" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${t.previewAlt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="${t.previewAlt}">`;
}

/** The GitHub mark (Octicons mark-github, MIT), drawn in the text colour. */
const GITHUB_MARK = raw(
  '<svg class="github-mark" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>',
);

/**
 * The day / night toggle's two icons (after Lucide's moon and sun, ISC): the
 * moon shows by day and switches to night, the sun by night. Which one shows
 * follows the night-mode class in CSS, so it is right before scripts run.
 */
const THEME_ICONS = raw(
  '<svg class="icon-moon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>' +
    '<svg class="icon-sun" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></g></svg>',
);

/** The site search's icon, a magnifying glass (after Lucide's search, ISC). */
export const MAGNIFIER_ICON = raw(
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></g></svg>',
);

/**
 * The header's search: a magnifying glass that links to the search page,
 * and with JavaScript opens a box under the header that finds pages,
 * parties and representatives as you type (src/client/site-search.ts).
 * What that script needs to say is in the link's data attributes.
 */
function siteSearch(locale: Locale): SafeHtml {
  const t = getDictionary(locale);
  return html`<a class="icon-btn site-search-open" href="${searchPath(locale)}" aria-label="${t.nav.search}" title="${t.nav.search}" aria-haspopup="dialog" data-site-search="${siteIndexPath(locale)}" data-votes="${localePath(locale)}" data-placeholder="${t.siteSearch.placeholder}" data-all-votes="${t.siteSearch.allVotes}" data-none="${t.siteSearch.none}">${MAGNIFIER_ICON}</a>`;
}

/** The phone menu's icons (Lucide's menu and x, ISC): three lines, a cross while open. */
const MENU_ICONS = raw(
  '<svg class="icon-menu" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16"/></svg>' +
    '<svg class="icon-close" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" d="M18 6 6 18M6 6l12 12"/></svg>',
);

/** The language menu's icon (Lucide's globe, ISC). */
const GLOBE_ICON = raw(
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/></g></svg>',
);

interface PageLanguage {
  locale: Locale;
  /** This page's address in the language. */
  path: string;
  /** False when the language has no such page (a data page, DATA_LOCALES). */
  available: boolean;
}

/**
 * The language menu: a globe that opens a list of the languages. One that
 * has no data pages has a line under it, in its own language, saying the
 * data is not translated; on a data page it is greyed out and not a link.
 * A <details>, so it opens without JavaScript; src/client/menu.ts closes it
 * on Escape or a click outside.
 */
function languageMenu(locale: Locale, languages: readonly PageLanguage[]): SafeHtml {
  const t = getDictionary(locale).nav;
  return html`<details class="lang-menu">
<summary class="icon-btn" aria-label="${t.language}" title="${t.language}">${GLOBE_ICON}</summary>
<ul>
${languages.map(({ locale: l, path, available }) => {
  const label = html`<span class="lang-code" aria-hidden="true">${l.toUpperCase()}</span><span class="sr-only">${LOCALE_NAMES[l]}</span>${
    hasData(l) ? '' : html`<span class="lang-note">${DATA_NOT_TRANSLATED[l]}</span>`
  }`;
  return available
    ? html`<li><a href="${path}" lang="${l}" hreflang="${l}"${l === locale ? raw(' aria-current="page"') : ''}>${label}</a></li>\n`
    : html`<li><span class="lang-off" lang="${l}" aria-disabled="true">${label}</span></li>\n`;
})}</ul>
</details>`;
}

/**
 * The pages every language has, by their first path segment ('' the front
 * page): a Finnish data page read by a Swedish or English visitor points its
 * links to these at the visitor's language (src/client/language-note.ts).
 */
const OWN_PAGES: readonly string[] = ['', SEGMENT.about, SEGMENT.search, REPORT_SEGMENT];

/**
 * The banners under the header about languages without data pages: shown
 * on such a language's front page, and on a Finnish data page hidden, one
 * per language, for src/client/language-note.ts to show to a visitor who
 * came from that language.
 */
function pageNotes(locale: Locale, self: string, languages: readonly PageLanguage[]): SafeHtml {
  if (!hasData(locale) && self === localePath(locale)) {
    return html`<div class="lang-banner" lang="${locale}"><div class="container"><p>${DATA_IN_FINNISH[locale]}</p></div></div>\n`;
  }
  return html`${languages
    .filter((l) => !l.available)
    .map(
      ({ locale: l }) =>
        html`<div class="lang-banner" lang="${l}" data-lang-note="${l}" data-lang-pages="${OWN_PAGES.join(' ')}" hidden><div class="container"><p>${PAGE_IN_FINNISH[l].text} <a href="${localePath(l)}">${PAGE_IN_FINNISH[l].back}</a></p></div></div>\n`,
    )}`;
}

/** The menu entry a page path belongs to, when the caller does not say. */
function sectionOf(locale: Locale, path: string): Section | null {
  if (path === localePath(locale)) return 'home';
  if (path.startsWith(peoplePath(locale))) return 'people';
  if (path.startsWith(partiesPath(locale))) return 'parties';
  if (path.startsWith(aboutPath(locale))) return 'about';
  return LEVELS.find((l) => path === levelPath(locale, l)) ?? null;
}

function breadcrumbTrail(locale: Locale, crumbs: readonly Crumb[]): SafeHtml {
  const t = getDictionary(locale).nav;
  const all = [{ href: localePath(locale), label: t.home }, ...crumbs];
  return html`<nav class="breadcrumbs" aria-label="${t.breadcrumbs}">
<ol>
${all.map((c, i) =>
  i === all.length - 1
    ? html`<li><span aria-current="page">${c.label}</span></li>\n`
    : html`<li><a href="${c.href}">${c.label}</a></li>\n`,
)}</ol>
</nav>`;
}

export function layout({
  locale,
  title,
  body,
  scripts = [],
  pathFor = localePath,
  breadcrumbs = [],
  context = null,
  section,
  description,
  noindex = false,
  structuredData = [],
  banner = null,
  content,
}: LayoutProps): string {
  const t = getDictionary(locale);
  const summary = description ?? t.site.tagline;
  const self = pathFor(locale);
  // A region's page has "Report an error" at its end, beside its share box (src/render/home.ts).
  const subject = reportSubjectOf(self);
  const reportable = subject !== null && subject.kind !== 'region';
  const data = [...structuredData, ...(breadcrumbs.length > 0 ? [breadcrumbData(locale, breadcrumbs, self)] : [])];
  // Every drop-down can be typed into (src/client/combo-select.ts); last, after the scripts that set them.
  const languages = LOCALES.map((l) => ({ locale: l, path: pathFor(l), available: l === locale || pathFor(l) !== self }));
  const allScripts = ['theme', 'menu', 'language-note', 'site-search', ...scripts, ...(/<select|<datalist/.test(body.__html) ? ['combo-select'] : [])];
  const current = section ?? sectionOf(locale, pathFor(locale));
  const page = html`<!doctype html>
<html lang="${LOCALE_TAGS[locale]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${summary}">
<title>${title} · ${t.site.name}</title>
${noindex ? html`<meta name="robots" content="noindex">\n` : html`<link rel="canonical" href="${absolute(self)}">\n`}${socialMeta(locale, `${title} · ${t.site.name}`, self, summary)}
${THEME_BOOT}
<link rel="preload" href="/assets/fonts/source-sans-3-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/style.css">
<link rel="icon" href="/assets/logo.svg" type="image/svg+xml">
${languages.filter((l) => l.available).map((l) => html`<link rel="alternate" hreflang="${l.locale}" href="${absolute(l.path)}">\n`)}<link rel="alternate" hreflang="x-default" href="${absolute(pathFor(DEFAULT_LOCALE))}">
${data.map(jsonLd)}${allScripts.map(
    (s) => html`<script type="module" src="/assets/${s}.js"></script>\n`,
  )}</head>
<body${content === 'wide' ? raw(' class="wide"') : ''}>
<a class="skip" href="#main">${t.nav.skipToContent}</a>
<header class="site-header">
<div class="container">
<button type="button" class="icon-btn menu-toggle" hidden aria-expanded="false" aria-controls="site-menu" aria-label="${t.nav.menu}" title="${t.nav.menu}">${MENU_ICONS}</button>
<a class="brand" href="${localePath(locale)}"><img class="brand-logo" src="/assets/logo.svg" alt="" width="40" height="40"><span class="brand-name">${t.site.name}</span></a>
<div class="site-menu" id="site-menu">
<nav class="main-nav" aria-label="${t.nav.main}">
<ul>
<li><a href="${aboutPath(locale)}"${current === 'about' ? raw(' aria-current="page"') : ''}>${t.nav.about}</a></li>
</ul>
</nav>
<div class="header-tools">
${languageMenu(locale, languages)}
<button type="button" id="theme-toggle" class="icon-btn" hidden aria-label="${t.theme.toDark}" title="${t.theme.toDark}" data-to-dark="${t.theme.toDark}" data-to-light="${
    t.theme.toLight
  }">${THEME_ICONS}</button>
</div>
</div>
${siteSearch(locale)}
</div>
</header>
${pageNotes(locale, self, languages)}${
    banner && html`<div class="lang-banner data-banner" role="note"><div class="container"><p>${banner}</p></div></div>\n`
  }<main id="main"${content ? raw(' class="content-page"') : ''}>
${
  // The breadcrumbs, and "Report an error" in the top right corner of a
  // meeting page (src/report.ts). A content page has neither on top.
  context
    ? html`<div class="crumb-bar with-context"><p class="page-context">${context}</p>${!content && reportable && reportFlag(locale, reportHref(locale, self))}</div>`
    : !content &&
      (breadcrumbs.length > 0 || reportable) &&
      html`<div class="crumb-bar">${breadcrumbs.length > 0 && breadcrumbTrail(locale, breadcrumbs)}${reportable && reportFlag(locale, reportHref(locale, self))}</div>`
}
${body}
</main>
<footer class="site-footer">
<div class="container">
<p>${t.footer.openData} <a href="${aboutPath(locale)}">${t.footer.readMore}</a></p>
<div class="footer-end">
<a class="repo-link" href="${REPOSITORY}" target="_blank" rel="external" aria-label="${t.footer.repository}: valuhaka/vahti">valuhaka/vahti ${GITHUB_MARK}</a>
${VERSION && html`<a class="site-version" href="${REPOSITORY}/releases/tag/v${VERSION}" target="_blank" rel="external" title="${t.footer.version} ${VERSION}">v${VERSION}</a>`}
</div>
</div>
</footer>
</body>
</html>
`;
  return page.__html;
}
