/**
 * A shared search's link preview: /haku/?q=sote is a static file, the same
 * for every query, so its og:title would say only "Haku · Vahti". The
 * Worker runs first for the search page's addresses (wrangler.jsonc
 * run_worker_first, SEARCH_PREVIEW_PATHS) and, when the address has a
 * query, names the search in the page's title, og:title, twitter:title and
 * og:url ("Hakutulokset: sote · Vahti"), as the share box does
 * (src/render/share.ts). The picture stays the site's.
 */
import { LOCALES, getDictionary, type Locale } from './i18n/index.ts';
import { searchPath } from './render/layout.ts';

/** The search page in each language, as run_worker_first patterns. */
export const SEARCH_PREVIEW_PATHS: readonly string[] = LOCALES.map((l) => `${searchPath(l)}*`);

/** The language whose search page `pathname` is, or null. */
export function searchPageLocale(pathname: string): Locale | null {
  return LOCALES.find((l) => pathname === searchPath(l)) ?? null;
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The search page's HTML with the search named; unchanged without a query. */
export function withSearchTitle(page: string, locale: Locale, query: string, href: string): string {
  const q = query.trim().slice(0, 200);
  if (!q) return page;
  const t = getDictionary(locale);
  const title = attr(`${t.searchPage.resultsOf.replace('{q}', q)} · ${t.site.name}`);
  return page
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(/(<meta property="og:title" content=")[^"]*"/, `$1${title}"`)
    .replace(/(<meta name="twitter:title" content=")[^"]*"/, `$1${title}"`)
    .replace(/(<meta property="og:url" content=")[^"]*"/, `$1${attr(href)}"`);
}
