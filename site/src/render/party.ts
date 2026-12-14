/**
 * Party pages: /party/ lists every party with members or votes, and
 * /party/{slug}/ shows one party like a representative's page: its name and
 * figures, its people in Eduskunta and each council, then how it voted.
 */
import type { Choice, Party } from '../db/index.ts';
import { authorityName, formatDate, formatNumber, getDictionary, localisedName, nameCollator, type Locale } from '../i18n/index.ts';
import { cohesion, familyFirst, isParliamentaryGroup, seatCount, type PartyData, type PartyGroup } from '../parties.ts';
import { LEVELS, levelOf } from '../levels.ts';
import { recordedTip } from './recorded.ts';
import { columns, contentPage, homepageLink, tablePanel } from './content-page.ts';
import { homepageOf } from '../homepages.ts';
import { html, type SafeHtml } from './html.ts';
import { peek } from './card-table.ts';
import { layout, meetingPath, partiesPath, partyPath, personPath, regionPath, voteHref } from './layout.ts';
import { partyAbbreviationShown, partyName } from './person.ts';
import { partyShare } from './page-share.ts';
import { INDEPENDENTS, partyColour } from '../party-colours.ts';
import { isLight } from './search.ts';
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
  // On the independents' page each member's own list (or none) is a column of its own.
  const lists = data.party.slug === INDEPENDENTS;
  const rows = data.groups.flatMap((g) => {
    const level = levelOf(g.kind);
    const levelName = level ? t.levels[level].one : '';
    const org = localisedName({ name_fi: g.organisation_fi, name_sv: g.organisation_sv }, locale);
    return g.members.map((m) => {
      const b = m.ballots;
      return html`<tr>
<td data-sort="${familyFirst(m.name)}">${m.slug ? html`<a href="${personPath(locale, { uuid: m.uuid!, slug: m.slug })}">${m.name}</a>` : m.name}${
      m.bodies && m.bodies.length > 0 && html` <span class="muted member-bodies">(${m.bodies.map((b) => localisedName(b, locale).toLowerCase()).join(', ')})</span>`
    }</td>
${lists && html`${listCell(m.list, locale)}\n`}<td data-sort="${level ? LEVELS.length - LEVELS.indexOf(level) : 0}">${levelName}</td>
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
${lists && html`<th scope="col" data-type="text">${q.name}</th>\n`}<th scope="col" data-type="number">${q.level}</th>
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

/** A local list's abbreviation (its name on hover), or "Sit." for an independent with no list. */
function listCell(list: Party | undefined, locale: Locale): SafeHtml {
  const q = getDictionary(locale).party;
  if (!list) return html`<td data-sort="${q.independentShort}" class="muted">${q.independentShort}</td>`;
  const abbr = partyAbbreviationShown(list, locale) || partyName(list, locale);
  return html`<td data-sort="${abbr}"><abbr title="${partyName(list, locale)}">${abbr}</abbr></td>`;
}

/**
 * On the independents' page: the local lists in it, and the independents
 * with no list, each with its abbreviation and how many representatives it
 * has at each level. Most representatives first.
 */
function listsSection(data: PartyData, locale: Locale): SafeHtml | false {
  if (data.party.slug !== INDEPENDENTS) return false;
  const t = getDictionary(locale);
  const q = t.party;
  const rows = new Map<string, { list: Party | undefined; seats: number[] }>();
  for (const g of data.groups) {
    const level = levelOf(g.kind);
    if (!level) continue;
    for (const m of g.members) {
      const key = m.list?.slug ?? '';
      const row = rows.get(key) ?? { list: m.list, seats: LEVELS.map(() => 0) };
      row.seats[LEVELS.indexOf(level)]! += 1;
      rows.set(key, row);
    }
  }
  if (rows.size === 0) return false;
  const total = (r: { seats: number[] }) => r.seats.reduce((a, b) => a + b, 0);
  const sorted = [...rows.values()].sort((a, b) => total(b) - total(a) || nameCollator(locale).compare(a.list ? partyName(a.list, locale) : '', b.list ? partyName(b.list, locale) : ''));
  return html`<section id="lists" aria-labelledby="lists-heading">
<h2 id="lists-heading">${q.indexTitle} <span class="muted count">${formatNumber(rows.size, locale)}</span></h2>
${peek(
  html`<div class="scroll">
<table class="sortable party-lists">
<thead><tr>
<th scope="col" data-type="text">${q.name}</th>
<th scope="col" data-type="text">${q.abbreviation}</th>
${LEVELS.map((l) => html`<th scope="col" class="num" data-type="number">${breakable(t.levels[l].name)}</th>\n`)}</tr></thead>
<tbody>
${sorted.map(({ list, seats }) => {
  const name = list ? partyName(list, locale) : q.independent;
  const abbr = list ? partyAbbreviationShown(list, locale) : q.independentShort;
  return html`<tr>
<td data-sort="${name}">${name}</td>
<td data-sort="${abbr}">${abbr}</td>
${seats.map((n, i) => html`<td class="num" data-label="${t.levels[LEVELS[i]!].name}" data-sort="${n}">${formatNumber(n, locale)}</td>\n`)}</tr>
`;
})}</tbody>
</table>
</div>`,
  locale,
  { title: `${partyName(data.party, locale)}: ${q.indexTitle}` },
)}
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
<td><a href="${personPath(locale, { uuid: m.uuid!, slug: m.slug })}">${m.name}</a></td>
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

/** The party's abbreviation as its coloured tile (as in the search and on votes), its website to the right. */
function partyIdent(abbr: string | null, data: PartyData, locale: Locale): SafeHtml | false {
  const site = homepageLink(locale, homepageOf('party', data.party.slug));
  if (!abbr && !site) return false;
  const colour = partyColour(data.party);
  return html`<div class="party-ident">${
    abbr && html`<span class="party-chip${isLight(colour) ? ' light' : ''}" style="background-color:${colour}">${abbr}</span>`
  }${site}</div>`;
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
${partyIdent(abbr, data, locale)}
${isParliamentaryGroup(data.party) && html`<p class="muted">${q.groupNote}</p>`}
</div>
${logo && html`<img class="party-logo" src="${logo}" alt="${q.logo}: ${name}">`}
<dl class="hero-figures" aria-label="${q.figures}">
${figures.map(([label, value]) => html`<div><dt>${label}${label === q.votes && recordedTip(locale)}</dt><dd>${value}</dd></div>\n`)}</dl>
</section>
${columns(votesSection(data, locale), html`${listsSection(data, locale)}${membersSection(data, locale)}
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
 * councils, in the order given.
 */
function partiesTable(
  parties: readonly PartyData[],
  locale: Locale,
  logo: (slug: string) => string | null,
  id: string,
): SafeHtml {
  const t = getDictionary(locale);
  const q = t.party;
  const rows = parties.map((p) => ({ p, seats: LEVELS.map((l) => seatCount(p, l)) }));
  // The logo in a column of its own, in every table, so the three tables' columns line up.
  return html`<div class="scroll">
<table class="sortable fit parties-table" aria-labelledby="${id}">
<thead>
<tr>
<td class="party-logo-cell" data-nosort></td>
<th scope="col" data-type="text">${q.name}</th>
${LEVELS.map((l) => html`<th scope="col" class="num" data-type="number">${breakable(t.levels[l].name)}</th>\n`)}</tr>
</thead>
<tbody>
${rows.map(({ p, seats }) => {
  const src = logo(p.party.slug);
  // A party with no seats now at any level: hidden until the box above the tables is ticked.
  return html`<tr${seats.every((n) => n === 0) ? html` class="past"` : ''}>
<td class="party-logo-cell">${src && html`<a href="${partyPath(locale, p.party)}" tabindex="-1" aria-hidden="true">${partyMark(src)}</a>`}</td>
<td class="party-name" data-sort="${partyName(p.party, locale)}"><a href="${partyPath(locale, p.party)}">${partyName(p.party, locale)}</a></td>
${seats.map((n) => html`<td class="num" data-sort="${n}">${formatNumber(n, locale)}</td>\n`)}</tr>
`;
})}</tbody>
</table>
</div>`;
}

export type PartySection = 'parliament' | 'minor' | 'independent';

/**
 * Which table a party is listed in: the independents' group and Eduskunta's
 * groups that are not parties (parties.ts PARLIAMENTARY_GROUPS) together,
 * the parties with a seat in Eduskunta now, and the other parties.
 */
export function partySection(p: PartyData): PartySection {
  if (p.party.slug === INDEPENDENTS || isParliamentaryGroup(p.party)) return 'independent';
  return seatCount(p, 'parliament') > 0 ? 'parliament' : 'minor';
}

const SECTIONS: readonly PartySection[] = ['parliament', 'minor', 'independent'];

/** Most kansanedustajat first, then most seats on the county and municipal councils, then by name. */
function bySeats(a: PartyData, b: PartyData): number {
  const [sa, sb] = [a, b].map((p) => LEVELS.map((l) => seatCount(p, l))) as [number[], number[]];
  return sb[0]! - sa[0]! || sb[1]! - sa[1]! || sb[2]! - sa[2]! || nameCollator('fi').compare(partyName(a.party, 'fi'), partyName(b.party, 'fi'));
}

export function renderParties(locale: Locale, all: readonly PartyData[], logo: (slug: string) => string | null = () => null): string {
  const t = getDictionary(locale);
  const q = t.party;
  const sections = SECTIONS.map((key) => ({ key, parties: all.filter((p) => partySection(p) === key).sort(bySeats) })).filter(
    (s) => s.parties.length > 0,
  );
  const past = all.some((p) => LEVELS.every((l) => seatCount(p, l) === 0));
  const body = html`<h1 class="sr-only">${q.indexTitle}</h1>
<div class="parties-tables">
${
  sections.length === 0
    ? html`<p class="muted">${q.indexEmpty}</p>`
    : html`${past && html`<label class="past-filter"><input type="checkbox" class="past-toggle"> ${t.seats.formerParties}</label>\n`}${sections.map(
        ({ key, parties }) => html`<section class="parties-section${parties.every((p) => LEVELS.every((l) => seatCount(p, l) === 0)) ? ' past' : ''}" aria-labelledby="parties-${key}">
<h2 id="parties-${key}">${q.sections[key]}</h2>
${partiesTable(parties, locale, logo, `parties-${key}`)}
</section>
`,
      )}`
}
</div>`;
  return layout({
    locale,
    title: q.indexTitle,
    body,
    description: t.seo.parties,
    scripts: all.length > 0 ? ['table-sort'] : [],
    pathFor: partiesPath,
  });
}
