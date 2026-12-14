/**
 * The public JSON API, /api/v1/ (docs/api.md).
 *
 * Read-only, and made of the same data the pages are: no database on the
 * request path, and no cost beyond the site's own. Every address ends in
 * .json, or .csv for the tables behind a page's share box (src/render/share.ts):
 *
 *   /api/v1/index.json            what is here, and when it was built
 *   /api/v1/regions.json          municipalities, wellbeing counties, Eduskunta
 *   /api/v1/parties.json
 *   /api/v1/people.json           everyone, without their ballots
 *   /api/v1/meetings.json         every meeting, without its items
 *   /api/v1/votes/{year}.json     every vote of a year, without ballots
 *   /api/v1/meetings/{id}.json    a meeting: items, votes, named ballots
 *                                 (a very big one: ballots in parts, see meetingFiles)
 *   /api/v1/people/{slug}.json    a person: seats, parties, links, ballots
 *   /api/v1/people/{slug}.csv     the same person's ballots as a table
 *   /api/v1/parties/{slug}.json   a party: its members and how they voted, vote by vote
 *   /api/v1/parties/{slug}.csv    the same votes as a table
 *   /api/v1/regions/{slug}.json   a council: its seats, meetings and votes
 *   /api/v1/regions/{slug}.csv    the same votes as a table
 *   /api/v1/votes/{uuid}.json     a vote: its meeting, sides and named ballots
 *
 * The lists are files the build writes. A meeting or a person is the input
 * of its page: for the pages rendered on request it is already in a shard
 * (src/pages.ts), and the Worker answers from there; for the big pages that
 * are files, the build writes the JSON as a file too. Cloudflare serves
 * files for free, so only the shard answers count against the Worker's
 * daily requests.
 *
 * Fields may be added within v1; a field removed or changed in meaning is a
 * v2.
 */
import type { MeetingSummary, Party, Person, Region, VoteSummary } from './db/index.ts';
import type { MeetingData } from './render/meeting.ts';
import type { PartyBallot, PartyData } from './parties.ts';
import type { FigureSeat } from './seat-figures.ts';
import type { PersonData } from './render/person.ts';
import type { VoteData } from './render/vote-page.ts';
import { meetingOf, meetingPath, partyPath, personPath, regionPath, voteHref, votePath } from './render/layout.ts';

export const API_VERSION = 'v1';
export const API_DIR = `api/${API_VERSION}`;
export const API_PREFIX = `/${API_DIR}`;

/** The CSV tables: UTF-8 with a byte order mark, so a spreadsheet reads ä and ö right. */
export const CSV_HEADERS: Record<string, string> = {
  'content-type': 'text/csv; charset=utf-8',
  'access-control-allow-origin': '*',
  'cache-control': 'public, max-age=300',
};

/** Browsers may call the API from any site; it holds only public data. */
export const API_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'cache-control': 'public, max-age=300',
};

/** The _headers rule that gives the API's static files the same CORS header. */
export function apiHeadersRule(): string {
  return `${API_PREFIX}/*\n  Access-Control-Allow-Origin: *\n`;
}

export type ApiRoute =
  | { kind: 'index' }
  | { kind: 'meeting'; id: number }
  | { kind: 'person'; slug: string; csv: boolean }
  | { kind: 'vote'; uuid: string };

const ITEM_ROUTE = new RegExp(`^${API_PREFIX}/(meetings|people)/([a-z0-9-]+)\\.(json|csv)$`);
/** A vote by its uuid; votes/{year}.json beside it are list files. */
const VOTE_ROUTE = new RegExp(`^${API_PREFIX}/votes/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.json$`);

/** The API address a path names, or null. Lists are files and never reach the Worker. */
export function apiRouteOf(pathname: string): ApiRoute | null {
  if (pathname === API_PREFIX || pathname === `${API_PREFIX}/`) return { kind: 'index' };
  const v = VOTE_ROUTE.exec(pathname);
  if (v) return { kind: 'vote', uuid: v[1]! };
  const m = ITEM_ROUTE.exec(pathname);
  if (!m) return null;
  if (m[1] === 'meetings') return m[3] === 'json' && /^[0-9]{1,9}$/.test(m[2]!) ? { kind: 'meeting', id: Number(m[2]) } : null;
  return { kind: 'person', slug: m[2]!, csv: m[3] === 'csv' };
}

export function apiMeetingFile(id: number): string {
  return `${API_DIR}/meetings/${id}.json`;
}

export function apiVoteUrl(origin: string, uuid: string): string {
  return `${origin}${API_PREFIX}/votes/${uuid}.json`;
}

export function apiPersonFile(slug: string, ext: 'json' | 'csv' = 'json'): string {
  return `${API_DIR}/people/${slug}.${ext}`;
}

export function apiPartyFile(slug: string, ext: 'json' | 'csv' = 'json'): string {
  return `${API_DIR}/parties/${slug}.${ext}`;
}

export function apiRegionFile(slug: string, ext: 'json' | 'csv' = 'json'): string {
  return `${API_DIR}/regions/${slug}.${ext}`;
}

/** Cloudflare Workers static assets: the largest file it serves (as src/pages.ts MAX_ASSET_BYTES). */
export const API_MAX_BYTES = 25 * 1024 * 1024;

/**
 * A named ballot as the API gives it: the party by slug (its row once, in
 * the meeting's `parties`), not repeated on every ballot as on the page.
 */
export function apiBallot(b: PartyBallot) {
  return {
    vote_id: b.vote_id,
    name: b.name,
    party: b.party,
    party_slug: b.party_row?.slug ?? null,
    majority: b.majority,
    choice: b.choice,
    person_id: b.person_id,
    person_slug: b.person_slug,
  };
}

const encoder = new TextEncoder();
/** UTF-8 size; TextEncoder, not Buffer, as this module is also bundled into the Worker. */
function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** Every party the ballots name, by slug. */
function partiesOf(ballots: readonly PartyBallot[]): Record<string, Party> {
  const out: Record<string, Party> = {};
  for (const b of ballots) if (b.party_row) out[b.party_row.slug] = b.party_row;
  return out;
}

function meetingRecord(data: MeetingData, origin: string) {
  const ballots = data.ballots ?? [];
  return {
    api: API_VERSION,
    page: `${origin}${meetingPath('fi', data.meeting)}`,
    meeting: data.meeting,
    region: data.region ?? null,
    items: data.items,
    votes: data.votes ?? [],
    parties: partiesOf(ballots),
    ballots: ballots.map(apiBallot),
  };
}

/** A meeting as the API gives it: its page input, with the page's address. */
export function meetingJson(data: MeetingData, origin: string): string {
  return JSON.stringify(meetingRecord(data, origin));
}

/**
 * Rows in parts of about `target` bytes of JSON each. `group` keeps rows
 * together that belong together (a vote's ballots); a group bigger than
 * `target` makes a part of its own.
 */
function partition<T>(rows: readonly T[], target: number, group: (row: T) => unknown = (row) => row): T[][] {
  const groups = new Map<unknown, T[]>();
  for (const row of rows) {
    const key = group(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  const parts: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const list of groups.values()) {
    const bytes = utf8Bytes(JSON.stringify(list));
    if (current.length > 0 && size + bytes > target) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(...list);
    size += bytes;
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/**
 * A meeting as files, for the big meetings the build writes out. Normally
 * one file. An Eduskunta budget session (hundreds of votes of 199 ballots,
 * and long agenda items) can pass the 25 MiB a file can be. Then the
 * ballots go into parts, meetings/{id}/ballots-{n}.json, whole votes to a
 * part, listed in the meeting file's `ballot_parts` with `ballots` left
 * empty; if the meeting file is still too big, the agenda items go the same
 * way (`item_parts`, meetings/{id}/items-{n}.json).
 */
export function meetingFiles(data: MeetingData, origin: string, maxBytes: number = API_MAX_BYTES): [string, string][] {
  const id = data.meeting.id;
  const record = meetingRecord(data, origin);
  const fits = (json: string) => utf8Bytes(json) <= maxBytes;
  if (fits(JSON.stringify(record))) return [[apiMeetingFile(id), JSON.stringify(record)]];
  // Parts filled to about half the limit, so a part stays well under it.
  const target = maxBytes / 2;
  const files: [string, string][] = [];
  const split = <T>(kind: 'ballots' | 'items', rows: readonly T[], group?: (row: T) => unknown): string[] => {
    const parts = partition(rows, target, group);
    return parts.map((part, i) => {
      const file = `${API_DIR}/meetings/${id}/${kind}-${i + 1}.json`;
      files.push([file, JSON.stringify({ api: API_VERSION, meeting_id: id, part: i + 1, of: parts.length, [kind]: part })]);
      return `${origin}/${file}`;
    });
  };
  const head: Record<string, unknown> = { ...record, ballots: [], ballot_parts: split('ballots', record.ballots, (b) => b.vote_id) };
  if (!fits(JSON.stringify(head))) {
    head.item_parts = split('items', record.items);
    head.items = [];
  }
  const headJson = JSON.stringify(head);
  if (!fits(headJson)) throw new Error(`meeting ${id}: ${utf8Bytes(headJson)} bytes without its items and ballots`);
  files.unshift([apiMeetingFile(id), headJson]);
  return files;
}

/** A vote as the API gives it: its page input, ballots as in a meeting's record. */
export function voteJson(data: VoteData, origin: string): string {
  return JSON.stringify({
    api: API_VERSION,
    page: `${origin}${votePath('fi', { ...data.vote, uuid: data.vote.uuid! })}`,
    meeting_url: `${origin}${API_PREFIX}/meetings/${data.meeting.id}.json`,
    vote: data.vote,
    meeting: data.meeting,
    region: data.region ?? null,
    siblings: data.siblings,
    parties: partiesOf(data.ballots),
    ballots: data.ballots.map(apiBallot),
  });
}

/** A person as the API gives it. */
export function personJson(data: PersonData, origin: string): string {
  return JSON.stringify({
    api: API_VERSION,
    page: `${origin}${personPath('fi', data.person)}`,
    person: data.person,
    ballots: data.ballots,
  });
}

/** A table as CSV: a header row, then the rows; quoted where a cell needs it. */
export function csvText(header: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  const cell = (v: string | number | null | undefined) => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `\ufeff${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** A person's ballots as CSV, newest first: one row per vote, in English column names and codes. */
export function personCsv(data: PersonData, origin: string): string {
  return csvText(
    ['date', 'organisation', 'body', 'section', 'question', 'choice', 'party_majority', 'outcome', 'status', 'vote_url', 'source_url'],
    data.ballots.map((b) => [
      b.held_on,
      b.organisation_slug,
      b.body_fi,
      b.section_no,
      b.question,
      b.choice,
      b.party_majority,
      b.outcome,
      b.status,
      `${origin}${meetingPath('fi', meetingOf(b))}#v${b.vote_id}`,
      b.source_url,
    ]),
  );
}

const voteColumns = ['date', 'organisation', 'body', 'section', 'question', 'seq', 'yes', 'no', 'blank', 'absent', 'outcome', 'status', 'vote_url'];
function voteCells(v: VoteSummary, origin: string): (string | number | null)[] {
  return [
    v.held_on,
    v.organisation_slug,
    v.body_fi,
    v.section_no,
    v.item_title ?? v.question,
    v.seq,
    v.counts.yes,
    v.counts.no,
    v.counts.blank,
    v.counts.absent,
    v.outcome,
    v.status,
    `${origin}${voteHref('fi', v)}`,
  ];
}

/** A party as the API gives it: its groups of members, and each vote with how its members voted. */
export function partyJson(data: PartyData, origin: string): string {
  return JSON.stringify({
    api: API_VERSION,
    page: `${origin}${partyPath('fi', data.party.slug)}`,
    party: data.party,
    groups: data.groups,
    former: data.former,
    votes: data.votes.map((v) => ({
      vote: v.vote,
      vote_url: `${origin}${voteHref('fi', v.vote)}`,
      party_counts: v.counts,
      party_majority: v.majority,
      present: v.present,
      dissent: v.dissent,
    })),
  });
}

/** A party's votes as CSV: the whole vote's counts, then its members' counts and their majority. */
export function partyCsv(data: PartyData, origin: string): string {
  return csvText(
    [...voteColumns, 'party_yes', 'party_no', 'party_blank', 'party_absent', 'party_majority', 'party_dissent'],
    data.votes.map((v) => [...voteCells(v.vote, origin), v.counts.yes, v.counts.no, v.counts.blank, v.counts.absent, v.majority, v.dissent]),
  );
}

export interface RegionRecord {
  region: Region;
  /** Its council's members now, when the site knows them. */
  seats: readonly FigureSeat[];
  meetings: readonly MeetingSummary[];
  votes: readonly VoteSummary[];
}

/** A council as the API gives it: its seats, and its meetings and votes without ballots. */
export function regionJson(data: RegionRecord, origin: string): string {
  return JSON.stringify({
    api: API_VERSION,
    page: `${origin}${regionPath('fi', data.region.slug)}`,
    region: data.region,
    seats: data.seats.map((s) => ({ name: s.name, person: s.slug, party: s.party?.slug ?? null, board: s.board ?? false })),
    meetings: data.meetings.map((m) => ({ ...m, url: `${origin}${API_PREFIX}/meetings/${m.id}.json` })),
    votes: data.votes.map((v) => ({ ...v, url: v.uuid ? `${origin}${API_PREFIX}/votes/${v.uuid}.json` : null })),
  });
}

/** A council's votes as CSV, newest first. */
export function regionCsv(votes: readonly VoteSummary[], origin: string): string {
  return csvText(voteColumns, votes.map((v) => voteCells(v, origin)));
}

export interface ApiLists {
  regions: readonly Region[];
  parties: readonly Party[];
  people: readonly Person[];
  meetings: readonly MeetingSummary[];
  votes: readonly VoteSummary[];
}

/** One row of people.json: enough to find a person and fetch the rest. */
function personRow(p: Person, origin: string) {
  return {
    slug: p.slug,
    uuid: p.uuid,
    display_name: p.display_name,
    party: p.party?.slug ?? null,
    ballot_count: p.ballot_count,
    url: `${origin}${API_PREFIX}/people/${p.slug}.json`,
  };
}

/** [path relative to dist/, JSON] for every list file, index.json last. */
export function* apiListFiles(lists: ApiLists, origin: string, meta: { version: string; built: string }): Generator<[string, string]> {
  yield [`${API_DIR}/regions.json`, JSON.stringify(lists.regions)];
  yield [`${API_DIR}/parties.json`, JSON.stringify(lists.parties)];
  yield [`${API_DIR}/people.json`, JSON.stringify(lists.people.map((p) => personRow(p, origin)))];
  yield [
    `${API_DIR}/meetings.json`,
    JSON.stringify(lists.meetings.map((m) => ({ ...m, url: `${origin}${API_PREFIX}/meetings/${m.id}.json` }))),
  ];
  const byYear = new Map<string, VoteSummary[]>();
  for (const v of lists.votes) {
    const year = v.held_on.slice(0, 4);
    const list = byYear.get(year);
    if (list) list.push(v);
    else byYear.set(year, [v]);
  }
  const years = [...byYear.keys()].sort();
  for (const year of years) yield [`${API_DIR}/votes/${year}.json`, JSON.stringify(byYear.get(year))];
  const at = (path: string) => `${origin}${API_PREFIX}/${path}`;
  yield [
    `${API_DIR}/index.json`,
    JSON.stringify(
      {
        api: API_VERSION,
        description:
          'äänestykset.fi open data as JSON: read-only, regenerated on every publish. Lists hold summaries; a meeting or a person has the full record, named ballots included. Fields may be added within v1. Credit "äänestykset.fi" and, for Parliament\'s votes, Eduskunta.',
        site_version: meta.version,
        built: meta.built,
        license: 'CC-BY-4.0',
        license_url: 'https://creativecommons.org/licenses/by/4.0/',
        bulk_downloads: `${origin}/data/index.json`,
        lists: {
          regions: at('regions.json'),
          parties: at('parties.json'),
          people: at('people.json'),
          meetings: at('meetings.json'),
          votes: Object.fromEntries(years.map((y) => [y, at(`votes/${y}.json`)])),
        },
        items: {
          meeting: at('meetings/{id}.json'),
          vote: at('votes/{uuid}.json'),
          person: at('people/{slug}.json'),
          person_ballots_csv: at('people/{slug}.csv'),
          party: at('parties/{slug}.json'),
          party_votes_csv: at('parties/{slug}.csv'),
          region: at('regions/{slug}.json'),
          region_votes_csv: at('regions/{slug}.csv'),
        },
      },
      null,
      2,
    ),
  ];
}
