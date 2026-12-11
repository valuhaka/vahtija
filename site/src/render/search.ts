/**
 * Search on the front page (src/render/landing.ts): one big search bar.
 * Clicking it opens the search card over the page, with the query box on
 * top, a helper bar under it that adds a field, a term and an operator to
 * the query (field menu, term box, AND / OR / NOT), and under that the
 * reader's earlier searches or, once there is a query, the results as a
 * sortable vote table. src/client/search.ts runs it against the Pagefind
 * index the build writes (src/search.ts); src/client/search-query.ts reads
 * the query.
 *
 * The bar is a plain form, so /?q=… links work; the card opens on such a
 * link. The card's query box is a form too, to the search page (/haku/):
 * on a phone Enter goes there, elsewhere the card keeps the search. The card and its script need JavaScript; without it the bar submits
 * to the front page and nothing more happens.
 */
import { fold } from '../client/fold.ts';
import { regionNames } from '../aliases.ts';
import type { Party, Region } from '../db/index.ts';
import { LOCALE_TAGS, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import { levelOf } from '../levels.ts';
import { PARTY_ORDER, partyColour } from '../party-colours.ts';
import { SEARCH_DIR } from '../search.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { localePath, searchPath } from './layout.ts';
import { partyAbbreviation, partyName } from './person.ts';

/** JSON for a <script type="application/json">: "<" escaped so no string can close the element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** A link that opens a search on the front page, e.g. /sv/?q=ukraina. */
export function searchHref(locale: Locale, query: string): string {
  return `${localePath(locale)}?q=${encodeURIComponent(query)}`;
}

/** Dark text on a light party colour: by its relative luminance. */
export function isLight(colour: string): boolean {
  const m = colour.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => {
    const c = parseInt(h!, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.4;
}

/** What the search needs beyond the dictionary; all optional, so the page renders on its own. */
export interface SearchData {
  parties?: readonly Party[];
  /** Regions that have votes, for paikka: and its suggestions. */
  regions?: readonly Region[];
  /** Years that have votes, oldest first. */
  years?: readonly string[];
}

/** The fields of the helper bar's menu: what each adds to the query. */
const FIELDS = [
  ['', 'all'],
  ['asia', 'title'],
  ['puolue=jaa', 'partyYes'],
  ['puolue=ei', 'partyNo'],
  ['puolue=hajaantui', 'partySplit'],
  ['vuosi', 'year'],
  ['ennen', 'before'],
  ['jälkeen', 'after'],
  ['taso', 'level'],
  ['paikka', 'place'],
] as const;

/** The search bar and the card it opens, with the strings and lists src/client/search.ts needs. */
/**
 * Searches the front page offers when the reader can't think of one: its bar
 * types them out as a placeholder, and its dice button runs one at random.
 * The votes are in Finnish, so the examples are too, in every language.
 * Each is checked to find votes.
 */
export const SEARCH_EXAMPLES = [
  'Pohjois-Atlantin liitto',
  'päivystys',
  'ilmasto-ohjelma',
  'talousarvio',
  'veroprosentti',
];

export function searchBox(locale: Locale, data: SearchData = {}): SafeHtml {
  const t = getDictionary(locale);
  const s = t.search;
  const close = raw(
    `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/></svg>`,
  );
  const magnifier = raw(
    `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></g></svg>`,
  );

  const dice = raw(
    `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><rect x="4" y="4" width="16" height="16" rx="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><g fill="currentColor"><circle cx="8.5" cy="8.5" r="1.4"/><circle cx="15.5" cy="8.5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="8.5" cy="15.5" r="1.4"/><circle cx="15.5" cy="15.5" r="1.4"/></g></svg>`,
  );

  return html`<form class="search-bar" role="search" action="${localePath(locale)}" method="get" data-search-bar data-examples="${JSON.stringify(SEARCH_EXAMPLES)}">
${magnifier}<input type="search" name="q" placeholder="${s.placeholder}" aria-label="${s.label}" autocomplete="off" enterkeyhint="search" aria-haspopup="dialog">
<button type="button" class="search-dice" aria-label="${t.landing.example}" title="${t.landing.example}" data-search-dice>${dice}</button>
</form>
<dialog class="search-card" aria-label="${s.label}" data-search-card>
<div class="search-card-head">
<form class="search-row" role="search" action="${searchPath(locale)}" method="get" data-search-form>
<input class="search-query" type="search" name="q" placeholder="${s.placeholder}" aria-label="${s.label}" autocomplete="off" enterkeyhint="search" data-search-query>
<button type="button" class="icon-btn" aria-label="${s.close}" title="${s.close}" data-search-close>${close}</button>
</form>
<form class="search-row search-builder" data-search-builder>
<select name="field" aria-label="${s.field}">
${FIELDS.map(([value, key]) => html`<option value="${value}">${s.fields[key]}</option>\n`)}</select>
<input type="text" name="term" aria-label="${s.term}" autocomplete="off" list="search-suggest">
<datalist id="search-suggest"></datalist>
<select name="op" aria-label="${s.operator}">
<option>AND</option>
<option>OR</option>
<option>NOT</option>
</select>
<button type="submit" class="search-add">${s.add}</button>
</form>
</div>
<div class="search-card-body">
${voteResults(locale)}
</div>
</dialog>
${searchStrings(locale, data)}
`;
}

/** The parties in the site's usual order (src/party-colours.ts PARTY_ORDER), then by name. */
export function orderedParties(parties: readonly Party[]): Party[] {
  const order = (slug: string) => {
    const i = PARTY_ORDER.indexOf(slug);
    return i < 0 ? PARTY_ORDER.length : i;
  };
  return [...parties].sort((a, b) => order(a.slug) - order(b.slug) || a.name_fi.localeCompare(b.name_fi, 'fi'));
}

/** What src/client/vote-search.ts needs to search and draw results in this language, as JSON in the page. */
export function searchStrings(locale: Locale, data: SearchData = {}): SafeHtml {
  const t = getDictionary(locale);
  const s = t.search;
  const parties = orderedParties(data.parties ?? []);
  const strings = {
    locale,
    tag: LOCALE_TAGS[locale],
    prefix: localePath(locale),
    bundle: `/${SEARCH_DIR}/`,
    yes: t.votes.yes,
    no: t.votes.no,
    split: s.split,
    absent: s.absent,
    review: t.votes.needsReview,
    none: s.none,
    unavailable: s.unavailable,
    parties: parties.map((p) => {
      const colour = partyColour(p);
      return {
        slug: p.slug,
        abbr: partyAbbreviation(p, locale),
        name: partyName(p, locale),
        colour,
        light: isLight(colour),
        // Every way to name it in a query, folded: puolue:kesk, puolue:keskusta, parti:centern.
        aliases: [...new Set([p.slug, p.abbreviation_fi, p.abbreviation_sv, p.name_fi, p.name_sv, p.name_en].filter((n): n is string => Boolean(n)).map(fold))],
      };
    }),
    places: (data.regions ?? []).map((r) => ({
      slug: r.slug,
      name: localisedName(r, locale),
      level: levelOf(r.kind),
      aliases: [...new Set([r.slug, ...regionNames(r)].map(fold))],
    })),
    years: data.years ?? [],
  };

  return html`<script type="application/json" id="search-strings">${raw(scriptJson(strings))}</script>`;
}

/**
 * The results of a vote search and, before one, the reader's earlier
 * searches: filled by src/client/vote-search.ts. On the search card and
 * the search page.
 */
/** Lucide's chevron-first, chevron-left, chevron-right and chevron-last (ISC), as in src/client/peek.ts. */
const PAGER_ICONS = {
  first: 'm17 18-6-6 6-6M7 6v12',
  prev: 'm15 18-6-6 6-6',
  next: 'm9 18 6-6-6-6',
  last: 'm7 18 6-6-6-6M17 6v12',
} as const;
const PAGE_SIZES = [50, 100, 500] as const;

/** The search page's pager under the results: |< < 1–50 / 812 > >| and 50 / 100 / 500 a page. */
function resultsPager(locale: Locale): SafeHtml {
  const t = getDictionary(locale).votes;
  const label = { first: t.pagerFirst, prev: t.pagerPrev, next: t.pagerNext, last: t.pagerLast };
  const step = (name: keyof typeof PAGER_ICONS) =>
    html`<button type="button" class="pager-btn" data-page="${name}" aria-label="${label[name]}" title="${label[name]}">${raw(
      `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="${PAGER_ICONS[name]}"/></svg>`,
    )}</button>`;
  return html`<div class="pager search-pager" hidden data-search-pager data-range="${t.pagerRange}">
<div class="pager-nav">${step('first')}${step('prev')}<span class="pager-range" aria-live="polite"></span>${step('next')}${step('last')}</div>
<div class="pager-sizes" role="group" aria-label="${t.pagerSize}">${PAGE_SIZES.map(
    (n, i) => html`<button type="button" class="pager-size" data-size="${n}" aria-pressed="${i === 0 ? 'true' : 'false'}">${formatNumber(n, locale)}</button>`,
  )}</div>
</div>`;
}

export function voteResults(locale: Locale, { pager = false }: { pager?: boolean } = {}): SafeHtml {
  const t = getDictionary(locale);
  const s = t.search;
  return html`<div hidden data-search-history>
<table class="search-history">
<thead>
<tr>
<th scope="col">${s.history}</th>
<th scope="col" class="num">${s.hits}</th>
<th scope="col">${s.time}</th>
<th scope="col" class="num"><button type="button" class="link-btn" data-search-clear>${s.clear}</button></th>
</tr>
</thead>
<tbody data-search-history-rows></tbody>
</table>
</div>
<div hidden data-search-results>
<p class="muted search-status" aria-live="polite" data-search-status></p>
<div class="scroll search-table">
<table class="vote-table sortable search-results-table">
<thead>
<tr>
<th scope="col" data-sort-key="title"><button type="button">${t.votes.question}</button></th>
<th scope="col" class="num" hidden data-sort-key="party" data-search-party><button type="button"></button></th>
<th scope="col" class="num" data-sort-key="yes"><button type="button">${t.votes.yes}–${t.votes.no}</button></th>
<th scope="col" data-sort-key="date"><button type="button">${t.votes.date}</button></th>
</tr>
</thead>
<tbody data-search-rows></tbody>
</table>
</div>
<button type="button" class="peek-toggle" hidden data-search-more>${s.more}</button>
${pager && resultsPager(locale)}
</div>`;
}
