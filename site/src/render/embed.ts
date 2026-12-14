/**
 * The embed pages of a representative, a party and a council, offered in
 * their share boxes (src/render/page-share.ts): a small card for another
 * site's iframe, every link opening on Vahti, kept out of search engines,
 * its canonical address the page's own.
 *
 *   /upota/edustajat/<slug>/?v=card|votes   who they are, how they vote;
 *                                           and their latest votes
 *   /upota/puolueet/<slug>/?v=card|votes    its seats and cohesion; and
 *                                           how it voted lately
 *   /upota/<region>/?v=seats|votes          the council's seats; or its
 *                                           latest votes
 *
 * A representative's embed is rendered on request like their page
 * (src/pages.ts) and shows the view asked for. The others, and the big
 * representatives' pages, are files: they hold every view, and a line of
 * script shows the one the ?v= names.
 */
import type { PersonBallot, Region, VoteSummary } from '../db/index.ts';
import { LOCALE_TAGS, formatDate, formatNumber, getDictionary, type Locale } from '../i18n/index.ts';
import { LEVELS } from '../levels.ts';
import { cohesion, seatCount, type PartyData } from '../parties.ts';
import { partyColour } from '../party-colours.ts';
import type { FigureSeat } from '../seat-figures.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { SITE_ORIGIN, THEME_BOOT, meetingOf, meetingPath, partyPath, personPath, regionPath, voteHref } from './layout.ts';
import { EMBED_KINDS, embedView, type EmbedKind } from './page-share.ts';
import { personCharts } from './person-charts.ts';
import {
  choiceLabel,
  headlineSeats,
  partyAbbreviationShown,
  partyName,
  personParty,
  seatSummary,
  type PersonData,
} from './person.ts';
import { councilFigure, parliamentFigure, seatLegend } from './seat-figures.ts';
import { outcomeText, voteLabel } from './vote.ts';

/** Votes in an embed's list. */
const LATEST = 6;

interface EmbedDoc {
  kind: EmbedKind;
  title: string;
  /** The page's own path. */
  page: string;
  /** Each view's card, by view id. */
  views: Record<string, SafeHtml>;
}

/** Shows the view ?v= names in a static embed; without script, the default. */
const VIEW_SCRIPT = raw(`<script>
(function () {
  var v = new URLSearchParams(location.search).get('v');
  var all = document.querySelectorAll('[data-embed-view]');
  if (![].some.call(all, function (e) { return e.getAttribute('data-embed-view') === v; })) return;
  [].forEach.call(all, function (e) { e.hidden = e.getAttribute('data-embed-view') !== v; });
})();
</script>`);

/** The document around the cards: one view when `shown` names it (rendered on request), else all of them. */
function embedDoc(locale: Locale, doc: EmbedDoc, shown: string | null): string {
  const t = getDictionary(locale);
  const page = `${SITE_ORIGIN}${doc.page}`;
  const ids = Object.keys(EMBED_KINDS[doc.kind]);
  const one = shown === null ? null : embedView(doc.kind, shown);
  const cards = one
    ? doc.views[one]
    : html`${ids.map((id, i) => html`<div data-embed-view="${id}"${i === 0 ? '' : raw(' hidden')}>
${doc.views[id]}
</div>
`)}${VIEW_SCRIPT}`;
  return html`<!doctype html>
<html lang="${LOCALE_TAGS[locale]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${doc.title} · ${t.site.name}</title>
<link rel="canonical" href="${page}">
${THEME_BOOT}
<link rel="stylesheet" href="/assets/style.css">
<base target="_blank">
</head>
<body class="embed">
${cards}
</body>
</html>
`.__html;
}

function card(locale: Locale, page: string, head: SafeHtml, body: SafeHtml | false, foot = ''): SafeHtml {
  return html`<article class="embed-card embed-page">
${head}
${body}
<p class="embed-foot"><span>${foot}</span><a href="${SITE_ORIGIN}${page}">${getDictionary(locale).share.embedLinkPage}</a></p>
</article>`;
}

function latestHeading(locale: Locale): SafeHtml {
  return html`<p class="embed-list-heading">${getDictionary(locale).share.latestVotes}</p>`;
}

/** A representative: portrait, name, party and seats; the two rings; in the votes view their latest votes too. */
export function renderPersonEmbed(locale: Locale, data: PersonData, shown: string | null = null): string {
  const { person, ballots } = data;
  const page = personPath(locale, person);
  const party = personParty(person);
  const head = html`<div class="embed-head">
${data.portrait && html`<img class="embed-portrait" src="${data.portrait.src}" width="48" height="${Math.round((48 * data.portrait.height) / data.portrait.width)}" alt="">`}
<div>
<p class="embed-title"><a href="${SITE_ORIGIN}${page}">${person.display_name}</a></p>
<p class="embed-where">${[party && partyName(party, locale), ...headlineSeats(person).map((s) => seatSummary(s, locale))].filter(Boolean).join(' · ')}</p>
</div>
${data.logo && html`<img class="embed-logo" src="${data.logo}" alt="">`}
</div>`;
  const charts = personCharts(ballots, locale);
  const latest = ballots.slice(0, LATEST);
  const list =
    latest.length > 0 &&
    html`${latestHeading(locale)}
<ol class="embed-votes">
${latest.map(
  (b: PersonBallot) => html`<li><span class="embed-date">${formatDate(b.held_on, locale)}</span><a href="${SITE_ORIGIN}${meetingPath(locale, meetingOf(b))}#v${b.vote_id}">${b.section_no ? `§ ${b.section_no} ` : ''}${b.question}</a><b class="choice-${b.choice}">${choiceLabel(b.choice, locale)}</b></li>
`,
)}</ol>`;
  return embedDoc(
    locale,
    {
      kind: 'person',
      title: person.display_name,
      page,
      views: {
        card: card(locale, page, head, charts),
        votes: card(locale, page, head, html`${charts}${list}`),
      },
    },
    shown,
  );
}

/** One vote in a party's or council's list: date, the matter, then counts or the party's majority. */
function voteItem(locale: Locale, vote: VoteSummary, right: SafeHtml): SafeHtml {
  return html`<li><span class="embed-date">${formatDate(vote.held_on, locale)}</span><a href="${SITE_ORIGIN}${voteHref(locale, vote)}">${voteLabel(vote)}</a>${right}</li>
`;
}

function countsText(counts: { yes: number | null; no: number | null }, locale: Locale): string {
  const t = getDictionary(locale).votes;
  return `${t.yes} ${formatNumber(counts.yes ?? 0, locale)} · ${t.no} ${formatNumber(counts.no ?? 0, locale)}`;
}

/** A party: logo, name and figures; in the votes view how its members voted lately. */
export function renderPartyEmbed(locale: Locale, data: PartyData, logo: string | null): string {
  const t = getDictionary(locale);
  const name = partyName(data.party, locale);
  const abbr = partyAbbreviationShown(data.party, locale);
  const page = partyPath(locale, data.party.slug);
  const share = cohesion(data);
  const figures: [string, string][] = [
    ...LEVELS.map((l): [string, string] => [t.levels[l].name, formatNumber(seatCount(data, l), locale)]),
    ...(share === null ? [] : [[t.party.cohesion, `${formatNumber(Math.round(100 * share), locale)} %`] as [string, string]]),
  ];
  const head = html`<div class="embed-head">
${logo ? html`<img class="embed-party-logo" src="${logo}" alt="">` : html`<i class="embed-swatch" style="background:${partyColour(data.party)}"></i>`}
<div>
<p class="embed-title"><a href="${SITE_ORIGIN}${page}">${name}</a></p>
${abbr && html`<p class="embed-where">${abbr}</p>`}
</div>
</div>
<dl class="embed-figures">
${figures.map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>\n`)}</dl>`;
  const latest = data.votes.slice(0, LATEST);
  const list =
    latest.length > 0 &&
    html`${latestHeading(locale)}
<ol class="embed-votes">
${latest.map((v) =>
  voteItem(
    locale,
    v.vote,
    html`<b${v.majority ? html` class="choice-${v.majority}"` : ''} title="${countsText(v.counts, locale)}">${v.majority ? t.votes[v.majority] : ''} ${
      v.majority && html`<span class="muted">${formatNumber(v.counts[v.majority], locale)}</span>`
    }</b>`,
  ),
)}</ol>`;
  return embedDoc(locale, { kind: 'party', title: name, page, views: { card: card(locale, page, head, false), votes: card(locale, page, head, list) } }, null);
}

export interface CouncilEmbedData {
  region: Region;
  /** The page's heading: the region's name, or Eduskunta. */
  title: string;
  /** Its seats now; Eduskunta's in seat-number order. */
  seats: readonly FigureSeat[];
  parliament: boolean;
  /** Newest first. */
  votes: readonly VoteSummary[];
  meetings: number;
}

/** A council: its seats, coloured by party; or its latest votes and how they went. */
export function renderCouncilEmbed(locale: Locale, data: CouncilEmbedData): string {
  const t = getDictionary(locale);
  const page = regionPath(locale, data.region.slug);
  const figures: [string, number][] = [
    [t.stats.meetings, data.meetings],
    [t.stats.votes, data.votes.length],
  ];
  const head = html`<div class="embed-head"><div>
<p class="embed-title"><a href="${SITE_ORIGIN}${page}">${data.title}</a></p>
</div></div>
<dl class="embed-figures">
${figures.map(([label, n]) => html`<div><dt>${label}</dt><dd>${formatNumber(n, locale)}</dd></div>\n`)}</dl>`;
  const noParty = data.region.kind === 'municipality' ? t.seats.localLists : undefined;
  const seats =
    data.seats.length > 0 &&
    html`${data.parliament ? parliamentFigure(data.seats, locale, `${SITE_ORIGIN}${page}`) : councilFigure(data.seats, locale, data.title, { noParty })}
${seatLegend(data.seats, locale, noParty)}`;
  const latest = data.votes.slice(0, LATEST);
  const list =
    latest.length > 0 &&
    html`${latestHeading(locale)}
<ol class="embed-votes">
${latest.map((v) =>
  voteItem(locale, v, html`<b title="${countsText(v.counts, locale)}">${outcomeText(v, locale)?.split(' (')[0] ?? ''} <span class="muted">${formatNumber(v.counts.yes ?? 0, locale)}–${formatNumber(v.counts.no ?? 0, locale)}</span></b>`),
)}</ol>`;
  return embedDoc(
    locale,
    { kind: 'council', title: data.title, page, views: { seats: card(locale, page, head, seats), votes: card(locale, page, head, list) } },
    null,
  );
}
