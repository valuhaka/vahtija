/**
 * A vote's own page, /aanestykset/<uuid>/: the address to share and cite.
 *
 * Laid out for a reader who has never read minutes: what the matter was,
 * which side won and by how much, the two sides named by what they meant
 * rather than "Jaa" and "Ei", every voter as a square in their party colour,
 * how the parties voted and who broke ranks, then the full table, the
 * sources and a ready citation. Words of procedure ("mietintö",
 * "vastalause") explain themselves on hover or tap (src/glossary.ts).
 *
 * Everything here is worked out from the vote's own rows; nothing is
 * written by a model. Rendered by the Worker from the vote shards
 * (src/pages.ts), so it keeps to what a few hundred ballots allow.
 */
import { LOCALE_TAGS, formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import type { Choice, MeetingSummary, Region, VoteSummary } from '../db/index.ts';
import { dissents, type PartyBallot } from '../parties.ts';
import { PARTY_ORDER, partyColour } from '../party-colours.ts';
import { withTerms } from '../glossary.ts';
import { levelOf } from '../levels.ts';
import { html, type SafeHtml } from './html.ts';
import {
  SITE_ORIGIN,
  THEME_BOOT,
  aboutPath,
  layout,
  levelPath,
  meetingPath,
  personPath,
  regionPath,
  voteEmbedPath,
  votePath,
  type Crumb,
} from './layout.ts';
import { EMBED_VIEWS, shareBox, type EmbedView } from './share.ts';
import { apiVoteUrl } from '../api.ts';
import { partyAbbreviation, partyName } from './person.ts';
import { ballotsSection, countText, reviewBadge } from './vote.ts';
import { problemText } from './problems.ts';
import { reportFlag } from './report-flag.ts';
import { reportHref } from '../report.ts';

/** The page's input, kept in the vote shards. */
export interface VoteData {
  vote: VoteSummary;
  ballots: readonly PartyBallot[];
  meeting: MeetingSummary;
  /** The other votes on the same agenda item, with this one, in order. */
  siblings: readonly Pick<VoteSummary, 'id' | 'uuid' | 'seq' | 'question' | 'meeting_id'>[];
  region?: Region;
}

/** What a yes and a no meant, as far as the vote's rows tell. */
export interface Sides {
  yes: string | null;
  no: string | null;
  /** Words that came before the two sides in the question, e.g. "1. lakiehdotus 56 c §". */
  context: string | null;
}

const capitalise = (s: string) => s.charAt(0).toLocaleUpperCase('fi') + s.slice(1);

/**
 * The two sides of a vote. A council vote has them from the minutes
 * (yes_means / no_means). An Eduskunta vote has them in its question:
 * "Mietintö JAA / Hanna-Leena Mattilan ehdotus (vl) EI", or in older votes
 * "1. lakiehdotus, 12 luvun 6 §, mietintö / Arto Satonen", where the first
 * proposal is always Jaa.
 */
export function sidesOf(vote: Pick<VoteSummary, 'yes_means' | 'no_means' | 'question' | 'extracted_by'>): Sides {
  if (vote.yes_means || vote.no_means) {
    return { yes: vote.yes_means && capitalise(vote.yes_means), no: vote.no_means && capitalise(vote.no_means), context: null };
  }
  if (vote.extracted_by !== 'source') return { yes: null, no: null, context: null };
  const q = vote.question.replace(/\s+/g, ' ').trim();
  let yes: string;
  let no: string;
  const marked = /^(.*?)\s+J[AE]A\s*\/\s*(.*?)\s+EI\s*$/i.exec(q);
  if (marked) {
    yes = marked[1]!;
    no = marked[2]!;
  } else {
    const at = q.lastIndexOf(' / ');
    if (at < 0) return { yes: null, no: null, context: null };
    yes = q.slice(0, at);
    no = q.slice(at + 3);
  }
  // "1. lakiehdotus 56 c §: mietintö" or "1. lakiehdotus, 12 luvun 6 §, mietintö": the last part is the side.
  let context: string | null = null;
  const cut = Math.max(yes.lastIndexOf(': '), yes.lastIndexOf(', '));
  if (cut > 0) {
    context = yes.slice(0, cut).replace(/[,:]\s*$/, '');
    yes = yes.slice(cut + 2);
  }
  yes = yes.trim();
  no = no.trim();
  if (!yes || !no) return { yes: null, no: null, context: null };
  return { yes: capitalise(yes), no: capitalise(no), context };
}

const SIDE_ORDER: readonly Choice[] = ['yes', 'no', 'blank', 'absent'];

/** What the winning side did, as far as the words of the two sides tell. */
export type Effect = 'returned' | 'decidedNow' | 'confidence' | 'noConfidence' | 'rejected' | 'kept' | 'changed' | 'basis';

const RETURN = /palaut|pöydälle|jatkovalmistel/i;
const BASE = /mietin|pohja(?:ehdotu|esity)|päätös(?:ehdotu|esity)|esittelijän|hallituksen esity|alkuperäi/i;

/**
 * The outcome in plain words, worked out by rule from the two sides and the
 * question; null when the words don't tell (then the page says nothing).
 * Order matters: a motion to send back or table, a vote of confidence, a
 * vote on the basis for debate, a rejection, and only then whether the
 * prepared proposal (the committee report, the board's proposal) held.
 */
export function effectOf(vote: Pick<VoteSummary, 'outcome' | 'question'>, sides: Sides): Effect | null {
  if (vote.outcome !== 'yes' && vote.outcome !== 'no') return null;
  const win = sides[vote.outcome];
  const lose = sides[vote.outcome === 'yes' ? 'no' : 'yes'];
  if (!win || !lose) return null;
  if (RETURN.test(win) && !RETURN.test(lose)) return 'returned';
  if (RETURN.test(lose) && !RETURN.test(win)) return 'decidedNow';
  if (/epäluottamus/i.test(win)) return 'noConfidence';
  if (/luottamus/i.test(win) && /epäluottamus/i.test(lose)) return 'confidence';
  if (/käsittelyn pohja/i.test(`${vote.question} ${sides.context ?? ''}`)) return 'basis';
  if (/hylk/i.test(win) && !/hylk/i.test(lose)) return 'rejected';
  const winBase = BASE.test(win);
  const loseBase = BASE.test(lose);
  if (winBase && !loseBase) return 'kept';
  if (loseBase && !winBase) return 'changed';
  return null;
}

function partyKey(b: PartyBallot): string {
  return b.party_row?.slug ?? (b.party ? `?${b.party}` : '');
}

/** Party order within a side: Eduskunta's seating order, others by size, no party last. */
function partyRank(key: string): number {
  if (key === '') return 1e6;
  const i = PARTY_ORDER.indexOf(key);
  return i < 0 ? PARTY_ORDER.length : i;
}

function partyLabel(b: PartyBallot, locale: Locale): string {
  return b.party_row ? partyName(b.party_row, locale) : (b.party ?? '');
}

function shortParty(b: PartyBallot, locale: Locale): string {
  return b.party_row ? partyAbbreviation(b.party_row, locale).toLocaleLowerCase('fi') : (b.party ?? '');
}

/** The ballots of one choice, grouped by party in seating order. */
function byParty(ballots: readonly PartyBallot[]): PartyBallot[][] {
  const groups = new Map<string, PartyBallot[]>();
  for (const b of ballots) {
    const k = partyKey(b);
    const list = groups.get(k);
    if (list) list.push(b);
    else groups.set(k, [b]);
  }
  return [...groups.entries()]
    .sort(([ka, a], [kb, b]) => partyRank(ka) - partyRank(kb) || b.length - a.length || ka.localeCompare(kb))
    .map(([, list]) => list.sort((x, y) => Number(dissents(x)) - Number(dissents(y))));
}

/** A side's name inside a sentence: a common word lower-cased ("mietintö"), a person's name kept. */
function inSentence(text: string): string {
  return /^(?:Mietin|Pohja|Päätös|Esittelijän|Hallituksen|Valiokunnan|Ehdotus|Vastalau|Asia|Alkuperäi|Muutos)/.test(text)
    ? text.charAt(0).toLocaleLowerCase('fi') + text.slice(1)
    : text;
}

function sideName(choice: 'yes' | 'no', sides: Sides, locale: Locale): string {
  return sides[choice] ?? getDictionary(locale).votes[choice];
}

/** Every voter as a square, a row per choice, parties apart, rebels outlined. */
/** A square's size and the gap after it, and the gap between two parties' blocks, in pixels (as in style.css). */
export const SQUARE = 11;
export const SQUARE_GAP = 3;
export const BLOCK_GAP = 8;
/** The width the squares have on a wide screen: half the page's 960px column, less the gap. */
const WIDE_SIDE = 472;

/**
 * How many rows each party's block of squares gets, so that the blocks are
 * as tall as they need to be and no taller to sit side by side in `width`
 * pixels: the fewest rows that fit. Every block then has that many columns
 * filled row by row, the last row maybe short. src/client/vote-page.ts
 * does the same for the width the reader's screen has.
 */
export function blockRows(sizes: readonly number[], width: number): number {
  const tallest = Math.max(1, ...sizes);
  for (let rows = 1; rows < tallest; rows++) {
    const used = sizes.reduce((sum, n) => sum + Math.ceil(n / rows) * (SQUARE + SQUARE_GAP) - SQUARE_GAP, 0) + BLOCK_GAP * (sizes.length - 1);
    if (used <= width) return rows;
  }
  return tallest;
}

/** Voters as squares in their party's colour, a block per party; a rebel is outlined. */
function squares(list: readonly PartyBallot[], locale: Locale): SafeHtml | false {
  if (list.length === 0) return false;
  const groups = byParty([...list]);
  const rows = blockRows(
    groups.map((g) => g.length),
    WIDE_SIDE,
  );
  return html`<div class="seat-squares" aria-hidden="true">${groups.map(
    (group) =>
      html`<span class="seat-block" style="--cols:${Math.ceil(group.length / rows)}">${group.map(
        (b) =>
          html`<i${dissents(b) ? html` class="rebel"` : ''} style="background:${partyColour(b.party_row)}" title="${b.name}${b.party_row || b.party ? ` (${shortParty(b, locale)})` : ''}"></i>`,
      )}</span>`,
  )}</div>`;
}

/** Blank and absent, each with its squares, under the two sides. */
function otherSeats(ballots: readonly PartyBallot[], locale: Locale, rest: readonly string[]): SafeHtml | false {
  if (rest.length === 0) return false;
  const t = getDictionary(locale);
  const rows = (['blank', 'absent'] as const).map((c) => ({ c, list: ballots.filter((b) => b.choice === c) })).filter((r) => r.list.length > 0);
  if (rows.length === 0) return html`<p class="vote-rest">${rest.join(' · ')}</p>`;
  return html`<div class="vote-rest">${rows.map(
    ({ c, list }) => html`<div class="rest-row"><span>${t.votes[c]} <b>${formatNumber(list.length, locale)}</b></span>${squares(list, locale)}</div>`,
  )}</div>`;
}

function seatLegend(ballots: readonly PartyBallot[], locale: Locale): SafeHtml {
  const t = getDictionary(locale);
  const parties = byParty([...ballots]).map((g) => g[0]!);
  return html`<figcaption><ul class="seat-legend">${parties.map(
    (b) => html`<li><i style="background:${partyColour(b.party_row)}"></i>${partyLabel(b, locale) || t.votes.noParty}</li>`,
  )}${ballots.some(dissents) && html`<li><i class="rebel"></i>${t.votePage.rebel}</li>`}</ul></figcaption>`;
}

function joinList(items: readonly (SafeHtml | string)[], locale: Locale): SafeHtml {
  const and = getDictionary(locale).votePage.and;
  return html`${items.map((x, i) => html`${i > 0 && (i === items.length - 1 ? ` ${and} ` : ', ')}${x}`)}`;
}

/** "For the report: Kokoomus 43, Perussuomalaiset 39 ..." per side, then who broke ranks. */
function partyStory(ballots: readonly PartyBallot[], sides: Sides, locale: Locale): SafeHtml {
  const t = getDictionary(locale);
  const lines: SafeHtml[] = [];
  for (const c of ['yes', 'no'] as const) {
    const groups = byParty(ballots.filter((b) => b.choice === c && partyKey(b) !== ''))
      .filter((g) => g[0]!.majority === c)
      .sort((a, b) => b.length - a.length);
    if (groups.length === 0) continue;
    lines.push(
      html`<li><strong>${sideName(c, sides, locale)}</strong>: ${joinList(
        groups.map((g) => `${partyLabel(g[0]!, locale)} ${formatNumber(g.length, locale)}`),
        locale,
      )}.</li>`,
    );
  }
  const rebels = ballots.filter(dissents);
  const shown = rebels.slice(0, 12);
  const names = shown.map(
    (b) =>
      html`${b.person_slug ? html`<a href="${personPath(locale, b.person_slug)}">${b.name}</a>` : b.name} (${shortParty(b, locale)}, ${
        (b.choice === 'yes' || b.choice === 'no') && sides[b.choice] ? inSentence(sides[b.choice]!) : t.votes[b.choice].toLocaleLowerCase(locale)
      })`,
  );
  if (rebels.length > shown.length) names.push(html`${t.votePage.more.replace('{n}', formatNumber(rebels.length - shown.length, locale))}`);
  if (rebels.length > 0) {
    const [before, after] = (rebels.length === 1 ? t.votePage.rebelsOne : t.votePage.rebelsMany).split('{list}');
    lines.push(html`<li>${before}${joinList(names, locale)}${after}</li>`);
  } else if (lines.length > 0) {
    lines.push(html`<li>${t.votePage.noRebels}</li>`);
  }
  return lines.length > 0 ? html`<ul class="vote-story">${lines}</ul>` : html``;
}

function csvCell(text: string): string {
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The named ballots as a CSV file, in a data: link. */
function csvHref(ballots: readonly PartyBallot[], locale: Locale): string {
  const t = getDictionary(locale);
  const rows = ballots.map((b) =>
    [b.name, b.party_row ? partyName(b.party_row, locale) : (b.party ?? ''), t.votes[b.choice], dissents(b) ? '1' : '0']
      .map(csvCell)
      .join(','),
  );
  return `data:text/csv;charset=utf-8,${encodeURIComponent(`﻿${t.votePage.csvHeader}\n${rows.join('\n')}\n`)}`;
}

/** The page's own title: the matter, with its § for a council. */
export function voteTitle(vote: VoteSummary): string {
  const matter = vote.item_title ?? vote.question;
  return vote.section_no && vote.extracted_by !== 'source' ? `§ ${vote.section_no} ${matter}` : matter;
}

export function renderVotePage(locale: Locale, data: VoteData): string {
  const dict = getDictionary(locale);
  const t = dict.votePage;
  const { vote, ballots, meeting } = data;
  const sides = sidesOf(vote);
  const seen = new Set<string>();
  const title = voteTitle(vote);
  const body = localisedName({ name_fi: meeting.body_fi, name_sv: meeting.body_sv }, locale);
  const org = localisedName({ name_fi: meeting.organisation_fi, name_sv: meeting.organisation_sv }, locale);
  const date = formatDate(meeting.held_on, locale);
  const url = `${SITE_ORIGIN}${votePath(locale, vote.uuid!)}`;

  const yes = vote.counts.yes;
  const no = vote.counts.no;
  const winner = vote.outcome === 'yes' || vote.outcome === 'no' ? vote.outcome : null;
  const fill = (s: string) =>
    s
      .replace('{yes}', countText(yes, locale))
      .replace('{no}', countText(no, locale))
      .replace('{winner}', winner ? sideName(winner, sides, locale) : '');
  const lead = vote.outcome === 'tie' ? fill(t.leadTie) : winner ? fill(t.lead) : null;
  const effectKind = effectOf(vote, sides);
  const last = data.siblings.length > 1 ? data.siblings[data.siblings.length - 1]! : null;
  const effect =
    effectKind &&
    [
      t.effect[effectKind].replace('{winner}', winner ? inSentence(sideName(winner, sides, locale)) : ''),
      last && last.id !== vote.id && effectKind !== 'returned' ? t.effect.later.replace('{last}', `${dict.meeting.vote} ${last.seq}`) : '',
    ]
      .filter(Boolean)
      .join(' ');
  const blank = vote.counts.blank ?? 0;
  const absent = vote.counts.absent ?? 0;
  const rest = [
    blank > 0 && (blank === 1 ? t.blankOne : t.blankMany.replace('{n}', formatNumber(blank, locale))),
    absent > 0 && (absent === 1 ? t.absentOne : t.absentMany.replace('{n}', formatNumber(absent, locale))),
  ].filter((x): x is string => Boolean(x));

  const side = (c: 'yes' | 'no') => html`<div class="vote-side${vote.outcome === c ? ' won' : ''}">
<p class="side-what">${sides[c] ? withTerms(sides[c]!, locale, seen) : dict.votes[c]}</p>
<p class="side-n">${vote.outcome === c ? html`<strong>${countText(vote.counts[c], locale)}</strong>` : countText(vote.counts[c], locale)}</p>
<p class="side-how">${c === 'yes' ? t.votedYes : t.votedNo}${vote.outcome === c && html`<span class="sr-only"> · ${t.won}</span>`}</p>
${squares(ballots.filter((b) => b.choice === c), locale)}
</div>`;

  const siblings =
    data.siblings.length > 1 &&
    html`<p class="vote-siblings">${t.siblings.replace('{n}', formatNumber(data.siblings.length, locale))} ${data.siblings.map(
      (s, i) =>
        html`${i > 0 && ' · '}${
          s.id === vote.id
            ? html`<strong aria-current="page">${dict.meeting.vote} ${s.seq}</strong>`
            : html`<a href="${s.uuid ? votePath(locale, s.uuid) : `${meetingPath(locale, s.meeting_id)}#v${s.id}`}" title="${s.question}">${dict.meeting.vote} ${s.seq}</a>`
        }`,
    )}</p>`;

  const level = data.region ? levelOf(data.region.kind) : null;
  const breadcrumbs: Crumb[] = [
    ...(level ? [{ href: levelPath(locale, level), label: dict.levels[level].name }] : []),
    ...(data.region && level !== 'parliament'
      ? [{ href: regionPath(locale, data.region.slug), label: localisedName(data.region, locale) }]
      : []),
    { href: meetingPath(locale, meeting.id), label: `${body} ${date}` },
    { href: '', label: `${dict.meeting.vote} ${vote.seq}` },
  ];

  const context = html`${
    org !== body && level !== 'parliament' &&
    html`${data.region ? html`<a href="${regionPath(locale, data.region.slug)}">${org}</a>` : org} · `
  }<a href="${meetingPath(locale, meeting.id)}">${body} · <time datetime="${meeting.held_on.slice(0, 10)}">${date}</time></a>${
    vote.section_no && html` · § ${vote.section_no}`
  }`;
  const page = html`<article class="vote-page">
<header class="vote-head">
<h1>${withTerms(vote.item_title ?? vote.question, locale, seen)}${reviewBadge(vote, locale)}</h1>
${
  (vote.item_title || sides.context) &&
  html`<p class="vote-question">${dict.meeting.vote} ${vote.seq}: ${withTerms(sides.context ?? vote.question, locale, seen)}</p>`
}
</header>
${lead && html`<p class="vote-lead">${lead}${effect && html` <strong>${effect}</strong>`}</p>`}
${
  (yes !== null || no !== null) &&
  html`<figure class="vote-figure"${ballots.length > 0 ? html` role="group" aria-label="${t.seats}"` : ''}>
<div class="vote-sides">${side('yes')}${side('no')}</div>
${otherSeats(ballots, locale, rest)}
${ballots.length > 0 && seatLegend(ballots, locale)}
</figure>`
}
${
  vote.status === 'needs_review' &&
  html`<p class="review">${dict.votes.needsReviewNote}${
    vote.problems.length > 0 && html` ${dict.votes.problems}: ${vote.problems.map((p) => problemText(p, locale)).join('; ')}.`
  }</p>`
}
<details class="vote-more">
<summary>${t.details}</summary>
${ballots.length > 0 && partyStory(ballots, sides, locale)}
${ballots.length > 0 && ballotsSection(ballots, locale, `${dict.meeting.vote} ${vote.seq}: ${dict.votes.ballots}`)}
${ballots.length === 0 && html`<p class="muted">${dict.votes.ballotsMissing}</p>`}
<dl class="vote-facts">
${vote.item_title && html`<dt>${t.item}</dt><dd>${vote.section_no ? `§ ${vote.section_no} ` : ''}${withTerms(vote.item_title, locale, seen)}</dd>`}
<dt>${t.question}</dt><dd>${withTerms(vote.question, locale, seen)}</dd>
${sides.yes && html`<dt>${dict.votes.yes}</dt><dd>${withTerms(sides.yes, locale, seen)}</dd>`}
${sides.no && html`<dt>${dict.votes.no}</dt><dd>${withTerms(sides.no, locale, seen)}</dd>`}
${vote.source_quote && html`<dt>${t.quote}</dt><dd><blockquote>${vote.source_quote}</blockquote></dd>`}
</dl>
${siblings}
<p class="vote-sources"><a href="${meetingPath(locale, meeting.id)}#v${vote.id}">${t.meetingLink}</a> · <a href="${vote.source_url}" rel="external">${
    vote.extracted_by === 'source' ? t.sourceVote : t.sourceMinutes
  }</a></p>
<p class="muted provenance">${vote.extracted_by === 'source' ? dict.votes.fromSource : dict.votes.extracted}.</p>
</details>
<div class="page-end-tools">
${shareBox(locale, {
  url,
  title: `${title}, ${dict.share.vote} ${vote.seq}`,
  cite: { org, body, date: meeting.held_on.slice(0, 10), title, seq: vote.seq, uuid: vote.uuid!, url },
  embedUrl: `${SITE_ORIGIN}${voteEmbedPath(locale, vote.uuid!)}`,
  downloads: [
    ...(ballots.length > 0
      ? [{ label: dict.share.ballots, links: [{ label: 'CSV', href: csvHref(ballots, locale), download: `vahti-${vote.uuid}.csv` }] }]
      : []),
    { label: dict.share.whole, links: [{ label: 'JSON', href: apiVoteUrl(SITE_ORIGIN, vote.uuid!) }] },
    { label: dict.share.all, links: [{ label: dict.share.openData, href: `${aboutPath(locale)}#data` }] },
  ],
})}
${reportFlag(locale, reportHref(locale, votePath(locale, vote.uuid!)))}
</div>
</article>`;

  return layout({
    locale,
    title: `${title} · ${dict.meeting.vote} ${vote.seq}`,
    body: html`<div class="container">${page}</div>`,
    description: dict.seo.vote.replace('{name}', `${title} (${body} ${date})`),
    scripts: ['vote-page', 'share', ...(ballots.length > 0 ? ['table-sort', 'peek', 'ballots'] : [])],
    breadcrumbs,
    context,
    section: level ?? undefined,
    pathFor: (l) => votePath(l, vote.uuid!),
  });
}

/**
 * A vote's embed page, /upota/aanestykset/<uuid>/?v=parties|result|ballots
 * (src/render/share.ts): the result as a small card for another site's
 * iframe, every link opening on Vahti. Kept out of search engines; its
 * canonical address is the vote's own page.
 */
export function renderVoteEmbed(locale: Locale, data: VoteData, view: string | null): string {
  const dict = getDictionary(locale);
  const t = dict.votePage;
  const shown: EmbedView = EMBED_VIEWS.includes(view as EmbedView) ? (view as EmbedView) : 'parties';
  const { vote, ballots, meeting } = data;
  const sides = sidesOf(vote);
  const seen = new Set<string>();
  const page = `${SITE_ORIGIN}${votePath(locale, vote.uuid!)}`;
  const body = localisedName({ name_fi: meeting.body_fi, name_sv: meeting.body_sv }, locale);
  const org = localisedName({ name_fi: meeting.organisation_fi, name_sv: meeting.organisation_sv }, locale);
  const date = formatDate(meeting.held_on, locale);
  const parties = (c: 'yes' | 'no') => {
    const groups = byParty(ballots.filter((b) => b.choice === c && partyKey(b) !== '')).sort((a, b) => b.length - a.length);
    return (
      groups.length > 0 &&
      html`<ul class="side-parties">${groups.map(
        (g) =>
          html`<li title="${partyLabel(g[0]!, locale)}"><i style="background:${partyColour(g[0]!.party_row)}"></i>${shortParty(g[0]!, locale)} <b>${formatNumber(g.length, locale)}</b></li>`,
      )}</ul>`
    );
  };
  const side = (c: 'yes' | 'no') => html`<div class="vote-side${vote.outcome === c ? ' won' : ''}">
<p class="side-what">${sides[c] ? withTerms(sides[c]!, locale, seen) : dict.votes[c]}</p>
<p class="side-n">${vote.outcome === c ? html`<strong>${countText(vote.counts[c], locale)}</strong>` : countText(vote.counts[c], locale)}</p>
${shown === 'parties' && parties(c)}${shown === 'ballots' && squares(ballots.filter((b) => b.choice === c), locale)}
</div>`;
  const blank = vote.counts.blank ?? 0;
  const absent = vote.counts.absent ?? 0;
  const rest = [
    blank > 0 && (blank === 1 ? t.blankOne : t.blankMany.replace('{n}', formatNumber(blank, locale))),
    absent > 0 && (absent === 1 ? t.absentOne : t.absentMany.replace('{n}', formatNumber(absent, locale))),
  ].filter((x): x is string => Boolean(x));
  const doc = html`<!doctype html>
<html lang="${LOCALE_TAGS[locale]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${voteTitle(vote)} · ${dict.meeting.vote} ${vote.seq} · ${dict.site.name}</title>
<link rel="canonical" href="${page}">
${THEME_BOOT}
<link rel="stylesheet" href="/assets/style.css">
<base target="_blank">
${shown === 'ballots' && html`<script type="module" src="/assets/vote-page.js"></script>\n`}</head>
<body class="embed">
<article class="embed-card">
<p class="embed-where">${org !== body ? `${org} · ` : ''}${body} · ${date} · ${dict.meeting.vote} ${vote.seq}</p>
<p class="embed-title"><a href="${page}">${vote.item_title ?? vote.question}</a></p>
${(vote.counts.yes !== null || vote.counts.no !== null) && html`<div class="vote-sides">${side('yes')}${side('no')}</div>`}
<p class="embed-foot"><span>${rest.join(' · ')}</span><a href="${page}">${dict.share.embedLink}</a></p>
</article>
</body>
</html>
`;
  return doc.__html;
}
