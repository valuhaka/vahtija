/**
 * Every query the site runs. Keep SQL to the subset SQLite and Postgres
 * share, with `?` placeholders.
 */
import { inflateSync } from 'node:zlib';
import { nameOrder } from '../client/collate.ts';
import { majorityOf } from './majority.ts';
import { voteUuid } from './vote-uuid.ts';
import { meetingUuid } from '../ids.ts';
import type { SqlClient } from './client.ts';
import type {
  AgendaItem,
  Choice,
  CoverageSpan,
  ElectionResult,
  MeetingSummary,
  Overview,
  Party,
  PartySpan,
  Person,
  PersonLink,
  PersonSeat,
  Region,
  VoteBallot,
  VoteStatus,
  VoteSummary,
} from './types.ts';

/** What each overview number counts. Missing tables count as 0. */
const OVERVIEW_COUNTS: Record<keyof Overview, { table: string; where?: string }> = {
  organisations: { table: 'organisation' },
  bodies: { table: 'body' },
  meetings: { table: 'meeting' },
  documents: { table: 'document' },
  agendaItems: { table: 'agenda_item' },
  voteCandidates: { table: 'agenda_item', where: 'vote_candidate = 1' },
  votes: { table: 'vote', where: "status <> 'rejected'" },
};

/** Row counts of the tables the pipeline fills (steps 1 to 3). */
export async function getOverview(db: SqlClient): Promise<Overview> {
  const overview: Overview = {
    organisations: 0,
    bodies: 0,
    meetings: 0,
    documents: 0,
    agendaItems: 0,
    voteCandidates: 0,
    votes: 0,
  };
  for (const key of Object.keys(OVERVIEW_COUNTS) as (keyof Overview)[]) {
    const { table, where } = OVERVIEW_COUNTS[key];
    if (!(await db.hasTable(table))) continue;
    // Table names and conditions come from the constant above, never from input.
    const [row] = await db.all<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`,
    );
    overview[key] = Number(row?.n ?? 0);
  }
  return overview;
}

/**
 * Every organisation (municipality or wellbeing county), by Finnish name.
 * These are the site's regions: one page and one drop-down entry each.
 */
export async function listRegions(db: SqlClient): Promise<Region[]> {
  if (!(await db.hasTable('organisation'))) return [];
  // Sorted here, not by the database's collation: Å, Ä and Ö after Z.
  const collator = nameOrder('fi');
  const rows = await db.all<Region>(
    `SELECT o.slug, o.name_fi, o.name_sv, o.kind, ${await genitiveColumn(db)} AS genitive_fi
       FROM organisation o`,
  );
  return rows.sort((a, b) => collator.compare(a.name_fi, b.name_fi));
}

/** organisation.genitive_fi, or NULL in a database from before it had the column. */
async function genitiveColumn(db: SqlClient): Promise<string> {
  return (await db.hasColumn('organisation', 'genitive_fi')) ? 'o.genitive_fi' : 'NULL';
}

const meetingColumns = (genitive: string) => `m.id,
            m.held_on,
            o.slug AS organisation_slug,
            o.name_fi AS organisation_fi,
            o.name_sv AS organisation_sv,
            ${genitive} AS organisation_genitive_fi,
            b.name_fi AS body_fi,
            b.name_sv AS body_sv,
            b.kind AS body_kind,
            m.source_url,
            m.listed_status`;

type MeetingRow = Omit<MeetingSummary, 'uuid' | 'items' | 'vote_candidates' | 'votes' | 'missing_files'> & {
  items: number | string | null;
  vote_candidates: number | string | null;
  votes: number | string | null;
  missing_files: number | string | null;
};

function toMeeting(row: MeetingRow): MeetingSummary {
  const { missing_files, ...rest } = row;
  const missing = Number(missing_files ?? 0);
  return {
    ...rest,
    uuid: meetingUuid(row.source_url),
    items: Number(row.items ?? 0),
    vote_candidates: Number(row.vote_candidates ?? 0),
    votes: Number(row.votes ?? 0),
    // Only where something is missing, so the meeting data stays as small as before.
    ...(missing > 0 ? { missing_files: missing } : {}),
  };
}

/**
 * Every meeting, newest first, with how many agenda items step 2 found and
 * how many of them the vote filter flagged. Before step 2 has run the
 * counts are 0.
 */
export async function listMeetings(db: SqlClient): Promise<MeetingSummary[]> {
  if (!(await db.hasTable('meeting'))) return [];
  const hasItems = await db.hasTable('agenda_item');
  const hasVotes = hasItems && (await db.hasTable('vote'));
  // One grouped pass per table rather than a subquery per meeting, which
  // scans agenda_item and vote once for every meeting row.
  const itemCounts = hasItems
    ? `LEFT JOIN (SELECT meeting_id,
                       COUNT(*) AS items,
                       SUM(CASE WHEN vote_candidate = 1 THEN 1 ELSE 0 END) AS vote_candidates
                  FROM agenda_item GROUP BY meeting_id) ic ON ic.meeting_id = m.id`
    : '';
  const voteCounts = hasVotes
    ? `LEFT JOIN (SELECT ai.meeting_id, COUNT(*) AS votes
                  FROM vote v JOIN agenda_item ai ON ai.id = v.agenda_item_id
                 WHERE v.status <> 'rejected'
                 GROUP BY ai.meeting_id) vc ON vc.meeting_id = m.id`
    : '';
  const hasMissing = await db.hasTable('missing_file');
  const missingCounts = hasMissing
    ? `LEFT JOIN (SELECT meeting_id, COUNT(*) AS missing_files
                  FROM missing_file GROUP BY meeting_id) mc ON mc.meeting_id = m.id`
    : '';
  const rows = await db.all<MeetingRow>(
    `SELECT ${meetingColumns(await genitiveColumn(db))},
            ${hasItems ? 'ic.items, ic.vote_candidates' : '0 AS items, 0 AS vote_candidates'},
            ${hasVotes ? 'vc.votes' : '0 AS votes'},
            ${hasMissing ? 'mc.missing_files' : '0 AS missing_files'}
       FROM meeting m
       JOIN body b ON b.id = m.body_id
       JOIN organisation o ON o.id = b.organisation_id
       ${itemCounts}
       ${voteCounts}
       ${missingCounts}
      ORDER BY m.held_on DESC, m.id DESC`,
  );
  return rows.map(toMeeting);
}

/**
 * The first and last meeting of each organisation's bodies, grouped by body
 * kind, for the About page's coverage timeline (src/coverage.ts).
 */
export async function listCoverage(db: SqlClient): Promise<CoverageSpan[]> {
  if (!(await db.hasTable('meeting'))) return [];
  const rows = await db.all<CoverageSpan & { meetings: number | string }>(
    `SELECT o.slug AS organisation_slug,
            o.kind,
            b.kind AS body_kind,
            MIN(m.held_on) AS first,
            MAX(m.held_on) AS last,
            COUNT(*) AS meetings
       FROM meeting m
       JOIN body b ON b.id = m.body_id
       JOIN organisation o ON o.id = b.organisation_id
      GROUP BY o.slug, o.kind, b.kind
      ORDER BY o.slug, b.kind`,
  );
  return rows.map((r) => ({ ...r, first: String(r.first).slice(0, 10), last: String(r.last).slice(0, 10), meetings: Number(r.meetings) }));
}

/** Seats per party in every election of every council, by council and date. */
export async function listElectionResults(db: SqlClient): Promise<ElectionResult[]> {
  if (!(await db.hasTable('election_result'))) return [];
  const rows = await db.all<ElectionResult & { seats: number | string; votes: number | string | null }>(
    `SELECT organisation, held_on, party, party_slug, name_fi, name_sv, name_en, seats, votes, source
       FROM election_result
      ORDER BY organisation, held_on, seats DESC, party`,
  );
  return rows.map((r) => ({ ...r, seats: Number(r.seats), votes: r.votes === null ? null : Number(r.votes) }));
}

/** One meeting by id, or null. */
export async function getMeeting(db: SqlClient, id: number): Promise<MeetingSummary | null> {
  const all = await listMeetings(db);
  return all.find((m) => m.id === id) ?? null;
}

type AgendaItemRow = Omit<AgendaItem, 'vote_terms'> & {
  vote_terms: string | null;
  text_z?: Uint8Array | null;
};

/**
 * An item's text: agenda_item.text_z is the text zlib-compressed by the
 * pipeline (pipeline/item_text.py); rows from before it keep plain `text`.
 */
export function itemText(row: { text: string | null; text_z?: Uint8Array | null }): string {
  return row.text_z ? inflateSync(row.text_z).toString('utf8') : (row.text ?? '');
}

function parseTerms(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** § numbers can carry a letter (`12a`), so they are sorted numerically here rather than in SQL. */
const sectionOrder = new Intl.Collator('fi', { numeric: true });

async function queryAgendaItems(db: SqlClient, meetingId: number | null): Promise<(AgendaItem & { meeting_id: number })[]> {
  if (!(await db.hasTable('agenda_item'))) return [];
  const compressed = await db.hasColumn('agenda_item', 'text_z');
  const rows = await db.all<AgendaItemRow & { meeting_id: number | string }>(
    `SELECT ai.id,
            ai.meeting_id,
            ai.section_no,
            ai.title,
            ai.text,
            ${compressed ? 'ai.text_z' : 'NULL AS text_z'},
            ai.source,
            d.source_url,
            md.source_url AS minutes_url,
            ai.minutes_page,
            ai.vote_candidate,
            ai.vote_terms
       FROM agenda_item ai
       JOIN document d ON d.id = ai.document_id
       LEFT JOIN document md ON md.id = ai.minutes_document_id
      ${meetingId === null ? '' : 'WHERE ai.meeting_id = ?'}`,
    meetingId === null ? [] : [meetingId],
  );
  return rows
    .map(({ text_z, ...r }) => ({
      ...r,
      text: itemText({ text: r.text, text_z }),
      meeting_id: Number(r.meeting_id),
      vote_terms: parseTerms(r.vote_terms),
    }))
    .sort((a, b) => sectionOrder.compare(a.section_no, b.section_no));
}

/**
 * The agenda items (§) of a meeting in § order, with links to where each
 * one came from. Empty before step 2 has run.
 */
export async function listAgendaItems(db: SqlClient, meetingId: number): Promise<AgendaItem[]> {
  return (await queryAgendaItems(db, meetingId)).map(({ meeting_id: _, ...item }) => item);
}

/**
 * Every meeting's agenda items in § order, by meeting id, in one query.
 * The build uses this rather than listAgendaItems per meeting: one round
 * trip to the database instead of one per meeting.
 */
export async function listAgendaItemsByMeeting(db: SqlClient): Promise<Map<number, AgendaItem[]>> {
  return groupBy(await queryAgendaItems(db, null), (r) => r.meeting_id, ({ meeting_id: _, ...item }) => item);
}

/** Rows grouped under a key, in their original order. */
function groupBy<R, K, V>(rows: readonly R[], key: (r: R) => K, value: (r: R) => V): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(value(r));
    else out.set(k, [value(r)]);
  }
  return out;
}

const CHOICES: readonly Choice[] = ['yes', 'no', 'blank', 'absent'];

type VoteRow = Omit<VoteSummary, 'meeting_uuid' | 'tally' | 'counts' | 'outcome' | 'problems' | 'ballots'> & {
  problems: string | null;
  ballots: number;
  tally_yes: number;
  tally_no: number;
  tally_blank: number;
  tally_absent: number;
};

/** Which side got more votes; null when either count is unknown. */
export function outcomeOf(counts: Record<Choice, number | null>): VoteSummary['outcome'] {
  const { yes, no } = counts;
  if (yes === null || no === null) return null;
  return yes > no ? 'yes' : no > yes ? 'no' : 'tie';
}

function toVote(row: VoteRow): Omit<VoteSummary, 'meeting_uuid'> {
  const { tally_yes, tally_no, tally_blank, tally_absent, problems, ...rest } = row;
  const tally: Record<Choice, number> = {
    yes: Number(tally_yes),
    no: Number(tally_no),
    blank: Number(tally_blank),
    absent: Number(tally_absent),
  };
  const ballots = Number(row.ballots);
  const counts = Object.fromEntries(
    CHOICES.map((c) => {
      const stated = row[`stated_${c}`];
      return [c, stated ?? (ballots > 0 ? tally[c] : null)];
    }),
  ) as Record<Choice, number | null>;
  return {
    ...rest,
    ballots,
    tally,
    counts,
    outcome: outcomeOf(counts),
    status: row.status as VoteStatus,
    problems: parseTerms(problems),
  };
}

/**
 * Every vote except rejected ones, newest meeting first, then in § and vote
 * order. Includes votes that failed a check (status 'needs_review'), which
 * pages show marked. Empty until step 3 or a structured import has run.
 */
export async function listVotes(db: SqlClient): Promise<VoteSummary[]> {
  for (const table of ['vote', 'ballot', 'agenda_item']) {
    if (!(await db.hasTable(table))) return [];
  }
  // `problems` arrived after the first vote tables; older files lack it.
  const problems = (await db.hasColumn('vote', 'problems')) ? 'v.problems' : 'NULL';
  // `uuid` arrived with the votes' own pages. A vote stored without one (a
  // database the pipeline has not opened since, or one without the column)
  // gets the uuid the pipeline would give it, so it still has its own page
  // and links to it do not fall back to the meeting page.
  const uuid = (await db.hasColumn('vote', 'uuid')) ? 'v.uuid' : 'NULL';
  const externalId = (await db.hasColumn('vote', 'external_id')) ? 'v.external_id' : 'NULL';
  const genitive = await genitiveColumn(db);
  const rows = await db.all<VoteRow & { external_id: string | null; meeting_url: string }>(
    `SELECT v.id,
            ${uuid} AS uuid,
            ${externalId} AS external_id,
            m.source_url AS meeting_url,
            m.id AS meeting_id,
            ai.id AS agenda_item_id,
            m.held_on,
            o.slug AS organisation_slug,
            o.name_fi AS organisation_fi,
            o.name_sv AS organisation_sv,
            ${genitive} AS organisation_genitive_fi,
            b.name_fi AS body_fi,
            b.name_sv AS body_sv,
            b.kind AS body_kind,
            ai.section_no,
            ai.title AS item_title,
            v.seq,
            v.question,
            v.yes_means,
            v.no_means,
            v.stated_yes,
            v.stated_no,
            v.stated_blank,
            v.stated_absent,
            COALESCE(t.ballots, 0) AS ballots,
            COALESCE(t.tally_yes, 0) AS tally_yes,
            COALESCE(t.tally_no, 0) AS tally_no,
            COALESCE(t.tally_blank, 0) AS tally_blank,
            COALESCE(t.tally_absent, 0) AS tally_absent,
            v.status,
            ${problems} AS problems,
            v.extracted_by,
            v.source_quote,
            COALESCE(v.source_url, d.source_url, m.source_url) AS source_url,
            v.source_page
       FROM vote v
       JOIN agenda_item ai ON ai.id = v.agenda_item_id
       JOIN meeting m ON m.id = ai.meeting_id
       JOIN body b ON b.id = m.body_id
       JOIN organisation o ON o.id = b.organisation_id
       LEFT JOIN document d ON d.id = ai.document_id
       -- One pass over ballot for every tally, rather than five subqueries per
       -- vote (each a full scan where ballot(vote_id) has no index).
       LEFT JOIN (SELECT vote_id,
                         COUNT(*) AS ballots,
                         SUM(CASE WHEN choice = 'yes' THEN 1 ELSE 0 END) AS tally_yes,
                         SUM(CASE WHEN choice = 'no' THEN 1 ELSE 0 END) AS tally_no,
                         SUM(CASE WHEN choice = 'blank' THEN 1 ELSE 0 END) AS tally_blank,
                         SUM(CASE WHEN choice = 'absent' THEN 1 ELSE 0 END) AS tally_absent
                    FROM ballot GROUP BY vote_id) t ON t.vote_id = v.id
      WHERE v.status <> 'rejected'
      ORDER BY m.held_on DESC, m.id DESC, ai.id, v.seq`,
  );
  const collator = new Intl.Collator('fi', { numeric: true });
  return rows
    .map(({ external_id, meeting_url, ...row }) => ({
      ...toVote(row.uuid ? row : { ...row, uuid: voteUuid(external_id, meeting_url, row.section_no, Number(row.seq)) }),
      meeting_uuid: meetingUuid(meeting_url),
    }))
    .sort(
    (a, b) =>
      b.held_on.localeCompare(a.held_on) ||
      b.meeting_id - a.meeting_id ||
      collator.compare(a.section_no ?? '', b.section_no ?? '') ||
      a.seq - b.seq,
  );
}

async function queryBallots(db: SqlClient, meetingId: number | null): Promise<(VoteBallot & { meeting_id: number })[]> {
  for (const table of ['vote', 'ballot', 'agenda_item']) {
    if (!(await db.hasTable(table))) return [];
  }
  // person_id arrived with the people tables; older files lack it. The
  // ballot view (packed ballots, pipeline/rosters.py) orders by position; the
  // older ballot table by id.
  const linked = (await db.hasColumn('ballot', 'person_id')) && (await db.hasTable('person'));
  const order = (await db.hasColumn('ballot', 'position')) ? 'x.position' : 'x.id';
  const rows = await db.all<VoteBallot & { meeting_id: number | string }>(
    `SELECT ai.meeting_id, x.vote_id, x.name, x.party, x.choice,
            ${
              linked
                ? "x.person_id, p.slug AS person_slug, p.uuid AS person_uuid, p.family_name || ' ' || COALESCE(p.calling_name, p.given_names, '') AS sort_name"
                : 'NULL AS person_id, NULL AS person_slug, NULL AS person_uuid, NULL AS sort_name'
            }
       FROM ballot x
       JOIN vote v ON v.id = x.vote_id
       JOIN agenda_item ai ON ai.id = v.agenda_item_id
       ${linked ? 'LEFT JOIN person p ON p.id = x.person_id' : ''}
      WHERE v.status <> 'rejected'${meetingId === null ? '' : ' AND ai.meeting_id = ?'}
      ORDER BY x.vote_id, ${order}`,
    meetingId === null ? [] : [meetingId],
  );
  return rows.map((r) => ({
    ...r,
    meeting_id: Number(r.meeting_id),
    vote_id: Number(r.vote_id),
    person_id: r.person_id === null ? null : Number(r.person_id),
  }));
}

/** The named ballots of a meeting's votes, in roster order (by name). */
export async function listBallots(db: SqlClient, meetingId: number): Promise<VoteBallot[]> {
  return (await queryBallots(db, meetingId)).map(({ meeting_id: _, ...ballot }) => ballot);
}

/**
 * Every meeting's named ballots in source order, by meeting id, in one
 * query; meetings without ballots are absent. See listAgendaItemsByMeeting.
 */
export async function listBallotsByMeeting(db: SqlClient): Promise<Map<number, VoteBallot[]>> {
  return groupBy(await queryBallots(db, null), (r) => r.meeting_id, ({ meeting_id: _, ...ballot }) => ballot);
}

// --- people -----------------------------------------------------------------------

/** Every party, by Finnish name. Empty before pipeline/people.py has run. */
export async function listParties(db: SqlClient): Promise<Party[]> {
  if (!(await db.hasTable('party'))) return [];
  return db.all<Party>(
    `SELECT slug, name_fi, name_sv, name_en, abbreviation_fi, abbreviation_sv${await partyKind(db)} FROM party ORDER BY name_fi`,
  );
}

/** ', kind' when the party table has it (migration 20261210120000_party_kind). */
async function partyKind(db: SqlClient): Promise<string> {
  return (await db.hasColumn('party', 'kind')) ? ', kind' : '';
}

type PartyRow = Party & { id: number };

/** Every party by id. */
async function partiesById(db: SqlClient): Promise<Map<number, Party>> {
  const rows = await db.all<PartyRow>(
    `SELECT id, slug, name_fi, name_sv, name_en, abbreviation_fi, abbreviation_sv${await partyKind(db)} FROM party`,
  );
  return new Map(rows.map(({ id, ...party }) => [Number(id), party]));
}

/** Current seats first, then the newest start first; unknown starts last. */
function bySeatOrder(a: { starts_on: string | null; ends_on: string | null }, b: typeof a): number {
  const current = Number(b.ends_on === null) - Number(a.ends_on === null);
  return current || (b.starts_on ?? '').localeCompare(a.starts_on ?? '');
}

type PersonRow = Omit<Person, 'party' | 'names' | 'identifiers' | 'links' | 'seats' | 'parties' | 'ballot_count'>;

const SOURCE_RANK: Record<string, number> = { eduskunta: 0, manual: 0, ballots: 1, election: 2 };

/**
 * A person's current party from their party history: an open span first, by
 * source (the Eduskunta roster or a hand-made entry, then the party they vote
 * under in the minutes, then a seat's election list, then a candidacy), else
 * the span that ended last; later rows win ties. The same rule as the
 * database's current_party view (pipeline/raw_store.py).
 */
export function currentParty(spans: readonly PartySpan[]): Party | null {
  let best: PartySpan | null = null;
  const key = (s: PartySpan): [number, number, string, string] => [
    s.ends_on === null ? 0 : 1,
    s.ends_on === null ? (SOURCE_RANK[s.source] ?? 3) : 0,
    s.ends_on ?? '',
    s.starts_on ?? '',
  ];
  for (const s of spans) {
    if (best === null) {
      best = s;
      continue;
    }
    const [a0, a1, a2, a3] = key(s);
    const [b0, b1, b2, b3] = key(best);
    const better = a0 !== b0 ? a0 < b0 : a1 !== b1 ? a1 < b1 : a2 !== b2 ? a2 > b2 : a3 >= b3;
    if (better) best = s;
  }
  return best?.party ?? null;
}

/**
 * Every person with their names, ids, links, seats and party history, by
 * family name. Empty before the people tables exist (pipeline/people.py).
 */
export async function listPeople(db: SqlClient): Promise<Person[]> {
  for (const table of ['person', 'party', 'person_name', 'person_identifier', 'membership', 'party_membership', 'person_link']) {
    if (!(await db.hasTable(table))) return [];
  }
  const parties = await partiesById(db);
  const party = (id: number | string | null) => (id === null ? null : (parties.get(Number(id)) ?? null));
  const rows = await db.all<PersonRow>(
    `SELECT id, uuid, slug, display_name, given_names, calling_name, family_name, sort_key,
            birth_date, birth_place, home_municipality, profession, source
       FROM person`,
  );
  const people = new Map<number, Person>();
  for (const row of rows) {
    const id = Number(row.id);
    people.set(id, {
      ...row,
      id,
      party: null,
      names: [],
      identifiers: [],
      links: [],
      seats: [],
      parties: [],
      ballot_count: 0,
    });
  }

  for (const r of await db.all<{ person_id: number; name: string }>(
    'SELECT person_id, name FROM person_name ORDER BY person_id, name',
  )) {
    const p = people.get(Number(r.person_id));
    if (p && !p.names.includes(r.name)) p.names.push(r.name);
  }
  for (const r of await db.all<{ person_id: number; scheme: string; value: string }>(
    `SELECT person_id, scheme, value FROM person_identifier ORDER BY person_id, scheme, value`,
  )) {
    if (r.scheme.startsWith('ballot:')) continue;
    people.get(Number(r.person_id))?.identifiers.push({ scheme: r.scheme, value: r.value });
  }
  for (const r of await db.all<PersonLink & { person_id: number }>(
    'SELECT person_id, kind, url, label, source, checked_on FROM person_link ORDER BY person_id, id',
  )) {
    const { person_id, ...link } = r;
    people.get(Number(person_id))?.links.push(link);
  }
  for (const r of await db.all<Omit<PersonSeat, 'party'> & { person_id: number; party_id: number | null }>(
    `SELECT ms.person_id, o.slug AS organisation_slug, ms.organisation_kind, ms.organisation_fi,
            ms.organisation_sv, ${await genitiveColumn(db)} AS organisation_genitive_fi,
            ms.body_fi, ms.body_sv, b.kind AS body_kind, ms.role, ms.title, ms.constituency_fi,
            ms.constituency_sv, ms.party_id, ms.starts_on, ms.ends_on, ms.source
       FROM membership ms
       LEFT JOIN organisation o ON o.id = ms.organisation_id
       LEFT JOIN body b ON b.organisation_id = ms.organisation_id AND b.name_fi = ms.body_fi`,
  )) {
    const { person_id, party_id, ...seat } = r;
    people.get(Number(person_id))?.seats.push({ ...seat, party: party(party_id) });
  }
  const translated = await db.hasColumn('party_membership', 'group_name_sv');
  for (const r of await db.all<Omit<PartySpan, 'party'> & { person_id: number; party_id: number }>(
    `SELECT person_id, party_id, group_name,
            ${translated ? 'group_name_sv, group_name_en' : 'NULL AS group_name_sv, NULL AS group_name_en'},
            starts_on, ends_on, source
       FROM party_membership ORDER BY id`,
  )) {
    const { person_id, party_id, ...span } = r;
    const p = party(party_id);
    if (p) people.get(Number(person_id))?.parties.push({ ...span, party: p });
  }
  for (const person of people.values()) person.party = currentParty(person.parties);
  if (await db.hasTable('vote')) {
    for (const r of await db.all<{ person_id: number; n: number | string }>(
      `SELECT x.person_id, COUNT(*) AS n
         FROM ballot x JOIN vote v ON v.id = x.vote_id
        WHERE x.person_id IS NOT NULL AND v.status <> 'rejected'
        GROUP BY x.person_id`,
    )) {
      const p = people.get(Number(r.person_id));
      if (p) p.ballot_count = Number(r.n);
    }
  }

  const collator = nameOrder('fi');
  return [...people.values()]
    .map((p) => ({ ...p, seats: p.seats.sort(bySeatOrder), parties: p.parties.sort(bySeatOrder) }))
    .sort((a, b) => collator.compare(a.sort_key, b.sort_key) || a.id - b.id);
}
