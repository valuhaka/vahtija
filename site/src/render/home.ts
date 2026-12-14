import { otherNames } from '../aliases.ts';
import { authorityName, formatDate, formatNumber, getDictionary, localisedName, nameCollator, type Locale } from '../i18n/index.ts';
import type { ElectionResult, MeetingSummary, Overview, Party, Region, VoteSummary } from '../db/index.ts';
import { seatHistory } from './seat-history.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { LEVEL_SEGMENT, levelOf, type Level } from '../levels.ts';
import { homepageLink, pageEnd } from './content-page.ts';
import { homepageOf } from '../homepages.ts';
import { councilShare } from './page-share.ts';
import { aboutPath, layout, levelPath, meetingPath, partiesPath, peoplePath, regionPath } from './layout.ts';
import { PARTY_ORDER, partyColour } from '../party-colours.ts';
import { voteRows as voteRows_, voteTable } from './vote.ts';
import { peek } from './card-table.ts';
import { recordedTip } from './recorded.ts';
import type { Interest } from '../interest.ts';
import { levelCoverage, type Coverage } from '../coverage.ts';
import type { CountyMapFile, FigureSeat, MunicipalityMapFile } from '../seat-figures.ts';
import {
  boardAlso,
  councilFigure,
  countyFigure,
  largestLegend,
  municipalityFigure,
  parliamentFigure,
  seatLegend,
} from './seat-figures.ts';

/** How many votes a level or region page lists: the most interesting ones. */
export const MAX_VOTES = 200;

/** What a level or region page needs; `null` overview means no database was reachable. */
export interface HomeData {
  overview: Overview | null;
  votes: readonly VoteSummary[];
  meetings: readonly MeetingSummary[];
  regions: readonly Region[];
  /** Each vote's interestingness by vote id (src/interest.ts); missing scores count as 0. */
  interest?: ReadonlyMap<number, Interest>;
  /**
   * The county map and each county council's councillors by organisation
   * slug (src/seat-figures.ts). With the map, the Hyvinvointialueet page is
   * the map and the region drop-down only, and a county's page shows the
   * map with the county picked out and its council.
   */
  counties?: { map: CountyMapFile; councils: ReadonlyMap<string, readonly FigureSeat[]>; outsiders?: ReadonlyMap<string, readonly FigureSeat[]> };
  /**
   * The municipal map and each municipal council's councillors by slug.
   * With them, the Kunnat page is the map, coloured by each council's
   * largest party, and a municipality's page shows its county on the map
   * and its council.
   */
  municipalities?: { map: MunicipalityMapFile; councils: ReadonlyMap<string, readonly FigureSeat[]>; outsiders?: ReadonlyMap<string, readonly FigureSeat[]> };
  /** Eduskunta's seats in seat-number order, for the hall figure on its page. */
  parliament?: readonly FigureSeat[] | null;
  /** Which years and regions have data (src/coverage.ts), for the banner on each level page. */
  dataCoverage?: Coverage | null;
  /** Seats per party in every election, by council (organisation slug), for the seat history plot. */
  elections?: { results: ReadonlyMap<string, readonly ElectionResult[]>; parties: ReadonlyMap<string, Party> };
}

/**
 * The Finnish municipalities a sentence can name, in the genitive
 * ("Helsingin valtuusto"), in the order the banner lists them. A municipality not here
 * makes the banner give a count instead.
 */
const MUNICIPALITY_IN_FI: Record<string, string> = {
  helsinki: 'Helsingin',
  tampere: 'Tampereen',
  espoo: 'Espoon',
};

/** Name at most this many municipalities in the banner; past it, a count. */
const MAX_NAMED_PLACES = 3;

/** "A, B ja C" in the locale. */
function listOf(names: readonly string[], and: string): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`;
}

/** Whose councils the municipal data is from: "Helsingin, Tampereen ja Espoon", or "of 12 municipalities". */
function placesPhrase(slugs: readonly string[], regions: readonly Region[], locale: Locale): string {
  const t = getDictionary(locale).levels.coverage;
  const order = Object.keys(MUNICIPALITY_IN_FI);
  const known = slugs.every((s) => s in MUNICIPALITY_IN_FI);
  if (slugs.length > MAX_NAMED_PLACES || (locale === 'fi' && !known)) return t.count.replace('{n}', formatNumber(slugs.length, locale));
  const sorted = [...slugs].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const names = sorted.map((s) => {
    if (locale === 'fi') return MUNICIPALITY_IN_FI[s]!;
    const region = regions.find((r) => r.slug === s);
    return region ? localisedName(region, locale) : s;
  });
  return t.places.replace('{places}', listOf(names, t.and));
}

/**
 * The one line at the top of a level's page saying what data it has: the
 * year it starts and, where only some regions are collected, which. Worked
 * out from the database at build time; null without data.
 */
export function coverageBanner(data: HomeData, level: Level, locale: Locale): string | null {
  const c = levelCoverage(data.dataCoverage, level);
  if (!c) return null;
  const t = getDictionary(locale).levels.coverage;
  const year = String(c.since);
  if (!c.partial) return t.since.replace('{year}', year);
  if (level === 'municipality') {
    return t.somePlaces.replace('{places}', placesPhrase(c.organisations, data.regions, locale)).replace('{year}', year);
  }
  if (c.expected === null) return t.since.replace('{year}', year);
  return t.someCounties.replace('{n}', formatNumber(c.covered, locale)).replace('{total}', formatNumber(c.expected, locale));
}

function statusLabel(status: string | null, locale: Locale): string {
  const t = getDictionary(locale).meetings;
  if (status === 'minutes') return t.statusMinutes;
  if (status === 'minutes_unchecked') return t.statusUnchecked;
  if (status === 'agenda') return t.statusAgenda;
  return '';
}

/**
 * What a page covers: one level, or one region. A region page also belongs
 * to its region's level, unless its kind has none.
 */
export type Scope = { kind: 'level'; level: Level } | { kind: 'region'; region: Region };

function scopeLevel(scope: Scope): Level | null {
  return scope.kind === 'level' ? scope.level : levelOf(scope.region.kind);
}

interface Choice {
  href: string;
  label: string;
  /** Other names to match in the drop-down's search (src/aliases.ts). */
  aliases?: string[];
  selected: boolean;
  /** The default choice ("Kaikki kunnat"): the drop-down's ghost text while chosen (src/client/combo-select.ts). */
  placeholder?: boolean;
}

/**
 * The region drop-down of a level or region page: that level's regions, with
 * "All <level>" (the level page) first once the level has more than one. Each
 * option's value is a page URL, and src/client/region-select.ts goes there
 * on change. Without JavaScript the same choices are listed as plain links.
 */
function regionSelect(
  regions: readonly Region[],
  level: Level,
  current: string | null,
  locale: Locale,
  allLabel: string = getDictionary(locale).levels[level].all,
  id = 'region',
): SafeHtml {
  const t = getDictionary(locale);
  const inLevel = regions.filter((r) => levelOf(r.kind) === level);
  const choices: Choice[] = inLevel.map((r) => {
    const label = localisedName(r, locale);
    return {
      href: regionPath(locale, r.slug),
      label,
      aliases: otherNames(r, label),
      selected: current === r.slug || (current === null && inLevel.length === 1),
    };
  });
  choices.sort((a, b) => nameCollator(locale).compare(a.label, b.label));
  if (inLevel.length > 1) {
    choices.unshift({ href: levelPath(locale, level), label: allLabel, selected: current === null, placeholder: true });
  }
  // No visible label: the first option says what to choose (e.g. "Valitse hyvinvointialue").
  return html`<div class="region-select">
<select id="${id}" data-region-select aria-label="${t.region.label}" title="${t.region.label}">
${choices.map((c) => html`<option value="${c.href}"${c.aliases?.length ? html` data-aliases="${c.aliases.join('|')}"` : ''}${c.selected ? raw(' selected') : ''}${c.placeholder ? raw(' data-placeholder') : ''}>${c.label}</option>\n`)}</select>
<noscript><ul class="region-links">${choices.map((c) => html`<li><a href="${c.href}">${c.label}</a></li>`)}</ul></noscript>
</div>`;
}

/** Meeting and vote counts under a level or region heading. */
function figures(meetings: number, votes: number, locale: Locale): SafeHtml {
  const t = getDictionary(locale).stats;
  return html`<dl class="figures" aria-label="${t.heading}">
<div><dt>${t.meetings}</dt><dd>${formatNumber(meetings, locale)}</dd></div>
<div><dt>${t.votes}${recordedTip(locale)}</dt><dd>${formatNumber(votes, locale)}</dd></div>
</dl>`;
}

function meetingsTable(meetings: readonly MeetingSummary[], locale: Locale, organisation: boolean): SafeHtml {
  const t = getDictionary(locale).meetings;
  return html`<div class="scroll">
<table class="sortable">
<thead>
<tr>
<th scope="col" data-type="text">${t.date}</th>
<th scope="col" data-type="text">${t.body}</th>
<th scope="col" class="num" data-type="number">${t.votes}</th>
</tr>
</thead>
<tbody>
${meetings.map(
  (m) => html`<tr>
<td data-sort="${m.held_on}"><a href="${meetingPath(locale, m)}">${formatDate(m.held_on, locale)}</a></td>
<td>${
    (organisation && authorityName(m, locale)) ||
    html`${localisedName({ name_fi: m.body_fi, name_sv: m.body_sv }, locale)}${
      organisation && html`, ${localisedName({ name_fi: m.organisation_fi, name_sv: m.organisation_sv }, locale)}`
    }`
  }${m.listed_status && m.listed_status !== 'minutes' && html` <span class="muted">(${statusLabel(m.listed_status, locale)})</span>`}</td>
<td class="num" data-sort="${m.votes}">${formatNumber(m.votes, locale)}</td>
</tr>
`,
)}</tbody>
</table>
</div>`;
}

/**
 * A level page or one region's page: a heading with its figures and a region
 * drop-down, then its latest votes and every meeting. A level with no regions
 * yet says its data is coming. The front page is src/render/landing.ts.
 */
/** What a level or region page shows, worked out once for the page and its rest-of-votes file. */
function pageRows(data: HomeData, scope: Scope) {
  const level = scopeLevel(scope);
  // A region of a kind with no level is still shown on its own page.
  const levelRegions =
    scope.kind === 'region' && level === null
      ? [scope.region]
      : data.regions.filter((r) => levelOf(r.kind) === level);
  const slugs =
    scope.kind === 'region' ? new Set([scope.region.slug]) : new Set(levelRegions.map((r) => r.slug));
  const inScope = <T extends { organisation_slug: string }>(rows: readonly T[]) =>
    rows.filter((r) => slugs.has(r.organisation_slug));
  const voteRows = inScope(data.votes);
  // Most interesting first; ties newest first (voteRows is newest first already).
  const scoreOf = (v: VoteSummary) => data.interest?.get(v.id)?.score ?? 0;
  const ranked = [...voteRows].sort((a, b) => scoreOf(b) - scoreOf(a));
  // The organisation's name is left out where the page is about one organisation.
  const organisation = scope.kind !== 'region' && levelRegions.length !== 1;
  return { level, levelRegions, meetingRows: inScope(data.meetings), voteRows, ranked, organisation };
}

/** The page's path in a locale, e.g. /parliament/ or /sv/pirha/. */
function scopePath(locale: Locale, scope: Scope): string {
  return scope.kind === 'region' ? regionPath(locale, scope.region.slug) : levelPath(locale, scope.level);
}

/** The file, next to the page, with the votes the page leaves out (past MAX_VOTES). */
export const REST_FILE = 'votes-rest.html';

/**
 * The votes a level or region page leaves out, as table rows for its card
 * to fetch (src/client/peek.ts); null when the page shows them all.
 */
export function renderVoteRest(locale: Locale, data: HomeData, scope: Scope): string | null {
  const { ranked, voteRows, organisation } = pageRows(data, scope);
  if (!data.overview || ranked.length <= MAX_VOTES || isMapPage(data, scope)) return null;
  return voteRows_(ranked.slice(MAX_VOTES), locale, { organisation, interest: data.interest ?? new Map(), all: voteRows }).__html;
}

/**
 * The Hyvinvointialueet page when the county map is there, and the Kunnat
 * page when the municipal map is: the map and the region choice, nothing else.
 */
function isMapPage(data: HomeData, scope: Scope): boolean {
  if (scope.kind !== 'level') return false;
  if (scope.level === 'county') return data.counties !== undefined;
  return scope.level === 'municipality' && data.municipalities !== undefined;
}

/**
 * Under a municipality's heading: its county on the municipal map, this
 * municipality outlined and every one coloured by its council's largest
 * party, and the council as a half circle, its board in front, with its colour key.
 */
function municipalityOverview(data: HomeData, region: Region, locale: Locale): SafeHtml {
  const t = getDictionary(locale).seats;
  const { map, councils } = data.municipalities!;
  const pages = new Set(data.regions.filter((r) => levelOf(r.kind) === 'municipality').map((r) => r.slug));
  const seats = councils.get(region.slug) ?? [];
  return html`<section class="county-overview municipality-overview" aria-labelledby="council-heading">
<div class="county-map">${municipalityFigure(map, councils, locale, { selected: region.slug, pages })}</div>
<div class="county-council">
<h2 id="council-heading">${t.municipalCouncil} ${seats.length > 0 && html`<span class="muted count">${formatNumber(seats.length, locale)}</span>`}</h2>
${
  seats.length > 0
    ? html`${councilFigure(seats, locale, `${t.municipalCouncil}: ${localisedName(region, locale)}`, { noParty: t.localLists, board: t.municipalBoard })}
${seatLegend(seats, locale, t.localLists, { label: t.municipalBoard, note: t.boardNote })}
${boardAlso(data.municipalities!.outsiders?.get(region.slug) ?? [], locale, t.localLists)}`
    : html`<p class="muted">${t.municipalCouncilEmpty}</p>`
}
</div>
</section>`;
}

/** The Kunnat page with the map: its heading, the municipality drop-down, and the map coloured by party. */
function renderMunicipalityMapPage(locale: Locale, data: HomeData): string {
  const t = getDictionary(locale);
  const { map, councils } = data.municipalities!;
  const regions = data.regions.filter((r) => levelOf(r.kind) === 'municipality');
  const pages = new Set(regions.map((r) => r.slug));
  const title = t.levels.municipality.name;
  const body = html`<section class="county-map-head municipality-map-head" aria-labelledby="hero-heading">
<div class="page-head-text">
<h1 id="hero-heading">${title}</h1>
${
  regions.length > 0
    ? html`${regionSelect(data.regions, 'municipality', null, locale, t.levels.municipality.choose)}
${largestLegend(councils, locale)}`
    : html`<p class="notice">${t.levels.empty}</p>`
}
</div>
<div class="county-map-page">
${municipalityFigure(map, councils, locale, { pages })}
</div>
</section>`;
  return layout({
    locale,
    title,
    body,
    description: t.seo.level.replace('{name}', title),
    scripts: regions.length > 0 ? ['region-select', 'county-map'] : [],
    banner: coverageBanner(data, 'municipality', locale),
    section: 'municipality',
    pathFor: (l) => levelPath(l, 'municipality'),
  });
}

/**
 * Under a county's heading: the map of the counties with this one picked
 * out (each county linking to its page), and the county's council, a seat
 * per councillor, with its colour key.
 */
function countyOverview(data: HomeData, region: Region, locale: Locale): SafeHtml {
  const t = getDictionary(locale).seats;
  const { map, councils } = data.counties!;
  const pages = new Set(data.regions.filter((r) => levelOf(r.kind) === 'county').map((r) => r.slug));
  const seats = councils.get(region.slug) ?? [];
  return html`<section class="county-overview" aria-labelledby="council-heading">
<div class="county-map">${countyFigure(map, councils, locale, { selected: region.slug, pages })}</div>
<div class="county-council">
<h2 id="council-heading">${t.council} ${seats.length > 0 && html`<span class="muted count">${formatNumber(seats.length, locale)}</span>`}</h2>
${
  seats.length > 0
    ? html`${councilFigure(seats, locale, `${t.council}: ${localisedName(region, locale)}`, { board: t.countyBoard })}
${seatLegend(seats, locale, undefined, { label: t.countyBoard, note: t.boardNote })}
${boardAlso(data.counties!.outsiders?.get(region.slug) ?? [], locale)}`
    : html`<p class="muted">${t.councilEmpty}</p>`
}
</div>
</section>`;
}

/**
 * The counties as a list of buttons, in name order, each linking to the
 * county's page. Hovering one picks out its county on the map
 * (src/client/county-map.ts), and hovering a county its button.
 */
function regionButtons(regions: readonly Region[], locale: Locale, label: string): SafeHtml {
  const collator = nameCollator(locale);
  const sorted = [...regions]
    .map((r) => {
      const name = localisedName(r, locale).trim();
      // The heading already says hyvinvointialueet, so the buttons leave the word out: "Pirkanmaan".
      return { slug: r.slug, name, short: name.replace(/\s+(hyvinvointialue|välfärdsområde)$/iu, '') };
    })
    .sort((a, b) => collator.compare(a.short, b.short));
  return html`<nav class="region-buttons" aria-label="${label}">
<ul>
${sorted.map((r) => html`<li><a class="region-button" href="${regionPath(locale, r.slug)}" data-region="${r.slug}" title="${r.name}">${r.short}</a></li>\n`)}</ul>
</nav>`;
}

/** The Hyvinvointialueet page with the map: its heading, the county buttons, the colour key, and the map coloured by party. */
function renderCountyMapPage(locale: Locale, data: HomeData): string {
  const t = getDictionary(locale);
  const { map, councils } = data.counties!;
  const regions = data.regions.filter((r) => levelOf(r.kind) === 'county');
  const pages = new Set(regions.map((r) => r.slug));
  const title = t.levels.county.name;
  const body = html`<section class="county-map-head" aria-labelledby="hero-heading">
<div class="page-head-text">
<h1 id="hero-heading">${title}</h1>
${
  regions.length > 0
    ? html`${regionButtons(regions, locale, t.levels.county.choose)}
${largestLegend(councils, locale, t.seats.largestCountyKey)}`
    : html`<p class="notice">${t.levels.empty}</p>`
}
</div>
<div class="county-map-page">
${countyFigure(map, councils, locale, { pages })}
</div>
</section>`;
  return layout({
    locale,
    title,
    body,
    description: t.seo.level.replace('{name}', title),
    scripts: regions.length > 0 ? ['county-map'] : [],
    banner: coverageBanner(data, 'county', locale),
    section: 'county',
    pathFor: (l) => levelPath(l, 'county'),
  });
}

export function renderHome(locale: Locale, data: HomeData, scope: Scope): string {
  if (isMapPage(data, scope)) {
    return scope.kind === 'level' && scope.level === 'municipality'
      ? renderMunicipalityMapPage(locale, data)
      : renderCountyMapPage(locale, data);
  }
  const t = getDictionary(locale);
  const { level, levelRegions, meetingRows, voteRows, ranked, organisation } = pageRows(data, scope);
  const emptyLevel = scope.kind === 'level' && levelRegions.length === 0;
  const hasPicker = level !== null && !emptyLevel && levelRegions.length > 1;
  const shownVotes = ranked.slice(0, MAX_VOTES);
  const hasRest = ranked.length > shownVotes.length;
  const votes = !data.overview
    ? html`<p class="notice">${t.votes.noDatabase}</p>`
    : voteRows.length === 0
      ? html`<p class="notice">${t.votes.empty}</p>`
      : html`${
          voteRows.length > shownVotes.length &&
          html`<p class="muted table-note" data-shown-note>${t.votes.shownOf
            .replace('{shown}', formatNumber(shownVotes.length, locale))
            .replace('{total}', formatNumber(voteRows.length, locale))}</p>
`
        }${voteTable(shownVotes, locale, { organisation, interest: data.interest ?? new Map(), all: voteRows })}`;

  const meetings =
    meetingRows.length === 0
      ? html`<p class="notice">${data.overview ? t.meetings.empty : t.votes.noDatabase}</p>`
      : meetingsTable(meetingRows, locale, organisation);

  const levelName = level && t.levels[level].name;
  const title = scope.kind === 'region' ? localisedName(scope.region, locale) : (levelName ?? '');
  const picker =
    hasPicker &&
    level !== null &&
    regionSelect(
      data.regions,
      level,
      scope.kind === 'region' ? scope.region.slug : null,
      locale,
      level === 'county' && data.counties ? t.levels.county.choose : t.levels[level].all,
    );
  const overview =
    scope.kind === 'region' &&
    ((level === 'county' && data.counties && countyOverview(data, scope.region, locale)) ||
      (level === 'municipality' && data.municipalities && municipalityOverview(data, scope.region, locale)));
  // A municipality whose meetings are not collected: its councillors only, and a word on why.
  const councilOnly = scope.kind === 'region' && level === 'municipality' && meetingRows.length === 0;
  // Eduskunta's page: its hall, seat by seat, beside the heading.
  const hall =
    level === 'parliament' &&
    data.parliament &&
    data.parliament.length > 0 &&
    html`<div class="hall-figure">
${parliamentFigure(data.parliament, locale)}
${seatLegend(data.parliament, locale, undefined, { label: getDictionary(locale).seats.ministers, note: getDictionary(locale).seats.ministersNote })}
</div>`;

  // Seats per party in every election the council has results for.
  const historyOf = scope.kind === 'region' ? scope.region.slug : level === 'parliament' ? 'eduskunta' : null;
  const historyRows = historyOf ? data.elections?.results.get(historyOf) : undefined;
  const history =
    historyRows && data.elections && seatHistory({ results: historyRows, parties: data.elections.parties }, locale);

  // A council's page: a region's, or Eduskunta's level page, which is its region page too.
  const council = scope.kind === 'region' ? scope.region.slug : level === 'parliament' ? LEVEL_SEGMENT.parliament : null;
  const pathFor = scope.kind === 'region' ? (l: Locale) => regionPath(l, scope.region.slug) : (l: Locale) => levelPath(l, scope.level);
  const body = html`<section class="page-head${hall ? ' parliament-head' : ''}" aria-labelledby="hero-heading">
<div class="page-head-text">
<h1 id="hero-heading">${title}</h1>
${council !== null && homepageLink(locale, homepageOf('region', council))}
${emptyLevel && html`<p class="notice">${t.levels.empty}</p>\n`}${
    data.overview && !emptyLevel && !councilOnly && figures(meetingRows.length, voteRows.length, locale)
  }
</div>
${picker}
${hall}
</section>
${overview}
${level !== 'parliament' && history}
${
  !emptyLevel &&
  !councilOnly &&
  html`<section id="votes" aria-labelledby="votes-heading">
<h2 id="votes-heading">${t.stats.votes}${recordedTip(locale)} <span class="muted count">${formatNumber(voteRows.length, locale)}</span></h2>
${peek(votes, locale, {
  title: `${title}: ${t.stats.votes}`,
  ...(hasRest && data.overview ? { rest: `${scopePath(locale, scope)}${REST_FILE}`, total: voteRows.length } : {}),
})}
</section>
<section id="meetings" aria-labelledby="meetings-heading">
<h2 id="meetings-heading">${t.meetings.heading} <span class="muted count">${formatNumber(meetingRows.length, locale)}</span></h2>
${peek(meetings, locale, { title: `${title}: ${t.meetings.heading}` })}
</section>`
}
${level === 'parliament' && history}`;

  // A council's page ends with its share box and "Report an error", as a person's or party's does.
  const end = council !== null && pageEnd(locale, councilShare(locale, council, title, voteRows.length), pathFor(locale));
  const scripts = [
    ...(end ? ['share'] : []),
    ...(hasPicker ? ['region-select'] : []),
    ...(meetingRows.length > 0 || shownVotes.length > 0 ? ['table-sort', 'peek'] : []),
    ...(overview ? ['county-map'] : []),
  ];
  return layout({
    locale,
    title,
    body: end ? html`${body}
<div class="container">${end}</div>` : body,
    scripts,
    description: (scope.kind === 'region' ? t.seo.region : t.seo.level).replace('{name}', title),
    section: level ?? undefined,
    banner: scope.kind === 'level' ? coverageBanner(data, scope.level, locale) : councilOnly ? t.seats.notCollected : null,
    pathFor,
  });
}

const icon = (d: string) =>
  raw(
    `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`,
  );
const ICONS = {
  parliament: icon('<path d="M3 9.5 12 4l9 5.5z"/><path d="M5.5 10v7.5M9.8 10v7.5M14.2 10v7.5M18.5 10v7.5M3 20h18"/>'),
  county: icon('<path d="M9 3.5h6v5.5h5.5v6H15v5.5H9V15H3.5V9H9z"/>'),
  municipality: icon('<path d="M4 20V10l5-4 5 4v10M14 20v-7h6v7M3 20h18"/><path d="M8 20v-4h2v4"/>'),
  parties: icon('<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'),
  people: icon(
    '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.4 2.8-5.2 5.5-5.2s4.9 1.8 5.5 5.2"/><circle cx="16.5" cy="9" r="2.6"/><path d="M15.5 14c2.6-.3 4.4 1.3 5 4.3"/>',
  ),
  data: icon('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4.5 19.5h15"/>'),
  arrow: icon('<path d="M5 12h14M13 6l6 6-6 6"/>'),
};

/** The tab each level has on the front page, for its address (/#kunnat). */
const TAB_ID = LEVEL_SEGMENT;

/**
 * The front page's lower half (src/render/landing.ts): a figure of each
 * level (Eduskunta's hall, the counties' and the municipalities' maps) beside
 * a switch between them. Under the switch, Eduskunta has a link to its page
 * and the counties and municipalities a drop-down to theirs and the line on
 * what data they have (coverageBanner)
 * (src/client/landing.ts switches). Below that, apart from the switch, the
 * links to the parties, the people and the open data. Null with no figures.
 */
export function landingExplorer(locale: Locale, data: HomeData): SafeHtml | null {
  const t = getDictionary(locale);
  const levels: Level[] = [];
  if (data.parliament && data.parliament.length > 0) levels.push('parliament');
  if (data.counties) levels.push('county');
  if (data.municipalities) levels.push('municipality');
  if (levels.length === 0) return null;
  const start = levels.includes('municipality') ? 'municipality' : levels[0]!;
  const pagesOf = (level: Level) => new Set(data.regions.filter((r) => levelOf(r.kind) === level).map((r) => r.slug));
  const figure = (level: Level): SafeHtml =>
    level === 'parliament'
      ? parliamentFigure(data.parliament!, locale)
      : level === 'county'
        ? countyFigure(data.counties!.map, data.counties!.councils, locale, { pages: pagesOf('county') })
        : municipalityFigure(data.municipalities!.map, data.municipalities!.councils, locale, { pages: pagesOf('municipality') });
  const pick = (level: Level): SafeHtml =>
    level === 'parliament'
      ? html`<a class="explorer-go" href="${levelPath(locale, 'parliament')}">${t.levels.parliament.name}${ICONS.arrow}</a>`
      : html`${regionSelect(data.regions, level, null, locale, t.levels[level].choose, `region-${TAB_ID[level]}`)}${note(level)}`;
  const note = (level: Level): SafeHtml | null => {
    const text = coverageBanner(data, level, locale);
    return text ? html`<p class="explorer-note">${text}</p>` : null;
  };
  const hidden = (level: Level) => (level === start ? '' : raw(' hidden'));
  const balls = PARTY_ORDER.slice(0, 8).map((slug) => html`<i style="background:${partyColour({ slug })}"></i>`);
  return html`<section class="explorer" data-explorer>
<div class="explorer-figures">
${levels.map((l) => html`<div class="explorer-figure explorer-${l}" data-panel="${TAB_ID[l]}"${hidden(l)}>${figure(l)}</div>
`)}</div>
<div class="explorer-side">
<div class="explorer-tabs" role="tablist" aria-label="${t.landing.levels}">
${levels.map((l) => html`<button type="button" role="tab" id="tab-${TAB_ID[l]}" aria-selected="${l === start ? 'true' : 'false'}" data-tab="${TAB_ID[l]}">${ICONS[l]}<span>${t.levels[l].name}</span></button>
`)}</div>
${levels.map((l) => html`<div class="explorer-pick" role="tabpanel" aria-labelledby="tab-${TAB_ID[l]}" data-panel="${TAB_ID[l]}"${hidden(l)}>${pick(l)}</div>
`)}</div>
</section>
<nav class="explorer-links">
<a href="${partiesPath(locale)}">${ICONS.parties}<span>${t.nav.parties}</span><span class="party-balls" aria-hidden="true">${balls}</span></a>
<a href="${peoplePath(locale)}">${ICONS.people}<span>${t.nav.people}</span></a>
<a href="${aboutPath(locale)}#open-data">${ICONS.data}<span>${t.landing.getData}</span></a>
</nav>`;
}
