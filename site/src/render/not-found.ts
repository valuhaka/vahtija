import { getDictionary, type Locale } from '../i18n/index.ts';
import { html, raw } from './html.ts';
import { MAGNIFIER_ICON, layout, localePath, searchPath } from './layout.ts';

/** Where a locale's 404 page goes, relative to dist/. Cloudflare serves the nearest 404.html. */
export function notFoundFile(locale: Locale): string {
  return locale === 'fi' ? '404.html' : `${locale}/404.html`;
}

/** A house (after Lucide's house, ISC). */
const HOME_ICON = raw(
  '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/></g></svg>',
);

/**
 * The page served for any address that has no page: two buttons, home and
 * a search for what the address asked for (/gibberish searches
 * "gibberish"); src/client/not-found.ts puts the address in the search.
 */
export function renderNotFound(locale: Locale): string {
  const t = getDictionary(locale);
  const body = html`<h1>${t.notFound.title}</h1>
<p>${t.notFound.text}</p>
<p class="not-found-actions">
<a class="not-found-button" href="${localePath(locale)}" aria-label="${t.notFound.home}" title="${t.notFound.home}">${HOME_ICON}</a>
<a class="not-found-button" href="${searchPath(locale)}" data-search="${searchPath(locale)}" data-prefix="${localePath(locale)}" aria-label="${t.nav.search}" title="${t.nav.search}">${MAGNIFIER_ICON}</a>
</p>`;
  return layout({ locale, title: t.notFound.title, body, noindex: true, scripts: ['not-found'] });
}
