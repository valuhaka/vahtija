/**
 * The share boxes of a representative's, a party's and a council's page
 * (src/render/share.ts): the link, a citation of the page as a record of
 * Vahti's database, its embed (src/render/embed.ts) and its downloads
 * (src/api.ts).
 */
import { getDictionary, type Locale } from '../i18n/index.ts';
import { apiPartyFile, apiPersonFile, apiRegionFile } from '../api.ts';
import { SITE_ORIGIN, aboutPath, absolute, embedPathOf, partyPath, personPath, regionPath } from './layout.ts';
import type { Download, EmbedViewOption, ShareBox } from './share.ts';
import type { Party } from '../db/types.ts';

/** The views each kind of embed offers, the first the default, with each one's iframe height at 600px wide. */
export const EMBED_KINDS = {
  person: { card: 270, votes: 510 },
  party: { card: 200, votes: 430 },
  council: { seats: 440, votes: 410 },
} as const;
export type EmbedKind = keyof typeof EMBED_KINDS;

export function embedViews(kind: EmbedKind, locale: Locale): EmbedViewOption[] {
  const t = getDictionary(locale).share;
  const labels: Record<string, string> = { card: t.viewCard, votes: kind === 'council' ? t.votes : t.viewVotes, seats: t.viewSeats };
  return Object.entries(EMBED_KINDS[kind]).map(([id, height]) => ({ id, label: labels[id]!, height }));
}

/** The view a ?v= value names, or the kind's default. */
export function embedView(kind: EmbedKind, v: string | null): string {
  const views = Object.keys(EMBED_KINDS[kind]);
  return v !== null && views.includes(v) ? v : views[0]!;
}

function downloads(locale: Locale, file: (ext: 'json' | 'csv') => string, table: boolean): Download[] {
  const t = getDictionary(locale).share;
  return [
    ...(table ? [{ label: t.votes, links: [{ label: 'CSV', href: `${SITE_ORIGIN}/${file('csv')}` }] }] : []),
    { label: t.record, links: [{ label: 'JSON', href: `${SITE_ORIGIN}/${file('json')}` }] },
    { label: t.all, links: [{ label: t.openData, href: `${aboutPath(locale)}#data` }] },
  ];
}

function box(locale: Locale, kind: EmbedKind, path: string, title: string, key: string, heading: string, files: Download[]): ShareBox {
  const url = absolute(path);
  return {
    url,
    title,
    heading,
    cite: { title, key, url },
    embed: { url: `${SITE_ORIGIN}${embedPathOf(path)}`, views: embedViews(kind, locale) },
    downloads: files,
  };
}

export function personShare(locale: Locale, person: { uuid: string; slug: string }, name: string, ballots: number): ShareBox {
  const t = getDictionary(locale).share;
  const { slug } = person;
  return box(locale, 'person', personPath(locale, person), name, slug, t.headingPerson, downloads(locale, (ext) => apiPersonFile(slug, ext), ballots > 0));
}

export function partyShare(locale: Locale, party: string | Pick<Party, 'slug' | 'kind'>, name: string, votes: number): ShareBox {
  const t = getDictionary(locale).share;
  const slug = typeof party === 'string' ? party : party.slug;
  // A local list's page is the independents' (partyPath).
  return box(locale, 'party', partyPath(locale, party), name, slug, t.headingParty, downloads(locale, (ext) => apiPartyFile(slug, ext), votes > 0));
}

/** A council's page: a region's, or Eduskunta's (its level page, /eduskunta/, is its region page). */
export function councilShare(locale: Locale, slug: string, name: string, votes: number): ShareBox {
  const t = getDictionary(locale).share;
  return box(locale, 'council', regionPath(locale, slug), name, slug, t.headingCouncil, downloads(locale, (ext) => apiRegionFile(slug, ext), votes > 0));
}
