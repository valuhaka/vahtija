/**
 * Party pages: /party/ lists every party with members or votes, and
 * /party/{slug}/ shows one party like a representative's page: its name and
 * figures, its people in Eduskunta and each council, then how it voted.
 */
import type { Choice } from '../db/index.ts';
import { authorityName, formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import { cohesion, familyFirst, isParliamentaryGroup, seatCount, type PartyData, type PartyGroup } from '../parties.ts';
import { LEVELS, levelOf } from '../levels.ts';
import { recordedTip } from './recorded.ts';
import { columns, contentPage, homepageLink, tablePanel } from './content-page.ts';
import { homepageOf } from '../homepages.ts';
import { html, type SafeHtml } from './html.ts';
import { peek } from './card-table.ts';
import { layout, levelPath, meetingPath, partiesPath, partyPath, personPath, regionPath, voteHref } from './layout.ts';
import { partyAbbreviationShown, partyName } from './person.ts';
import { partyShare } from './page-share.ts';
import { countyFigure, parliamentFigure, seatLegend } from './seat-figures.ts';
import type { CountyMapFile, FigureSeat } from '../seat-figures.ts';
import { CHOICES, outcomeText, voteLabel } from './vote.ts';

function percentText(share: number | null, locale: Locale): string {
  return share === null ? '' : `${formatNumber(Math.round(100 * share), locale)} %`;
}

function bodyName(row: { body_fi: string; body_sv: string | null }, locale: Locale): string {
  return localisedName({ name_fi: row.body_fi, name_sv: row.body_sv }, locale);
}

function choiceText(choice: Choice | null, locale: Locale): string {
  return choice === null ? '' : getDictionary(locale).votes[choice];
}

/** a / b as a whole percentage, or empty with nothing to divide. */
function shareText(a: number, b: number, locale: Locale): string {
  return b === 0 ? '' : `${formatNumber(Math.round((100 * a) / b), locale)} %`;
}

/**
 * The party's people in one sortable table, Eduskunta first, then each
 * council: name, level, body (the county or municipality), how many votes
 * they took part in, their attendance, and how often they voted with the
 * party's majority. Folded like the votes table when long.
 */
function membersSection(data: PartyData, locale: Locale): SafeHtml {
  const t = getDictionary(locale);
  const p = t.person;
  const q = t.party;
  const total = data.groups.reduce((n, g) => n + g.members.length, 0);
  if (total === 0) return html`<section><p class="muted">${q.membersEmpty}</p></section>`;
  const rows = data.groups.flatMap((g) => {
    const level = levelOf(g.kind);
    const levelName = level ? t.levels[level].one : '';
    const org = localisedName({ name_fi: g.organisation_fi, name_sv: g.organisation_sv }, locale);
    return g.members.map((m) => {
      const b = m.ballots;
      return html`<tr>
<td data-sort="${familyFirst(m.name)}">${m.slug ? html`<a href="${personPath(locale, m.slug)}">${m.name}</a>` : m.name}${
      m.list && html` <abbr class="muted member-list" title="${partyName(m.list, locale)}">${partyAbbreviationShown(m.list, locale) || partyName(m.list, locale)}</abbr>`
    }${
      m.bodies && m.bodies.length > 0 && html` <span class="muted member-bodies">(${m.bodies.map((b) => localisedName(b, locale).toLowerCase()).join(', ')})</span>`
    }</td>
<td data-sort="${level ? LEVELS.length - LEVELS.indexOf(level) : 0}">${levelName}</td>
<td>${g.organisation_slug ? html`<a href="${regionPath(locale, g.organisation_slug)}">${org}</a>` : org}</td>
<td class="num" data-label="${q.votes}" data-sort="${b?.votes ?? 0}">${formatNumber(b?.votes ?? 0, locale)}</td>
<td class="num" data-label="${p.attendance}" data-sort="${b && b.votes > 0 ? b.present / b.votes : -1}">${shareText(b?.present ?? 0, b?.votes ?? 0, locale)}</td>
<td class="num" data-label="${q.withMajority}" data-sort="${b && b.withMajorityOf > 0 ? b.withMajority / b.withMajorityOf : -1}">${shareText(b?.withMajority ?? 0, b?.withMajorityOf ?? 0, locale)}</td>
</tr>
`;
    });
  });
  const table = html`<div class="scroll">
<table class="sortable party-members">
<thead><tr>
<th scope="col" data-type="text">${p.name}</th>
<th scope="col" data-type="number">${q.level}</th>
<th scope="col" data-type="text">${q.region}</th>
<th scope="col" class="num" data-type="number">${q.votes}${recordedTip(locale, 'table')}</th>
<th scope="col" class="num" data-type="number">${p.attendance}</th>
<th scope="col" class="num" data-type="number">${q.withMajority}</th>
</tr></thead>
<tbody>
${rows}</tbody>
</table>
</div>`;
  return html`<section id="members" aria-labelledby="members-heading">
<h2 id="members-heading">${q.members} <span class="muted count">${formatNumber(total, locale)}</span></h2>
${peek(table, locale, { title: `${partyName(data.party, locale)}: ${q.members}` })}
</section>
`;
}

/** People who left the party for another: name, when they left, their party now. */
function formerSection(data: PartyData, locale: Locale): SafeHtml | false {
  if (data.former.length === 0) return false;
  const t = getDictionary(locale);
  const q = t.party;
  return html`<section aria-labelledby="former-heading">
<h2 id="former-heading">${q.formerHeading} <span class="muted count">${formatNumber(data.former.length, locale)}</span></h2>
<p class="muted">${q.formerIntro}</p>
<div class="scroll">
<table class="sortable party-former">
<thead><tr>
<th scope="col" data-type="text">${t.person.name}</th>
<th scope="col" data-type="text">${q.left}</th>
<th scope="col" data-type="text">${q.now}</th>
</tr></thead>
<tbody>
${data.former.map(
  (m) => html`<tr>
<td><a href="${personPath(locale, m.slug)}">${m.name}</a></td>
<td data-sort="${m.until ?? ''}">${m.until ? formatDate(m.until, locale) : ''}</td>
<td>${m.now ? html`<a href="${partyPath(locale, m.now)}">${partyName(m.now, locale)}</a>` : html`<span class="muted">${q.noneNow}</span>`}</td>
</tr>
`,
)}</tbody>
</table>
</div>
</section>`;
}

/**
 * The party's votes: date, body, item, how many of its members voted each
 * way, its majority and the result. Rows carry data-* values for
 * src/client/person-filter.ts (data-against: the party split).
 */
function votesSection(data: PartyData, locale: Locale): SafeHtml {
  const t = getDictionary(locale);
  const p = t.person;
  const q = t.party;
  const bodies = [...new Set(data.votes.map((v) => bodyName(v.vote, locale)))];
  // The county or municipality under the body, once the votes come from more than one.
  const organisations = new Set(data.votes.filter((v) => v.vote.organisation_slug !== 'eduskunta').map((v) => v.vote.organisation_slug));
  // An item voted on more than once (Eduskunta often) gets "Vote N" after its title.
  const perItem = new Map<number, number>();
  for (const { vote } of data.votes) perItem.set(vote.agenda_item_id, (perItem.get(vote.agenda_item_id) ?? 0) + 1);
  const rows = data.votes.map(({ vote, counts, majority, dissent }) => {
    const body = bodyName(vote, locale);
    const label = (perItem.get(vote.agenda_item_id) ?? 0) > 1 ? `${voteLabel(vote)} · ${t.meeting.vote} ${vote.seq}` : voteLabel(vote);
    return html`<tr data-body="${body}" data-choice="${majority ?? ''}" data-against="${dissent > 0 ? '1' : '0'}" data-text="${label.toLowerCase()}">
<td class="nowrap meta" data-sort="${vote.held_on}">${formatDate(vote.held_on, locale)}</td>
<td class="meta">${
      (organisations.size > 1 && authorityName(vote, locale)) ||
      html`${body}${
        organisations.size > 1 &&
        html`<span class="vote-org">${localisedName({ name_fi: vote.organisation_fi, name_sv: vote.organisation_sv }, locale)}</span>`
      }`
    }</td>
<td class="vote-name"><a href="${voteHref(locale, vote)}">${label}</a></td>
${CHOICES.map((c) => html`<td class="num count" data-label="${t.votes[c]}" data-sort="${counts[c]}">${majority === c ? html`<strong>${formatNumber(counts[c], locale)}</strong>` : formatNumber(counts[c], locale)}</td>`)}
<td class="outcome" data-label="${p.outcome}">${outcomeText(vote, locale) ?? ''}</td>
</tr>
`;
  });
  return html`<section id="votes" aria-labelledby="votes-heading">
<h2 id="votes-heading">${q.votesHeading}${recordedTip(locale)}</h2>
${
  data.votes.length === 0
    ? html`<p class="muted">${q.votesEmpty}</p>`
    : tablePanel(peek(
        html`<form class="vote-filters" aria-label="${p.filter}" hidden data-person-filter>
<input type="search" name="q" placeholder="${p.search}" aria-label="${p.search}">
${
  bodies.length > 1 &&
  html`<select name="body" aria-label="${p.body}">
<option value="">${p.allBodies}</option>
${bodies.map((b) => html`<option value="${b}">${b}</option>\n`)}</select>`
}
<select name="choice" aria-label="${q.majority}">
<option value="">${p.allChoices}</option>
${(['yes', 'no', 'blank'] as const).map((c) => html`<option value="${c}">${choiceText(c, locale)}</option>\n`)}</select>
<label><input type="checkbox" name="against"> ${q.split}</label>
<output class="muted" data-label="${p.shown}" aria-live="polite"></output>
</form>
<div class="scroll">
<table class="sortable stack filtered-votes party-votes">
<thead>
<tr>
<th scope="col" data-type="text">${p.date}</th>
<th scope="col" data-type="text">${p.body}</th>
<th scope="col" data-type="text">${p.question}</th>
${CHOICES.map((c) => html`<th scope="col" class="num count" data-type="number">${t.votes[c]}</th>`)}
<th scope="col" data-type="text">${p.outcome}</th>
</tr>
</thead>
<tbody>
${rows}</tbody>
</table>
</div>`,
        locale,
        { title: `${partyName(data.party, locale)}: ${q.votesHeading}` },
      ))
}
</section>`;
}

/**
 * One party's page. `logo` is the URL of the party's logo when the site has
 * one (static/party-logos/<slug>.svg or .png, see scripts/build.ts).
 */
export function renderParty(locale: Locale, data: PartyData, logo: string | null = null): string {
  const t = getDictionary(locale);
  const q = t.party;
  const name = partyName(data.party, locale);
  const abbr = partyAbbreviationShown(data.party, locale);
  const figures: [string, string][] = [
    ...LEVELS.map((l): [string, string] => [t.levels[l].name, formatNumber(seatCount(data, l), locale)]),
    [q.votes, formatNumber(data.votes.length, locale)],
    [q.cohesion, percentText(cohesion(data), locale)],
  ];
  const body = html`<section class="hero" aria-labelledby="party-heading">
<div class="hero-text">
<h1 id="party-heading">${name}</h1>
${abbr && html`<p>${abbr}</p>`}
${homepageLink(locale, homepageOf('party', data.party.slug))}
${isParliamentaryGroup(data.party) && html`<p class="muted">${q.groupNote}</p>`}
</div>
${logo && html`<img class="party-logo" src="${logo}" alt="${q.logo}: ${name}">`}
<dl class="hero-figures" aria-label="${q.figures}">
${figures.map(([label, value]) => html`<div><dt>${label}${label === q.votes && recordedTip(locale)}</dt><dd>${value}</dd></div>\n`)}</dl>
</section>
${columns(votesSection(data, locale), html`${membersSection(data, locale)}
${formerSection(data, locale)}`)}`;

  return contentPage({
    share: partyShare(locale, data.party, name, data.votes.length),
    wide: true,
    locale,
    title: name,
    body,
    description: getDictionary(locale).seo.party.replace('{name}', name),
    scripts: ['table-sort', 'peek', 'share', ...(data.votes.length > 0 ? ['person-filter'] : [])],
    breadcrumbs: [
      { href: partiesPath(locale), label: q.indexTitle },
      { href: '', label: name },
    ],
    pathFor: (l) => partyPath(l, data.party),
  });
}

/** A party's small logo before its name in the parties table, or an empty space of its size. */
function partyMark(src: string | null): SafeHtml {
  return src
    ? html`<img class="party-mark" src="${src}" alt="" width="28" height="28" loading="lazy">`
    : html`<span class="party-mark" aria-hidden="true"></span>`;
}

/** Soft hyphens in the long compound column names, so the table fits a phone. */
const BREAKS: Readonly<Record<string, string>> = {
  Hyvinvointialueet: 'Hyvinvointi\u00ADalueet',
  Välfärdsområden: 'Välfärds\u00ADområden',
};
function breakable(name: string): string {
  return BREAKS[name] ?? name;
}

/**
 * Parties (or groups) in one sortable table: how many representatives each
 * has in Eduskunta, in the hyvinvointialue councils and in the municipal
 * councils. Built in order of Eduskunta seats, then the other two.
 */
function partiesTable(
  parties: readonly PartyData[],
  locale: Locale,
  logo: (slug: string) => string | null,
  caption: string | null = null,
): SafeHtml {
  const t = getDictionary(locale);
  const q = t.party;
  // Logos line up in a column of their own; a party without one keeps the space.
  const hasLogos = parties.some((p) => logo(p.party.slug) !== null);
  const rows = parties
    .map((p) => ({ p, seats: LEVELS.map((l) => seatCount(p, l)) }))
    .sort((a, b) => b.seats[0]! - a.seats[0]! || b.seats[1]! - a.seats[1]! || b.seats[2]! - a.seats[2]!);
  const past = rows.some(({ seats }) => seats.every((n) => n === 0));
  return html`${past && html`<label class="past-filter"><input type="checkbox" class="past-toggle"> ${t.seats.formerParties}</label>\n`}<div class="scroll">
<table class="sortable fit parties-table">
${caption && html`<caption>${caption}</caption>`}
<thead>
<tr>
<th scope="col" data-type="text">${q.name}</th>
${LEVELS.map((l, i) => html`<th scope="col" class="num" data-type="number"${i === 0 ? html` aria-sort="descending"` : ''}>${breakable(t.levels[l].name)}</th>\n`)}</tr>
</thead>
<tbody>
${rows.map(({ p, seats }) => {
  const abbr = partyAbbreviationShown(p.party, locale);
  // A party with no seats now at any level: hidden until the box above the table is ticked.
  return html`<tr${seats.every((n) => n === 0) ? html` class="past"` : ''}>
<td class="party-name" data-sort="${partyName(p.party, locale)}">${
    hasLogos && partyMark(logo(p.party.slug))
  }<a href="${partyPath(locale, p.party)}">${partyName(p.party, locale)}</a>${abbr && html` <span class="muted">${abbr}</span>`}</td>
${seats.map((n) => html`<td class="num" data-sort="${n}">${formatNumber(n, locale)}</td>\n`)}</tr>
`;
})}</tbody>
</table>
</div>`;
}

/** What the seat figures above the parties table are drawn from (src/seat-figures.ts). */
export interface SeatFigures {
  /** Eduskunta's seats in seat-number order; null without the seating file. */
  parliament: readonly FigureSeat[] | null;
  /** County councillors by organisation slug. */
  councils: ReadonlyMap<string, readonly FigureSeat[]>;
  map: CountyMapFile | null;
  /** Organisation slugs that have a region page, for the map's links. */
  pages?: ReadonlySet<string>;
}

/**
 * Eduskunta's hall, then the county councils on a map: each a figure with
 * its heading above and the colour key below; the sources last.
 */
function seatFigures(figures: SeatFigures, locale: Locale): SafeHtml {
  const t = getDictionary(locale).seats;
  const hall = figures.parliament && figures.parliament.length > 0 ? figures.parliament : null;
  const councillors = figures.map ? [...figures.councils.values()].flat() : [];
  if (!hall && councillors.length === 0) return html``;
  const missing = figures.map?.regions.some((r) => r.slug && !figures.councils.get(r.slug)?.length);
  return html`<div class="parties-figures">
${
  hall &&
  html`<section class="seat-figures" aria-labelledby="hall-heading">
<h2 id="hall-heading">${t.parliamentTitle}</h2>
${parliamentFigure(hall, locale, levelPath(locale, 'parliament'))}
${seatLegend(hall, locale, undefined, { label: t.ministers, note: t.ministersNote })}
</section>`
}
${
  councillors.length > 0 &&
  html`<section class="seat-figures counties" aria-labelledby="counties-heading">
<h2 id="counties-heading">${t.countyTitle}</h2>
${countyFigure(figures.map!, figures.councils, locale, { pages: figures.pages })}
${seatLegend(councillors, locale)}
${missing && html`<p class="muted seat-sources">${t.countyEmpty}</p>`}
</section>`
}
</div>
`;
}

export function renderParties(
  locale: Locale,
  all: readonly PartyData[],
  figures: SeatFigures | null = null,
  logo: (slug: string) => string | null = () => null,
): string {
  const q = getDictionary(locale).party;
  // Parties and Eduskunta's other groups (parties.ts PARLIAMENTARY_GROUPS) in one table, ordered by seats.
  const rows = all;
  // The figures flank the table on a wide screen and sit under it on a narrow one (style.css).
  const body = html`<h1>${q.indexTitle}</h1>
<div class="parties-layout">
${figures && seatFigures(figures, locale)}
<div class="parties-tables">
${rows.length === 0 ? html`<p class="muted">${q.indexEmpty}</p>` : partiesTable(rows, locale, logo)}
</div>
</div>`;
  return layout({
    locale,
    title: q.indexTitle,
    body,
    description: getDictionary(locale).seo.parties,
    content: 'wide',
    scripts: all.length > 0 ? ['table-sort'] : [],
    pathFor: partiesPath,
  });
}
