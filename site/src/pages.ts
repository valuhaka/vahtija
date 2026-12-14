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
 * Every page has the address /<segment>/<uuid>/<slug>/ (src/ids.ts). The
 * Worker finds a page's shard from the uuid alone: by a hash of it into
 * PERSON_SHARDS, VOTE_SHARDS, or for meetings as many files as the build
 * chose (MANIFEST_FILE). Every other name of a page (its uuid alone, its
 * slug, an old slug, a meeting's old numeric id) is in the alias files,
 * also split by a hash, and the Worker redirects it to the page's address.
 *
 * Every vote has its own page, /aanestykset/<uuid>/<slug>/, always rendered
 * on request: one vote has at most a few hundred ballots.
 */
import { LOCALES, dataLocale, type Locale } from './i18n/index.ts';
import { EMBED_SEGMENT, PLACE_SEGMENT, RESERVED_SEGMENTS, SEGMENT, VOTE_SEGMENT, localePath } from './render/layout.ts';
import { isUuid } from './ids.ts';
import type { MeetingData, OrganisationSeats } from './render/meeting.ts';
import type { PersonData } from './render/person.ts';
import type { VoteData } from './render/vote-page.ts';

/** Meetings per shard file, about: 8 council meetings are about 1 MB of JSON. */
export const MEETINGS_PER_SHARD = 8;
/** Person shard files; about 25 councillors each with every council since 2020. */
export const PERSON_SHARDS = 1024;
/** Vote shard files; about 8 votes each with Eduskunta and the counties, 100 with every council. */
export const VOTE_SHARDS = 1024;
/** Addresses per alias file, about (aliasShards). */
export const ALIASES_PER_SHARD = 200;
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

/**
 * How many files the meetings and the aliases are split into, chosen by the
 * build from how many there are and written to MANIFEST_FILE, which the
 * Worker reads once.
 */
export interface ShardManifest {
  meetings: number;
  aliases: Record<AliasKind, number>;
}

export const MANIFEST_FILE = `${SHARD_DIR}/manifest.json`;

/** The smallest power of two at least `n / per`, and at least 1. */
export function shardCount(n: number, per: number): number {
  let count = 1;
  while (count * per < n) count *= 2;
  return count;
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

export function meetingShard(uuid: string, shards: number): number {
  return fnv1a(uuid) % shards;
}

export function personShard(uuid: string): number {
  return fnv1a(uuid) % PERSON_SHARDS;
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

/**
 * Every other name of a page, to redirect it to its address: by kind, a
 * key (a uuid, a slug, an old slug, a meeting's old numeric id) and the
 * page's "<uuid>/<slug>". Split by a hash of the key, like the shards.
 */
export type AliasKind = 'meeting' | 'person' | 'party' | 'place';
export const ALIAS_KINDS: readonly AliasKind[] = ['meeting', 'person', 'party', 'place'];

export function aliasShardFile(kind: AliasKind, key: string, shards: number): string {
  return `${SHARD_DIR}/aliases/${kind}/${fnv1a(key) % shards}.json`;
}

/** Rows of a meeting page's input, for STATIC_ROWS. */
export function meetingRows(data: MeetingData): number {
  return data.items.length + (data.ballots?.length ?? 0);
}

/** Rows of a person page's input, for STATIC_ROWS. */
export function personRows(data: PersonData): number {
  return data.ballots.length;
}

/** The kinds of page with an address of their own, /<segment>/<uuid>/<slug>/. */
export type PageKind = 'meeting' | 'person' | 'vote' | 'party' | 'place';

export const PAGE_SEGMENT: Record<PageKind, string> = {
  meeting: SEGMENT.meetings,
  person: SEGMENT.people,
  vote: VOTE_SEGMENT,
  party: SEGMENT.parties,
  place: PLACE_SEGMENT,
};

/**
 * A page address the Worker answers: its kind, language, whether it is the
 * embed (/upota/...), the first segment after the kind (a uuid, or a slug
 * or old id to redirect) and the second (the slug), if any.
 */
export interface PageRoute {
  kind: PageKind;
  locale: Locale;
  embed: boolean;
  key: string;
  slug: string | null;
}

const KIND_OF_SEGMENT = new Map((Object.entries(PAGE_SEGMENT) as [PageKind, string][]).map(([k, s]) => [s, k]));
const ROUTE = new RegExp(
  `^/(?:(sv|en)/)?(${EMBED_SEGMENT}/)?(${Object.values(PAGE_SEGMENT).join('|')})/([^/]+)(?:/([^/]+))?/?$`,
);
/** A place's old embed, /upota/tampere/, from before places had a segment. */
const OLD_PLACE_EMBED = new RegExp(`^/(?:(sv|en)/)?${EMBED_SEGMENT}/([a-z0-9-]+)/?$`);

/** The page an address names, or null for any other address. */
export function routeOf(pathname: string): PageRoute | null {
  const m = ROUTE.exec(pathname);
  if (m) {
    const locale = (m[1] ?? 'fi') as Locale;
    if (!LOCALES.includes(locale)) return null;
    let key: string;
    try {
      key = decodeURIComponent(m[4]!).toLowerCase();
    } catch {
      return null;
    }
    return { kind: KIND_OF_SEGMENT.get(m[3]!)!, locale, embed: Boolean(m[2]), key, slug: m[5] ?? null };
  }
  const old = OLD_PLACE_EMBED.exec(pathname);
  if (old && !RESERVED_SEGMENTS.includes(old[2]!)) {
    return { kind: 'place', locale: (old[1] ?? 'fi') as Locale, embed: true, key: old[2]!, slug: null };
  }
  return null;
}

/** A page's address from its "<uuid>/<slug>": the same as the path functions in src/render/layout.ts. */
export function pagePathOf(kind: PageKind, locale: Locale, embed: boolean, target: string): string {
  const prefix = localePath(kind === 'vote' ? locale : dataLocale(locale));
  return `${prefix}${embed ? `${EMBED_SEGMENT}/` : ''}${PAGE_SEGMENT[kind]}/${target}/`;
}

/** The shard file that may hold a route's page input: only votes, meetings and people are rendered, and only by uuid. */
export function shardFileOf(route: PageRoute, manifest: ShardManifest): string | null {
  if (!isUuid(route.key) || (route.embed && route.kind === 'meeting')) return null;
  if (route.kind === 'vote') return voteShardFile(voteShard(route.key));
  if (route.kind === 'person') return personShardFile(personShard(route.key));
  if (route.kind === 'meeting') return meetingShardFile(meetingShard(route.key, manifest.meetings));
  return null;
}

/** Shard contents: page input by uuid. */
export type MeetingShard = Record<string, MeetingData>;
export type PersonShard = Record<string, PersonData>;
export type VoteShard = Record<string, VoteData>;

/** Collects page inputs into shards, and every page's other names, while the build runs. */
export class ShardWriter {
  readonly meetings: MeetingData[] = [];
  readonly people = new Map<number, PersonShard>();
  readonly votes = new Map<number, VoteShard>();
  readonly seats = new Map<string, OrganisationSeats>();
  readonly aliases: Record<AliasKind, Map<string, string>> = {
    meeting: new Map(),
    person: new Map(),
    party: new Map(),
    place: new Map(),
  };

  addMeeting(data: MeetingData): void {
    this.meetings.push(data);
  }

  addPerson(data: PersonData): void {
    const shard = personShard(data.person.uuid);
    const map = this.people.get(shard) ?? {};
    map[data.person.uuid] = data;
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

  /** Another name of a page, `target` its "<uuid>/<slug>"; the first page to claim a name keeps it. */
  addAlias(kind: AliasKind, key: string, target: string): void {
    const map = this.aliases[kind];
    if (!map.has(key)) map.set(key, target);
  }

  manifest(): ShardManifest {
    const aliases = Object.fromEntries(ALIAS_KINDS.map((k) => [k, shardCount(this.aliases[k].size, ALIASES_PER_SHARD)])) as Record<AliasKind, number>;
    return { meetings: shardCount(this.meetings.length, MEETINGS_PER_SHARD), aliases };
  }

  /** [path relative to dist/, JSON] for every shard, the aliases and the manifest. */
  *files(): Generator<[string, string]> {
    const manifest = this.manifest();
    yield [MANIFEST_FILE, JSON.stringify(manifest)];
    const meetings = new Map<number, MeetingShard>();
    for (const data of this.meetings) {
      const shard = meetingShard(data.meeting.uuid, manifest.meetings);
      const map = meetings.get(shard) ?? {};
      map[data.meeting.uuid] = data;
      meetings.set(shard, map);
    }
    for (const [shard, map] of meetings) yield [meetingShardFile(shard), JSON.stringify(map)];
    for (const [shard, map] of this.people) yield [personShardFile(shard), JSON.stringify(map)];
    for (const [shard, map] of this.votes) yield [voteShardFile(shard), JSON.stringify(map)];
    for (const [org, seats] of this.seats) yield [seatsShardFile(org), JSON.stringify(seats)];
    for (const kind of ALIAS_KINDS) {
      const files = new Map<string, Record<string, string>>();
      for (const [key, target] of this.aliases[kind]) {
        const file = aliasShardFile(kind, key, manifest.aliases[kind]);
        const map = files.get(file) ?? {};
        map[key] = target;
        files.set(file, map);
      }
      yield* [...files].map(([file, map]): [string, string] => [file, JSON.stringify(map)]);
    }
  }

  get pageCount(): number {
    let n = this.meetings.length;
    for (const map of this.people.values()) n += Object.keys(map).length;
    for (const map of this.votes.values()) n += Object.keys(map).length;
    return n;
  }
}
