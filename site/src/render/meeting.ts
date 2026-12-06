import { formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import type { AgendaItem, MeetingSummary, Region, VoteSummary } from '../db/index.ts';
import { levelOf } from '../levels.ts';
import type { PartyBallot } from '../parties.ts';
import { html, type SafeHtml } from './html.ts';
import { layout, levelPath, meetingPath, regionPath, voteHref, type Crumb } from './layout.ts';
import { voteTable } from './vote.ts';

export interface MeetingData {
  meeting: MeetingSummary;
  items: readonly AgendaItem[];
  /** The meeting's votes and their ballots, with parties worked out; empty before step 3. */
  votes?: readonly VoteSummary[];
  ballots?: readonly PartyBallot[];
  /** The meeting's organisation, for the breadcrumbs (level, region). */
  region?: Region;
}

/** Link to a page of a PDF; browsers' built-in viewers honour #page=N. */
function pdfPageUrl(url: string, page: number): string {
  return `${url.split('#')[0]}#page=${page}`;
}

export function meetingTitle(meeting: MeetingSummary, locale: Locale): string {
  const body = localisedName({ name_fi: meeting.body_fi, name_sv: meeting.body_sv }, locale);
  return `${body} ${formatDate(meeting.held_on, locale)}`;
}

/**
 * An agenda item as a row of the items table: §, the matter with its
 * sources under it, and its votes, each linking to the vote's own page (a
 * vote without one yet still opens on this page, #v12). An item that may
 * hold an unrecorded vote says so in the votes column.
 */
function itemRow(item: AgendaItem, votes: readonly VoteSummary[], locale: Locale): SafeHtml {
  const dict = getDictionary(locale);
  const t = dict.meeting;
  // Items with votes count as candidates for the "only votes" filter too.
  const candidate = item.vote_candidate === 1 || votes.length > 0;
  const links: SafeHtml[] = [];
  if (item.source === 'item_page') {
    links.push(html`<a href="${item.source_url}" target="_blank" rel="external">${t.itemPage}</a>`);
  }
  if (item.minutes_url && item.minutes_page) {
    links.push(
      html`<a href="${pdfPageUrl(item.minutes_url, item.minutes_page)}" target="_blank" rel="external">${t.minutesPage} ${item.minutes_page}</a>`,
    );
  } else if (item.source === 'minutes_pdf') {
    links.push(html`<a href="${item.source_url}" target="_blank" rel="external">${t.fromMinutes}</a>`);
  }
  return html`<tr id="s${item.section_no}" data-candidate="${candidate ? '1' : '0'}">
<td class="num" data-sort="${Number.parseFloat(item.section_no ?? '') || 0}">${item.section_no}</td>
<td class="vote-name">${item.title ?? ''}${links.length > 0 && html`<span class="vote-org">${links.map((l, i) => html`${i > 0 && ' · '}${l}`)}</span>`}</td>
<td class="meta" data-sort="${votes.length}">${
    votes.length > 0
      ? votes.map(
          (v, i) =>
            html`${i > 0 && html`<br>`}<a id="v${v.id}" href="${voteHref(locale, v)}">${t.vote} ${v.seq}</a>`,
        )
      : item.vote_candidate === 1 && html`<span class="muted" title="${t.candidateNote}">${t.candidate}</span>`
  }</td>
</tr>
`;
}

/**
 * A meeting page is an index (each vote's own page holds the vote): the
 * meeting's votes as the votes table, then its agenda items as a table.
 * The data's ballots are for the API (src/api.ts), not shown here.
 */
export function renderMeeting(locale: Locale, data: MeetingData): string {
  const dict = getDictionary(locale);
  const t = dict.meeting;
  const { meeting, items } = data;
  const votes = data.votes ?? [];
  // The "only votes" filter hides nothing when every item has a vote (Eduskunta).
  const filterable =
    (meeting.vote_candidates > 0 || votes.length > 0) &&
    items.some((i) => i.vote_candidate !== 1 && !votes.some((v) => v.agenda_item_id === i.id));
  const title = meetingTitle(meeting, locale);

  const list =
    items.length === 0
      ? html`<p>${t.noItems}</p>`
      : html`${
          filterable &&
          html`<p class="filter" hidden><label><input type="checkbox" id="only-candidates"> ${t.onlyCandidates}</label></p>`
        }
<div class="scroll">
<table class="sortable vote-table items">
<thead><tr><th scope="col" class="num" data-type="number">§</th><th scope="col" data-type="text">${dict.votePage.item}</th><th scope="col" data-type="number">${dict.votes.heading}</th></tr></thead>
<tbody>
${items.map((item) => itemRow(item, votes.filter((v) => v.agenda_item_id === item.id), locale))}</tbody>
</table>
</div>`;

  const level = data.region ? levelOf(data.region.kind) : null;
  const breadcrumbs: Crumb[] = [
    ...(level ? [{ href: levelPath(locale, level), label: dict.levels[level].name }] : []),
    ...(data.region && !(level === 'parliament')
      ? [{ href: regionPath(locale, data.region.slug), label: localisedName(data.region, locale) }]
      : []),
    { href: '', label: title },
  ];

  // Where the meeting was, in place of the visible breadcrumbs, as on a vote page.
  const org = localisedName({ name_fi: meeting.organisation_fi, name_sv: meeting.organisation_sv }, locale);
  const bodyName = localisedName({ name_fi: meeting.body_fi, name_sv: meeting.body_sv }, locale);
  const context = html`${
    level === 'parliament'
      ? html`<a href="${levelPath(locale, 'parliament')}">${org}</a> · `
      : data.region
        ? html`<a href="${regionPath(locale, data.region.slug)}">${org}</a> · `
        : org !== bodyName && `${org} · `
  }${bodyName} · <time datetime="${meeting.held_on.slice(0, 10)}">${formatDate(meeting.held_on, locale)}</time>`;

  const body = html`<section class="page-head" aria-labelledby="meeting-heading">
<div class="page-head-text">
<h1 id="meeting-heading">${title}</h1>
<p><a href="${meeting.source_url}" target="_blank" rel="external">${t.source}</a></p>
${
  (meeting.missing_files ?? 0) > 0 &&
  html`<p class="muted">${
    meeting.missing_files === 1
      ? t.missingOne
      : t.missingMany.replace('{n}', formatNumber(meeting.missing_files ?? 0, locale))
  }</p>`
}
</div>
</section>
${
  votes.length > 0 &&
  html`<section aria-labelledby="votes-heading">
<h2 id="votes-heading">${t.votesHeading} (${votes.length})</h2>
${voteTable(votes, locale, { place: false, organisation: false })}
</section>`
}
<section aria-labelledby="items-heading">
<h2 id="items-heading">${t.itemsHeading} (${items.length})</h2>
${list}
</section>`;

  return layout({
    locale,
    title,
    body,
    description: getDictionary(locale).seo.meeting.replace('{name}', title),
    scripts: [...(filterable ? ['item-filter'] : []), 'table-sort'],
    breadcrumbs,
    context,
    section: level ?? undefined,
    pathFor: (l) => meetingPath(l, meeting.id),
  });
}
