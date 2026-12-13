import type { Portrait } from '../portraits.ts';
import { otherNames } from '../aliases.ts';
import { fold } from '../client/fold.ts';
import { authorityName, formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import { levelOf, LEVELS } from '../levels.ts';
import type { Choice, Party, PartySpan, Person, PersonBallot, PersonLink, PersonSeat } from '../db/index.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { peek } from './card-table.ts';
import { personCharts } from './person-charts.ts';
import { recordedTip } from './recorded.ts';
import { columns, contentPage, tablePanel } from './content-page.ts';
import { absolute, layout, meetingPath, partyPath, peoplePath, personPath, regionPath } from './layout.ts';
import { formerParties } from '../parties.ts';
import { partyGroup } from '../party-colours.ts';
import { personShare } from './page-share.ts';

/** The frame without a photo: a plain silhouette, in the photos' 10:13 shape. */
const PORTRAIT_PLACEHOLDER = raw(
  '<svg viewBox="0 0 100 130" width="100" height="130" aria-hidden="true"><circle cx="50" cy="50" r="22"/><path d="M12 130c0-28 17-48 38-48s38 20 38 48z"/></svg>',
);

export interface PersonData {
  person: Person;
  ballots: readonly PersonBallot[];
  /** Their photo, when we have one (src/portraits.ts). */
  portrait?: Portrait | null;
  /** Their current party's logo, when the site has one (scripts/build.ts partyLogo). */
  logo?: string | null;
}

/**
 * Lowercase ASCII words, as pipeline/people.py `fold` and the browser's
 * search do, so "hakkinen" finds "Häkkinen" (src/client/fold.ts).
 */
export function foldName(text: string): string {
  return fold(text);
}

export function choiceLabel(choice: Choice | 'tie', locale: Locale): string {
  const t = getDictionary(locale);
  return choice === 'tie' ? t.person.tie : t.votes[choice];
}

export function bodyName(row: { body_fi: string; body_sv: string | null }, locale: Locale): string {
  return localisedName({ name_fi: row.body_fi, name_sv: row.body_sv }, locale);
}

function organisationName(seat: PersonSeat, locale: Locale): string {
  return localisedName({ name_fi: seat.organisation_fi, name_sv: seat.organisation_sv }, locale);
}

/** Party name in the page's language: English falls back to Finnish. */
export function partyName(party: Party, locale: Locale): string {
  if (locale === 'en' && party.name_en) return party.name_en;
  return localisedName(party, locale);
}

/** 'KOK' in Finnish and English, 'SAML' in Swedish. */
export function partyAbbreviation(party: Party, locale: Locale): string {
  return (locale === 'sv' ? party.abbreviation_sv : null) ?? party.abbreviation_fi ?? party.slug.toUpperCase();
}

const loose = (text: string) => text.toLocaleLowerCase('fi').replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The abbreviation to print next to the name, or null when it only repeats
 * the name (a party known only as written, e.g. 'tv TV' or an English group
 * name in capitals).
 */
export function partyAbbreviationShown(party: Party, locale: Locale): string | null {
  const abbr = partyAbbreviation(party, locale);
  return loose(abbr) === loose(partyName(party, locale)) ? null : abbr;
}

function partyLabel(party: Party | null, locale: Locale): SafeHtml | null {
  const abbr = party && partyAbbreviationShown(party, locale);
  return party && html`<a href="${partyPath(locale, party)}">${partyName(party, locale)}</a>${abbr && ` (${abbr})`}`;
}

function roleLabel(role: string, locale: Locale): string {
  const roles: Record<string, string> = getDictionary(locale).person.roles;
  return roles[role] ?? role;
}

function constituency(seat: PersonSeat, locale: Locale): string | null {
  return seat.constituency_fi && localisedName({ name_fi: seat.constituency_fi, name_sv: seat.constituency_sv }, locale);
}

function period(row: { starts_on: string | null; ends_on: string | null }, locale: Locale): string {
  const day = (d: string | null) => (d ? formatDate(d, locale) : '');
  if (!row.starts_on && !row.ends_on) return '';
  return `${day(row.starts_on)}–${day(row.ends_on)}`;
}

/** Current seats (no end date). */
function currentSeats(person: Person): PersonSeat[] {
  return person.seats.filter((s) => s.ends_on === null);
}

/**
 * The English place name of each wellbeing services county, by organisation
 * slug, for "Satakunta County Council". The schema has no English names.
 */
const COUNTY_PLACE_EN: Record<string, string> = {
  itauusimaa: 'East Uusimaa',
  keusote: 'Central Uusimaa',
  luvn: 'West Uusimaa',
  vakehyva: 'Vantaa and Kerava',
  varha: 'Southwest Finland',
  satasote: 'Satakunta',
  omahame: 'Kanta-Häme',
  pirha: 'Pirkanmaa',
  paijatha: 'Päijät-Häme',
  kymenhva: 'Kymenlaakso',
  eksote: 'South Karelia',
  eloisa: 'South Savo',
  pshva: 'North Savo',
  siunsote: 'North Karelia',
  hyvaks: 'Central Finland',
  hyvaep: 'South Ostrobothnia',
  pohjanmaa: 'Ostrobothnia',
  soite: 'Central Ostrobothnia',
  pohde: 'North Ostrobothnia',
  kainuu: 'Kainuu',
  lapha: 'Lapland',
};

/** The county bodies councilName names, and how: Finnish ending, Swedish ending (after "välfärdsområde"), English. */
const COUNTY_BODIES: Record<string, { fi: string; sv: string; en: string }> = {
  Aluevaltuusto: { fi: 'aluevaltuusto', sv: 'sfullmäktige', en: 'County Council' },
  Aluehallitus: { fi: 'aluehallitus', sv: 'sstyrelse', en: 'County Board' },
};

/**
 * A county council or board seat in a few words: "Satakunnan aluevaltuusto",
 * "Satakunta välfärdsområdesfullmäktige", "Satakunta County Council";
 * "Satakunnan aluehallitus", "Satakunta välfärdsområdesstyrelse",
 * "Satakunta County Board". Null for any other seat, or when the names do
 * not have the usual form.
 */
export function councilName(
  seat: Pick<PersonSeat, 'organisation_kind' | 'organisation_slug' | 'organisation_fi' | 'organisation_sv' | 'body_fi'>,
  locale: Locale,
): string | null {
  const body = COUNTY_BODIES[seat.body_fi];
  if (seat.organisation_kind !== 'county' || !body) return null;
  const fi = seat.organisation_fi.endsWith(' hyvinvointialue')
    ? `${seat.organisation_fi.slice(0, -' hyvinvointialue'.length)} ${body.fi}`
    : null;
  if (locale === 'sv' && seat.organisation_sv?.endsWith(' välfärdsområde')) return `${seat.organisation_sv}${body.sv}`;
  if (locale === 'en') {
    const place = seat.organisation_slug ? COUNTY_PLACE_EN[seat.organisation_slug] : undefined;
    if (place) return `${place} ${body.en}`;
  }
  return fi;
}

/** One line for a seat: "Eduskunta, Pirkanmaan vaalipiiri" or "Valtiovarainministeri" or "Pirkanmaan aluevaltuusto". */
export function seatSummary(seat: PersonSeat, locale: Locale): string {
  const org = organisationName(seat, locale);
  const body = bodyName(seat, locale);
  const role = seat.role === 'member' ? null : roleLabel(seat.role, locale);
  if (seat.organisation_kind === 'government') return body;
  const council = councilName(seat, locale);
  const authority = authorityName(seat, locale);
  const parts = council
    ? [council, role]
    : authority
      ? [authority, role, constituency(seat, locale)]
      : [org, body !== org ? body : null, role, constituency(seat, locale)];
  return parts.filter(Boolean).join(', ');
}

/**
 * The person's party: their current party membership, else the party of a
 * current seat (county councillors' parties come with their seats, from the
 * 2025 county election), else of their latest seat.
 */
export function personParty(person: Person): Party | null {
  if (person.party) return person.party;
  const current = currentSeats(person).find((s) => s.party);
  if (current?.party) return current.party;
  const latest = [...person.seats].filter((s) => s.party).sort((a, b) => (b.starts_on ?? '').localeCompare(a.starts_on ?? ''))[0];
  return latest?.party ?? null;
}

/** The main current seats for the list: Eduskunta and councils, committees left out. */
export function headlineSeats(person: Person): PersonSeat[] {
  const current = currentSeats(person);
  const main = current.filter(
    (s) => s.organisation_kind === 'government' || s.organisation_kind !== 'parliament' || s.body_fi === 'Eduskunta' || s.body_fi === 'Täysistunto',
  );
  return main.length > 0 ? main : current.slice(0, 1);
}

/** Where the person sits now, for the site search: their first main seat's organisation ("Tampere", "Eduskunta"). */
export function personPlace(person: Person, locale: Locale): string | null {
  const seat = headlineSeats(person)[0];
  return seat ? organisationName(seat, locale) : null;
}

/** Share of `part` in `whole` as a whole percent, or empty with no data. */
function percent(part: number, whole: number, locale: Locale): string {
  return whole === 0 ? '' : `${formatNumber(Math.round((100 * part) / whole), locale)} %`;
}

/**
 * Eduskunta's old profile addresses (/FI/kansanedustajat/Sivut/414.aspx)
 * no longer reach the member's page since the site was renewed; the
 * pipeline now stores the new form, this covers rows stored before.
 */
export function currentUrl(url: string): string {
  return url.replace(/^https:\/\/www\.eduskunta\.fi\/FI\/kansanedustajat\/Sivut\/(\d+)\.aspx$/, 'https://www.eduskunta.fi/kansanedustajat-ja-toimielimet/kansanedustajat/$1');
}

/** A link's text: an Eduskunta profile in full, at its current address; others by their label. */
function linkText(link: PersonLink): string {
  const url = currentUrl(link.url);
  return url.startsWith('https://www.eduskunta.fi/') ? url : (link.label ?? link.url);
}

function linkLabel(link: PersonLink, locale: Locale): string {
  const p = getDictionary(locale).person;
  const kinds: Record<PersonLink['kind'], string> = {
    email: p.email,
    phone: p.phone,
    website: p.website,
    official: p.official,
    social: p.social,
    wikipedia: p.wikipedia,
  };
  return kinds[link.kind] ?? link.kind;
}

/** The person's votes table header. */
function votesHead(p: ReturnType<typeof getDictionary>['person']): SafeHtml {
  return html`<thead>
<tr>
<th scope="col" data-type="text">${p.date}</th>
<th scope="col" data-type="text">${p.body}</th>
<th scope="col" data-type="text">${p.question}</th>
<th scope="col" data-type="text">${p.choice}</th>
<th scope="col" data-type="text">${p.partyMajority}</th>
<th scope="col" data-type="text">${p.outcome}</th>
</tr>
</thead>`;
}

/**
 * The votes table and its filters. Every row carries the values the filters
 * test (data-body, data-choice, data-against, data-text), so
 * src/client/person-filter.ts can hide rows without knowing the columns.
 * The filters are hidden in the HTML and shown by that script.
 */
function votesSection(ballots: readonly PersonBallot[], locale: Locale, title: string): SafeHtml {
  const t = getDictionary(locale);
  const p = t.person;
  const bodies = [...new Set(ballots.map((b) => bodyName(b, locale)))];
  const choices: Choice[] = ['yes', 'no', 'blank', 'absent'];
  const against = (b: PersonBallot) =>
    b.party_majority !== null && b.choice !== 'absent' && b.choice !== b.party_majority;

  const rows = ballots.map(
    (b) => html`<tr data-body="${bodyName(b, locale)}" data-choice="${b.choice}" data-against="${against(b) ? '1' : '0'}" data-text="${b.question.toLowerCase()}">
<td class="nowrap meta" data-sort="${b.held_on}">${formatDate(b.held_on, locale)}</td>
<td class="meta">${bodyName(b, locale)}</td>
<td class="vote-name"><a href="${meetingPath(locale, b.meeting_id)}">${b.section_no ? `§ ${b.section_no} ` : ''}${b.question}</a>${
      b.status === 'needs_review' && html` <span class="muted">(${p.inReview})</span>`
    }</td>
<td data-label="${p.choice}"><strong>${choiceLabel(b.choice, locale)}</strong></td>
<td data-label="${p.partyMajority}">${b.party_majority ? choiceLabel(b.party_majority, locale) : ''}</td>
<td data-label="${p.outcome}">${b.outcome ? choiceLabel(b.outcome, locale) : ''}</td>
</tr>
`,
  );

  // No votes: a plain, unfolded table with the note in its middle (no filters, no fade, no button).
  if (rows.length === 0) {
    return html`<section id="votes" aria-labelledby="votes-heading">
<h2 id="votes-heading">${p.votesHeading}${recordedTip(locale)}</h2>
${tablePanel(html`<div class="scroll">
<table class="stack person-votes votes-empty">
${votesHead(p)}
<tbody>
<tr class="empty"><td colspan="6">${p.votesEmpty}</td></tr>
</tbody>
</table>
</div>`)}
</section>`;
  }

  return html`<section id="votes" aria-labelledby="votes-heading">
<h2 id="votes-heading">${p.votesHeading}${recordedTip(locale)}</h2>
${tablePanel(peek(
  html`<form class="vote-filters" aria-label="${p.filter}" hidden data-person-filter>
<input type="search" name="q" placeholder="${p.search}" aria-label="${p.search}">
<select name="body" aria-label="${p.body}">
<option value="">${p.allBodies}</option>
${bodies.map((b) => html`<option value="${b}">${b}</option>\n`)}</select>
<select name="choice" aria-label="${p.choice}">
<option value="">${p.allChoices}</option>
${choices.map((c) => html`<option value="${c}">${choiceLabel(c, locale)}</option>\n`)}</select>
<label><input type="checkbox" name="against"> ${p.againstParty}</label>
<output class="muted" data-label="${p.shown}" aria-live="polite"></output>
</form>
<div class="scroll">
<table class="sortable stack filtered-votes person-votes">
${votesHead(p)}
<tbody>
${rows}</tbody>
</table>
</div>`,
  locale,
  { title },
))}
</section>`;
}

/**
 * The ballots cast in a seat: same organisation and body (an MP's
 * Eduskunta seat takes the plenary votes), within the seat's dates. Null
 * where Vahti records no votes at all (ministers, Eduskunta committees,
 * organisations it does not collect), so the table leaves those cells empty
 * rather than showing a zero.
 */
export function seatBallots(seat: PersonSeat, ballots: readonly PersonBallot[]): PersonBallot[] | null {
  if (!seat.organisation_slug || seat.organisation_kind === 'government') return null;
  const parliament = seat.organisation_kind === 'parliament';
  if (parliament && seat.body_fi !== 'Eduskunta' && seat.body_fi !== 'Täysistunto') return null;
  return ballots.filter(
    (b) =>
      b.organisation_slug === seat.organisation_slug &&
      (parliament ? b.body_kind === 'plenary' : b.body_fi === seat.body_fi) &&
      (!seat.starts_on || b.held_on >= seat.starts_on) &&
      (!seat.ends_on || b.held_on <= seat.ends_on),
  );
}

/** Recorded votes, attendance and votes with the party majority, for one seat. */
function seatFigures(cast: readonly PersonBallot[] | null, locale: Locale): [string, string, string] {
  if (!cast) return ['', '', ''];
  const present = cast.filter((b) => b.choice !== 'absent');
  const withParty = present.filter((b) => b.party_majority !== null);
  return [
    formatNumber(cast.length, locale),
    percent(present.length, cast.length, locale),
    percent(withParty.filter((b) => b.choice === b.party_majority).length, withParty.length, locale),
  ];
}

/**
 * Days in the seat: from its start to its end, or to `today` while it is
 * open; empty when the start is not known. Person pages are rendered on
 * request (src/pages.ts), so an open seat's count is the day's.
 */
export function seatDays(seat: Pick<PersonSeat, 'starts_on' | 'ends_on'>, today: string, locale: Locale): string {
  if (!seat.starts_on) return '';
  const end = seat.ends_on ?? today;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${seat.starts_on}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? formatNumber(days, locale) : '';
}

function seatsSection(person: Person, ballots: readonly PersonBallot[], locale: Locale, today = new Date().toISOString().slice(0, 10)): SafeHtml | false {
  const p = getDictionary(locale).person;
  if (person.seats.length === 0) return false;
  const figureLabels = [p.voteCount, p.attendance, p.partyLine, p.days];
  const row = (s: PersonSeat) => {
    const org = organisationName(s, locale);
    const body = bodyName(s, locale);
    const place =
      s.organisation_kind === 'government' ? org : body === org ? org : (authorityName(s, locale) ?? `${org}: ${body}`);
    const title = s.title && s.title !== body && s.organisation_kind === 'government' ? ` (${s.title})` : '';
    return html`<tr${s.ends_on !== null ? html` class="former"` : ''}>
<td>${s.organisation_slug ? html`<a href="${regionPath(locale, s.organisation_slug)}">${place}</a>` : place}</td>
<td>${s.organisation_kind === 'government' ? `${body}${title}` : roleLabel(s.role, locale)}</td>
<td>${constituency(s, locale) ?? ''}</td>
<td>${s.party ? html`<a href="${partyPath(locale, s.party)}">${partyAbbreviation(s.party, locale)}</a>` : ''}</td>
<td${s.source === 'ballots' ? html` title="${p.ballotDates}"` : ''}>${period(s, locale)}</td>
${[...seatFigures(seatBallots(s, ballots), locale), seatDays(s, today, locale)].map((v, i) => html`<td class="num" data-label="${figureLabels[i]}">${v}</td>`)}
</tr>
`;
  };
  return html`<section aria-labelledby="seats-heading">
<h2 id="seats-heading">${p.seatsHeading}</h2>
<div class="scroll">
<table class="person-seats">
<thead>
<tr><th scope="col">${p.body}</th><th scope="col">${p.role}</th><th scope="col">${p.constituency}</th><th scope="col">${p.party}</th><th scope="col">${p.period}</th><th scope="col" class="num">${p.voteCount}${recordedTip(locale, 'table')}</th><th scope="col" class="num">${p.attendance}</th><th scope="col" class="num">${p.partyLine}</th><th scope="col" class="num">${p.days}</th></tr>
</thead>
<tbody>
${person.seats.map(row)}</tbody>
</table>
</div>
</section>`;
}

/** The group's name in the page's language; Finnish is the default and the fallback. */
function groupName(span: PartySpan, locale: Locale): string | null {
  if (locale === 'sv' && span.group_name_sv) return span.group_name_sv;
  if (locale === 'en' && span.group_name_en) return span.group_name_en;
  return span.group_name;
}

function partiesSection(person: Person, locale: Locale): SafeHtml | false {
  const p = getDictionary(locale).person;
  if (person.parties.length < 2 && !person.parties.some((s) => s.group_name)) return false;
  return html`<section aria-labelledby="parties-heading">
<h2 id="parties-heading">${p.partyHistoryHeading}</h2>
<div class="scroll">
<table class="person-parties">
<thead>
<tr><th scope="col">${p.party}</th><th scope="col">${p.group}</th><th scope="col">${p.period}</th></tr>
</thead>
<tbody>
${person.parties.map(
  (s) => html`<tr${s.ends_on !== null ? html` class="former"` : ''}><td>${partyLabel(s.party, locale)}</td><td>${groupName(s, locale) ?? ''}</td><td>${period(s, locale)}</td></tr>\n`,
)}</tbody>
</table>
</div>
</section>`;
}

/** Other spellings of the name and the person's ids, as rows under the contact details. */
function identityRows(person: Person, locale: Locale): SafeHtml {
  const p = getDictionary(locale).person;
  // Word order does not count: "Esimerkki Aino" is not another spelling of "Aino Esimerkki".
  const keyOf = (name: string) => foldName(name).split(' ').sort().join(' ');
  const shown = new Set([keyOf(person.display_name), keyOf(`${person.given_names ?? ''} ${person.family_name}`)]);
  const other = person.names.filter((n) => {
    const key = keyOf(n);
    if (shown.has(key)) return false;
    shown.add(key);
    return true;
  });
  const eduskunta = person.identifiers.find((i) => i.scheme === 'eduskunta');
  const others = person.identifiers.filter((i) => i.scheme !== 'eduskunta');
  return html`${other.length > 0 && html`<div><dt>${p.alsoWritten}</dt><dd>${other.join(', ')}</dd></div>\n`}</dl>
<details class="person-ids">
<summary>${CHEVRON_DOWN}${p.idsHeading}</summary>
<dl class="contact">
${eduskunta && html`<div><dt>${p.eduskuntaId}</dt><dd>${eduskunta.value}</dd></div>\n`}${others.map(
    (i) => html`<div><dt>${i.scheme}</dt><dd>${i.value}</dd></div>\n`,
  )}<div><dt>${p.vahtiId}</dt><dd class="vahtija-id">${person.uuid}</dd></div>
</dl>
</details>
`;
}

/** Lucide's chevron-down (ISC), turned up by CSS while the ids are open. */
const CHEVRON_DOWN = raw(
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6"/></svg>',
);

export function renderPerson(locale: Locale, data: PersonData): string {
  const t = getDictionary(locale);
  const p = t.person;
  const { person, ballots } = data;
  const fullName = person.given_names ? `${person.given_names} ${person.family_name}` : null;
  const shownParty = personParty(person);
  const party = partyLabel(shownParty, locale);
  const former = formerParties(person);
  const contact = person.links.filter((l) => l.kind === 'email' || l.kind === 'phone');
  const sites = person.links.filter((l) => l.kind !== 'email' && l.kind !== 'phone');
  const about: [string, string][] = [
    ...(fullName && fullName !== person.display_name ? [[p.officialName, fullName] as [string, string]] : []),
    ...(person.birth_date
      ? [[p.born, [formatDate(person.birth_date, locale), person.birth_place].filter(Boolean).join(', ')] as [string, string]]
      : []),
    ...(person.home_municipality ? [[p.homeMunicipality, person.home_municipality] as [string, string]] : []),
    ...(person.profession ? [[p.profession, person.profession] as [string, string]] : []),
  ];

  const body = html`${person.source === 'ballot' && html`<p class="mock-note">${p.fromMinutesNote}</p>`}
<section class="hero person-hero" aria-labelledby="person-heading">
${
  data.portrait
    ? html`<figure class="portrait"><img src="${data.portrait.src}" width="${data.portrait.width}" height="${data.portrait.height}" alt="${person.display_name}" decoding="async"></figure>`
    : html`<figure class="portrait portrait-none">${PORTRAIT_PLACEHOLDER}</figure>`
}
<div class="hero-text">
<h1 id="person-heading">${person.display_name}</h1>
${party && html`<p>${party}</p>`}
${former.length > 0 && html`<p class="muted">${p.formerParties}: ${former.map((f, i) => html`${i > 0 ? ', ' : ''}<a href="${partyPath(locale, f.party)}">${partyName(f.party, locale)}</a>${f.until ? ` (${formatDate(f.until, locale)})` : ''}`)}</p>`}
${headlineSeats(person).map((s) => html`<p>${seatSummary(s, locale)}</p>\n`)}${
  about.length > 0 && html`<dl class="facts">
${about.map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>\n`)}</dl>`
}</div>
<div class="hero-side">
${data.logo && shownParty && html`<a class="person-party-logo" href="${partyPath(locale, shownParty)}"><img src="${data.logo}" alt="${t.party.logo}: ${partyName(shownParty, locale)}"></a>`}
<dl class="contact" aria-label="${p.contact}">
${[...contact, ...sites].map(
  (l) =>
    html`<div><dt>${linkLabel(l, locale)}</dt><dd><a href="${currentUrl(l.url)}"${l.kind === 'email' || l.kind === 'phone' ? '' : html` target="_blank" rel="external"`}>${linkText(l)}</a></dd></div>\n`,
)}${identityRows(person, locale)}</div>
</section>
${columns(
  votesSection(ballots, locale, `${person.display_name}: ${p.votesHeading}`),
  html`${personCharts(ballots, locale)}${seatsSection(person, ballots, locale)}${partiesSection(person, locale)}`,
)}`;

  const seo = getDictionary(locale).seo;
  return contentPage({
    share: personShare(locale, person.slug, person.display_name, ballots.length),
    wide: true,
    locale,
    title: person.display_name,
    body,
    description: (shownParty ? seo.personParty.replace('{party}', partyName(shownParty, locale)) : seo.person).replace('{name}', person.display_name),
    structuredData: [
      {
        '@type': 'Person',
        name: person.display_name,
        url: absolute(personPath(locale, person.slug)),
        ...(person.given_names ? { givenName: person.given_names } : {}),
        familyName: person.family_name,
        ...(shownParty ? { affiliation: { '@type': 'Organization', name: partyName(shownParty, locale) } } : {}),
        ...(person.links.some((l) => ['official', 'website', 'wikipedia'].includes(l.kind))
          ? { sameAs: person.links.filter((l) => ['official', 'website', 'wikipedia'].includes(l.kind)).map((l) => l.url) }
          : {}),
      },
    ],
    scripts: ['person-filter', 'share', ...(ballots.length > 0 ? ['table-sort', 'peek'] : [])],
    breadcrumbs: [
      { href: peoplePath(locale), label: p.indexTitle },
      { href: '', label: person.display_name },
    ],
    pathFor: (l) => personPath(l, person.slug),
    // A name of one word ('Uusitalo') is a misread or an unresolved ballot,
    // not a page to offer search engines (vahti-db check person-name-suspect).
    noindex: !hasFullName(person),
  });
}

/** Whether a person has at least a given name and a family name. */
export function hasFullName(person: Pick<Person, 'display_name'>): boolean {
  return person.display_name.trim().split(/\s+/).length > 1;
}

/** Area filter value for every seat at a level: "level-county". */
const LEVEL_AREA_PREFIX = 'level-';

/** Area filter value of a seat: the organisation's slug, or its folded name when Vahti does not collect it. */
function areaOf(seat: PersonSeat): string {
  return seat.organisation_slug ?? `x-${foldName(seat.organisation_fi).replace(/ /g, '-')}`;
}

/**
 * The representatives browser: every person in a sortable table, with a
 * search box and filters (src/client/people-filter.ts) for name, party,
 * area and constituency. The search box is pre-filled from ?q=, so other
 * pages can link to /person/?q=<name>. The filters are hidden in the HTML
 * and shown by that script; without it the whole list is shown.
 */
export function renderPeople(locale: Locale, people: readonly Person[], ballotsOf: ReadonlyMap<number, readonly PersonBallot[]> = new Map()): string {
  const p = getDictionary(locale).person;

  const parties = new Map<string, Party>();
  const areas = new Map<string, { name: string; kind: string; aliases: string[] }>();
  const districts = new Map<string, string>();
  for (const person of people) {
    // Local lists are one council's each: they filter as the independents' group.
    const party = partyGroup(personParty(person));
    if (party) parties.set(party.slug, party);
    for (const s of person.seats) {
      if (s.organisation_kind !== 'government') {
        const name = organisationName(s, locale);
        const aliases = otherNames(
          { slug: s.organisation_slug, name_fi: s.organisation_fi, name_sv: s.organisation_sv, genitive_fi: s.organisation_genitive_fi },
          name,
          [s.body_fi],
        );
        // A person with a council and a board seat in one place: both authorities' names.
        const known = areas.get(areaOf(s))?.aliases ?? [];
        areas.set(areaOf(s), { name, kind: s.organisation_kind, aliases: [...new Set([...known, ...aliases])] });
      }
      const d = constituency(s, locale);
      if (d) districts.set(foldName(s.constituency_fi ?? d), d);
    }
  }
  const collator = new Intl.Collator(locale);
  const byName = <T,>(entries: Iterable<[string, T]>, name: (v: T) => string) =>
    [...entries].sort((a, b) => collator.compare(name(a[1]), name(b[1])));
  // Parties by their current seats in Eduskunta, most first; the rest by name.
  const eduskuntaSeats = new Map<string, number>();
  for (const person of people) {
    const party = personParty(person);
    if (party && currentSeats(person).some((s) => s.organisation_kind === 'parliament' && s.role !== 'deputy')) {
      eduskuntaSeats.set(party.slug, (eduskuntaSeats.get(party.slug) ?? 0) + 1);
    }
  }
  const byEduskuntaSeats = byName(parties, (party) => partyName(party, locale)).sort(
    ([a], [b]) => (eduskuntaSeats.get(b) ?? 0) - (eduskuntaSeats.get(a) ?? 0),
  );
  const levelNames = getDictionary(locale).levels;
  const areaGroups = LEVELS.map((level) => ({
    level,
    label: levelNames[level].name,
    all: levelNames[level].all,
    options: byName(
      [...areas].filter(([, a]) => levelOf(a.kind) === level),
      (a) => a.name,
    ),
  })).filter((g) => g.options.length > 0);

  /** Attendance and votes with the party majority over all the person's recorded votes: [sort key, text]; -1 sorts an empty one last. */
  const shares = (cast: readonly PersonBallot[]): [number, string][] => {
    const present = cast.filter((b) => b.choice !== 'absent');
    const withParty = present.filter((b) => b.party_majority !== null);
    const same = withParty.filter((b) => b.choice === b.party_majority).length;
    return [
      [cast.length > 0 ? present.length / cast.length : -1, percent(present.length, cast.length, locale)],
      [withParty.length > 0 ? same / withParty.length : -1, percent(same, withParty.length, locale)],
    ];
  };

  const row = (person: Person) => {
    const party = personParty(person);
    const current = currentSeats(person).length > 0;
    const searchText = foldName([person.display_name, person.given_names ?? '', ...person.names].join(' '));
    const seatAreas = [...new Set(person.seats.filter((s) => s.organisation_kind !== 'government').map(areaOf))];
    const seatLevels = [...new Set(person.seats.map((s) => levelOf(s.organisation_kind)).filter(Boolean))];
    const seatDistricts = [...new Set(person.seats.map((s) => s.constituency_fi && foldName(s.constituency_fi)).filter(Boolean))];
    const headline = current ? headlineSeats(person) : [];
    return html`<tr data-search="${searchText}" data-party="${partyGroup(party)?.slug ?? ''}" data-areas="${seatAreas.join(' ')}" data-levels="${seatLevels.join(' ')}" data-districts="${seatDistricts.join('|')}" data-current="${current ? '1' : '0'}">
<td data-sort="${person.sort_key}"><a href="${personPath(locale, person.slug)}">${person.display_name}</a></td>
<td>${party ? html`<a href="${partyPath(locale, party)}"><abbr title="${partyName(party, locale)}">${partyAbbreviation(party, locale)}</abbr></a>` : ''}</td>
<td>${headline.length > 0 ? headline.map((s, i) => html`${i > 0 && html`<br>`}${seatSummary(s, locale)}`) : html`<span class="muted">${p.former}</span>`}</td>
<td data-sort="${person.ballot_count}" class="num">${formatNumber(person.ballot_count, locale)}</td>
${shares(ballotsOf.get(person.id) ?? []).map(([sort, text], i) => html`<td data-sort="${sort}" class="num" data-label="${[p.attendance, p.partyLine][i]}">${text}</td>`)}
</tr>
`;
  };

  const body = html`<h1>${p.indexTitle}</h1>
${
  people.length === 0
    ? html`<p class="muted">${p.indexEmpty}</p>`
    : peek(
        html`<form class="vote-filters people-filters" role="search" aria-label="${p.filterPeople}" hidden data-people-filter>
<input type="search" name="q" placeholder="${p.searchName}" aria-label="${p.searchName}" autocomplete="off">
<select name="party" aria-label="${p.party}">
<option value="">${p.allParties}</option>
${byEduskuntaSeats.map(
  ([slug, party]) => {
    const abbr = partyAbbreviationShown(party, locale);
    return html`<option value="${slug}">${partyName(party, locale)}${abbr && ` (${abbr})`}</option>\n`;
  },
)}</select>
<select name="area" aria-label="${p.allAreas}">
<option value="">${p.allAreas}</option>
${areaGroups.map(
  (g) => html`<optgroup label="${g.label}">
<option value="${LEVEL_AREA_PREFIX}${g.level}" data-group-head>${g.all}</option>
${g.options.map(([value, a]) => html`<option value="${value}"${a.aliases.length > 0 && html` data-aliases="${a.aliases.join('|')}"`}>${a.name}</option>\n`)}</optgroup>
`,
)}</select>
${
  districts.size > 0 &&
  html`<select name="district" aria-label="${p.constituency}">
<option value="">${p.allDistricts}</option>
${byName(districts, (d) => d).map(([value, d]) => html`<option value="${value}">${d}</option>\n`)}</select>`
}
<label><input type="checkbox" name="former"> ${p.includeFormer}</label>
<output class="muted" data-label="${p.shown}" aria-live="polite"></output>
</form>
<div class="scroll">
<table class="sortable people-table">
<thead>
<tr>
<th scope="col" data-type="text">${p.name}</th>
<th scope="col" data-type="text">${p.party}</th>
<th scope="col" data-type="text">${p.where}</th>
<th scope="col" data-type="number">${p.voteCount}${recordedTip(locale, 'table')}</th>
<th scope="col" data-type="number">${p.attendance}</th>
<th scope="col" data-type="number">${p.partyLine}</th>
</tr>
</thead>
<tbody>
${people.map(row)}</tbody>
</table>
</div>`,
        locale,
        { title: p.indexTitle },
      )
}`;
  return layout({
    locale,
    title: p.indexTitle,
    body,
    description: getDictionary(locale).seo.people,
    scripts: people.length > 0 ? ['people-filter', 'table-sort', 'peek'] : [],
    pathFor: peoplePath,
  });
}
