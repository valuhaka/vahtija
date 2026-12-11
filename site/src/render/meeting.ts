/**
 * A meeting's own page, /kokoukset/<id>/: the document's index, laid out
 * like a vote page. On top the line of where it was (region, body, date) and
 * the title; then one table of the agenda items, each a subtitle row with
 * the meeting's votes on it under it, sortable by its § (the default
 * order), folding into a card when long (src/client/peek.ts). At the end
 * the share, report, authority and source buttons, with the seats of the
 * body that met beside them: in the bottom right corner on a wide screen,
 * between the table and the buttons on a phone.
 */
import { formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import type { AgendaItem, MeetingSummary, Region, VoteSummary } from '../db/index.ts';
import { levelOf } from '../levels.ts';
import type { PartyBallot } from '../parties.ts';
import type { FigureSeat } from '../seat-figures.ts';
import { apiMeetingFile } from '../api.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { SITE_ORIGIN, aboutPath, levelPath, meetingPath, regionPath, voteHref, type Crumb } from './layout.ts';
import { SOURCE_ICON, contentPage, tablePanel, type PageLink } from './content-page.ts';
import { peek } from './card-table.ts';
import { councilFigure, parliamentFigure, seatLegend } from './seat-figures.ts';
import { countText, reviewBadge } from './vote.ts';
import { sidesOf } from './vote-page.ts';

/**
 * The seats of the bodies of one organisation, as the build writes them for
 * the meeting pages (src/pages.ts seatsShardFile): Eduskunta's hall, or a
 * council and its board. A board's seats are its members, councillors or not.
 */
export interface OrganisationSeats {
  hall?: readonly FigureSeat[];
  council?: readonly FigureSeat[];
  board?: readonly FigureSeat[];
}

/** The seats a meeting page shows: the body that met, drawn as a hall or a half circle. */
export interface MeetingSeats {
  kind: 'hall' | 'council' | 'board';
  seats: readonly FigureSeat[];
}

export interface MeetingData {
  meeting: MeetingSummary;
  items: readonly AgendaItem[];
  /** The meeting's votes and their ballots, with parties worked out; empty before step 3. */
  votes?: readonly VoteSummary[];
  ballots?: readonly PartyBallot[];
  /** The meeting's organisation, for the breadcrumbs (level, region). */
  region?: Region;
  /**
   * The seats of the body that met. Kept out of the shards (each
   * organisation's are in one file, src/pages.ts); the Worker adds them.
   */
  seats?: MeetingSeats;
}

/** The seats of the body a meeting was held by, from its organisation's: none for a committee. */
export function meetingSeats(meeting: Pick<MeetingSummary, 'body_kind'>, org: OrganisationSeats | null | undefined): MeetingSeats | undefined {
  if (!org) return undefined;
  const pick = (kind: MeetingSeats['kind'], seats: readonly FigureSeat[] | undefined) =>
    seats && seats.length > 0 ? { kind, seats } : undefined;
  if (meeting.body_kind === 'plenary') return pick('hall', org.hall);
  if (meeting.body_kind === 'council') return pick('council', org.council);
  if (meeting.body_kind === 'board') return pick('board', org.board);
  return undefined;
}

/** Link to a page of a PDF; browsers' built-in viewers honour #page=N. */
function pdfPageUrl(url: string, page: number): string {
  return `${url.split('#')[0]}#page=${page}`;
}

export function meetingTitle(meeting: MeetingSummary, locale: Locale): string {
  const body = localisedName({ name_fi: meeting.body_fi, name_sv: meeting.body_sv }, locale);
  return `${body} ${formatDate(meeting.held_on, locale)}`;
}

/** A building with columns: the authority's own page. */
const AUTHORITY_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M2.5 7.5 10 3l7.5 4.5M4 7.5v8M8 7.5v8M12 7.5v8M16 7.5v8M2.5 17h15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
);

const CHOICES = ['yes', 'no', 'absent', 'blank'] as const;

/** A § as a number to sort by: "104" is 104, "12 a" is 12. */
const sectionKey = (section: string | null | undefined) => Number.parseFloat(section ?? '') || 0;

/** What a vote was between, for its row under the item: "Pohjaehdotus / Virtasen ehdotus", else its question. */
function voteBetween(vote: VoteSummary): string {
  const sides = sidesOf(vote);
  if (sides.yes && sides.no) return `${sides.yes} / ${sides.no}`;
  return vote.item_title && vote.question !== vote.item_title ? vote.question : '';
}

/**
 * An agenda item as a subtitle row: its § in the index column, then its
 * title across the others with its sources under it. An item that may hold
 * an unrecorded vote says so.
 */
function itemRow(item: AgendaItem, votes: readonly VoteSummary[], locale: Locale): SafeHtml {
  const t = getDictionary(locale).meeting;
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
  return html`<tr class="group-head item-row" id="s${item.section_no}" data-group="i${item.id}" data-candidate="${candidate ? '1' : '0'}">
<td class="num idx" data-sort="${sectionKey(item.section_no)}">${item.section_no}</td>
<th scope="rowgroup" colspan="${CHOICES.length + 1}" class="item-title" data-sort="${item.title ?? ''}">${item.title ?? ''}${
    votes.length === 0 && item.vote_candidate === 1 && html` <span class="muted candidate" title="${t.candidateNote}">${t.candidate}</span>`
  }${links.length > 0 && html`<span class="vote-org">${links.map((l, i) => html`${i > 0 && ' · '}${l}`)}</span>`}</th>
</tr>
${votes.map((v) => voteRow(v, `i${item.id}`, locale, item.section_no))}`;
}

/**
 * A vote as a row under its item: its number after the item's, as Eduskunta
 * numbers an item's parts (3.7), what it was between, and the four counts.
 */
function voteRow(vote: VoteSummary, group: string, locale: Locale, section: string | null = null): SafeHtml {
  const dict = getDictionary(locale);
  const between = voteBetween(vote);
  return html`<tr class="group-member vote-row" data-group="${group}" data-candidate="1">
<td class="num idx" data-sort="${vote.seq}"><span class="sr-only">${dict.meeting.vote} </span>${section ? `${section}.${vote.seq}` : vote.seq}</td>
<td class="vote-name" data-sort="${between}"><a id="v${vote.id}" href="${voteHref(locale, vote)}">${dict.meeting.vote} ${vote.seq}</a>${reviewBadge(vote, locale)}${
    between && html`<span class="vote-org">${between}</span>`
  }</td>
${CHOICES.map((c) => {
  const n = vote.counts[c];
  const text = countText(n, locale);
  return html`<td class="num count" data-label="${dict.votes[c]}" data-sort="${n ?? -1}">${vote.outcome === c ? html`<strong>${text}</strong>` : text}</td>`;
})}
</tr>
`;
}

function csvCell(text: string | number | null): string {
  const s = text === null ? '' : String(text);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The table as a CSV file, in a data: link: an item's row, then a row per vote on it. */
function csvHref(items: readonly AgendaItem[], votesOf: (item: AgendaItem) => readonly VoteSummary[], locale: Locale): string {
  const dict = getDictionary(locale);
  const head = ['§', dict.votePage.item, dict.meeting.vote, ...CHOICES.map((c) => dict.votes[c]), 'URL'];
  const rows: string[] = [];
  for (const item of items) {
    rows.push([item.section_no, item.title ?? '', '', '', '', '', '', item.source_url].map(csvCell).join(','));
    for (const v of votesOf(item)) {
      rows.push(
        [item.section_no, voteBetween(v) || v.question, v.seq, ...CHOICES.map((c) => v.counts[c]), `${SITE_ORIGIN}${voteHref(locale, v)}`]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return `data:text/csv;charset=utf-8,${encodeURIComponent(`﻿${head.map(csvCell).join(',')}\n${rows.join('\n')}\n`)}`;
}

/** The seats of the body that met, with their colour key, for the page's corner. */
function seatsFigure(seats: MeetingSeats, title: string, region: Region | undefined, locale: Locale): SafeHtml {
  const t = getDictionary(locale).seats;
  const municipal = region?.kind === 'municipality';
  const noParty = municipal ? t.localLists : undefined;
  const board = municipal ? t.municipalBoard : t.countyBoard;
  if (seats.kind === 'hall') {
    return html`<div class="meeting-seats hall-figure">
${parliamentFigure(seats.seats, locale, levelPath(locale, 'parliament'))}
${seatLegend(seats.seats, locale, undefined, { label: t.ministers, note: t.ministersNote })}
</div>`;
  }
  return html`<div class="meeting-seats">
${councilFigure(seats.seats, locale, title, { noParty, board })}
${seatLegend(seats.seats, locale, noParty, seats.kind === 'council' ? { label: board, note: t.boardNote } : undefined)}
</div>`;
}

export function renderMeeting(locale: Locale, data: MeetingData): string {
  const dict = getDictionary(locale);
  const t = dict.meeting;
  const { meeting, items } = data;
  const votes = data.votes ?? [];
  const title = meetingTitle(meeting, locale);
  const votesOf = (item: AgendaItem) => votes.filter((v) => v.agenda_item_id === item.id).sort((a, b) => a.seq - b.seq);
  // Votes whose item is not among the items (none should be) still get rows, under an empty heading.
  const orphans = votes.filter((v) => !items.some((i) => i.id === v.agenda_item_id));
  // The "only votes" filter hides nothing when every item has a vote (Eduskunta).
  const filterable =
    (meeting.vote_candidates > 0 || votes.length > 0) &&
    items.some((i) => i.vote_candidate !== 1 && !votes.some((v) => v.agenda_item_id === i.id));

  const table =
    items.length === 0 && votes.length === 0
      ? html`<p class="muted">${t.noItems}</p>`
      : tablePanel(
          peek(
            html`${
              filterable &&
              html`<form class="vote-filters" hidden data-item-filter><label><input type="checkbox" id="only-candidates"> ${t.onlyCandidates}</label></form>`
            }
<div class="scroll">
<table class="sortable grouped stack vote-table meeting-table">
<caption class="sr-only">${t.itemsHeading} (${formatNumber(items.length, locale)}), ${t.votesHeading.toLocaleLowerCase(locale)} (${formatNumber(votes.length, locale)})</caption>
<thead><tr><th scope="col" class="num idx" data-type="number" aria-sort="ascending">§</th><th scope="col" data-type="text">${dict.votePage.item}</th>${CHOICES.map(
              (c) => html`<th scope="col" class="num count" data-type="number">${dict.votes[c]}</th>`,
            )}</tr></thead>
<tbody>
${items.map((item) => itemRow(item, votesOf(item), locale))}${
              orphans.length > 0 &&
              html`<tr class="group-head item-row" data-group="i0" data-candidate="1"><td class="num idx" data-sort="1e9"></td><th scope="rowgroup" colspan="${CHOICES.length + 1}" class="item-title"></th></tr>
${orphans.map((v) => voteRow(v, 'i0', locale))}`
            }</tbody>
</table>
</div>`,
            locale,
            { title },
          ),
        );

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
  const authority =
    level === 'parliament' ? levelPath(locale, 'parliament') : data.region ? regionPath(locale, data.region.slug) : null;
  const context = html`${
    authority ? html`<a href="${authority}">${org}</a> · ` : org !== bodyName && `${org} · `
  }${bodyName} · <time datetime="${meeting.held_on.slice(0, 10)}">${formatDate(meeting.held_on, locale)}</time>`;

  const page = html`<article class="vote-page meeting-page">
<header class="vote-head">
<h1 id="meeting-heading">${title}</h1>
${
  (meeting.missing_files ?? 0) > 0 &&
  html`<p class="muted">${
    meeting.missing_files === 1
      ? t.missingOne
      : t.missingMany.replace('{n}', formatNumber(meeting.missing_files ?? 0, locale))
  }</p>`
}
</header>
${table}
</article>`;

  const links: PageLink[] = [
    ...(authority ? [{ href: authority, label: org, icon: AUTHORITY_ICON, iconOnly: true }] : []),
    { href: meeting.source_url, label: t.source, icon: SOURCE_ICON, external: true },
  ];
  const url = `${SITE_ORIGIN}${meetingPath(locale, meeting.id)}`;

  return contentPage({
    locale,
    title,
    body: html`<div class="container">${page}</div>`,
    aside: data.seats && seatsFigure(data.seats, bodyName, data.region, locale),
    links,
    share: {
      url,
      title,
      downloads: [
        ...(items.length > 0
          ? [{ label: t.itemsHeading, links: [{ label: 'CSV', href: csvHref(items, votesOf, locale), download: `vahti-kokous-${meeting.id}.csv` }] }]
          : []),
        { label: dict.share.wholeMeeting, links: [{ label: 'JSON', href: `${SITE_ORIGIN}/${apiMeetingFile(meeting.id)}` }] },
        { label: dict.share.all, links: [{ label: dict.share.openData, href: `${aboutPath(locale)}#data` }] },
      ],
    },
    description: dict.seo.meeting.replace('{name}', title),
    scripts: ['share', ...(filterable ? ['item-filter'] : []), ...(items.length > 0 || votes.length > 0 ? ['table-sort', 'peek'] : [])],
    breadcrumbs,
    context,
    section: level ?? undefined,
    pathFor: (l) => meetingPath(l, meeting.id),
  });
}

