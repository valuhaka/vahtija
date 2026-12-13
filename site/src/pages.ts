/**
 * Pages rendered on request.
 *
 * Cloudflare serves at most 20,000 files per deploy on the free plan
 * (100,000 on Workers Paid), and every meeting and representative page is
 * three files, one per language. With every municipal council since 2020
 * that would be about 70,000 meeting files and 75,000 person files
 * (docs/storage.md). So the build writes most meeting and person pages not
 * as HTML but as their render input, JSON, a few hundred pages to a file
 * ("shard"), and the Worker in src/worker.ts renders the page when it is
 * asked for, with the same render functions the build uses. One shard
 * serves all three languages.
 *
 * Big pages stay static: an Eduskunta session has hundreds of named
 * ballots and an MP thousands, which would take too long to render inside
 * the free plan's 10 ms of CPU per request. Small council meetings and
 * councillors are rendered on request (about 1 ms each).
 *
 * The Worker finds a page's shard from its address alone: meetings by id
 * (MEETINGS_PER_SHARD consecutive ids to a file), people by a hash of the
 * slug (PERSON_SHARDS files), votes by a hash of their uuid (VOTE_SHARDS
 * files). No index file is needed.
 *
 * Every vote has its own page, /aanestykset/<uuid>/, always rendered on
 * request: one vote has at most a few hundred ballots.
 */
import { LOCALES, type Locale } from './i18n/index.ts';
import { EMBED_SEGMENT, SEGMENT, VOTE_SEGMENT } from './render/layout.ts';
import type { MeetingData, OrganisationSeats } from './render/meeting.ts';
import type { PersonData } from './render/person.ts';
import type { VoteData } from './render/vote-page.ts';

/** Consecutive meeting ids per shard file: 8 council meetings are about 1 MB of JSON. */
export const MEETINGS_PER_SHARD = 8;
/** Person shard files; about 25 councillors each with every council since 2020. */
export const PERSON_SHARDS = 1024;
/** Vote shard files; about 8 votes each with Eduskunta and the counties, 100 with every council. */
export const VOTE_SHARDS = 1024;
/**
 * A page whose input has more rows than this (named ballots plus agenda
 * items, or a person's ballots) is written as a static file. A council
 * meeting has tens to a few hundred; an Eduskunta session with two votes
 * already has 400.
 */
export const STATIC_ROWS = 600;

/** Cloudflare Workers static assets: the largest file a deploy takes. */
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;

/** Where the shards go in dist/ and on the site. Not a valid slug, so no page can clash with it. */
export const SHARD_DIR = '_pages';

export function meetingShard(id: number): number {
  return Math.floor(id / MEETINGS_PER_SHARD);
}

/** FNV-1a, 32 bits: the same number in the build and the Worker. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function personShard(slug: string): number {
  return fnv1a(slug) % PERSON_SHARDS;
}

export function voteShard(uuid: string): number {
  return fnv1a(uuid) % VOTE_SHARDS;
}

export function meetingShardFile(shard: number): string {
  return `${SHARD_DIR}/meetings/${shard}.json`;
}

export function personShardFile(shard: number): string {
  return `${SHARD_DIR}/people/${shard}.json`;
}

export function voteShardFile(shard: number): string {
  return `${SHARD_DIR}/votes/${shard}.json`;
}

/**
 * The seats of one organisation's bodies (src/render/meeting.ts
 * OrganisationSeats), for the corner of its meeting pages: one file per
 * organisation, not a copy in every meeting's input.
 */
export function seatsShardFile(organisation: string): string {
  return `${SHARD_DIR}/seats/${organisation}.json`;
}

/** Rows of a meeting page's input, for STATIC_ROWS. */
export function meetingRows(data: MeetingData): number {
  return data.items.length + (data.ballots?.length ?? 0);
}

/** Rows of a person page's input, for STATIC_ROWS. */
export function personRows(data: PersonData): number {
  return data.ballots.length;
}

/** A page the Worker may render: which kind, which language, and its key in the shard. */
export type PageRoute =
  | { kind: 'meeting'; locale: Locale; id: number; slash: boolean }
  /** `embed`: the person's embed page, /upota/edustajat/<slug>/ (src/render/embed.ts). */
  | { kind: 'person'; locale: Locale; slug: string; slash: boolean; embed: boolean }
  /** `named`: the address went on past the uuid (/aanestykset/<uuid>/some-words/), redirected to the uuid alone. */
  /** `embed`: the vote's embed page, /upota/aanestykset/<uuid>/ (src/render/share.ts). */
  | { kind: 'vote'; locale: Locale; uuid: string; slash: boolean; named: boolean; embed: boolean };

const ROUTE = new RegExp(`^/(?:(sv|en)/)?(${EMBED_SEGMENT}/)?(${SEGMENT.meetings}|${SEGMENT.people})/([a-z0-9-]+)(/?)$`);
const VOTE_ROUTE = new RegExp(
  `^/(?:(sv|en)/)?(${EMBED_SEGMENT}/)?${VOTE_SEGMENT}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:/([^/]+))?(/?)$`,
);

/** The meeting, person or vote page an address names, or null for any other address. */
export function routeOf(pathname: string): PageRoute | null {
  const v = VOTE_ROUTE.exec(pathname.toLowerCase());
  if (v) {
    return {
      kind: 'vote',
      locale: (v[1] ?? 'fi') as Locale,
      uuid: v[3]!,
      slash: v[5] === '/',
      named: Boolean(v[4]),
      embed: Boolean(v[2]),
    };
  }
  const m = ROUTE.exec(pathname);
  if (!m) return null;
  const locale = (m[1] ?? 'fi') as Locale;
  if (!LOCALES.includes(locale)) return null;
  const embed = Boolean(m[2]);
  const slash = m[5] === '/';
  if (m[3] === SEGMENT.meetings) {
    if (embed || !/^[0-9]{1,9}$/.test(m[4]!)) return null;
    return { kind: 'meeting', locale, id: Number(m[4]), slash };
  }
  return { kind: 'person', locale, slug: m[4]!, slash, embed };
}

/** The shard file that holds a route's page input. */
export function shardFileOf(route: PageRoute): string {
  if (route.kind === 'vote') return voteShardFile(voteShard(route.uuid));
  return route.kind === 'meeting' ? meetingShardFile(meetingShard(route.id)) : personShardFile(personShard(route.slug));
}

/** The key of a route's page input in its shard. */
export function shardKeyOf(route: PageRoute): string {
  return route.kind === 'meeting' ? String(route.id) : route.kind === 'person' ? route.slug : route.uuid;
}

/** Shard contents: page input by meeting id or person slug. */
export type MeetingShard = Record<string, MeetingData>;
export type PersonShard = Record<string, PersonData>;
export type VoteShard = Record<string, VoteData>;

/** Collects page inputs into shards while the build runs. */
export class ShardWriter {
  readonly meetings = new Map<number, MeetingShard>();
  readonly people = new Map<number, PersonShard>();
  readonly votes = new Map<number, VoteShard>();
  readonly seats = new Map<string, OrganisationSeats>();

  addMeeting(data: MeetingData): void {
    const shard = meetingShard(data.meeting.id);
    const map = this.meetings.get(shard) ?? {};
    map[String(data.meeting.id)] = data;
    this.meetings.set(shard, map);
  }

  addPerson(data: PersonData): void {
    const shard = personShard(data.person.slug);
    const map = this.people.get(shard) ?? {};
    map[data.person.slug] = data;
    this.people.set(shard, map);
  }

  addVote(data: VoteData): void {
    const shard = voteShard(data.vote.uuid!);
    const map = this.votes.get(shard) ?? {};
    map[data.vote.uuid!] = data;
    this.votes.set(shard, map);
  }

  addSeats(organisation: string, seats: OrganisationSeats): void {
    this.seats.set(organisation, seats);
  }

  /** [path relative to dist/, JSON] for every shard. */
  *files(): Generator<[string, string]> {
    for (const [shard, map] of this.meetings) yield [meetingShardFile(shard), JSON.stringify(map)];
    for (const [shard, map] of this.people) yield [personShardFile(shard), JSON.stringify(map)];
    for (const [shard, map] of this.votes) yield [voteShardFile(shard), JSON.stringify(map)];
    for (const [org, seats] of this.seats) yield [seatsShardFile(org), JSON.stringify(seats)];
  }

  get pageCount(): number {
    let n = 0;
    for (const map of this.meetings.values()) n += Object.keys(map).length;
    for (const map of this.people.values()) n += Object.keys(map).length;
    for (const map of this.votes.values()) n += Object.keys(map).length;
    return n;
  }
}
