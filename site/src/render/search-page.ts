/**
 * The search page, /haku/?q=…: where Enter in the header's search leads.
 * The query box on top, with the share and report buttons in the top right
 * corner (the share box shares, cites, embeds and downloads the search as
 * it stands, src/render/share.ts); the filters in a sidebar on the left (on a phone folded behind a
 * button beside the box); and the results on the right: the pages,
 * parties and representatives that match, then the votes, searched as on
 * the front page's search card (src/client/vote-search.ts).
 *
 * The filters only add to the query (party, its majority's side, level,
 * place, years), as the card's helper bar does, so the page searches the
 * same way; src/client/search-page.ts keeps them and the query in the
 * address (?q=&party=&side=&level=&place=&from=&to=). Every drop-down's
 * default choice is its ghost text (src/client/combo-select.ts).
 *
 * Built in every language, like the front page.
 */
import { otherNames } from '../aliases.ts';
import { getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import { LEVELS, levelOf } from '../levels.ts';
import { FLAG_ICON } from './content-page.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { MAGNIFIER_ICON, PREVIEW_IMAGE, SITE_ORIGIN, aboutPath, absolute, layout, searchEmbedPath, searchPath } from './layout.ts';
import { partyAbbreviation, partyName } from './person.ts';
import { orderedParties, searchStrings, voteResults, type SearchData } from './search.ts';
import { SEARCH_EMBED_HEIGHT } from './search-embed.ts';
import { searchCitations, shareBox } from './share.ts';
import { reportFormPath } from '../report.ts';

/** Lucide's sliders-horizontal (ISC): the filters' button on a phone. */
const FILTER_ICON = raw(
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/></g></svg>',
);

/** The side filter's values: the words search-query.ts reads after puolue:<party>=. */
const SIDES = [
  ['jaa', 'partyYes'],
  ['ei', 'partyNo'],
  ['hajaantui', 'partySplit'],
] as const;

export function renderSearchPage(locale: Locale, data: SearchData = {}): string {
  const t = getDictionary(locale);
  const p = t.searchPage;
  const s = t.search;
  const path = searchPath(locale);
  const parties = orderedParties(data.parties ?? [], data.mps);
  const regions = data.regions ?? [];
  const years = [...(data.years ?? [])].reverse();
  const select = (name: string, ghost: string, options: SafeHtml) =>
    html`<select name="${name}" form="search-form" aria-label="${ghost}">
<option value="">${ghost}</option>
${options}</select>`;

  // Beside the party, so short: Jaa, Ei, Hajaantui.
  const upper = (w: string) => w.charAt(0).toLocaleUpperCase(locale) + w.slice(1);
  const sideLabel = { jaa: t.votes.yes, ei: t.votes.no, hajaantui: upper(s.split) };
  const filters = html`<aside class="search-filters" id="search-filters" aria-label="${p.filters}">
<div class="search-party">
${select(
  'party',
  p.allParties,
  html`${parties.map((party) => {
    // The abbreviation (KOK), with the name to type (Kokoomus) as an alias.
    const abbr = partyAbbreviation(party, locale);
    const name = partyName(party, locale);
    return html`<option value="${party.slug}"${name !== abbr && html` data-aliases="${name}"`}>${abbr}</option>\n`;
  })}`,
)}
<div class="search-side" data-search-side>
${select('side', p.anySide, html`${SIDES.map(([value, key]) => html`<option value="${value}" data-aliases="${s.fields[key]}">${sideLabel[value]}</option>\n`)}`)}
</div>
</div>
<div class="search-level">
${select('level', p.allLevels, html`${LEVELS.map((l) => html`<option value="${l}">${t.levels[l].name}</option>\n`)}`)}
</div>
<div class="search-place">
${select(
  'place',
  p.allPlaces,
  html`${LEVELS.map((level) => {
    const inLevel = regions.filter((r) => levelOf(r.kind) === level);
    return (
      inLevel.length > 0 &&
      html`<optgroup label="${t.levels[level].name}">
${inLevel.map((r) => {
  const name = localisedName(r, locale);
  const aliases = otherNames(r, name);
  return html`<option value="${r.slug}"${aliases.length > 0 && html` data-aliases="${aliases.join('|')}"`}>${name}</option>\n`;
})}</optgroup>
`
    );
  })}`,
)}
</div>
<div class="search-years">
${select('from', p.from, html`${years.map((y) => html`<option>${y}</option>\n`)}`)}
<span aria-hidden="true">–</span>
${select('to', p.to, html`${years.map((y) => html`<option>${y}</option>\n`)}`)}
</div>
<button type="button" class="link-btn search-reset" hidden data-search-reset>${p.reset}</button>
</aside>`;

  const body = html`<h1 class="sr-only">${p.title}</h1>
<div class="search-page-top">
<form class="search-page-form" id="search-form" role="search" action="${path}" method="get">
<button type="button" class="icon-btn search-filters-toggle" hidden aria-controls="search-filters" aria-expanded="false" aria-label="${p.filters}" title="${p.filters}" data-filters-toggle>${FILTER_ICON}<span class="filter-count" hidden data-filter-count></span></button>
<label class="search-page-box">${MAGNIFIER_ICON}<input type="search" name="q" placeholder="${s.placeholder}" aria-label="${s.label}" autocomplete="off" enterkeyhint="search" data-search-input></label>
</form>
<div class="search-page-tools">
${shareBox(locale, {
  url: absolute(path),
  title: `${p.results} · ${t.site.name}`,
  heading: p.shareHeading,
  // The site's own copy of the picture, so the box shows it on any host.
  preview: PREVIEW_IMAGE.slice(SITE_ORIGIN.length),
  live: { of: p.resultsOf, none: p.results, suffix: ` · ${t.site.name}` },
  citations: searchCitations(locale, absolute(path), new Date().toISOString().slice(0, 10)),
  citeFile: 'vahti-search',
  liveEmbed: { url: absolute(searchEmbedPath(locale)), height: SEARCH_EMBED_HEIGHT },
  downloads: [
    {
      label: p.results,
      links: [
        { label: 'CSV', action: 'csv' },
        { label: 'JSON', action: 'json' },
      ],
    },
    { label: t.share.all, links: [{ label: t.share.openData, href: `${aboutPath(locale)}#data` }] },
  ],
})}
<a class="icon-btn report-icon" href="${reportFormPath(locale)}" rel="nofollow" aria-label="${t.report.link}" title="${t.report.link}">${FLAG_ICON}</a>
</div>
</div>
<div class="search-page-layout">
${filters}
<div class="search-page-results" data-search-page data-csv-header="${p.csvHeader}">
<ul class="site-hits" hidden data-site-hits></ul>
${voteResults(locale, { pager: true })}
</div>
</div>
${searchStrings(locale, data)}`;

  return layout({
    locale,
    title: p.title,
    body,
    section: 'search',
    pathFor: (l) => searchPath(l),
    scripts: ['search-page', 'share'],
    description: p.description,
    content: 'wide',
  });
}
