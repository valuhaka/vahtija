/**
 * Keyword search: a Pagefind index of every published vote, written by the
 * build to dist/pagefind/ and searched in the browser by src/client/search.ts
 * from the box on the front page (src/render/search.ts). Nothing runs on a server: the
 * browser loads only the index chunks for the words typed and one small
 * fragment per result shown.
 *
 * Most meeting pages are rendered on request by the Worker, so there is no
 * HTML to crawl. The build adds one custom record per vote instead
 * (Pagefind's Node API, `addCustomRecord`), with:
 *
 *   content  the item title, the question, what yes and no meant, the body
 *            and the organisation (so "talousarvio pirkanmaa" works)
 *   meta     what a result shows: label, a line of detail, date, place in
 *            each language, counts, outcome
 *   filters  level (Eduskunta, wellbeing counties, municipalities), year,
 *            place (the organisation's slug) and party: for each party
 *            with named ballots its slug, and how its majority voted
 *            ('kesk=yes', 'kesk=no', and 'kesk=split' when at least a
 *            fifth of its yes and no votes went the other way)
 *   sort     date, title, yes (the yes share) and p_<party> (the party's
 *            yes share), for the sortable results table
 *
 * Each party's counts also go in meta (`parties`), so a result can show
 * which party was on which side without loading the vote's page.
 *
 * The text is Finnish (Swedish names where the source has them), so there
 * is one index, stemmed as Finnish; the Swedish and English front pages
 * search the same index and only their UI strings and links differ.
 *
 * Cloudflare's free plan deploys at most 20,000 files, and Pagefind writes
 * one fragment file per record unless told otherwise. `maxFragments` makes
 * it bundle fragments into shared files past SEARCH_MAX_FRAGMENTS, so the
 * index stays a few thousand files however many votes there are.
 */
import { regionNames } from './aliases.ts';
import { fold } from './client/fold.ts';
import type { Region, VoteSummary } from './db/index.ts';
import { LOCALES, authorityName, localisedName } from './i18n/index.ts';
import { levelOf } from './levels.ts';
import { voteLabel } from './render/vote.ts';
import { voteHref } from './render/layout.ts';

/** Where the index goes, relative to dist/; also its URL path. */
export const SEARCH_DIR = 'pagefind';

/** Fragment files at most; past this Pagefind bundles several records into one file. */
export const SEARCH_MAX_FRAGMENTS = 2000;

/** The language the index is stemmed as. */
export const SEARCH_LANGUAGE = 'fi';

export interface SearchRecord {
  url: string;
  content: string;
  language: string;
  meta: Record<string, string>;
  filters: Record<string, string[]>;
  sort: Record<string, string>;
}

/** How one party's named ballots went in one vote. */
export interface PartySplit {
  slug: string;
  yes: number;
  no: number;
  blank: number;
  absent: number;
}

/** A party split when at least this share of its yes and no votes went against its majority. */
export const SPLIT_SHARE = 0.2;

/** 'yes' or 'no' for the side most of the party took, null with no yes or no vote; and whether it split. */
export function partySide(s: Pick<PartySplit, 'yes' | 'no'>): { side: 'yes' | 'no'; split: boolean } | null {
  const total = s.yes + s.no;
  if (total === 0) return null;
  return { side: s.yes >= s.no ? 'yes' : 'no', split: Math.min(s.yes, s.no) / total >= SPLIT_SHARE };
}

/** Each party's counts in one vote, from its resolved ballots (src/parties.ts), largest party first. */
export function partySplits(ballots: readonly { choice: string; party_row: { slug: string } | null }[]): PartySplit[] {
  const by = new Map<string, PartySplit>();
  for (const b of ballots) {
    const slug = b.party_row?.slug;
    if (!slug) continue;
    let s = by.get(slug);
    if (!s) by.set(slug, (s = { slug, yes: 0, no: 0, blank: 0, absent: 0 }));
    if (b.choice === 'yes' || b.choice === 'no' || b.choice === 'blank' || b.choice === 'absent') s[b.choice] += 1;
  }
  const size = (s: PartySplit) => s.yes + s.no + s.blank + s.absent;
  return [...by.values()].sort((a, b) => size(b) - size(a) || a.slug.localeCompare(b.slug));
}

/** meta.parties: 'kesk:46:2:0:1;kok:27:8:1:1'. */
export function encodeSplits(splits: readonly PartySplit[]): string {
  return splits.map((s) => [s.slug, s.yes, s.no, s.blank, s.absent].join(':')).join(';');
}

/** A share as a sortable string: '0.6809'. */
const share = (yes: number, no: number) => (yes / (yes + no)).toFixed(4);

/**
 * One vote as a search record. `url` is the Finnish address of the vote on
 * its meeting page; the browser adds /sv/ or /en/ for the reader's language.
 */
export function searchRecord(vote: VoteSummary, region: Region | undefined, splits: readonly PartySplit[] = []): SearchRecord {
  const level = region ? levelOf(region.kind) : null;
  const title = voteLabel(vote);
  const content = [
    vote.item_title,
    vote.question,
    vote.yes_means,
    vote.no_means,
    vote.body_fi,
    vote.body_sv,
    // The place by every name (src/aliases.ts), also folded, so "soadegilli" finds Soađegilli.
    ...regionNames(
      { slug: vote.organisation_slug, name_fi: vote.organisation_fi, name_sv: vote.organisation_sv, genitive_fi: vote.organisation_genitive_fi },
      [vote.body_fi],
    ).flatMap(
      (n) => (fold(n) === n.toLowerCase() ? [n] : [n, fold(n)]),
    ),
  ]
    .filter((s): s is string => Boolean(s?.trim()))
    // The label may repeat the item title; Pagefind counts a word once per record anyway.
    .join('\n');
  const meta: Record<string, string> = {
    title,
    date: vote.held_on.slice(0, 10),
  };
  // Where it was voted, in each language: "Pirkanmaan aluevaltuusto", "Aluevaltuusto, Pirkanmaan hyvinvointialue".
  for (const locale of LOCALES) {
    meta[`place_${locale}`] = authorityName(vote, locale) ?? [
      localisedName({ name_fi: vote.body_fi, name_sv: vote.body_sv }, locale),
      localisedName({ name_fi: vote.organisation_fi, name_sv: vote.organisation_sv }, locale),
    ].join(', ');
  }
  // The line under the label: Eduskunta's label is the item title, and its
  // question tells the votes on one item apart; a council vote's label is
  // its question, and the item title says what the matter was.
  const detail = title.endsWith(vote.question) ? vote.item_title : vote.question;
  if (detail && !title.endsWith(detail)) meta.detail = detail;
  if (vote.counts.yes !== null) meta.yes = String(vote.counts.yes);
  if (vote.counts.no !== null) meta.no = String(vote.counts.no);
  if (vote.outcome) meta.outcome = vote.outcome;
  if (vote.status === 'needs_review') meta.review = '1';

  if (splits.length > 0) meta.parties = encodeSplits(splits);

  const filters: Record<string, string[]> = {
    ...(level ? { level: [level] } : {}),
    year: [vote.held_on.slice(0, 4)],
    place: [vote.organisation_slug],
  };
  // puolue:kesk, puolue:kesk=jaa, puolue:kesk=hajaantui (src/client/search-query.ts).
  const party: string[] = [];
  const sort: Record<string, string> = {
    date: vote.held_on.slice(0, 10),
    title: title.toLocaleLowerCase('fi'),
  };
  if (vote.counts.yes !== null && vote.counts.no !== null && vote.counts.yes + vote.counts.no > 0) {
    sort.yes = share(vote.counts.yes, vote.counts.no);
  }
  for (const split of splits) {
    party.push(split.slug);
    const side = partySide(split);
    if (!side) continue;
    party.push(`${split.slug}=${side.side}`);
    if (side.split) party.push(`${split.slug}=split`);
    sort[`p_${split.slug}`] = share(split.yes, split.no);
  }
  if (party.length > 0) filters.party = party;

  return {
    url: voteHref('fi', vote),
    content,
    language: SEARCH_LANGUAGE,
    meta,
    filters,
    sort,
  };
}

export function searchRecords(
  votes: readonly VoteSummary[],
  regions: readonly Region[],
  splitsByVote: ReadonlyMap<number, readonly PartySplit[]> = new Map(),
): SearchRecord[] {
  const bySlug = new Map(regions.map((r) => [r.slug, r]));
  return votes.map((v) => searchRecord(v, bySlug.get(v.organisation_slug), splitsByVote.get(v.id)));
}

/**
 * Writes the Pagefind index of `records` to `outputPath`. Pagefind runs as
 * a native binary from its npm package; it is loaded here, not at the top,
 * so the rest of the build and the tests do not need it.
 */
export async function writeSearchIndex(outputPath: string, records: readonly SearchRecord[]): Promise<void> {
  const pagefind = await import('pagefind');
  try {
    const { index, errors } = await pagefind.createIndex({
      forceLanguage: SEARCH_LANGUAGE,
      maxFragments: SEARCH_MAX_FRAGMENTS,
    });
    if (!index) throw new Error(`Pagefind: ${errors.join('; ')}`);
    for (const record of records) {
      const added = await index.addCustomRecord(record);
      if (added.errors.length > 0) throw new Error(`Pagefind, ${record.url}: ${added.errors.join('; ')}`);
    }
    const written = await index.writeFiles({ outputPath });
    if (written.errors.length > 0) throw new Error(`Pagefind: ${written.errors.join('; ')}`);
  } finally {
    await pagefind.close();
  }
}
