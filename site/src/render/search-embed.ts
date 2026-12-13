/**
 * The search's embed page, /upota/haku/?q=… (src/render/share.ts): the
 * votes a search finds, as a small card for another site's iframe, every
 * link opening on Vahti. The query is the whole query, filters included
 * (puolue:kok taso:eduskunta …), as the search page's share box writes it;
 * src/client/search-embed.ts runs it as the search page does. Kept out of
 * search engines; its canonical address is the search page.
 */
import { LOCALE_TAGS, getDictionary, type Locale } from '../i18n/index.ts';
import { html } from './html.ts';
import { THEME_BOOT, searchPath } from './layout.ts';
import { searchStrings, voteResults, type SearchData } from './search.ts';

/** The iframe's height in the embed code: the head, about five results and the foot. */
export const SEARCH_EMBED_HEIGHT = 480;

export function renderSearchEmbed(locale: Locale, data: SearchData = {}): string {
  const t = getDictionary(locale);
  const p = t.searchPage;
  const page = searchPath(locale);
  return html`<!doctype html>
<html lang="${LOCALE_TAGS[locale]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${p.results} · ${t.site.name}</title>
<link rel="canonical" href="${page}">
${THEME_BOOT}
<link rel="stylesheet" href="/assets/style.css">
<base target="_blank">
<script type="module" src="/assets/search-embed.js"></script>
</head>
<body class="embed">
<article class="embed-card search-embed" data-search-embed data-results="${p.results}" data-results-of="${p.resultsOf}">
<p class="embed-where">${t.site.name}</p>
<p class="embed-title"><a href="${page}" data-embed-query>${p.results}</a></p>
<div data-search-page>
${voteResults(locale)}
</div>
<p class="embed-foot"><span data-embed-count data-hits="${t.search.hits}"></span><a href="${page}" data-embed-link>${p.embedLink}</a></p>
</article>
${searchStrings(locale, data)}
</body>
</html>
`.__html;
}
