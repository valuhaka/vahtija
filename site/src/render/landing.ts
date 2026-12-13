import { LOCALE_TAGS, getDictionary, type Locale } from '../i18n/index.ts';
import { html, raw } from './html.ts';
import { aboutPath, absolute, layout, levelPath, localePath, partiesPath, peoplePath, searchPath } from './layout.ts';
import { searchBox, type SearchData } from './search.ts';
import { landingExplorer, type HomeData } from './home.ts';

/**
 * What the front page needs beyond the dictionary: the search card's lists,
 * and the level pages' data for the figures under the fold. Optional, so the
 * page renders on its own.
 */
export type LandingData = SearchData & { home?: HomeData };

// Lucide's arrow-right (ISC).
const ARROW_ICON = raw(
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M13 6l6 6-6 6"/></svg>',
);

/**
 * The front page: one big search bar (src/render/search.ts) in the middle
 * of the window. Under the fold, with the level pages' data, a figure of
 * each level and a switch between them (landingExplorer in src/render/home.ts);
 * without it, a row of text links to the levels, parties, people and the open data. Above the bar the mascot asks the page's
 * question in a speech bubble.
 */
export function renderLanding(locale: Locale, data: LandingData = {}): string {
  const t = getDictionary(locale);
  const links = [
    { href: levelPath(locale, 'parliament'), title: t.levels.parliament.name },
    { href: levelPath(locale, 'county'), title: t.levels.county.name },
    { href: levelPath(locale, 'municipality'), title: t.levels.municipality.name },
    { href: partiesPath(locale), title: t.nav.parties },
    { href: peoplePath(locale), title: t.nav.people },
    { href: `${aboutPath(locale)}#open-data`, title: t.landing.getData },
  ];
  const explorer = data.home ? landingExplorer(locale, data.home) : null;
  // Slides the page to just below itself (src/client/landing.ts).
  const cue = html`<button type="button" class="scroll-cue" aria-label="${t.landing.scrollDown}" title="${t.landing.scrollDown}" data-scroll-cue>${raw(
    '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6"/></svg>',
  )}</button>`;
  // With the figures below, the search fills the first screen, the arrow at its foot.
  const body = html`<section class="page-head home-head${explorer ? ' home-screen' : ''}" aria-labelledby="hero-heading">
<div class="home-cta">
<img class="home-mascot" src="/assets/logo.svg" alt="" width="96" height="96">
<h1 id="hero-heading" class="home-bubble">${t.home.title}</h1>
</div>
${searchBox(locale, data)}
<a class="show-all-votes" href="${searchPath(locale)}">${t.search.showAllVotes}${ARROW_ICON}</a>
${explorer && cue}</section>
${
  explorer ??
  html`<p class="home-links">
${links.map((l) => html`<a href="${l.href}">${l.title}</a>\n`)}</p>`
}`;
  return layout({
    locale,
    title: t.home.title,
    body,
    section: 'home',
    pathFor: localePath,
    scripts: explorer ? ['search', 'landing', 'region-select', 'county-map'] : ['search'],
    description: t.seo.website,
    structuredData: [
      {
        '@type': 'WebSite',
        name: t.site.name,
        url: absolute(localePath(locale)),
        inLanguage: LOCALE_TAGS[locale],
        description: t.seo.website,
        // The front page's search box starts from ?q= (src/client/search.ts).
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${absolute(localePath(locale))}?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
    ],
  });
}
